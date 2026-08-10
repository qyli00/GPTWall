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
  let templatesLoaded = false;
  let lastHookState = '';
  let lastSkipReason = '';
  let missingComposerPolls = 0;
  // Bump on every content-script change. Chrome keeps serving the cached file
  // until the extension is reloaded, so this is the only way to tell from the
  // page console whether the code under test is actually the code running.
  const BUILD = '2026-08-09d';
  let enabled = true;
  let inputElement = null;
  let responseObserver = null;
  let toolbarEl = null;
  let autocompleteEl = null;
  let autocompleteSuggestions = [];
  let autocompleteIndex = 0;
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
  let nerModulePromise = null;
  // Resolved lib/protection-plan.js namespace. It is loaded before any
  // protection plan can exist, so synchronous render paths can read the shared
  // type helpers it re-exports.
  let policyMatching = null;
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

    console.log(`[GPTWall] Activated on ${siteConfig.name} · build ${BUILD}`);

    // Load policies, templates, and enabled state from storage
    chrome.storage.local.get(['records', 'gptwall_enabled', 'customTemplates', 'templateOverrides', 'toolbarMinimized', 'toolbarPosition', 'backend', 'gptwall_always_allow'], (result) => {
      policies = result.records || [];
      // The onChanged listener below is registered synchronously, so an edit
      // saved while this read was in flight would otherwise be clobbered by
      // the older snapshot it returns.
      if (!templatesLoaded) {
        customTemplates = result.customTemplates || [];
        templateOverrides = result.templateOverrides && typeof result.templateOverrides === 'object'
          ? result.templateOverrides
          : {};
        templatesLoaded = true;
      }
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
      if (changes.customTemplates) {
        customTemplates = changes.customTemplates.newValue || [];
        templatesLoaded = true;
      }
      if (changes.templateOverrides) {
        templateOverrides = changes.templateOverrides.newValue || {};
        templatesLoaded = true;
      }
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
    // Bound to the document in the capture phase, not to the composer.
    // Listeners on the event target itself fire in registration order
    // regardless of the capture flag, and rich-text editors mount and bind
    // their own key handling long before this script hooks the node at
    // document_idle — so on Claude's ProseMirror composer, Enter reached the
    // editor's submit keymap before stopImmediatePropagation() could run.
    // A capture listener on an ancestor always runs first.
    document.addEventListener('keydown', handleKeydown, true);
    // Clicks are classified at dispatch time rather than bound to a matched
    // button, so interception no longer depends on a send selector matching.
    document.addEventListener('click', handleDocumentClick, true);
    hookInput();
    watchResponses();
    scheduleLiveLint();
    // Warm the shared modules so the first interception is not also their first
    // load, and so synchronous render paths always find `policyMatching`.
    getPlanModule().catch(error => console.warn('[GPTWall] Shared policy module unavailable.', error));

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

  /**
   * Report which composer parts were located, once per distinct outcome.
   *
   * hookInput() runs every 2s, so this stays quiet until something actually
   * changes. It is the difference between "the extension ignores me" and a
   * specific selector that stopped matching after a site redesign.
   */
  function reportHookState({ input, send }) {
    const state = `${describeElement(input)}|${describeElement(send)}`;
    if (state === lastHookState) return;
    lastHookState = state;
    if (!input) {
      // The composer renders after document_idle, so the first few misses are
      // normal. Only a miss that persists across re-hooks is a real failure.
      missingComposerPolls += 1;
      if (missingComposerPolls < 3) {
        lastHookState = '';
        return;
      }
      console.warn(
        `[GPTWall] No composer found on ${siteConfig.name}. Nothing can be intercepted.`,
        { triedInputSelectors: siteConfig.inputSelectors },
      );
      return;
    }
    missingComposerPolls = 0;
    if (!send) {
      console.debug(
        `[GPTWall] Composer hooked on ${siteConfig.name}; no send button matched a selector.`
        + ' Enter and send clicks are still intercepted. Auto-send after review'
        + ' falls back to a synthetic Enter.',
        {
          composer: describeElement(input),
          triedSendSelectors: siteConfig.sendSelectors,
          clickablesNearComposer: describeSendCandidates(input),
        },
      );
      return;
    }
    console.log(`[GPTWall] Composer and send button hooked on ${siteConfig.name}.`, {
      composer: describeElement(input),
      send: describeElement(send),
    });
  }

  function describeElement(element) {
    if (!element) return 'none';
    const id = element.id ? `#${element.id}` : '';
    const classes = typeof element.className === 'string' && element.className
      ? `.${element.className.trim().split(/\s+/).slice(0, 3).join('.')}`
      : '';
    const attrs = ['aria-label', 'role', 'data-testid', 'type']
      .map(name => [name, element.getAttribute?.(name)])
      .filter(([, value]) => value)
      .map(([name, value]) => `[${name}="${value}"]`)
      .join('');
    return `${element.tagName.toLowerCase()}${id}${classes}${attrs}`;
  }

  function hookInput() {
    const nextInput = findElement(siteConfig.inputSelectors);
    if (!nextInput) {
      // Without a composer nothing is hooked at all, yet the toolbar still
      // renders — which reads as "the extension is on but ignores me". Say so.
      reportHookState({ input: null, send: null });
      return;
    }
    const nextSendButton = findSendButton(nextInput, siteConfig.sendSelectors);
    reportHookState({ input: nextInput, send: nextSendButton });
    const nextForm = nextInput.closest('form');
    if (nextInput === inputElement && nextSendButton === sendButton && nextForm === formElement) return;

    inputElement?.removeEventListener('input', handleInputChange, true);
    formElement?.removeEventListener('submit', handleSend, true);

    inputElement = nextInput;
    sendButton = nextSendButton;
    formElement = nextForm;

    // Enter and send clicks are both intercepted by document-level listeners
    // installed in setup(). sendButton is kept only as the preferred way to
    // deliver a protected message in releaseOriginalSend().

    // Show autocomplete when typing %commands
    inputElement.addEventListener('input', handleInputChange, true);

    // Also intercept form submissions
    if (formElement) {
      formElement.addEventListener('submit', handleSend, true);
    }
    scheduleLiveLint();
  }

  function needsProcessing() {
    lastSkipReason = processingSkipReason();
    return lastSkipReason === '';
  }

  /** Empty string means "intercept"; anything else is why the send passed through. */
  function processingSkipReason() {
    if (!enabled) return 'GPTWall is switched off';
    if (!inputElement) return 'no composer is hooked on this page';
    const text = siteConfig.getInputText(inputElement).trim();
    if (!text) return 'getInputText read the composer as empty';
    if (text === protectedSnapshot) return 'this exact text was already protected';
    // If text starts with %, it has a template that hasn't been expanded yet
    if (text.startsWith('%')) return '';
    if (!policies.some(policy => policy?.done === true)) return 'no policy is active';
    // Model backends may find semantic entities the lightweight live pass does
    // not. Built-in mode can trust a current live plan and avoid needless work.
    if (backend !== 'ner') return '';
    if (liveLintPlan.text !== text) return '';
    return liveLintPlan.matches.length > 0 ? '' : 'the live lint found nothing to protect in this text';
  }

  /**
   * Decide at click time whether a click is a send action.
   *
   * Pre-binding to a matched element required the send control to exist when
   * hookInput ran and to match a selector — neither holds on every site, and a
   * missed match meant clicking send was not intercepted at all. Here the real
   * target is in hand, so a control that only renders once the composer has
   * text is handled with no selector at all.
   */
  function isSendAction(target) {
    if (!inputElement || !(target instanceof Element)) return false;
    const control = target.closest(CLICKABLE_SELECTOR);
    // A control containing the composer is a layout wrapper; treating a click
    // on it as a send would block ordinary clicks inside the composer.
    if (!control || control.contains(inputElement)) return false;
    if (control === sendButton) return true;
    if (!composerScopes(inputElement).some(scope => scope.contains(control))) return false;
    if (control.getAttribute('type') === 'submit') return true;
    const hint = ['aria-label', 'data-testid', 'title', 'name']
      .map(attribute => control.getAttribute(attribute) || '')
      .join(' ');
    return /send/i.test(hint);
  }

  function handleDocumentClick(event) {
    if (!isSendAction(event.target)) return;
    handleSend(event);
  }

  /** The document-level listener must ignore keys outside the composer. */
  function composerContains(target) {
    if (!inputElement || !(target instanceof Node)) return false;
    return target === inputElement || inputElement.contains(target);
  }

  async function handleKeydown(e) {
    if (!composerContains(e.target)) {
      // The listener is on the document, so a key that never resolves to the
      // composer means the hooked element is not the one receiving input.
      if (e.key === 'Enter' && inputElement) {
        console.debug('[GPTWall] Enter ignored: it did not originate inside the hooked composer.', {
          hooked: describeElement(inputElement),
          received: describeElement(e.target instanceof Element ? e.target : null),
        });
      }
      return;
    }
    if (Date.now() < bypassUntil) return;

    // Template picking owns the arrow keys, Tab, Enter, and Escape while the
    // list is open, so a template can be chosen without reaching for the mouse.
    if (isAutocompleteOpen()) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        e.stopImmediatePropagation();
        const step = e.key === 'ArrowDown' ? 1 : -1;
        const count = autocompleteSuggestions.length;
        autocompleteIndex = (autocompleteIndex + step + count) % count;
        renderAutocompleteItems();
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
        hideAutocomplete();
        return;
      }
      if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey && !e.isComposing)) {
        e.preventDefault();
        e.stopImmediatePropagation();
        applySuggestion(autocompleteSuggestions[autocompleteIndex]);
        return;
      }
    }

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
        console.debug(`[GPTWall] Enter passed through — ${lastSkipReason}.`);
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
      console.debug(`[GPTWall] Send click passed through — ${lastSkipReason}.`);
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
      planModulePromise = import(chrome.runtime.getURL('lib/protection-plan.js'))
        .then(module => { policyMatching = module; return module; });
    }
    return planModulePromise;
  }

  /**
   * Built-in detection comes from the same module the dashboard uses. Keeping a
   * second copy here let the two drift, so a policy could preview as protective
   * in the studio and then match nothing at send time.
   */
  async function extractEntitiesShared(text) {
    if (!nerModulePromise) {
      nerModulePromise = import(chrome.runtime.getURL('lib/ner.js'));
    }
    const module = await nerModulePromise;
    return module.extractEntities(text);
  }

  async function extractGraphConfigured(text) {
    if (backend === 'ner') return extractEntitiesShared(text);
    try {
      if (!backendModulePromise) {
        backendModulePromise = import(chrome.runtime.getURL('lib/backend.js'));
      }
      const module = await backendModulePromise;
      return await module.extractGraph(text);
    } catch (error) {
      console.warn('[GPTWall] Configured backend failed; using built-in detection.', error);
      showNotification('On-device model unavailable; used built-in detection for this prompt.');
      return extractEntitiesShared(text);
    }
  }

  function releaseOriginalSend() {
    armCanonicalization();
    bypassUntil = Date.now() + 800;
    if (sendButton) {
      setTimeout(() => sendButton.click(), 0);
      return;
    }
    // No send control was located. Synthesize the Enter the user would have
    // pressed; bypassUntil stops our own listener from re-entering. Untrusted
    // events are best-effort, so the protected text stays in the composer and
    // the user can still send manually if the site ignores them.
    const composer = inputElement;
    if (!composer) return;
    setTimeout(() => {
      composer.focus();
      for (const type of ['keydown', 'keypress', 'keyup']) {
        composer.dispatchEvent(new KeyboardEvent(type, {
          key: 'Enter',
          code: 'Enter',
          keyCode: 13,
          which: 13,
          bubbles: true,
          cancelable: true,
          composed: true,
        }));
      }
    }, 0);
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

    const previous = autocompleteSuggestions[autocompleteIndex]?.name;
    autocompleteSuggestions = suggestions.slice(0, 8);
    // Keep the highlight on the same template while the list narrows as the
    // user keeps typing; fall back to the top entry once it drops out.
    const carried = autocompleteSuggestions.findIndex(item => item.name === previous);
    autocompleteIndex = carried === -1 ? 0 : carried;
    renderAutocompleteItems();

    // Position above input
    const rect = inputElement.getBoundingClientRect();
    autocompleteEl.style.display = 'block';
    autocompleteEl.style.left = rect.left + 'px';
    autocompleteEl.style.bottom = (window.innerHeight - rect.top + 4) + 'px';
  }

  function renderAutocompleteItems() {
    if (!autocompleteEl) return;
    const tpl = window.__gptwall_templates;
    autocompleteEl.innerHTML = autocompleteSuggestions.map((suggestion, index) => `
      <div class="gptwall-ac-item ${index === autocompleteIndex ? 'is-active' : ''}"
           data-index="${index}" role="option" aria-selected="${index === autocompleteIndex}">
        <span class="gptwall-ac-cmd">%${escapeHtml(suggestion.name)}</span>
        <span class="gptwall-ac-label">${escapeHtml(suggestion.label)}</span>
        <span class="gptwall-ac-hint">${escapeHtml(tpl.getUsageHint(suggestion))}</span>
      </div>
    `).join('') + '<div class="gptwall-ac-legend">↑↓ choose · Tab or Enter insert · Esc dismiss</div>';

    autocompleteEl.querySelectorAll('.gptwall-ac-item').forEach(item => {
      const index = Number(item.dataset.index);
      // Hover moves the same highlight the keyboard drives, so the two inputs
      // never disagree about which template Enter would insert.
      item.addEventListener('mouseenter', () => {
        if (autocompleteIndex === index) return;
        autocompleteIndex = index;
        renderAutocompleteItems();
      });
      item.addEventListener('click', () => applySuggestion(autocompleteSuggestions[index]));
    });
  }

  function isAutocompleteOpen() {
    return Boolean(autocompleteEl) && autocompleteEl.style.display === 'block' && autocompleteSuggestions.length > 0;
  }

  function applySuggestion(template) {
    if (template) {
      const cmd = template.name;
      const hint = template.fallbackField || (template.fields.length === 1 && template.fields[0] === 'input')
        ? `%${cmd} `
        : `%${cmd} ${template.fields.map(field => `[${field}] `).join('')}`;
      siteConfig.setInputText(inputElement, hint);
      inputElement.focus();
      placeCaretAtEnd(inputElement);
    }
    hideAutocomplete();
  }

  /** Without this the caret lands at offset 0 and the next keystroke prefixes. */
  function placeCaretAtEnd(element) {
    if (element.tagName === 'TEXTAREA' || element.tagName === 'INPUT') {
      const end = element.value.length;
      element.setSelectionRange(end, end);
      return;
    }
    const range = document.createRange();
    range.selectNodeContents(element);
    range.collapse(false);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  }

  function hideAutocomplete() {
    if (autocompleteEl) autocompleteEl.style.display = 'none';
    autocompleteSuggestions = [];
    autocompleteIndex = 0;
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
      const [planner, graph] = await Promise.all([getPlanModule(), extractEntitiesShared(text)]);
      const plan = planner.buildProtectionPlan({
        text,
        graph,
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

    if (!policyMatching) return;
    const ranges = [];
    const tokens = [...new Set(matches.filter(match => !match.allowedOnce).map(match => match.original).filter(Boolean))];
    const walker = document.createTreeWalker(inputElement, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      const source = node.textContent || '';
      for (const token of tokens) {
        for (const span of policyMatching.findOccurrences(source, token)) {
          const range = new Range();
          range.setStart(node, span.start);
          range.setEnd(node, span.end);
          ranges.push(range);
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
      // Applied after reuse so every occurrence agrees with its own casing
      // while still resolving to one planned substitute.
      const emitted = policyMatching.adaptReplacementCase(replacement, match.original, match);
      reserved.set(replacement, match.original);
      reserved.set(emitted, match.original);
      match.replacement = emitted;
      match.suggestedReplacement = emitted;
      match.edited = false;
      match.allowedOnce = sourceMatch.allowedOnce || allowOnceMatchIds.has(match.id);
      return match;
    });
    return {
      ...base,
      plan: { ...base.plan, matches },
      counterState: counters,
      // null means "derive from the matches"; a string is the user's own text.
      previewOverride: null,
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
        return String(match.param || '').trim() || `[Synthetic ${humanizeType(type)}]`;
      case 'noisify':
        return suggestNoisifiedValue(entity, Number(match.param) || 10, type);
      case 'fuzzify':
      case 'fuzzy':
        return policyMatching.generalizeLabel(type);
      case 'anonymize':
      default:
        return nextAnonLabel(type, counters);
    }
  }

  function suggestNoisifiedValue(entity, percent, type) {
    const match = String(entity).match(/[-+]?\d[\d,]*(?:\.\d+)?/);
    if (!match) return `[Similar ${humanizeType(type)}]`;
    const raw = match[0];
    const value = Number(raw.replace(/,/g, ''));
    if (!Number.isFinite(value)) return `[Approximate ${humanizeType(type)}]`;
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
    const key = policyMatching.normalizeType(type) || 'sensitive data';
    counters[key] = (counters[key] || 0) + 1;
    return `[${humanizeType(type).replace(/\b\w/g, letter => letter.toUpperCase())}_${counters[key]}]`;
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
    const previewText = resolvePreviewText(reviewState);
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
          <span id="gptwall-preview-label">Message that will be sent — edit it here before sending</span>
          <textarea class="gptwall-preview-text" data-action="preview-text" rows="4" spellcheck="false"
                    aria-labelledby="gptwall-preview-label">${escapeHtml(previewText)}</textarea>
          <button class="gptwall-preview-reset" data-action="reset-preview" ${reviewState.previewOverride === null ? 'hidden' : ''}>Revert to the generated text</button>
        </div>
        <footer class="gptwall-review-footer">
          <button class="gptwall-review-button is-quiet" data-action="edit-draft">Edit in composer</button>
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
          <div><mark>${escapeHtml(match.original)}</mark><small>${escapeHtml(humanizeType(match.type))} · ${confidence}% confidence</small></div>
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
    reviewEl.querySelector('[data-action="preview-text"]')?.addEventListener('input', event => {
      reviewState.previewOverride = event.target.value;
      const reset = reviewEl.querySelector('[data-action="reset-preview"]');
      if (reset) reset.hidden = false;
    });
    reviewEl.querySelector('[data-action="reset-preview"]')?.addEventListener('click', () => {
      reviewState.previewOverride = null;
      renderReview();
    });
    reviewEl.querySelectorAll('[data-replacement-index]').forEach(input => {
      input.addEventListener('input', event => {
        const match = reviewState.plan.matches[Number(event.target.dataset.replacementIndex)];
        if (!match) return;
        match.replacement = event.target.value;
        match.edited = match.replacement !== match.suggestedReplacement;
        // A per-match edit is the more specific instruction, so it regenerates
        // the message and discards a hand-written one rather than silently
        // having no effect on what gets sent.
        reviewState.previewOverride = null;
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
        // Changing which matches apply changes the message, so a hand-written
        // one is stale — keeping it would make this toggle a no-op on send.
        reviewState.previewOverride = null;
        renderReview();
        updateToolbar();
      });
    });
    reviewEl.querySelectorAll('[data-action="always-allow"]').forEach(button => {
      button.addEventListener('click', () => alwaysAllowMatch(Number(button.dataset.matchIndex)));
    });
  }

  /** The hand-edited message wins over the generated one when present. */
  function resolvePreviewText(state) {
    return typeof state?.previewOverride === 'string'
      ? state.previewOverride
      : applyMatchesToText(state.text, state.plan.matches);
  }

  function updateReviewPreview() {
    const preview = reviewEl?.querySelector('[data-action="preview-text"]');
    if (preview && reviewState) {
      preview.value = resolvePreviewText(reviewState);
      const reset = reviewEl.querySelector('[data-action="reset-preview"]');
      if (reset) reset.hidden = reviewState.previewOverride === null;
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
    reviewState.previewOverride = null;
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

    const transformed = resolvePreviewText(state);
    // A hand-edited message bypasses the plan, so re-check it: the user may
    // have typed a protected value back in. Their edit stands — this only
    // makes sure the choice is not silently invisible.
    if (typeof state.previewOverride === 'string' && policyMatching) {
      const reintroduced = activeMatches
        .map(match => match.original)
        .filter(original => policyMatching.findOccurrences(transformed, original).length > 0);
      if (reintroduced.length) {
        showNotification(`Sending “${reintroduced[0]}” unprotected — your edit restored it.`);
      }
    }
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
      .gptwall-preview-text { display: block; width: 100%; box-sizing: border-box; max-height: 140px; margin: 6px 0 0; padding: 8px 10px; border: 1px solid #bfdbfe; border-radius: 8px; background: #fff; color: #1e3a8a; font: inherit; line-height: 1.45; resize: vertical; overflow-wrap: anywhere; }
      .gptwall-preview-text:focus { outline: 2px solid #2563eb; outline-offset: -1px; border-color: #2563eb; }
      .gptwall-preview-reset { margin: 6px 0 0; padding: 0; border: 0; background: none; color: #2563eb; font: inherit; font-size: 11px; text-decoration: underline; cursor: pointer; }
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
      .gptwall-ac-item.is-active { background: rgba(96,165,250,.18); box-shadow: inset 2px 0 0 #60a5fa; }
      .gptwall-ac-legend {
        padding: 6px 16px 2px;
        margin-top: 4px;
        border-top: 1px solid rgba(255,255,255,.07);
        color: #475569;
        font-size: 10px;
      }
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

  // Appended to every site's own selectors. Matching an exact aria-label string
  // breaks the moment a site adjusts its copy — which is how Claude's send
  // button went unhooked — so these match on substance instead, and are tried
  // only after the site-specific list.
  // Deliberately not restricted to <button>: a send control is often a div or
  // span carrying role="button". Anything matched here still has to survive the
  // clickable/ancestor checks in findSendButton.
  const SEND_FALLBACK_SELECTORS = [
    '[data-testid*="send" i]',
    '[aria-label*="send" i]',
    'form [type="submit"]',
    'fieldset [type="submit"]',
    '[type="submit"]',
  ];

  /** Elements a click interceptor can reasonably be bound to. */
  const CLICKABLE_SELECTOR = 'button, [role="button"], [type="submit"], a[href]';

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
        'button[aria-label="Send"]',
        'fieldset button[type="submit"]',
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

  for (const config of Object.values(SITE_CONFIGS)) {
    if (!config) continue;
    config.sendSelectors = [
      ...config.sendSelectors,
      ...SEND_FALLBACK_SELECTORS.filter(selector => !config.sendSelectors.includes(selector)),
    ];
  }

  SITE_CONFIGS['chat.openai.com'] = SITE_CONFIGS['chatgpt.com'];

  function detectSite() {
    const hostname = window.location.hostname.replace(/^www\./, '');
    return SITE_CONFIGS[hostname] || null;
  }

  /**
   * Locate the send control.
   *
   * The site's own selectors are specific enough to search the whole document.
   * The generic fallbacks are not — `button[type="submit"]` would happily match
   * an unrelated form, and hooking that would preventDefault a button we have
   * no business touching — so they are only honoured near the composer.
   */
  function findSendButton(composer, selectors) {
    const specific = selectors.filter(selector => !SEND_FALLBACK_SELECTORS.includes(selector));
    const direct = findElement(specific);
    if (direct) return direct;
    for (const scope of composerScopes(composer)) {
      const scoped = findElement(SEND_FALLBACK_SELECTORS, scope, candidate =>
        // A wrapper that contains the composer is a layout container, not the
        // send control. Binding to it would preventDefault every click in the
        // composer and break typing entirely.
        candidate.matches(CLICKABLE_SELECTOR) && !candidate.contains(composer));
      if (scoped) return scoped;
    }
    return null;
  }

  /**
   * Every clickable near the composer, for when no selector matched.
   *
   * Guessing at a send control one selector at a time needs a round trip per
   * guess. This reports what is actually there instead.
   */
  function describeSendCandidates(composer) {
    const scopes = composerScopes(composer);
    const scope = scopes[scopes.length - 1] || document;
    return [...scope.querySelectorAll(CLICKABLE_SELECTOR)]
      .filter(candidate => !candidate.contains(composer))
      .slice(0, 15)
      .map(describeElement);
  }

  /** The composer's form, then a few ancestors, nearest first. */
  function composerScopes(composer) {
    const scopes = [];
    const form = composer?.closest('form');
    if (form) scopes.push(form);
    let node = composer?.parentElement;
    for (let depth = 0; node && depth < 5; depth += 1) {
      if (!scopes.includes(node)) scopes.push(node);
      node = node.parentElement;
    }
    return scopes;
  }

  function findElement(selectors, root = document, accept = null) {
    for (const sel of selectors) {
      const candidates = root.querySelectorAll(sel);
      for (const element of candidates) {
        if (accept && !accept(element)) continue;
        const rect = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        if (rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none') {
          return element;
        }
      }
    }
    return null;
  }

  // ─── Shared type vocabulary ──────────────────────────────────────────────────

  /**
   * Presentation-only label cleanup. Every semantic decision (normalizeType,
   * generalizeLabel, findOccurrences) goes through `policyMatching` so the
   * composer and the dashboard cannot disagree about what a policy targets.
   */
  function humanizeType(type) {
    return String(type || 'sensitive data').replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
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
