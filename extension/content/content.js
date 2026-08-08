/**
 * GPTWall Content Script
 * Injects into LLM chat sites (ChatGPT, Claude, Gemini).
 *
 * Pipeline:
 *   1. Detect site and find input elements
 *   2. Intercept send action → apply privacy policies → replace entities
 *   3. Watch for LLM responses → recover original entities
 *   4. Show floating toolbar with protection status
 */

// Cannot use ES modules in content scripts — everything is in this file
// plus injected via manifest.json content_scripts

(function () {
  'use strict';

  // ─── State ───────────────────────────────────────────────────────────────────

  let siteConfig = null;
  let policies = [];
  let customTemplates = [];
  let templateOverrides = {};
  let enabled = true;
  let inputElement = null;
  let responseObserver = null;
  let toolbarEl = null;
  let autocompleteEl = null;
  let sendButton = null;
  let formElement = null;
  let toolbarMinimized = false;
  let toolbarPosition = null;
  let pendingReview = false;
  let backend = 'ner';
  let processing = false;
  let protectedSnapshot = '';
  let bypassUntil = 0;
  let backendModulePromise = null;
  let planModulePromise = null;
  const conversationTools = window.__gptwall_conversations;
  let conversationIdentity = conversationTools.getConversationIdentity(location);
  let canonicalizationDeadline = 0;
  let liveLintPlan = { text: '', matches: [], conflictCount: 0, reviewCount: 0, hasRisks: false };
  let lintTimer = null;
  let lintGeneration = 0;
  let reviewState = null;
  let reviewEl = null;
  let settingProtectedInput = false;
  let alwaysAllowedValues = [];
  const allowOnceMatchIds = new Set();
  const approvedValues = new Set();
  const approvedDecisionKeys = new Set();

  // Replacement maps
  const forwardMap = new Map();
  const reverseMap = new Map();
  let anonCounters = {};

  // ─── Init ────────────────────────────────────────────────────────────────────

  function init() {
    siteConfig = detectSite();
    if (!siteConfig) return;

    console.log(`[GPTWall] Activated on ${siteConfig.name}`);

    // Load policies, templates, and enabled state from storage
    chrome.storage.local.get(['records', 'gptwall_enabled', 'customTemplates', 'templateOverrides', 'toolbarMinimized', 'toolbarPosition', 'backend', 'gptwall_always_allow'], (result) => {
      policies = result.records || [];
      customTemplates = result.customTemplates || [];
      templateOverrides = result.templateOverrides && typeof result.templateOverrides === 'object'
        ? result.templateOverrides
        : {};
      enabled = result.gptwall_enabled !== false;
      toolbarMinimized = result.toolbarMinimized === true;
      toolbarPosition = result.toolbarPosition || null;
      backend = result.backend || 'ner';
      alwaysAllowedValues = Array.isArray(result.gptwall_always_allow) ? result.gptwall_always_allow : [];
      setup();
    });

    // Listen for updates
    chrome.storage.onChanged.addListener((changes) => {
      if (changes.records) {
        policies = changes.records.newValue || [];
        scheduleLiveLint();
      }
      if (changes.customTemplates) customTemplates = changes.customTemplates.newValue || [];
      if (changes.templateOverrides) templateOverrides = changes.templateOverrides.newValue || {};
      if (changes.gptwall_enabled) {
        enabled = changes.gptwall_enabled.newValue !== false;
        if (enabled) scheduleLiveLint();
        else {
          closeReview();
          clearLiveHighlights();
          setLiveLintPlan({ text: '', matches: [], conflictCount: 0, reviewCount: 0, hasRisks: false });
        }
        updateToolbar();
      }
      if (changes.toolbarMinimized) {
        toolbarMinimized = changes.toolbarMinimized.newValue === true;
        updateToolbar();
      }
      if (changes.backend) {
        backend = changes.backend.newValue || 'ner';
        scheduleLiveLint();
      }
      if (changes.gptwall_always_allow) {
        alwaysAllowedValues = Array.isArray(changes.gptwall_always_allow.newValue)
          ? changes.gptwall_always_allow.newValue
          : [];
        scheduleLiveLint();
        renderPanel();
      }
    });
  }

  function setup() {
    createToolbar();
    hookInput();
    watchResponses();
    scheduleLiveLint();

    // Re-hook periodically since SPAs rebuild both composers and send buttons.
    setInterval(() => {
      const nextIdentity = conversationTools.getConversationIdentity(location);
      if (nextIdentity.key !== conversationIdentity.key) {
        const shouldReset = conversationTools.shouldResetConversation(
          conversationIdentity,
          nextIdentity,
          canonicalizationDeadline,
        );
        conversationIdentity = nextIdentity;
        canonicalizationDeadline = 0;
        if (shouldReset) resetConversationState();
      }
      hookInput();
      if (!document.contains(toolbarEl)) createToolbar();
    }, 2000);
  }

  function resetConversationState() {
    forwardMap.clear();
    reverseMap.clear();
    anonCounters = {};
    approvedValues.clear();
    approvedDecisionKeys.clear();
    allowOnceMatchIds.clear();
    pendingReview = false;
    protectedSnapshot = '';
    closeReview();
    clearLiveHighlights();
    scheduleLiveLint();
    updateToolbar();
  }

  // ─── Input Interception ──────────────────────────────────────────────────────

  function hookInput() {
    const nextInput = findElement(siteConfig.inputSelectors);
    if (!nextInput) return;
    const nextSendButton = findElement(siteConfig.sendSelectors);
    const nextForm = nextInput.closest('form');
    if (nextInput === inputElement && nextSendButton === sendButton && nextForm === formElement) return;

    inputElement?.removeEventListener('keydown', handleKeydown, true);
    inputElement?.removeEventListener('input', handleInputChange, true);
    sendButton?.removeEventListener('click', handleSend, true);
    formElement?.removeEventListener('submit', handleSend, true);

    inputElement = nextInput;
    sendButton = nextSendButton;
    formElement = nextForm;

    // Intercept keyboard Enter (send shortcut)
    inputElement.addEventListener('keydown', handleKeydown, true);

    // Show autocomplete when typing %commands
    inputElement.addEventListener('input', handleInputChange, true);

    // Find and intercept send button clicks
    if (sendButton) {
      sendButton.addEventListener('click', handleSend, true);
    }

    // Also intercept form submissions
    if (formElement) {
      formElement.addEventListener('submit', handleSend, true);
    }
    scheduleLiveLint();
  }

  function needsProcessing() {
    if (!enabled || !inputElement) return false;
    const text = siteConfig.getInputText(inputElement).trim();
    if (!text) return false;
    if (text === protectedSnapshot) return false;
    // If text starts with %, it has a template that hasn't been expanded yet
    if (text.startsWith('%')) return true;
    if (!policies.some(policy => policy?.done === true)) return false;
    // Model backends may find semantic entities the lightweight live pass does
    // not. Built-in mode can trust a current live plan and avoid needless work.
    if (backend !== 'ner') return true;
    return liveLintPlan.text === text ? liveLintPlan.matches.length > 0 : true;
  }

  async function handleKeydown(e) {
    if (Date.now() < bypassUntil) return;
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      if (reviewState?.mode === 'final') {
        const currentText = siteConfig.getInputText(inputElement);
        if (currentText === reviewState.composerText) {
          e.preventDefault();
          e.stopImmediatePropagation();
          confirmReview(true);
          return;
        }
        closeReview();
      }
      if (!needsProcessing()) {
        armCanonicalization();
        pendingReview = false;
        updateToolbar();
        return; // already clean — let send through
      }
      e.preventDefault();
      e.stopImmediatePropagation();
      if (processing) return;
      processing = true;
      updateToolbar();
      try {
        const handled = await interceptAndReplace();
        if (!handled) releaseOriginalSend();
      } finally {
        processing = false;
        updateToolbar();
      }
    }
  }

  async function handleSend(e) {
    if (Date.now() < bypassUntil) return;
    if (reviewState?.mode === 'final') {
      const currentText = siteConfig.getInputText(inputElement);
      if (currentText === reviewState.composerText) {
        e.preventDefault();
        e.stopImmediatePropagation();
        confirmReview(true);
        return;
      }
      closeReview();
    }
    if (!needsProcessing()) {
      armCanonicalization();
      pendingReview = false;
      updateToolbar();
      return; // already clean — let send through
    }
    e.preventDefault();
    e.stopImmediatePropagation();
    if (processing) return;
    processing = true;
    updateToolbar();
    try {
      const handled = await interceptAndReplace();
      if (!handled) releaseOriginalSend();
    } finally {
      processing = false;
      updateToolbar();
    }
  }

  /** Build a final protection plan, reviewing only risky decisions. */
  async function interceptAndReplace() {
    if (!enabled || !inputElement) return false;

    const composerText = siteConfig.getInputText(inputElement);
    if (!composerText.trim()) return false;
    let text = composerText;
    let templateExpanded = false;

    // Step 1: Expand %command templates
    const tpl = window.__gptwall_templates;
    if (tpl && text.trim().startsWith('%')) {
      const result = tpl.expandTemplate(text, customTemplates, templateOverrides);
      if (result.matched) {
        if (result.valid === false) {
          showNotification(result.error || 'Complete the template fields before sending.');
          return true;
        }
        text = result.expanded;
        templateExpanded = true;
      }
    }

    const graph = policies.length > 0 ? await extractGraphConfigured(text) : { nodes: [], edges: [] };
    const planner = await getPlanModule();
    const plan = planner.buildProtectionPlan({
      text,
      graph,
      policies,
      backend,
      alwaysAllowedValues,
      knownValues: [...forwardMap.keys()],
      approvedValues: [...approvedValues],
      approvedDecisionKeys: [...approvedDecisionKeys],
    });
    for (const match of plan.matches) {
      match.allowedOnce = allowOnceMatchIds.has(match.id);
    }
    const prepared = prepareReviewState({
      mode: 'final',
      composerText,
      text,
      graph,
      plan,
      templateExpanded,
    });
    const protectedMatches = prepared.plan.matches.filter(match => !match.allowedOnce);
    const requiresReview = templateExpanded || protectedMatches.some(match => match.risks.length > 0);

    if (protectedMatches.length === 0 && !templateExpanded) return false;
    if (requiresReview) {
      openReview(prepared);
      showNotification(`${protectedMatches.length || 'Template'} ready for privacy review`);
      return true;
    }

    applyPreparedReview(prepared, true);
    return true;
  }

  async function getPlanModule() {
    if (!planModulePromise) {
      planModulePromise = import(chrome.runtime.getURL('lib/protection-plan.js'));
    }
    return planModulePromise;
  }

  async function extractGraphConfigured(text) {
    if (backend === 'ner') return extractEntitiesLocal(text);
    try {
      if (!backendModulePromise) {
        backendModulePromise = import(chrome.runtime.getURL('lib/backend.js'));
      }
      const module = await backendModulePromise;
      return await module.extractGraph(text);
    } catch (error) {
      console.warn('[GPTWall] Configured backend failed; using built-in detection.', error);
      showNotification('On-device model unavailable; used built-in detection for this prompt.');
      return extractEntitiesLocal(text);
    }
  }

  function releaseOriginalSend() {
    if (!sendButton) {
      showNotification('No sensitive data found — send again to continue.');
      return;
    }
    armCanonicalization();
    bypassUntil = Date.now() + 800;
    setTimeout(() => sendButton.click(), 0);
  }

  function armCanonicalization() {
    canonicalizationDeadline = conversationTools.getCanonicalizationDeadline(conversationIdentity);
  }

  // ─── Template Autocomplete ────────────────────────────────────────────────────

  function handleInputChange() {
    if (settingProtectedInput) return;
    const tpl = window.__gptwall_templates;
    if (!inputElement) { hideAutocomplete(); return; }

    const text = siteConfig.getInputText(inputElement).trim();
    if (protectedSnapshot && text !== protectedSnapshot) protectedSnapshot = '';
    if (reviewState && siteConfig.getInputText(inputElement) !== reviewState.composerText) closeReview();
    allowOnceMatchIds.clear();
    scheduleLiveLint();
    if (!tpl) { hideAutocomplete(); return; }

    // Only show autocomplete for slash commands on the first line
    const firstLine = text.split('\n')[0];
    if (!firstLine.startsWith('%') || firstLine.includes(' ')) {
      hideAutocomplete();
      return;
    }

    const suggestions = tpl.getCommandSuggestions(firstLine, customTemplates, templateOverrides);
    if (suggestions.length === 0) { hideAutocomplete(); return; }

    showAutocomplete(suggestions);
  }

  function showAutocomplete(suggestions) {
    if (!autocompleteEl) {
      autocompleteEl = document.createElement('div');
      autocompleteEl.id = 'gptwall-autocomplete';
      document.body.appendChild(autocompleteEl);
    }

    const tpl = window.__gptwall_templates;
    const visibleSuggestions = suggestions.slice(0, 8);
    autocompleteEl.innerHTML = visibleSuggestions.map((suggestion, index) => `
      <div class="gptwall-ac-item" data-index="${index}">
        <span class="gptwall-ac-cmd">%${escapeHtml(suggestion.name)}</span>
        <span class="gptwall-ac-label">${escapeHtml(suggestion.label)}</span>
        <span class="gptwall-ac-hint">${escapeHtml(tpl.getUsageHint(suggestion))}</span>
      </div>
    `).join('');

    // Position above input
    const rect = inputElement.getBoundingClientRect();
    autocompleteEl.style.display = 'block';
    autocompleteEl.style.left = rect.left + 'px';
    autocompleteEl.style.bottom = (window.innerHeight - rect.top + 4) + 'px';

    // Bind click handlers
    autocompleteEl.querySelectorAll('.gptwall-ac-item').forEach(item => {
      item.addEventListener('click', () => {
        const tplObj = visibleSuggestions[Number(item.dataset.index)];
        if (tplObj) {
          const cmd = tplObj.name;
          const hint = tplObj.fallbackField || (tplObj.fields.length === 1 && tplObj.fields[0] === 'input')
            ? `%${cmd} `
            : `%${cmd} ${tplObj.fields.map(f => `[${f}] `).join('')}`;
          siteConfig.setInputText(inputElement, hint);
          inputElement.focus();
        }
        hideAutocomplete();
      });
    });
  }

  function hideAutocomplete() {
    if (autocompleteEl) autocompleteEl.style.display = 'none';
  }

  // ─── Live Privacy Lint + Risk Review ────────────────────────────────────────

  function scheduleLiveLint() {
    if (lintTimer) clearTimeout(lintTimer);
    const generation = ++lintGeneration;
    lintTimer = setTimeout(() => refreshLiveLint(generation), 280);
  }

  async function refreshLiveLint(generation) {
    if (!enabled || !inputElement || !document.contains(inputElement)) {
      setLiveLintPlan({ text: '', matches: [], conflictCount: 0, reviewCount: 0, hasRisks: false });
      return;
    }
    const text = siteConfig.getInputText(inputElement);
    if (!text.trim() || !policies.some(policy => policy?.done === true)) {
      setLiveLintPlan({ text, matches: [], conflictCount: 0, reviewCount: 0, hasRisks: false });
      return;
    }

    try {
      const planner = await getPlanModule();
      const plan = planner.buildProtectionPlan({
        text,
        graph: extractEntitiesLocal(text),
        policies,
        backend: 'ner',
        alwaysAllowedValues,
        knownValues: [...forwardMap.keys()],
        approvedValues: [...approvedValues],
        approvedDecisionKeys: [...approvedDecisionKeys],
      });
      if (generation !== lintGeneration || siteConfig.getInputText(inputElement) !== text) return;
      for (const match of plan.matches) match.allowedOnce = allowOnceMatchIds.has(match.id);
      setLiveLintPlan(plan);
    } catch (error) {
      console.warn('[GPTWall] Live privacy lint failed.', error);
    }
  }

  function setLiveLintPlan(plan) {
    liveLintPlan = plan;
    applyLiveHighlights(plan.matches || []);
    if (reviewState?.mode === 'lint') {
      reviewState = prepareReviewState({
        mode: 'lint',
        composerText: plan.text,
        text: plan.text,
        graph: extractEntitiesLocal(plan.text),
        plan,
        templateExpanded: false,
      });
      renderReview();
    }
    updateToolbar();
  }

  function applyLiveHighlights(matches) {
    clearLiveHighlights();
    if (!inputElement || matches.length === 0) return;
    inputElement.classList.toggle('gptwall-lint-fallback', inputElement.tagName === 'TEXTAREA');
    if (!globalThis.CSS?.highlights || typeof globalThis.Highlight !== 'function' || inputElement.tagName === 'TEXTAREA') return;

    const ranges = [];
    const tokens = [...new Set(matches.filter(match => !match.allowedOnce).map(match => match.original).filter(Boolean))];
    const walker = document.createTreeWalker(inputElement, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      const source = node.textContent || '';
      const haystack = source.toLocaleLowerCase();
      for (const token of tokens) {
        const query = token.toLocaleLowerCase();
        let index = 0;
        while (query && (index = haystack.indexOf(query, index)) !== -1) {
          const range = new Range();
          range.setStart(node, index);
          range.setEnd(node, index + token.length);
          ranges.push(range);
          index += token.length;
        }
      }
    }
    if (ranges.length) CSS.highlights.set('gptwall-sensitive', new Highlight(...ranges));
  }

  function clearLiveHighlights() {
    globalThis.CSS?.highlights?.delete('gptwall-sensitive');
    inputElement?.classList.remove('gptwall-lint-fallback');
  }

  function openLiveReview() {
    if (!liveLintPlan.matches.length || !inputElement) return;
    openReview(prepareReviewState({
      mode: 'lint',
      composerText: siteConfig.getInputText(inputElement),
      text: liveLintPlan.text,
      graph: extractEntitiesLocal(liveLintPlan.text),
      plan: liveLintPlan,
      templateExpanded: false,
    }));
  }

  function prepareReviewState(base) {
    const counters = { ...anonCounters };
    const reserved = new Map(reverseMap);
    const plannedByDecision = new Map();
    const matches = base.plan.matches.map(sourceMatch => {
      const match = { ...sourceMatch };
      const existing = getForwardReplacement(match.original);
      const reuseKey = `${normalizeValueLocal(match.original)}|${match.winner.id}`;
      let replacement = existing || plannedByDecision.get(reuseKey);
      if (!replacement) {
        replacement = suggestReplacement(match, counters);
        replacement = reserveReplacement(replacement, match.original, reserved, counters);
        plannedByDecision.set(reuseKey, replacement);
      }
      reserved.set(replacement, match.original);
      match.replacement = replacement;
      match.suggestedReplacement = replacement;
      match.edited = false;
      match.allowedOnce = sourceMatch.allowedOnce || allowOnceMatchIds.has(match.id);
      return match;
    });
    return {
      ...base,
      plan: { ...base.plan, matches },
      counterState: counters,
      error: '',
    };
  }

  function suggestReplacement(match, counters) {
    const entity = match.original;
    const type = match.type || 'sensitive_data';
    switch (match.method) {
      case 'mask': {
        const character = String(match.param || '•');
        return entity.replace(/[\p{L}\p{N}]/gu, () => character);
      }
      case 'replace':
        return String(match.param || '').trim() || `[Synthetic ${humanizeTypeLocal(type)}]`;
      case 'noisify':
        return suggestNoisifiedValue(entity, Number(match.param) || 10, type);
      case 'fuzzify':
      case 'fuzzy':
        return generalizeEntity(type);
      case 'anonymize':
      default:
        return nextAnonLabel(type, counters);
    }
  }

  function suggestNoisifiedValue(entity, percent, type) {
    const match = String(entity).match(/[-+]?\d[\d,]*(?:\.\d+)?/);
    if (!match) return `[Similar ${humanizeTypeLocal(type)}]`;
    const raw = match[0];
    const value = Number(raw.replace(/,/g, ''));
    if (!Number.isFinite(value)) return `[Approximate ${humanizeTypeLocal(type)}]`;
    const delta = value * (Math.random() - 0.5) * 2 * Math.abs(percent) / 100;
    const decimals = raw.includes('.') ? raw.split('.')[1].length : 0;
    const formatted = new Intl.NumberFormat('en-US', {
      useGrouping: raw.includes(','),
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
    }).format(value + delta);
    return entity.slice(0, match.index) + formatted + entity.slice(match.index + raw.length);
  }

  function nextAnonLabel(type, counters) {
    const key = normalizeTypeLocal(type) || 'sensitive data';
    counters[key] = (counters[key] || 0) + 1;
    return `[${humanizeTypeLocal(type).replace(/\b\w/g, letter => letter.toUpperCase())}_${counters[key]}]`;
  }

  function reserveReplacement(value, original, reserved, counters) {
    let candidate = String(value || '');
    if (!candidate || normalizeValueLocal(candidate) === normalizeValueLocal(original)) {
      candidate = nextAnonLabel('sensitive_data', counters);
    }
    let suffix = 2;
    while (reserved.has(candidate) && normalizeValueLocal(reserved.get(candidate)) !== normalizeValueLocal(original)) {
      candidate = candidate.endsWith(']')
        ? `${candidate.slice(0, -1)}_${suffix}]`
        : `${value} [${suffix}]`;
      suffix += 1;
    }
    return candidate;
  }

  function getForwardReplacement(original) {
    const key = normalizeValueLocal(original);
    for (const [value, replacement] of forwardMap) {
      if (normalizeValueLocal(value) === key) return replacement;
    }
    return '';
  }

  function openReview(nextState) {
    closeReview();
    reviewState = nextState;
    pendingReview = nextState.mode === 'final';
    reviewEl = document.createElement('section');
    reviewEl.id = 'gptwall-review';
    reviewEl.setAttribute('role', nextState.mode === 'final' ? 'dialog' : 'region');
    reviewEl.setAttribute('aria-label', nextState.mode === 'final' ? 'Privacy review before sending' : 'Live privacy findings');
    document.body.appendChild(reviewEl);
    positionReview();
    renderReview();
    updateToolbar();
  }

  function positionReview() {
    if (!reviewEl || !inputElement) return;
    const rect = inputElement.getBoundingClientRect();
    const width = Math.max(180, Math.min(560, rect.width || 480, window.innerWidth - 24));
    reviewEl.style.width = `${width}px`;
    reviewEl.style.left = `${Math.max(12, Math.min(rect.left, window.innerWidth - width - 12))}px`;
    reviewEl.style.bottom = `${Math.max(78, window.innerHeight - rect.top + 10)}px`;
  }

  function renderReview() {
    if (!reviewEl || !reviewState) return;
    const { mode, plan, templateExpanded, error } = reviewState;
    const activeMatches = plan.matches.filter(match => !match.allowedOnce);
    const riskCount = activeMatches.filter(match => match.risks.length).length;
    const previewText = applyMatchesToText(reviewState.text, plan.matches);
    reviewEl.innerHTML = `
      <header class="gptwall-review-header">
        <div>
          <span class="gptwall-review-eyebrow">${mode === 'final' ? 'Before this prompt leaves the browser' : 'Live privacy lint'}</span>
          <strong>${mode === 'final' ? 'Review protected message' : `${plan.matches.length} sensitive match${plan.matches.length === 1 ? '' : 'es'}`}</strong>
        </div>
        <button class="gptwall-review-close" aria-label="Close privacy review">&times;</button>
      </header>
      <div class="gptwall-review-summary">
        <span>${activeMatches.length} protected</span>
        <span>${riskCount} need${riskCount === 1 ? 's' : ''} attention</span>
        ${plan.conflictCount ? `<span class="is-warning">${plan.conflictCount} conflict${plan.conflictCount === 1 ? '' : 's'}</span>` : ''}
        ${templateExpanded ? '<span>Template expanded</span>' : ''}
      </div>
      ${error ? `<div class="gptwall-review-error">${escapeHtml(error)}</div>` : ''}
      <div class="gptwall-review-list">
        ${plan.matches.length
          ? plan.matches.map((match, index) => renderReviewMatch(match, index, mode)).join('')
          : '<div class="gptwall-review-empty">No policy matches. Review the expanded template below before sending.</div>'}
      </div>
      ${mode === 'final' ? `
        <div class="gptwall-preview-block">
          <span>Message that will be sent</span>
          <p>${escapeHtml(previewText)}</p>
        </div>
        <footer class="gptwall-review-footer">
          <button class="gptwall-review-button is-quiet" data-action="edit-draft">Edit protected draft</button>
          <button class="gptwall-review-button is-primary" data-action="send-protected">Send protected</button>
        </footer>`
        : '<footer class="gptwall-review-footer"><span>Only new, uncertain, conflicting, or destructive matches interrupt sending.</span><button class="gptwall-review-button is-quiet" data-action="close">Close</button></footer>'}
    `;
    bindReviewEvents();
    positionReview();
  }

  function renderReviewMatch(match, index, mode) {
    const confidence = Math.round(match.confidence * 100);
    return `
      <article class="gptwall-review-match ${match.allowedOnce ? 'is-allowed' : ''}">
        <div class="gptwall-match-heading">
          <div><mark>${escapeHtml(match.original)}</mark><small>${escapeHtml(humanizeTypeLocal(match.type))} · ${confidence}% confidence</small></div>
          ${match.allowedOnce ? '<span class="gptwall-risk-chip is-safe">Allowed once</span>' : ''}
        </div>
        ${match.risks.length ? `<div class="gptwall-risk-list">${match.risks.map(risk => `<span class="gptwall-risk-chip" title="${escapeAttribute(risk.detail)}">${escapeHtml(risk.label)}</span>`).join('')}</div>` : '<div class="gptwall-risk-list"><span class="gptwall-risk-chip is-safe">Established decision</span></div>'}
        <div class="gptwall-policy-explanation">
          <strong>${escapeHtml(match.winner.title)} wins</strong>
          <span>${escapeHtml(match.winner.explanation)}</span>
          ${match.competingPolicies.length ? `<details><summary>Why not ${escapeHtml(match.competingPolicies.map(policy => policy.title).join(', '))}?</summary><p>${escapeHtml(match.resolution)} Active policy order determines precedence.</p></details>` : ''}
        </div>
        ${mode === 'final' && !match.allowedOnce ? `<label class="gptwall-replacement-field"><span>Replacement for this occurrence</span><input data-replacement-index="${index}" value="${escapeAttribute(match.replacement)}" aria-label="Replacement for ${escapeAttribute(match.original)}"></label>` : ''}
        <div class="gptwall-match-actions">
          <button data-action="allow-once" data-match-index="${index}">${match.allowedOnce ? 'Protect this occurrence' : 'Allow once'}</button>
          <button data-action="always-allow" data-match-index="${index}">Always allow this value</button>
        </div>
      </article>
    `;
  }

  function bindReviewEvents() {
    if (!reviewEl || !reviewState) return;
    reviewEl.querySelector('.gptwall-review-close')?.addEventListener('click', closeReview);
    reviewEl.querySelector('[data-action="close"]')?.addEventListener('click', closeReview);
    reviewEl.querySelector('[data-action="send-protected"]')?.addEventListener('click', () => confirmReview(true));
    reviewEl.querySelector('[data-action="edit-draft"]')?.addEventListener('click', () => confirmReview(false));
    reviewEl.querySelectorAll('[data-replacement-index]').forEach(input => {
      input.addEventListener('input', event => {
        const match = reviewState.plan.matches[Number(event.target.dataset.replacementIndex)];
        if (!match) return;
        match.replacement = event.target.value;
        match.edited = match.replacement !== match.suggestedReplacement;
        updateReviewPreview();
      });
    });
    reviewEl.querySelectorAll('[data-action="allow-once"]').forEach(button => {
      button.addEventListener('click', () => {
        const match = reviewState.plan.matches[Number(button.dataset.matchIndex)];
        if (!match) return;
        match.allowedOnce = !match.allowedOnce;
        if (match.allowedOnce) allowOnceMatchIds.add(match.id);
        else allowOnceMatchIds.delete(match.id);
        renderReview();
        updateToolbar();
      });
    });
    reviewEl.querySelectorAll('[data-action="always-allow"]').forEach(button => {
      button.addEventListener('click', () => alwaysAllowMatch(Number(button.dataset.matchIndex)));
    });
  }

  function updateReviewPreview() {
    const preview = reviewEl?.querySelector('.gptwall-preview-block p');
    if (preview && reviewState) {
      preview.textContent = applyMatchesToText(reviewState.text, reviewState.plan.matches);
    }
  }

  async function alwaysAllowMatch(index) {
    const match = reviewState?.plan.matches[index];
    if (!match) return;
    const key = normalizeValueLocal(match.original);
    if (!alwaysAllowedValues.some(value => normalizeValueLocal(value) === key)) {
      alwaysAllowedValues = [...alwaysAllowedValues, match.original];
      await chrome.storage.local.set({ gptwall_always_allow: alwaysAllowedValues });
    }
    for (const item of reviewState.plan.matches) {
      if (normalizeValueLocal(item.original) === key) {
        item.allowedOnce = true;
        allowOnceMatchIds.add(item.id);
      }
    }
    showNotification(`Always allowing “${match.original}”`);
    renderReview();
    scheduleLiveLint();
  }

  function confirmReview(sendImmediately) {
    if (!reviewState || reviewState.mode !== 'final') return;
    applyPreparedReview(reviewState, sendImmediately);
  }

  function applyPreparedReview(state, sendImmediately) {
    if (!inputElement || siteConfig.getInputText(inputElement) !== state.composerText) {
      closeReview();
      showNotification('The draft changed. GPTWall refreshed the privacy check.');
      scheduleLiveLint();
      return false;
    }

    const activeMatches = state.plan.matches.filter(match => !match.allowedOnce);
    const reserved = new Map(reverseMap);
    for (const match of activeMatches) {
      const replacement = String(match.replacement ?? '');
      const owner = reserved.get(replacement);
      if (replacement && owner && normalizeValueLocal(owner) !== normalizeValueLocal(match.original)) {
        state.error = `“${replacement}” is already mapped to another value. Choose a unique replacement.`;
        renderReview();
        return false;
      }
      if (replacement) reserved.set(replacement, match.original);
    }

    const transformed = applyMatchesToText(state.text, state.plan.matches);
    anonCounters = { ...state.counterState };
    for (const match of activeMatches) {
      const replacement = String(match.replacement ?? '');
      approvedValues.add(normalizeValueLocal(match.original));
      approvedDecisionKeys.add(match.decisionKey);
      if (!replacement || normalizeValueLocal(replacement) === normalizeValueLocal(match.original)) continue;
      reverseMap.set(replacement, match.original);
      if (!match.edited && !getForwardReplacement(match.original)) {
        forwardMap.set(match.original, replacement);
      }
    }

    settingProtectedInput = true;
    try { siteConfig.setInputText(inputElement, transformed); } finally { settingProtectedInput = false; }
    protectedSnapshot = transformed;
    allowOnceMatchIds.clear();
    closeReview();
    clearLiveHighlights();
    renderPanel();
    updateToolbar();
    if (sendImmediately) {
      showNotification(`${activeMatches.length} match${activeMatches.length === 1 ? '' : 'es'} protected`);
      releaseOriginalSend();
    } else {
      showNotification('Protected draft applied — edit it or press Enter to send');
      scheduleLiveLint();
    }
    return true;
  }

  function applyMatchesToText(text, matches) {
    let result = String(text || '');
    const selected = matches
      .filter(match => !match.allowedOnce)
      .sort((left, right) => right.start - left.start);
    for (const match of selected) {
      result = result.slice(0, match.start) + String(match.replacement ?? '') + result.slice(match.end);
    }
    return result;
  }

  function closeReview() {
    reviewEl?.remove();
    reviewEl = null;
    reviewState = null;
    pendingReview = false;
    updateToolbar();
  }

  function normalizeValueLocal(value) {
    return String(value || '').trim().toLocaleLowerCase();
  }

  // ─── Response Recovery ───────────────────────────────────────────────────────

  function watchResponses() {
    const container = document.querySelector(siteConfig.responseContainerSelector) || document.body;

    responseObserver = new MutationObserver((mutations) => {
      if (!enabled || reverseMap.size === 0) return;

      for (const mutation of mutations) {
        for (const node of mutation.addedNodes) {
          if (node.nodeType === Node.ELEMENT_NODE) {
            recoverInElement(node);
          }
        }
        // Also handle text content changes
        if (mutation.type === 'characterData' && mutation.target.parentElement) {
          recoverInElement(mutation.target.parentElement);
        }
      }
    });

    responseObserver.observe(container, {
      childList: true,
      subtree: true,
      characterData: true,
    });
  }

  function recoverInElement(element) {
    // Only recover in response elements, not in the input
    const responses = siteConfig.responseSelectors;
    let isResponse = false;

    for (const selector of responses) {
      if (element.matches?.(selector) || element.closest?.(selector)) {
        isResponse = true;
        break;
      }
    }

    if (!isResponse) return;

    // Walk text nodes and replace
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    const textNodes = [];
    let node;
    while ((node = walker.nextNode())) {
      textNodes.push(node);
    }

    // Sort replacements by length descending
    const entries = [...reverseMap.entries()].sort((a, b) => b[0].length - a[0].length);

    for (const textNode of textNodes) {
      let text = textNode.textContent;
      let changed = false;

      for (const [replacement, original] of entries) {
        if (text.includes(replacement)) {
          text = text.split(replacement).join(original);
          changed = true;
        }
      }

      if (changed) {
        textNode.textContent = text;
      }
    }
  }

  // ─── Floating Toolbar ────────────────────────────────────────────────────────

  function createToolbar() {
    if (toolbarEl && document.contains(toolbarEl)) return;

    toolbarEl = document.createElement('div');
    toolbarEl.id = 'gptwall-toolbar';
    toolbarEl.innerHTML = `
      <div id="gptwall-toolbar-inner">
        <span id="gptwall-logo"><svg viewBox="0 0 128 128" width="14" height="14"><path d="M64 8 L112 28 V62 C112 90 90 112 64 120 C38 112 16 90 16 62 V28 Z" fill="#fff"/><circle cx="64" cy="60" r="9" fill="#2563eb"/><rect x="60" y="60" width="8" height="13" rx="2" fill="#2563eb"/><path d="M50 60 V48 C50 36 58 30 64 30 C70 30 78 36 78 48 V60" fill="none" stroke="#2563eb" stroke-width="6" stroke-linecap="round"/></svg></span>
        <span id="gptwall-status"></span>
        <button id="gptwall-lint" title="Review sensitive matches" aria-label="Review sensitive matches" hidden></button>
        <button id="gptwall-toggle" title="Toggle protection"></button>
        <button id="gptwall-view" title="View replacements">&#128270;</button>
        <button id="gptwall-clear" title="Clear mappings for new conversation">&#8635;</button>
        <button id="gptwall-minimize" title="Minimize GPTWall" aria-label="Minimize GPTWall">&#8250;</button>
      </div>
      <div id="gptwall-panel" style="display:none">
        <div id="gptwall-panel-header">
          <span>Active Replacements</span>
          <button id="gptwall-panel-close">&times;</button>
        </div>
        <div id="gptwall-panel-body"></div>
      </div>
    `;

    document.body.appendChild(toolbarEl);
    injectStyles();

    if (toolbarPosition && Number.isFinite(toolbarPosition.left) && Number.isFinite(toolbarPosition.top)) {
      toolbarEl.style.right = 'auto';
      toolbarEl.style.bottom = 'auto';
      toolbarEl.style.left = `${Math.max(8, Math.min(toolbarPosition.left, window.innerWidth - 64))}px`;
      toolbarEl.style.top = `${Math.max(8, Math.min(toolbarPosition.top, window.innerHeight - 48))}px`;
    }

    // Bind events
    toolbarEl.querySelector('#gptwall-toggle').addEventListener('click', () => {
      enabled = !enabled;
      chrome.storage.local.set({ gptwall_enabled: enabled });
      if (enabled) scheduleLiveLint();
      else {
        closeReview();
        clearLiveHighlights();
        setLiveLintPlan({ text: '', matches: [], conflictCount: 0, reviewCount: 0, hasRisks: false });
      }
      updateToolbar();
    });

    toolbarEl.querySelector('#gptwall-view').addEventListener('click', () => {
      const panel = toolbarEl.querySelector('#gptwall-panel');
      panel.style.display = panel.style.display === 'none' ? 'block' : 'none';
      renderPanel();
    });

    toolbarEl.querySelector('#gptwall-lint').addEventListener('click', openLiveReview);

    toolbarEl.querySelector('#gptwall-clear').addEventListener('click', () => {
      forwardMap.clear();
      reverseMap.clear();
      anonCounters = {};
      approvedValues.clear();
      approvedDecisionKeys.clear();
      allowOnceMatchIds.clear();
      pendingReview = false;
      protectedSnapshot = '';
      closeReview();
      scheduleLiveLint();
      updateToolbar();
      showNotification('Mappings cleared');
    });

    toolbarEl.querySelector('#gptwall-panel-close').addEventListener('click', () => {
      toolbarEl.querySelector('#gptwall-panel').style.display = 'none';
    });

    toolbarEl.querySelector('#gptwall-minimize').addEventListener('click', () => {
      toolbarMinimized = !toolbarMinimized;
      if (toolbarMinimized) toolbarEl.querySelector('#gptwall-panel').style.display = 'none';
      chrome.storage.local.set({ toolbarMinimized });
      updateToolbar();
    });

    // ── Drag to move ──
    let dragState = null;
    toolbarEl.addEventListener('mousedown', (e) => {
      // Don't drag when clicking buttons or the panel
      if (e.target.closest('button') || e.target.closest('#gptwall-panel')) return;
      dragState = {
        startX: e.clientX,
        startY: e.clientY,
        origLeft: toolbarEl.offsetLeft,
        origTop: toolbarEl.offsetTop,
      };
      // Switch from right/bottom positioning to left/top for drag
      const rect = toolbarEl.getBoundingClientRect();
      toolbarEl.style.right = 'auto';
      toolbarEl.style.bottom = 'auto';
      toolbarEl.style.left = rect.left + 'px';
      toolbarEl.style.top = rect.top + 'px';
      dragState.origLeft = rect.left;
      dragState.origTop = rect.top;
      toolbarEl.classList.add('dragging');
      e.preventDefault();
    });

    document.addEventListener('mousemove', (e) => {
      if (!dragState) return;
      const dx = e.clientX - dragState.startX;
      const dy = e.clientY - dragState.startY;
      const rect = toolbarEl.getBoundingClientRect();
      const left = Math.max(8, Math.min(dragState.origLeft + dx, window.innerWidth - rect.width - 8));
      const top = Math.max(8, Math.min(dragState.origTop + dy, window.innerHeight - rect.height - 8));
      toolbarEl.style.left = left + 'px';
      toolbarEl.style.top = top + 'px';
    });

    document.addEventListener('mouseup', () => {
      if (!dragState) return;
      toolbarEl.classList.remove('dragging');
      dragState = null;
      const rect = toolbarEl.getBoundingClientRect();
      toolbarPosition = { left: Math.round(rect.left), top: Math.round(rect.top) };
      chrome.storage.local.set({ toolbarPosition });
    });

    updateToolbar();
  }

  function updateToolbar() {
    if (!toolbarEl) return;

    const statusEl = toolbarEl.querySelector('#gptwall-status');
    const toggleEl = toolbarEl.querySelector('#gptwall-toggle');
    const lintEl = toolbarEl.querySelector('#gptwall-lint');
    const minimizeEl = toolbarEl.querySelector('#gptwall-minimize');
    const count = reverseMap.size;
    const lintCount = liveLintPlan.matches.filter(match => !match.allowedOnce).length;
    toolbarEl.classList.toggle('minimized', toolbarMinimized);
    minimizeEl.innerHTML = toolbarMinimized ? '&#8249;' : '&#8250;';
    minimizeEl.title = toolbarMinimized ? 'Expand GPTWall' : 'Minimize GPTWall';
    minimizeEl.setAttribute('aria-label', minimizeEl.title);
    lintEl.hidden = !enabled || lintCount === 0;
    lintEl.textContent = `⚠ ${lintCount}`;
    lintEl.classList.toggle('has-conflict', liveLintPlan.conflictCount > 0);
    lintEl.title = liveLintPlan.conflictCount
      ? `${lintCount} sensitive matches · ${liveLintPlan.conflictCount} policy conflicts`
      : `${lintCount} sensitive matches · review why they match`;

    if (processing) {
      statusEl.textContent = 'CHECKING';
      statusEl.style.color = '#93c5fd';
      toggleEl.textContent = '…';
      toggleEl.title = 'Checking prompt locally';
    } else if (!enabled) {
      statusEl.textContent = 'OFF';
      statusEl.style.color = '#e53935';
      toggleEl.textContent = '▶';
      toggleEl.title = 'Enable protection';
    } else {
      statusEl.textContent = pendingReview ? 'REVIEW' : count > 0 ? `${count} protected` : 'ON';
      statusEl.style.color = pendingReview ? '#fbbf24' : count > 0 ? '#F9A825' : '#43a047';
      toggleEl.textContent = '⏸';
      toggleEl.title = 'Disable protection';
    }
  }

  function renderPanel() {
    if (!toolbarEl) return;
    const body = toolbarEl.querySelector('#gptwall-panel-body');
    if (reverseMap.size === 0 && alwaysAllowedValues.length === 0) {
      body.innerHTML = '<div class="gptwall-empty">No replacements or persistent exceptions yet.</div>';
      return;
    }

    let html = '';
    if (reverseMap.size) {
      html += '<div class="gptwall-panel-section"><strong>Conversation replacements</strong><table class="gptwall-map-table"><thead><tr><th>Original</th><th>Sent As</th></tr></thead><tbody>';
      for (const [replacement, original] of reverseMap) {
        html += `<tr><td>${escapeHtml(original)}</td><td>${escapeHtml(replacement)}</td></tr>`;
      }
      html += '</tbody></table></div>';
    }
    if (alwaysAllowedValues.length) {
      html += `<div class="gptwall-panel-section"><strong>Always allowed</strong><div class="gptwall-allow-list">${alwaysAllowedValues.map((value, index) => `<span>${escapeHtml(value)}<button data-remove-allow="${index}" aria-label="Remove always-allow exception for ${escapeAttribute(value)}">&times;</button></span>`).join('')}</div></div>`;
    }
    body.innerHTML = html;
    body.querySelectorAll('[data-remove-allow]').forEach(button => {
      button.addEventListener('click', async () => {
        alwaysAllowedValues = alwaysAllowedValues.filter((_, index) => index !== Number(button.dataset.removeAllow));
        await chrome.storage.local.set({ gptwall_always_allow: alwaysAllowedValues });
        renderPanel();
        scheduleLiveLint();
      });
    });
  }

  function showNotification(message) {
    const notif = document.createElement('div');
    notif.className = 'gptwall-notif';
    notif.textContent = message;
    document.body.appendChild(notif);
    setTimeout(() => notif.classList.add('gptwall-notif-show'), 10);
    setTimeout(() => {
      notif.classList.remove('gptwall-notif-show');
      setTimeout(() => notif.remove(), 300);
    }, 2000);
  }

  function injectStyles() {
    if (document.getElementById('gptwall-styles')) return;
    const style = document.createElement('style');
    style.id = 'gptwall-styles';
    style.textContent = `
      #gptwall-toolbar {
        position: fixed;
        bottom: 24px;
        right: 24px;
        z-index: 2147483647;
        font-family: 'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
        font-size: 13px;
        cursor: grab;
      }
      #gptwall-toolbar.dragging { cursor: grabbing; }
      #gptwall-toolbar-inner {
        display: flex;
        align-items: center;
        gap: 10px;
        background: #0f172a;
        color: #e2e8f0;
        padding: 8px 16px;
        border-radius: 24px;
        box-shadow: 0 4px 24px rgba(0,0,0,.25), 0 0 0 1px rgba(255,255,255,.06);
        user-select: none;
        backdrop-filter: blur(8px);
        transition: padding .18s, gap .18s, border-radius .18s;
      }
      #gptwall-toolbar.minimized #gptwall-toolbar-inner { gap: 4px; padding: 9px 10px; border-radius: 14px; }
      #gptwall-toolbar.minimized #gptwall-status,
      #gptwall-toolbar.minimized #gptwall-toggle,
      #gptwall-toolbar.minimized #gptwall-view,
      #gptwall-toolbar.minimized #gptwall-clear,
      #gptwall-toolbar.minimized #gptwall-panel { display: none !important; }
      #gptwall-toolbar.minimized #gptwall-minimize { color: #cbd5e1; }
      #gptwall-logo {
        display: flex;
        align-items: center;
        line-height: 0;
      }
      #gptwall-status {
        font-size: 12px;
        font-weight: 500;
        min-width: 30px;
      }
      #gptwall-toolbar button {
        background: none;
        border: none;
        color: #64748b;
        cursor: pointer;
        font-size: 14px;
        padding: 4px 6px;
        border-radius: 6px;
        line-height: 1;
        transition: color .15s, background .15s;
      }
      #gptwall-toolbar button:hover { color: #f1f5f9; background: rgba(255,255,255,.08); }
      #gptwall-lint {
        color: #fde68a !important;
        background: rgba(245,158,11,.14) !important;
        border: 1px solid rgba(245,158,11,.28) !important;
        font-size: 11px !important;
        font-weight: 700;
        padding: 5px 8px !important;
      }
      #gptwall-lint.has-conflict { color: #fecaca !important; background: rgba(239,68,68,.16) !important; border-color: rgba(239,68,68,.35) !important; }
      #gptwall-panel {
        position: absolute;
        bottom: 52px;
        right: 0;
        width: 380px;
        max-height: 320px;
        background: #0f172a;
        color: #e2e8f0;
        border-radius: 14px;
        box-shadow: 0 8px 32px rgba(0,0,0,.35), 0 0 0 1px rgba(255,255,255,.06);
        overflow: hidden;
      }
      #gptwall-panel-header {
        display: flex;
        justify-content: space-between;
        align-items: center;
        padding: 14px 18px;
        border-bottom: 1px solid #1e293b;
        font-weight: 600;
        font-size: 13px;
        color: #f1f5f9;
      }
      #gptwall-panel-header button {
        background: none;
        border: none;
        color: #64748b;
        cursor: pointer;
        font-size: 18px;
      }
      #gptwall-panel-body {
        padding: 10px 18px;
        max-height: 250px;
        overflow-y: auto;
      }
      .gptwall-map-table {
        width: 100%;
        border-collapse: collapse;
        font-size: 12px;
      }
      .gptwall-map-table th {
        text-align: left;
        padding: 6px 10px;
        color: #64748b;
        font-weight: 500;
        font-size: 10px;
        text-transform: uppercase;
        letter-spacing: .06em;
        border-bottom: 1px solid #1e293b;
      }
      .gptwall-map-table td {
        padding: 8px 10px;
        border-bottom: 1px solid #1e293b;
      }
      .gptwall-map-table tr:hover { background: rgba(255,255,255,.03); }
      .gptwall-panel-section + .gptwall-panel-section { margin-top: 14px; padding-top: 12px; border-top: 1px solid #1e293b; }
      .gptwall-panel-section > strong { display: block; margin-bottom: 7px; color: #cbd5e1; font-size: 11px; text-transform: uppercase; letter-spacing: .05em; }
      .gptwall-allow-list { display: flex; flex-wrap: wrap; gap: 6px; }
      .gptwall-allow-list > span { display: inline-flex; align-items: center; gap: 4px; max-width: 100%; padding: 4px 6px 4px 8px; border-radius: 999px; background: rgba(34,197,94,.12); color: #bbf7d0; }
      .gptwall-allow-list span button { padding: 1px 3px !important; color: #86efac !important; }
      .gptwall-empty {
        padding: 24px;
        color: #475569;
        text-align: center;
        font-size: 13px;
      }
      .gptwall-notif {
        position: fixed;
        bottom: 72px;
        right: 24px;
        z-index: 2147483647;
        background: #2563eb;
        color: #fff;
        padding: 10px 20px;
        border-radius: 10px;
        font-size: 13px;
        font-weight: 500;
        font-family: 'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
        box-shadow: 0 4px 16px rgba(37,99,235,.35);
        opacity: 0;
        transform: translateY(10px);
        transition: opacity .25s, transform .25s;
      }
      .gptwall-notif-show {
        opacity: 1;
        transform: translateY(0);
      }
      ::highlight(gptwall-sensitive) {
        background-color: rgba(245,158,11,.25);
        text-decoration: underline wavy #f59e0b 1.5px;
      }
      .gptwall-lint-fallback { outline: 2px solid rgba(245,158,11,.55) !important; outline-offset: 2px !important; }
      #gptwall-review {
        position: fixed;
        z-index: 2147483647;
        max-height: min(72vh, 680px);
        display: flex;
        flex-direction: column;
        overflow: hidden;
        border: 1px solid rgba(148,163,184,.28);
        border-radius: 18px;
        background: #f8fafc;
        color: #0f172a;
        box-shadow: 0 24px 70px rgba(15,23,42,.35), 0 0 0 1px rgba(255,255,255,.8) inset;
        font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
        font-size: 13px;
      }
      .gptwall-review-header { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; padding: 16px 18px 12px; background: #fff; border-bottom: 1px solid #e2e8f0; }
      .gptwall-review-header > div { display: flex; flex-direction: column; gap: 3px; }
      .gptwall-review-header strong { color: #0f172a; font-size: 16px; line-height: 1.25; }
      .gptwall-review-eyebrow { color: #64748b; font-size: 10px; font-weight: 700; letter-spacing: .08em; text-transform: uppercase; }
      .gptwall-review-close { border: 0; background: transparent; color: #64748b; cursor: pointer; font-size: 22px; line-height: 1; padding: 0 2px; }
      .gptwall-review-summary { display: flex; flex-wrap: wrap; gap: 7px; padding: 10px 18px; background: #fff; border-bottom: 1px solid #e2e8f0; }
      .gptwall-review-summary span { padding: 4px 8px; border-radius: 999px; background: #eef2ff; color: #4338ca; font-size: 11px; font-weight: 650; }
      .gptwall-review-summary span.is-warning { background: #fef2f2; color: #b91c1c; }
      .gptwall-review-error { margin: 10px 18px 0; padding: 9px 11px; border-radius: 9px; background: #fef2f2; color: #b91c1c; border: 1px solid #fecaca; }
      .gptwall-review-list { min-height: 0; overflow-y: auto; padding: 12px 14px; }
      .gptwall-review-match { padding: 13px; border: 1px solid #e2e8f0; border-radius: 13px; background: #fff; }
      .gptwall-review-match + .gptwall-review-match { margin-top: 9px; }
      .gptwall-review-match.is-allowed { opacity: .68; background: #f0fdf4; border-color: #bbf7d0; }
      .gptwall-match-heading { display: flex; align-items: flex-start; justify-content: space-between; gap: 10px; }
      .gptwall-match-heading > div { min-width: 0; display: flex; flex-direction: column; gap: 3px; }
      .gptwall-match-heading mark { align-self: flex-start; max-width: 100%; overflow-wrap: anywhere; padding: 2px 5px; border-radius: 5px; background: #fef3c7; color: #92400e; font-weight: 700; }
      .gptwall-match-heading small { color: #64748b; }
      .gptwall-risk-list { display: flex; flex-wrap: wrap; gap: 5px; margin-top: 9px; }
      .gptwall-risk-chip { padding: 3px 7px; border-radius: 999px; background: #fff7ed; color: #c2410c; border: 1px solid #fed7aa; font-size: 10px; font-weight: 700; }
      .gptwall-risk-chip.is-safe { background: #f0fdf4; color: #15803d; border-color: #bbf7d0; }
      .gptwall-policy-explanation { display: flex; flex-direction: column; gap: 3px; margin-top: 9px; padding: 9px 10px; border-radius: 9px; background: #f8fafc; color: #475569; }
      .gptwall-policy-explanation strong { color: #334155; font-size: 11px; }
      .gptwall-policy-explanation span { line-height: 1.4; }
      .gptwall-policy-explanation details { margin-top: 3px; }
      .gptwall-policy-explanation summary { cursor: pointer; color: #b45309; font-weight: 650; }
      .gptwall-policy-explanation p { margin: 5px 0 0; line-height: 1.4; }
      .gptwall-replacement-field { display: flex; flex-direction: column; gap: 5px; margin-top: 10px; color: #475569; font-size: 11px; font-weight: 650; }
      .gptwall-replacement-field input { width: 100%; box-sizing: border-box; padding: 8px 9px; border: 1px solid #cbd5e1; border-radius: 8px; background: #fff; color: #0f172a; font: inherit; }
      .gptwall-replacement-field input:focus { outline: 2px solid rgba(37,99,235,.2); border-color: #2563eb; }
      .gptwall-match-actions { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 9px; }
      .gptwall-match-actions button, .gptwall-review-button { border: 1px solid #cbd5e1; border-radius: 8px; background: #fff; color: #334155; cursor: pointer; padding: 7px 9px; font: inherit; font-size: 11px; font-weight: 650; }
      .gptwall-match-actions button:hover, .gptwall-review-button:hover { background: #f1f5f9; }
      .gptwall-review-empty { padding: 18px; text-align: center; color: #64748b; }
      .gptwall-preview-block { margin: 0 14px 12px; padding: 10px 12px; border: 1px solid #dbeafe; border-radius: 11px; background: #eff6ff; }
      .gptwall-preview-block > span { color: #1d4ed8; font-size: 10px; font-weight: 750; letter-spacing: .05em; text-transform: uppercase; }
      .gptwall-preview-block p { max-height: 100px; overflow-y: auto; margin: 6px 0 0; color: #1e3a8a; line-height: 1.45; white-space: pre-wrap; overflow-wrap: anywhere; }
      .gptwall-review-footer { display: flex; align-items: center; justify-content: flex-end; gap: 8px; padding: 12px 14px; background: #fff; border-top: 1px solid #e2e8f0; }
      .gptwall-review-footer > span { margin-right: auto; color: #64748b; font-size: 11px; line-height: 1.35; }
      .gptwall-review-button.is-primary { border-color: #2563eb; background: #2563eb; color: #fff; }
      .gptwall-review-button.is-primary:hover { background: #1d4ed8; }
      .gptwall-review-button.is-quiet { background: #fff; }
      #gptwall-autocomplete {
        position: fixed;
        z-index: 2147483647;
        background: #0f172a;
        color: #e2e8f0;
        border-radius: 12px;
        box-shadow: 0 8px 32px rgba(0,0,0,.35), 0 0 0 1px rgba(255,255,255,.06);
        padding: 6px 0;
        min-width: 340px;
        max-width: 440px;
        font-family: 'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
        font-size: 13px;
        display: none;
      }
      .gptwall-ac-item {
        display: flex;
        align-items: center;
        gap: 10px;
        padding: 10px 16px;
        cursor: pointer;
        transition: background .12s;
      }
      .gptwall-ac-item:hover { background: rgba(255,255,255,.06); }
      .gptwall-ac-cmd {
        font-weight: 600;
        color: #60a5fa;
        min-width: 85px;
        font-family: 'SF Mono', 'Fira Code', monospace;
        font-size: 12px;
      }
      .gptwall-ac-label {
        color: #94a3b8;
        flex: 1;
        font-size: 12px;
      }
      .gptwall-ac-hint {
        color: #475569;
        font-size: 10px;
        font-family: 'SF Mono', 'Fira Code', monospace;
      }
    `;
    document.head.appendChild(style);
  }

  // ─── Site Detection ──────────────────────────────────────────────────────────

  const SITE_CONFIGS = {
    'chatgpt.com': {
      name: 'ChatGPT',
      inputSelectors: [
        '#prompt-textarea',
        'div[contenteditable="true"][id="prompt-textarea"]',
        'div[contenteditable="true"]',
      ],
      sendSelectors: [
        'button[data-testid="send-button"]',
        'button[aria-label="Send prompt"]',
      ],
      responseSelectors: [
        'div[data-message-author-role="assistant"]',
        '.markdown.prose',
      ],
      responseContainerSelector: 'main',
      getInputText(el) { return el.innerText || el.value || ''; },
      setInputText(el, text) {
        if (el.tagName === 'TEXTAREA') {
          el.value = text;
          el.dispatchEvent(new Event('input', { bubbles: true }));
        } else {
          el.innerText = text;
          el.dispatchEvent(new InputEvent('input', { bubbles: true, data: text }));
        }
      },
    },
    'chat.openai.com': null,  // filled below
    'claude.ai': {
      name: 'Claude',
      inputSelectors: [
        'div[contenteditable="true"].ProseMirror',
        'div[contenteditable="true"][aria-label]',
        'div[contenteditable="true"]',
      ],
      sendSelectors: [
        'button[aria-label="Send Message"]',
        'button[aria-label="Send message"]',
      ],
      responseSelectors: [
        'div[data-is-streaming]',
        '.font-claude-message',
      ],
      responseContainerSelector: 'main',
      getInputText(el) {
        const ps = el.querySelectorAll('p');
        return ps.length > 0 ? [...ps].map(p => p.textContent).join('\n') : (el.innerText || '');
      },
      setInputText(el, text) {
        el.innerHTML = text.split('\n').map(l => `<p>${escapeHtml(l) || '<br>'}</p>`).join('');
        el.dispatchEvent(new InputEvent('input', { bubbles: true }));
      },
    },
    'gemini.google.com': {
      name: 'Gemini',
      inputSelectors: [
        'rich-textarea .ql-editor',
        'rich-textarea div[contenteditable="true"]',
        'div[contenteditable="true"]',
      ],
      sendSelectors: [
        'button.send-button',
        'button[aria-label="Send message"]',
      ],
      responseSelectors: [
        'message-content .markdown',
        'model-response .markdown',
        'message-content',
      ],
      responseContainerSelector: 'main',
      getInputText(el) { return el.innerText || el.value || ''; },
      setInputText(el, text) {
        if (el.tagName === 'TEXTAREA') {
          el.value = text;
          el.dispatchEvent(new Event('input', { bubbles: true }));
        } else {
          el.innerText = text;
          el.dispatchEvent(new InputEvent('input', { bubbles: true }));
        }
      },
    },
  };

  SITE_CONFIGS['chat.openai.com'] = SITE_CONFIGS['chatgpt.com'];

  function detectSite() {
    const hostname = window.location.hostname.replace(/^www\./, '');
    return SITE_CONFIGS[hostname] || null;
  }

  function findElement(selectors) {
    for (const sel of selectors) {
      const candidates = document.querySelectorAll(sel);
      for (const element of candidates) {
        const rect = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        if (rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none') {
          return element;
        }
      }
    }
    return null;
  }

  // ─── Policy Engine (self-contained for content script) ───────────────────────

  function generalizeEntity(type) {
    const normalized = normalizeTypeLocal(type);
    if (normalized === 'location') return '[General area]';
    if (normalized === 'date') return '[Approximate date]';
    if (normalized === 'age') return '[Age range]';
    if (normalized === 'money') return '[Approximate amount]';
    if (normalized === 'person') return '[Person]';
    if (normalized === 'organization') return '[Organization]';
    return `[General ${humanizeTypeLocal(type)}]`;
  }

  function normalizeTypeLocal(type) {
    const value = humanizeTypeLocal(type);
    if (/\b(person|personal name|person name|employee name|name)\b/.test(value)) return 'person';
    if (/\b(email|email address)\b/.test(value)) return 'email';
    if (/\b(phone|telephone)\b/.test(value)) return 'phone';
    if (/\b(amount|currency|price|revenue|salary|cost|budget|money)\b/.test(value)) return 'money';
    if (/\b(year|date|birthday|timestamp|time)\b/.test(value)) return 'date';
    if (/\bage\b/.test(value)) return 'age';
    if (/\b(location|city|country|state|province|region)\b/.test(value)) return 'location';
    if (/\b(company|organisation|organization)\b/.test(value)) return 'organization';
    return value;
  }

  function humanizeTypeLocal(type) {
    return String(type || 'sensitive data').replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
  }

  // ─── NER (self-contained for content script) ─────────────────────────────────

  const NER_PATTERNS = [
    { type: 'email', regex: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Z|a-z]{2,}\b/g },
    { type: 'phone', regex: /\b(?:\+?1[-.\s]?)?(?:\(?\d{3}\)?[-.\s]?)?\d{3}[-.\s]?\d{4}\b/g },
    { type: 'ssn', regex: /\b\d{3}-\d{2}-\d{4}\b/g },
    { type: 'credit_card', regex: /\b(?:\d[ -]*?){13,19}\b/g },
    { type: 'api_key', regex: /\b(?:sk|pk)-[A-Za-z0-9_-]{16,}\b/g },
    { type: 'url', regex: /\bhttps?:\/\/[^\s<>"']+/gi },
    { type: 'money', regex: /(?:[$€£¥]\s?\d[\d,]*(?:\.\d+)?|\b\d[\d,]*(?:\.\d+)?\s?(?:USD|EUR|GBP|million|billion|thousand))\b/gi },
    { type: 'percentage', regex: /\b\d+(?:\.\d+)?%\b/g },
    { type: 'date', regex: /\b(?:\d{1,2}[-/]\d{1,2}[-/]\d{2,4}|\d{4}[-/]\d{1,2}[-/]\d{1,2})\b/g },
    { type: 'date', regex: /\b(?:January|February|March|April|May|June|July|August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\.?\s+\d{1,2}(?:,?\s+\d{4})?\b/gi },
    { type: 'year', regex: /\b(?:19|20)\d{2}\b/g },
    { type: 'ip_address', regex: /\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/g },
    { type: 'postal_address', regex: /\b\d{1,6}\s+[A-Z][A-Za-z0-9.'-]*(?:\s+[A-Z][A-Za-z0-9.'-]*){0,4}\s+(?:Street|St|Avenue|Ave|Road|Rd|Boulevard|Blvd|Lane|Ln|Drive|Dr|Court|Ct|Way)\.?\b/g },
    { type: 'organization', regex: /\b[A-Z][A-Za-z&']+(?: [A-Z][A-Za-z&']+)* (?:Inc|Corp|LLC|Ltd|Co|Company|Foundation|University|Hospital)\b\.?/g },
  ];

  const NAMES = new Set([
    'james','john','robert','michael','david','william','richard','joseph','thomas','charles',
    'christopher','daniel','matthew','anthony','mark','steven','paul','andrew','joshua','kevin',
    'brian','george','timothy','ronald','edward','jason','jeffrey','ryan','jacob','nicholas',
    'eric','jonathan','stephen','justin','scott','brandon','benjamin','samuel','alexander',
    'patrick','jack','mary','patricia','jennifer','linda','barbara','elizabeth','susan','jessica',
    'sarah','karen','lisa','nancy','margaret','sandra','ashley','emily','donna','michelle',
    'carol','amanda','melissa','stephanie','rebecca','sharon','laura','kathleen','amy','angela',
    'anna','emma','nicole','helen','samantha','katherine','christine','rachel','catherine','maria',
    'heather','diane','ruth','julie','olivia','victoria','kelly','lauren','alice','bob','charlie',
    'diana','eve','grace','hannah','julia',
  ]);

  const SKIP = new Set([
    'the','a','an','and','or','but','in','on','at','to','for','of','with','by','from','is','are',
    'was','were','be','have','has','had','do','does','did','will','would','could','should','may',
    'can','must','i','we','you','he','she','it','they','me','us','him','her','them','my','our',
    'your','his','its','their','this','that','these','those','what','which','who','where','when',
    'how','why','if','then','also','just','not','so','very','all','some','no','new','first','last',
    'please','note','example','however','also','here','there','hello','hi',
  ]);

  function extractEntitiesLocal(text) {
    const entities = new Map();

    for (const { type, regex } of NER_PATTERNS) {
      const r = new RegExp(regex.source, regex.flags);
      let m;
      while ((m = r.exec(text))) {
        const v = m[0].trim();
        if (v && !entities.has(v)) entities.set(v, type);
      }
    }

    // Person names
    const words = text.split(/\s+/);
    for (let i = 0; i < words.length - 1; i++) {
      const w = words[i].replace(/[^A-Za-z]/g, '');
      if (NAMES.has(w.toLowerCase())) {
        const next = words[i + 1].replace(/[^A-Za-z']/g, '');
        if (next && /^[A-Z]/.test(next) && next.length > 1 && !SKIP.has(next.toLowerCase())) {
          entities.set(`${w} ${next}`, 'person');
        }
        if (/^[A-Z]/.test(w)) entities.set(w, 'person');
      }
    }

    // Locations
    const locRe = /\b(?:in|at|from|near|to)\s+([A-Z][a-z]+(?:\s+[A-Z][a-z]+){0,2})\b/g;
    let m;
    while ((m = locRe.exec(text))) {
      const c = m[1];
      if (!SKIP.has(c.toLowerCase()) && !NAMES.has(c.toLowerCase())) entities.set(c, 'location');
    }

    const entries = [...entities.entries()];
    const nodes = entries
      .filter(([id, type]) => !entries.some(([otherId, otherType]) =>
        otherType === type
        && otherId !== id
        && otherId.length > id.length
        && otherId.toLocaleLowerCase().includes(id.toLocaleLowerCase())
      ))
      .map(([id, type]) => ({ id, type }));
    return { nodes, edges: [] };
  }

  // ─── Helpers ─────────────────────────────────────────────────────────────────

  function escapeHtml(s) {
    const d = document.createElement('div');
    d.textContent = String(s ?? '');
    return d.innerHTML;
  }

  function escapeAttribute(s) {
    return escapeHtml(s).replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  // ─── Boot ────────────────────────────────────────────────────────────────────

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

})();
