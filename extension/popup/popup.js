import * as WebLLM from '../lib/webllm.js';

document.addEventListener('DOMContentLoaded', () => {
  const elements = {
    radios: [...document.querySelectorAll('input[name="backend"]')],
    llmSettings: document.getElementById('llm-settings'),
    webllmSettings: document.getElementById('webllm-settings'),
    serverUrl: document.getElementById('server-url'),
    modelName: document.getElementById('model-name'),
    apiKey: document.getElementById('api-key'),
    webllmModel: document.getElementById('webllm-model'),
    btnSave: document.getElementById('btn-save'),
    saveStatus: document.getElementById('save-status'),
    btnTest: document.getElementById('btn-test'),
    testStatus: document.getElementById('test-status'),
    btnOpen: document.getElementById('btn-open-app'),
    indicator: document.getElementById('status-indicator'),
    statusText: document.getElementById('webllm-status-text'),
    progress: document.getElementById('webllm-progress'),
    progressFill: document.getElementById('webllm-progress-fill'),
    progressText: document.getElementById('webllm-progress-text'),
    btnLoad: document.getElementById('btn-webllm-load'),
    btnUnload: document.getElementById('btn-webllm-unload'),
    autoprotect: document.getElementById('chk-autoprotect'),
    templateList: document.getElementById('template-list'),
  };
  let customTemplates = [];
  const builtinCommands = new Set([
    'polish', 'rewrite', 'reply', 'reply2', 'tldr', 'fix', 'explain',
    'translate', 'compare', 'formal', 'casual', 'draft',
  ]);

  chrome.storage.local.get([
    'backend', 'serverUrl', 'model', 'apiKey', 'gptwall_enabled',
    'webllmModel', 'webllmConsent', 'webllmPreparedAt', 'customTemplates',
  ], result => {
    const backend = result.backend || 'ner';
    elements.radios.forEach(radio => { radio.checked = radio.value === backend; });
    elements.serverUrl.value = result.serverUrl || '';
    elements.modelName.value = backend === 'llm' ? result.model || '' : '';
    elements.apiKey.value = result.apiKey || '';
    chrome.runtime.sendMessage({ type: 'gptwall:get-api-key' }, response => {
      if (!chrome.runtime.lastError && response?.apiKey) elements.apiKey.value = response.apiKey;
    });
    elements.webllmModel.value = result.webllmModel || WebLLM.DEFAULT_WEBLLM_MODEL;
    elements.autoprotect.checked = result.gptwall_enabled !== false;
    customTemplates = Array.isArray(result.customTemplates) ? result.customTemplates : [];
    toggleSettings(backend);
    updateIndicator(backend, result);
    renderTemplates();
    renderWebLLMStatus(result.webllmConsent, result.webllmPreparedAt);
  });

  elements.radios.forEach(radio => radio.addEventListener('change', () => {
    if (radio.checked) toggleSettings(radio.value);
  }));
  document.querySelectorAll('.btn-preset').forEach(button => button.addEventListener('click', () => {
    elements.serverUrl.value = button.dataset.url;
  }));

  elements.btnLoad.addEventListener('click', prepareWebLLM);
  elements.btnUnload.addEventListener('click', unloadWebLLM);
  elements.btnTest.addEventListener('click', testServer);
  elements.btnSave.addEventListener('click', saveSettings);
  elements.btnOpen.addEventListener('click', () => {
    chrome.tabs.create({ url: chrome.runtime.getURL('app/app.html') });
  });

  async function prepareWebLLM() {
    const model = elements.webllmModel.value;
    const modelInfo = WebLLM.WEBLLM_MODELS.find(item => item.id === model);
    if (!WebLLM.isWebGPUSupported()) {
      setStatus(elements.statusText, 'WebGPU is unavailable in this browser.', 'error');
      return;
    }
    if (!confirm(`Prepare ${modelInfo?.label || model}?\n\nModel files are downloaded from MLC/Hugging Face and cached locally. Prompt inference stays on this device.`)) return;

    elements.btnLoad.disabled = true;
    elements.btnLoad.textContent = 'Preparing model…';
    elements.progress.style.display = 'block';
    const success = await WebLLM.loadModel(report => {
      const percent = Math.max(0, Math.min(100, Math.round(report.progress * 100)));
      elements.progressFill.style.width = `${percent}%`;
      elements.progressText.textContent = `${percent}% · ${report.text}`;
      elements.statusText.textContent = report.text;
    }, model);

    elements.progress.style.display = 'none';
    elements.btnLoad.disabled = false;
    elements.btnLoad.textContent = 'Download & Load Model';
    if (success) {
      setStatus(elements.statusText, `${modelInfo?.label || 'Model'} is ready on device.`, 'success');
      elements.btnLoad.style.display = 'none';
      elements.btnUnload.style.display = 'inline-flex';
      await chrome.storage.local.set({ backend: 'webllm', model, webllmModel: model, webllmConsent: true });
    } else {
      setStatus(elements.statusText, `Could not prepare model: ${WebLLM.getError() || 'Unknown error'}`, 'error');
    }
  }

  async function unloadWebLLM() {
    await WebLLM.unloadModel();
    await chrome.storage.local.set({ webllmConsent: false, webllmPreparedAt: null });
    setStatus(elements.statusText, 'Model released. Cached files remain for a faster reload.', '');
    elements.btnUnload.style.display = 'none';
    elements.btnLoad.style.display = 'inline-flex';
  }

  async function testServer() {
    const url = elements.serverUrl.value.trim();
    if (!url) return setStatus(elements.testStatus, 'Enter a server URL first.', 'error');
    setStatus(elements.testStatus, 'Requesting access and testing…', '');
    try {
      if (!(await requestHostPermission(url))) {
        return setStatus(elements.testStatus, 'Host access was not granted.', 'error');
      }
      const headers = { 'Content-Type': 'application/json' };
      if (elements.apiKey.value.trim()) headers.Authorization = `Bearer ${elements.apiKey.value.trim()}`;
      const response = await fetch(`${normalizeUrl(url)}/models`, {
        headers,
        signal: AbortSignal.timeout(7000),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data = await response.json();
      const models = Array.isArray(data.data) ? data.data.map(item => item.id).filter(Boolean) : [];
      if (!elements.modelName.value && models[0]) elements.modelName.value = models[0];
      setStatus(elements.testStatus, models.length
        ? `Connected · ${models.slice(0, 3).join(', ')}${models.length > 3 ? '…' : ''}`
        : 'Connected, but the server returned no models.', models.length ? 'success' : 'error');
    } catch (error) {
      setStatus(elements.testStatus, `Connection failed: ${error.message}`, 'error');
    }
  }

  async function saveSettings() {
    const backend = elements.radios.find(radio => radio.checked)?.value || 'ner';
    const serverUrl = elements.serverUrl.value.trim();
    if (backend === 'llm' && serverUrl && !(await requestHostPermission(serverUrl))) {
      return setStatus(elements.saveStatus, 'Host access is required for this server.', 'error');
    }
    const model = backend === 'webllm' ? elements.webllmModel.value : elements.modelName.value.trim();
    const apiKey = elements.apiKey.value.trim();
    await chrome.runtime.sendMessage({ type: 'gptwall:set-api-key', apiKey });
    await chrome.storage.local.set({
      backend,
      serverUrl,
      model,
      webllmModel: elements.webllmModel.value,
      apiKeyRevision: Date.now(),
      gptwall_enabled: elements.autoprotect.checked,
    });
    await chrome.storage.local.remove('apiKey');
    setStatus(elements.saveStatus, 'Saved', 'success');
    updateIndicator(backend, { serverUrl, model });
    setTimeout(() => { elements.saveStatus.textContent = ''; }, 1800);
  }

  function toggleSettings(backend) {
    elements.llmSettings.style.display = backend === 'llm' ? 'block' : 'none';
    elements.webllmSettings.style.display = backend === 'webllm' ? 'block' : 'none';
  }

  function renderWebLLMStatus(consent, preparedAt) {
    if (!WebLLM.isWebGPUSupported()) {
      setStatus(elements.statusText, 'WebGPU unavailable. Use built-in detection or a local server.', 'error');
      elements.btnLoad.disabled = true;
      return;
    }
    if (consent) {
      const when = preparedAt ? ` · prepared ${new Date(preparedAt).toLocaleDateString()}` : '';
      setStatus(elements.statusText, `On-device model configured${when}. It reconnects on demand.`, 'success');
      elements.btnUnload.style.display = 'inline-flex';
      elements.btnLoad.style.display = 'none';
    }
  }

  function updateIndicator(backend, settings) {
    if (backend === 'webllm') {
      elements.indicator.textContent = 'Backend: on-device WebLLM';
      elements.indicator.style.color = '#2563eb';
    } else if (backend === 'llm' && settings.serverUrl) {
      elements.indicator.textContent = `Backend: ${settings.model || settings.serverUrl}`;
      elements.indicator.style.color = '#2563eb';
    } else {
      elements.indicator.textContent = 'Backend: built-in detection · local';
      elements.indicator.style.color = '#15803d';
    }
  }

  function renderTemplates() {
    if (customTemplates.length === 0) {
      elements.templateList.innerHTML = '<div class="template-empty">Built-ins include <b>%rewrite &lt;text&gt;</b> or <b>%rewrite [Requirement] … [Text] …</b>, plus %reply2, %translate, and more.</div>';
      return;
    }
    elements.templateList.innerHTML = customTemplates.map((template, index) => `
      <div class="template-item">
        <span class="template-cmd">%${esc(template.name)}</span>
        <span class="template-label">${esc(template.label)}</span>
        <button class="template-del" data-index="${index}" aria-label="Delete ${escapeAttr(template.name)}">&times;</button>
      </div>
    `).join('');
    elements.templateList.querySelectorAll('.template-del').forEach(button => {
      button.addEventListener('click', async () => {
        customTemplates.splice(Number(button.dataset.index), 1);
        await chrome.storage.local.set({ customTemplates });
        renderTemplates();
      });
    });
  }

  document.getElementById('btn-add-template').addEventListener('click', async () => {
    const nameInput = document.getElementById('tpl-name');
    const labelInput = document.getElementById('tpl-label');
    const fieldsInput = document.getElementById('tpl-fields');
    const templateInput = document.getElementById('tpl-template');
    const name = nameInput.value.trim().toLowerCase().replace(/\s+/g, '-');
    const label = labelInput.value.trim() || name;
    const fields = (fieldsInput.value.trim() || 'input').split(',').map(field => field.trim()).filter(Boolean);
    const template = templateInput.value.trim();

    if (!/^[a-z][a-z0-9-]*$/.test(name)) return setStatus(elements.saveStatus, 'Template command must start with a letter.', 'error');
    if (!template || new Set(fields.map(field => field.toLowerCase())).size !== fields.length) return setStatus(elements.saveStatus, 'Add a template and unique field names.', 'error');
    const missingPlaceholder = fields.find(field => !template.includes(`{${field}}`));
    if (missingPlaceholder) return setStatus(elements.saveStatus, `Template is missing {${missingPlaceholder}}.`, 'error');
    if (builtinCommands.has(name) || customTemplates.some(item => item.name === name)) {
      return setStatus(elements.saveStatus, `%${name} already exists.`, 'error');
    }

    customTemplates.push({ name, label, fields, template });
    await chrome.storage.local.set({ customTemplates });
    renderTemplates();
    nameInput.value = labelInput.value = fieldsInput.value = templateInput.value = '';
    setStatus(elements.saveStatus, `Added %${name}`, 'success');
  });

  async function requestHostPermission(url) {
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error('Only HTTP(S) model servers are supported.');
    const origin = `${parsed.protocol}//${parsed.hostname}/*`;
    return chrome.permissions.request({ origins: [origin] });
  }

  function normalizeUrl(url) {
    const clean = url.replace(/\/+$/, '');
    return clean.endsWith('/v1') ? clean : `${clean}/v1`;
  }

  function setStatus(element, message, kind) {
    element.textContent = message;
    element.className = `status-msg${kind ? ` ${kind}` : ''}`;
  }

  function esc(value) {
    const div = document.createElement('div');
    div.textContent = String(value || '');
    return div.innerHTML;
  }
  function escapeAttr(value) { return esc(value).replace(/"/g, '&quot;'); }
});
