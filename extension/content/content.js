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
  let enabled = true;
  let inputElement = null;
  let responseObserver = null;
  let toolbarEl = null;
  let autocompleteEl = null;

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
    chrome.storage.local.get(['records', 'gptwall_enabled', 'customTemplates'], (result) => {
      policies = result.records || [];
      customTemplates = result.customTemplates || [];
      enabled = result.gptwall_enabled !== false;
      setup();
    });

    // Listen for updates
    chrome.storage.onChanged.addListener((changes) => {
      if (changes.records) policies = changes.records.newValue || [];
      if (changes.customTemplates) customTemplates = changes.customTemplates.newValue || [];
      if (changes.gptwall_enabled) {
        enabled = changes.gptwall_enabled.newValue !== false;
        updateToolbar();
      }
    });
  }

  function setup() {
    createToolbar();
    hookInput();
    watchResponses();

    // Re-hook periodically since SPAs rebuild the DOM
    setInterval(() => {
      if (!document.contains(inputElement)) hookInput();
      if (!document.contains(toolbarEl)) createToolbar();
    }, 2000);
  }

  // ─── Input Interception ──────────────────────────────────────────────────────

  function hookInput() {
    inputElement = findElement(siteConfig.inputSelectors);
    if (!inputElement) return;

    // Intercept keyboard Enter (send shortcut)
    inputElement.addEventListener('keydown', handleKeydown, true);

    // Show autocomplete when typing %commands
    inputElement.addEventListener('input', handleInputChange, true);

    // Find and intercept send button clicks
    const sendBtn = findElement(siteConfig.sendSelectors);
    if (sendBtn) {
      sendBtn.addEventListener('click', handleSend, true);
    }

    // Also intercept form submissions
    const form = inputElement.closest('form');
    if (form) {
      form.addEventListener('submit', handleSend, true);
    }
  }

  function needsProcessing() {
    if (!enabled || !inputElement) return false;
    const text = siteConfig.getInputText(inputElement).trim();
    if (!text) return false;
    // If text starts with %, it has a template that hasn't been expanded yet
    if (text.startsWith('%')) return true;
    // If there are active policies, check if any entities are still unprotected
    if (policies.length > 0) {
      const graph = extractEntitiesLocal(text);
      for (const policy of policies) {
        if (!policy.done) continue;
        const targets = getTargetsFromGraph(graph, policy);
        for (const target of targets) {
          if (text.includes(target) && !forwardMap.has(target)) return true;
        }
      }
    }
    return false;
  }

  function handleKeydown(e) {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      if (!needsProcessing()) return; // already clean — let send through
      if (interceptAndReplace()) {
        e.preventDefault();
        e.stopImmediatePropagation();
      }
    }
  }

  function handleSend(e) {
    if (!needsProcessing()) return; // already clean — let send through
    if (interceptAndReplace()) {
      e.preventDefault();
      e.stopImmediatePropagation();
    }
  }

  /**
   * Core interception: expand templates, apply privacy policies, replace text.
   * Replaces text in the input box for user review. Does NOT send.
   * @returns {boolean} true if any modifications were made
   */
  function interceptAndReplace() {
    if (!enabled || !inputElement) return false;

    let text = siteConfig.getInputText(inputElement);
    if (!text.trim()) return false;

    let modified = false;

    // Step 1: Expand %command templates
    const tpl = window.__gptwall_templates;
    if (tpl && text.trim().startsWith('%')) {
      const result = tpl.expandTemplate(text, customTemplates);
      if (result.matched) {
        text = result.expanded;
        modified = true;
      }
    }

    // Step 2: Apply privacy policies (if any)
    if (policies.length > 0) {
      const graph = extractEntitiesLocal(text);

      if (graph.nodes.length > 0) {
        for (const policy of policies) {
          if (!policy.done) continue;

          const targets = getTargetsFromGraph(graph, policy);

          for (const target of targets) {
            if (!text.includes(target)) continue;

            if (!forwardMap.has(target)) {
              const replacement = generateReplacement(target, policy, graph);
              forwardMap.set(target, replacement);
              reverseMap.set(replacement, target);
            }

            const replacement = forwardMap.get(target);
            const regex = new RegExp(escapeRegex(target), 'g');
            text = text.replace(regex, replacement);
            modified = true;
          }
        }
      }
    }

    if (modified) {
      siteConfig.setInputText(inputElement, text);
      updateToolbar();
      const entityCount = forwardMap.size;
      const msg = entityCount > 0
        ? `${entityCount} entities protected — review and send again`
        : 'Template expanded — review and send again';
      showNotification(msg);
    }

    return modified;
  }

  // ─── Template Autocomplete ────────────────────────────────────────────────────

  function handleInputChange() {
    const tpl = window.__gptwall_templates;
    if (!tpl || !inputElement) { hideAutocomplete(); return; }

    const text = siteConfig.getInputText(inputElement).trim();

    // Only show autocomplete for slash commands on the first line
    const firstLine = text.split('\n')[0];
    if (!firstLine.startsWith('%') || firstLine.includes(' ')) {
      hideAutocomplete();
      return;
    }

    const suggestions = tpl.getCommandSuggestions(firstLine, customTemplates);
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
    autocompleteEl.innerHTML = suggestions.slice(0, 8).map(s => `
      <div class="gptwall-ac-item" data-cmd="${s.name}">
        <span class="gptwall-ac-cmd">%${s.name}</span>
        <span class="gptwall-ac-label">${escapeHtml(s.label)}</span>
        <span class="gptwall-ac-hint">${escapeHtml(tpl.getUsageHint(s))}</span>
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
        const cmd = item.dataset.cmd;
        const tplObj = [...(tpl.BUILTIN_TEMPLATES), ...customTemplates].find(t => t.name === cmd);
        if (tplObj) {
          const hint = tplObj.fields.length === 1 && tplObj.fields[0] === 'input'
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
        <button id="gptwall-toggle" title="Toggle protection"></button>
        <button id="gptwall-view" title="View replacements">&#128270;</button>
        <button id="gptwall-clear" title="Clear mappings for new conversation">&#8635;</button>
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

    // Bind events
    toolbarEl.querySelector('#gptwall-toggle').addEventListener('click', () => {
      enabled = !enabled;
      chrome.storage.local.set({ gptwall_enabled: enabled });
      updateToolbar();
    });

    toolbarEl.querySelector('#gptwall-view').addEventListener('click', () => {
      const panel = toolbarEl.querySelector('#gptwall-panel');
      panel.style.display = panel.style.display === 'none' ? 'block' : 'none';
      renderPanel();
    });

    toolbarEl.querySelector('#gptwall-clear').addEventListener('click', () => {
      forwardMap.clear();
      reverseMap.clear();
      anonCounters = {};
      updateToolbar();
      showNotification('Mappings cleared');
    });

    toolbarEl.querySelector('#gptwall-panel-close').addEventListener('click', () => {
      toolbarEl.querySelector('#gptwall-panel').style.display = 'none';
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
      toolbarEl.style.left = (dragState.origLeft + dx) + 'px';
      toolbarEl.style.top = (dragState.origTop + dy) + 'px';
    });

    document.addEventListener('mouseup', () => {
      if (!dragState) return;
      toolbarEl.classList.remove('dragging');
      dragState = null;
    });

    updateToolbar();
  }

  function updateToolbar() {
    if (!toolbarEl) return;

    const statusEl = toolbarEl.querySelector('#gptwall-status');
    const toggleEl = toolbarEl.querySelector('#gptwall-toggle');
    const count = forwardMap.size;

    if (!enabled) {
      statusEl.textContent = 'OFF';
      statusEl.style.color = '#e53935';
      toggleEl.textContent = '▶';
      toggleEl.title = 'Enable protection';
    } else {
      statusEl.textContent = count > 0 ? `${count} protected` : 'ON';
      statusEl.style.color = count > 0 ? '#F9A825' : '#43a047';
      toggleEl.textContent = '⏸';
      toggleEl.title = 'Disable protection';
    }
  }

  function renderPanel() {
    const body = toolbarEl.querySelector('#gptwall-panel-body');
    if (forwardMap.size === 0) {
      body.innerHTML = '<div class="gptwall-empty">No replacements yet. Type in the chat to see entities being protected.</div>';
      return;
    }

    let html = '<table class="gptwall-map-table"><thead><tr><th>Original</th><th>Sent As</th></tr></thead><tbody>';
    for (const [original, replacement] of forwardMap) {
      html += `<tr><td>${escapeHtml(original)}</td><td>${escapeHtml(replacement)}</td></tr>`;
    }
    html += '</tbody></table>';
    body.innerHTML = html;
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
    const style = document.createElement('style');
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
      }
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
      const el = document.querySelector(sel);
      if (el) return el;
    }
    return null;
  }

  // ─── Policy Engine (self-contained for content script) ───────────────────────

  function getTargetsFromGraph(graph, policy) {
    if (!policy || !graph?.nodes) return [];
    const targets = [];

    for (const node of graph.nodes) {
      const denyField = policy.fields.find(f => f.type === 'label_pos');
      if (denyField?.data.some(e => e.val === node.id)) { targets.push(node.id); continue; }

      const allowField = policy.fields.find(f => f.type === 'label_neg');
      if (allowField?.data.some(e => e.val === node.id)) continue;

      for (const field of policy.fields) {
        if (field.type === 'type' && field.data.some(e => e.val === node.type && e.label === 'pos')) {
          targets.push(node.id);
          break;
        }
      }
    }
    return targets;
  }

  function generateReplacement(entity, policy, graph) {
    if (forwardMap.has(entity)) return forwardMap.get(entity);

    const type = getEntityType(entity, graph);
    const method = policy.method || 'anonymize';

    switch (method) {
      case 'mask':
        const ch = policy.param || '*';
        return ch.repeat(Math.ceil(entity.length / ch.length)).slice(0, entity.length);
      case 'replace':
        return policy.param || `[${type.toUpperCase()}]`;
      case 'noisify': {
        const num = entity.match(/^[\d,.]+$/);
        if (num) {
          const val = parseFloat(entity.replace(/,/g, ''));
          const range = parseFloat(policy.param) || 0.5;
          const noise = (Math.random() - 0.5) * 2 * range * val;
          return entity.includes('.') ? (val + noise).toFixed(2) : Math.round(val + noise).toString();
        }
        return genAnonLabel(type);
      }
      case 'anonymize':
      case 'fuzzy':
      default:
        return genAnonLabel(type);
    }
  }

  function genAnonLabel(type) {
    if (!anonCounters[type]) anonCounters[type] = 0;
    anonCounters[type]++;
    return `[${type.charAt(0).toUpperCase() + type.slice(1)}_${anonCounters[type]}]`;
  }

  function getEntityType(entity, graph) {
    return graph?.nodes?.find(n => n.id === entity)?.type || 'entity';
  }

  // ─── NER (self-contained for content script) ─────────────────────────────────

  const NER_PATTERNS = [
    { type: 'email', regex: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Z|a-z]{2,}\b/g },
    { type: 'phone', regex: /\b(?:\+?1[-.\s]?)?(?:\(?\d{3}\)?[-.\s]?)?\d{3}[-.\s]?\d{4}\b/g },
    { type: 'ssn', regex: /\b\d{3}-\d{2}-\d{4}\b/g },
    { type: 'money', regex: /\$[\d,]+(?:\.\d{2})?/g },
    { type: 'date', regex: /\b(?:January|February|March|April|May|June|July|August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\.?\s+\d{1,2}(?:,?\s+\d{4})?\b/gi },
    { type: 'ip_address', regex: /\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/g },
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

    return { nodes: [...entities.entries()].map(([id, type]) => ({ id, type })), edges: [] };
  }

  // ─── Helpers ─────────────────────────────────────────────────────────────────

  function escapeRegex(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

  function escapeHtml(s) {
    const d = document.createElement('div');
    d.textContent = s;
    return d.innerHTML;
  }

  // ─── Boot ────────────────────────────────────────────────────────────────────

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

})();
