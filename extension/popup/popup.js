import * as WebLLM from '../lib/webllm.js';
import { testConnection as testLLMConnection } from '../lib/llm-client.js';
import {
  getPolicyStats,
  renderPolicyCatalog,
  updatePolicyActivation,
  updatePolicyDefinition,
} from './policy-view.js';
import {
  countTemplateEntries,
  hideBuiltinTemplate,
  renderTemplateCatalog,
  resetBuiltinTemplateOverride,
  updateBuiltinTemplateOverride,
  updateCustomTemplate,
  validateCustomTemplate,
} from './template-view.js';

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
    templateCount: document.getElementById('template-count'),
    templateStatus: document.getElementById('template-status'),
    policyList: document.getElementById('policy-list'),
    policyStatus: document.getElementById('policy-status'),
    activePolicyCount: document.getElementById('active-policy-count'),
    totalPolicyCount: document.getElementById('total-policy-count'),
    policyTabCount: document.getElementById('policy-tab-count'),
  };
  let customTemplates = [];
  let templateOverrides = {};
  let records = [];
  let policyFilter = 'all';
  let editingTemplateKey = null;
  let editingPolicyIndex = null;
  const builtinTemplates = Array.isArray(window.__gptwall_templates?.BUILTIN_TEMPLATES)
    ? window.__gptwall_templates.BUILTIN_TEMPLATES
    : [];

  chrome.storage.local.get([
    'backend', 'serverUrl', 'model', 'apiKey', 'gptwall_enabled',
    'webllmModel', 'webllmConsent', 'webllmPreparedAt', 'customTemplates', 'templateOverrides', 'records',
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
    templateOverrides = result.templateOverrides && typeof result.templateOverrides === 'object'
      ? result.templateOverrides
      : {};
    records = Array.isArray(result.records) ? result.records : [];
    toggleSettings(backend);
    updateIndicator(backend, result);
    renderTemplates();
    renderPolicies();
    renderWebLLMStatus(result.webllmConsent, result.webllmPreparedAt);
  });

  const popupTabs = [...document.querySelectorAll('[data-popup-tab]')];
  popupTabs.forEach((tab, index) => {
    tab.addEventListener('click', () => setPopupTab(tab.dataset.popupTab));
    tab.addEventListener('keydown', event => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      const nextIndex = event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? popupTabs.length - 1
          : (index + (event.key === 'ArrowRight' ? 1 : -1) + popupTabs.length) % popupTabs.length;
      const next = popupTabs[nextIndex];
      setPopupTab(next.dataset.popupTab);
      next.focus();
    });
  });
  setPopupTab('settings');
  document.querySelectorAll('[data-policy-filter]').forEach(button => {
    button.addEventListener('click', () => {
      if (editingPolicyIndex !== null && button.dataset.policyFilter !== policyFilter) {
        setStatus(elements.policyStatus, 'Save or cancel the current policy edit before changing filters.', 'error');
        return;
      }
      policyFilter = button.dataset.policyFilter;
      renderPolicies();
    });
  });

  chrome.storage.onChanged.addListener(changes => {
    if (changes.customTemplates) {
      customTemplates = Array.isArray(changes.customTemplates.newValue) ? changes.customTemplates.newValue : [];
      if (editingTemplateKey !== null) {
        editingTemplateKey = null;
        setStatus(elements.templateStatus, 'Templates changed in another view; reopen the template to edit the latest version.', 'error');
      }
      renderTemplates();
    }
    if (changes.templateOverrides) {
      templateOverrides = changes.templateOverrides.newValue && typeof changes.templateOverrides.newValue === 'object'
        ? changes.templateOverrides.newValue
        : {};
      if (editingTemplateKey !== null) {
        editingTemplateKey = null;
        setStatus(elements.templateStatus, 'Templates changed in another view; reopen the template to edit the latest version.', 'error');
      }
      renderTemplates();
    }
    if (changes.records) {
      records = Array.isArray(changes.records.newValue) ? changes.records.newValue : [];
      if (editingPolicyIndex !== null) {
        editingPolicyIndex = null;
        setStatus(elements.policyStatus, 'Policies changed in another view; reopen the policy to edit the latest version.', 'error');
      }
      renderPolicies();
    }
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
      const result = await testLLMConnection({
        serverUrl: url,
        apiKey: elements.apiKey.value.trim(),
      });
      if (!result.ok) throw new Error(result.error);
      const models = result.models;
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

  function setPopupTab(name) {
    for (const tab of popupTabs) {
      const active = tab.dataset.popupTab === name;
      tab.classList.toggle('is-active', active);
      tab.setAttribute('aria-selected', String(active));
      tab.tabIndex = active ? 0 : -1;
    }
    document.querySelectorAll('[data-popup-panel]').forEach(panel => {
      panel.hidden = panel.dataset.popupPanel !== name;
    });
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
    elements.templateList.innerHTML = renderTemplateCatalog(
      builtinTemplates,
      customTemplates,
      editingTemplateKey,
      templateOverrides,
    );
    elements.templateCount.textContent = String(countTemplateEntries(builtinTemplates, customTemplates));
    elements.templateList.querySelectorAll('.template-entry').forEach(entry => {
      entry.addEventListener('toggle', () => {
        if (!entry.open) return;
        elements.templateList.querySelectorAll('.template-entry[open]').forEach(other => {
          if (other !== entry) other.open = false;
        });
      });
    });
    elements.templateList.querySelectorAll('[data-template-delete]').forEach(button => {
      button.addEventListener('click', async () => {
        customTemplates.splice(Number(button.dataset.templateDelete), 1);
        editingTemplateKey = null;
        await chrome.storage.local.set({ customTemplates });
        renderTemplates();
        setStatus(elements.templateStatus, 'Template deleted', 'success');
      });
    });
    elements.templateList.querySelectorAll('[data-template-edit]').forEach(button => {
      button.addEventListener('click', () => {
        editingTemplateKey = button.dataset.templateEdit;
        renderTemplates();
        elements.templateList.querySelector('[data-template-edit-form] input[name="name"]')?.focus();
      });
    });
    elements.templateList.querySelectorAll('[data-template-reset]').forEach(button => {
      button.addEventListener('click', async () => {
        templateOverrides = resetBuiltinTemplateOverride(templateOverrides, button.dataset.templateReset);
        editingTemplateKey = null;
        await chrome.storage.local.set({ templateOverrides });
        renderTemplates();
        setStatus(elements.templateStatus, `%${button.dataset.templateReset} reset to its default prompt`, 'success');
      });
    });
    elements.templateList.querySelectorAll('[data-template-hide]').forEach(button => {
      button.addEventListener('click', async () => {
        templateOverrides = hideBuiltinTemplate(templateOverrides, button.dataset.templateHide);
        editingTemplateKey = null;
        await chrome.storage.local.set({ templateOverrides });
        renderTemplates();
        setStatus(elements.templateStatus, `%${button.dataset.templateHide} removed — restore it from the list`, 'success');
      });
    });
    elements.templateList.querySelectorAll('[data-template-restore]').forEach(button => {
      button.addEventListener('click', async () => {
        // Restoring drops the whole override, so a template removed after being
        // customized comes back as the stock definition.
        templateOverrides = resetBuiltinTemplateOverride(templateOverrides, button.dataset.templateRestore);
        editingTemplateKey = null;
        await chrome.storage.local.set({ templateOverrides });
        renderTemplates();
        setStatus(elements.templateStatus, `%${button.dataset.templateRestore} restored`, 'success');
      });
    });
    elements.templateList.querySelector('[data-template-edit-cancel]')?.addEventListener('click', () => {
      editingTemplateKey = null;
      renderTemplates();
      setStatus(elements.templateStatus, 'Template changes discarded', '');
    });
    elements.templateList.querySelector('[data-template-edit-form]')?.addEventListener('submit', async event => {
      event.preventDefault();
      const editKey = event.currentTarget.dataset.templateEditForm;
      const draft = Object.fromEntries(new FormData(event.currentTarget).entries());
      const builtinName = editKey.startsWith('builtin:') ? editKey.slice('builtin:'.length) : '';
      const result = builtinName
        ? updateBuiltinTemplateOverride(templateOverrides, builtinName, draft, builtinTemplates, customTemplates)
        : updateCustomTemplate(
            customTemplates,
            Number(editKey.slice('custom:'.length)),
            draft,
            builtinTemplates,
          );
      if (!result.valid) return setStatus(elements.templateStatus, result.error, 'error');
      editingTemplateKey = null;
      if (builtinName) {
        templateOverrides = result.overrides;
        await chrome.storage.local.set({ templateOverrides });
      } else {
        customTemplates = result.templates;
        await chrome.storage.local.set({ customTemplates });
      }
      renderTemplates();
      setStatus(elements.templateStatus, `Updated %${builtinName || result.template.name}`, 'success');
    });
  }

  function renderPolicies() {
    const stats = getPolicyStats(records);
    elements.activePolicyCount.textContent = String(stats.active);
    elements.totalPolicyCount.textContent = `${stats.total} total`;
    elements.policyTabCount.textContent = String(stats.total);
    document.querySelectorAll('[data-policy-filter]').forEach(button => {
      const active = button.dataset.policyFilter === policyFilter;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-pressed', String(active));
    });
    elements.policyList.innerHTML = renderPolicyCatalog(records, policyFilter, editingPolicyIndex);
    elements.policyList.querySelectorAll('.popup-policy').forEach(entry => {
      entry.addEventListener('toggle', () => {
        if (!entry.open) return;
        elements.policyList.querySelectorAll('.popup-policy[open]').forEach(other => {
          if (other !== entry) other.open = false;
        });
      });
    });
    elements.policyList.querySelectorAll('[data-policy-toggle]').forEach(input => {
      input.addEventListener('change', async () => {
        const index = Number(input.dataset.policyToggle);
        if (!records[index] || typeof records[index] !== 'object') return;
        records = updatePolicyActivation(records, index, input.checked);
        await chrome.storage.local.set({ records });
        renderPolicies();
        setStatus(elements.policyStatus, input.checked ? 'Policy activated' : 'Policy paused', 'success');
      });
    });
    elements.policyList.querySelectorAll('[data-policy-edit]').forEach(button => {
      button.addEventListener('click', () => {
        editingPolicyIndex = Number(button.dataset.policyEdit);
        renderPolicies();
        elements.policyList.querySelector('[data-policy-edit-form] input[name="positiveTypes"]')?.focus();
      });
    });
    elements.policyList.querySelector('[data-policy-edit-cancel]')?.addEventListener('click', () => {
      editingPolicyIndex = null;
      renderPolicies();
      setStatus(elements.policyStatus, 'Policy changes discarded', '');
    });
    elements.policyList.querySelector('[data-policy-edit-form]')?.addEventListener('submit', async event => {
      event.preventDefault();
      const index = Number(event.currentTarget.dataset.policyEditForm);
      const draft = Object.fromEntries(new FormData(event.currentTarget).entries());
      const result = updatePolicyDefinition(records, index, draft);
      if (!result.valid) return setStatus(elements.policyStatus, result.error, 'error');
      records = result.records;
      editingPolicyIndex = null;
      await chrome.storage.local.set({ records });
      renderPolicies();
      setStatus(elements.policyStatus, 'Policy updated', 'success');
    });
  }

  document.getElementById('btn-add-template').addEventListener('click', async () => {
    const nameInput = document.getElementById('tpl-name');
    const labelInput = document.getElementById('tpl-label');
    const fieldsInput = document.getElementById('tpl-fields');
    const templateInput = document.getElementById('tpl-template');
    const validation = validateCustomTemplate({
      name: nameInput.value,
      label: labelInput.value,
      fields: fieldsInput.value.trim() || 'input',
      template: templateInput.value,
    }, builtinTemplates, customTemplates);
    if (!validation.valid) return setStatus(elements.templateStatus, validation.error, 'error');

    editingTemplateKey = null;
    customTemplates = [...customTemplates, validation.template];
    await chrome.storage.local.set({ customTemplates });
    renderTemplates();
    nameInput.value = labelInput.value = fieldsInput.value = templateInput.value = '';
    setStatus(elements.templateStatus, `Added %${validation.template.name}`, 'success');
  });

  async function requestHostPermission(url) {
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error('Only HTTP(S) model servers are supported.');
    const origin = `${parsed.protocol}//${parsed.hostname}/*`;
    return chrome.permissions.request({ origins: [origin] });
  }

  function setStatus(element, message, kind) {
    element.textContent = message;
    element.className = `status-msg${kind ? ` ${kind}` : ''}`;
  }
});
