// GPTWall Popup — Backend settings and quick launch

document.addEventListener('DOMContentLoaded', () => {
  const radios = document.querySelectorAll('input[name="backend"]');
  const llmSettings = document.getElementById('llm-settings');
  const webllmSettings = document.getElementById('webllm-settings');
  const serverUrl = document.getElementById('server-url');
  const modelName = document.getElementById('model-name');
  const apiKey = document.getElementById('api-key');
  const btnSave = document.getElementById('btn-save');
  const saveStatus = document.getElementById('save-status');
  const btnTest = document.getElementById('btn-test');
  const testStatus = document.getElementById('test-status');
  const btnOpen = document.getElementById('btn-open-app');
  const indicator = document.getElementById('status-indicator');

  // WebLLM elements
  const webllmStatusText = document.getElementById('webllm-status-text');
  const webllmProgress = document.getElementById('webllm-progress');
  const webllmProgressFill = document.getElementById('webllm-progress-fill');
  const webllmProgressText = document.getElementById('webllm-progress-text');
  const btnWebllmLoad = document.getElementById('btn-webllm-load');
  const btnWebllmUnload = document.getElementById('btn-webllm-unload');
  const chkAutoprotect = document.getElementById('chk-autoprotect');

  // --- Load saved settings ---
  chrome.storage.local.get(['backend', 'serverUrl', 'model', 'apiKey', 'gptwall_enabled'], (result) => {
    const backend = result.backend || 'ner';
    radios.forEach(r => { r.checked = r.value === backend; });
    toggleSettings(backend);

    serverUrl.value = result.serverUrl || '';
    modelName.value = result.model || '';
    apiKey.value = result.apiKey || '';
    chkAutoprotect.checked = result.gptwall_enabled !== false;

    updateIndicator(backend, result.serverUrl);
  });

  // --- Backend toggle ---
  radios.forEach(radio => {
    radio.addEventListener('change', () => {
      if (radio.checked) toggleSettings(radio.value);
    });
  });

  function toggleSettings(backend) {
    llmSettings.style.display = backend === 'llm' ? 'block' : 'none';
    webllmSettings.style.display = backend === 'webllm' ? 'block' : 'none';
  }

  // --- Preset buttons ---
  document.querySelectorAll('.btn-preset').forEach(btn => {
    btn.addEventListener('click', () => {
      serverUrl.value = btn.dataset.url;
    });
  });

  // --- WebLLM: Download & Load ---
  btnWebllmLoad.addEventListener('click', async () => {
    // Confirm with user before downloading
    const confirmed = confirm(
      'This will download the Qwen2.5-3B model (~2GB).\n\n' +
      'The model runs entirely in your browser via WebGPU. ' +
      'It will be cached for future use.\n\n' +
      'Requirements: Chrome 113+, GPU with 4GB+ VRAM.\n\n' +
      'Continue?'
    );
    if (!confirmed) return;

    btnWebllmLoad.disabled = true;
    btnWebllmLoad.textContent = 'Loading...';
    webllmProgress.style.display = 'block';
    webllmStatusText.textContent = 'Initializing...';

    try {
      // Dynamic import of WebLLM module
      const webllmModule = await import(/* webpackIgnore: true */ 'https://esm.run/@mlc-ai/web-llm');

      const MODEL_ID = 'Qwen2.5-3B-Instruct-q4f16_1-MLC';

      const engine = await webllmModule.CreateMLCEngine(MODEL_ID, {
        initProgressCallback: (report) => {
          const progress = Math.round((report.progress || 0) * 100);
          webllmProgressFill.style.width = progress + '%';
          webllmProgressText.textContent = report.text || `${progress}%`;
          webllmStatusText.textContent = report.text || 'Downloading...';
        },
      });

      // Store engine reference in a way accessible to the dashboard
      // We save a flag so the dashboard knows to load WebLLM
      chrome.storage.local.set({ webllmLoaded: true });

      webllmStatusText.textContent = 'Model loaded and ready!';
      webllmStatusText.style.color = '#43a047';
      webllmProgress.style.display = 'none';
      btnWebllmLoad.style.display = 'none';
      btnWebllmUnload.style.display = 'inline-flex';
      btnWebllmUnload._engine = engine;

    } catch (e) {
      webllmStatusText.textContent = 'Failed: ' + e.message;
      webllmStatusText.style.color = '#e53935';
      webllmProgress.style.display = 'none';
      btnWebllmLoad.disabled = false;
      btnWebllmLoad.textContent = 'Download & Load Model';
    }
  });

  // --- WebLLM: Unload ---
  btnWebllmUnload.addEventListener('click', async () => {
    try {
      if (btnWebllmUnload._engine) {
        await btnWebllmUnload._engine.unload();
        btnWebllmUnload._engine = null;
      }
    } catch { /* ignore */ }

    chrome.storage.local.set({ webllmLoaded: false });
    webllmStatusText.textContent = 'Model unloaded';
    webllmStatusText.style.color = '#616161';
    btnWebllmUnload.style.display = 'none';
    btnWebllmLoad.style.display = 'inline-flex';
    btnWebllmLoad.disabled = false;
    btnWebllmLoad.textContent = 'Download & Load Model';
  });

  // --- Test LLM server connection ---
  btnTest.addEventListener('click', async () => {
    testStatus.textContent = 'Testing...';
    testStatus.className = 'status-msg';

    const url = serverUrl.value.trim();
    if (!url) {
      testStatus.textContent = 'Enter a server URL first';
      testStatus.className = 'status-msg error';
      return;
    }

    try {
      const normalizedUrl = normalizeUrl(url) + '/models';
      const headers = { 'Content-Type': 'application/json' };
      const key = apiKey.value.trim();
      if (key) headers['Authorization'] = `Bearer ${key}`;

      const response = await fetch(normalizedUrl, {
        headers,
        signal: AbortSignal.timeout(5000),
      });

      if (!response.ok) throw new Error(`Status ${response.status}`);

      const data = await response.json();
      const models = (data.data || []).map(m => m.id);

      if (models.length > 0) {
        testStatus.textContent = `Connected! ${models.length} model(s): ${models.slice(0, 3).join(', ')}${models.length > 3 ? '...' : ''}`;
        testStatus.className = 'status-msg success';
        if (!modelName.value && models.length > 0) {
          modelName.value = models[0];
        }
      } else {
        testStatus.textContent = 'Connected, but no models found';
        testStatus.className = 'status-msg error';
      }
    } catch (e) {
      testStatus.textContent = `Failed: ${e.message}`;
      testStatus.className = 'status-msg error';
    }
  });

  // --- Save settings ---
  btnSave.addEventListener('click', () => {
    const backend = document.querySelector('input[name="backend"]:checked').value;
    const settings = {
      backend,
      serverUrl: serverUrl.value.trim(),
      model: modelName.value.trim(),
      apiKey: apiKey.value.trim(),
      gptwall_enabled: chkAutoprotect.checked,
    };

    chrome.storage.local.set(settings, () => {
      saveStatus.textContent = 'Saved!';
      saveStatus.className = 'status-msg success';
      updateIndicator(backend, settings.serverUrl);
      setTimeout(() => { saveStatus.textContent = ''; }, 2000);
    });
  });

  // --- Custom Templates ---
  const templateList = document.getElementById('template-list');
  const btnAddTemplate = document.getElementById('btn-add-template');
  let customTemplatesData = [];

  // Load saved custom templates
  chrome.storage.local.get('customTemplates', (result) => {
    customTemplatesData = result.customTemplates || [];
    renderTemplates();
  });

  function renderTemplates() {
    if (customTemplatesData.length === 0) {
      templateList.innerHTML = '<div class="template-empty">No custom templates. Built-in: %polish, %reply, %tldr, %fix, %rewrite, %translate, %compare ...</div>';
      return;
    }
    templateList.innerHTML = customTemplatesData.map((t, i) => `
      <div class="template-item">
        <span class="template-cmd">%${t.name}</span>
        <span class="template-label">${t.label}</span>
        <button class="btn-preset template-del" data-idx="${i}">&times;</button>
      </div>
    `).join('');

    templateList.querySelectorAll('.template-del').forEach(btn => {
      btn.addEventListener('click', () => {
        customTemplatesData.splice(parseInt(btn.dataset.idx), 1);
        chrome.storage.local.set({ customTemplates: customTemplatesData });
        renderTemplates();
      });
    });
  }

  btnAddTemplate.addEventListener('click', () => {
    const name = document.getElementById('tpl-name').value.trim().toLowerCase().replace(/\s+/g, '-');
    const label = document.getElementById('tpl-label').value.trim();
    const fieldsStr = document.getElementById('tpl-fields').value.trim();
    const template = document.getElementById('tpl-template').value.trim();

    if (!name || !template) return;

    const fields = fieldsStr ? fieldsStr.split(',').map(f => f.trim()).filter(Boolean) : ['input'];

    customTemplatesData.push({ name, label: label || name, fields, template });
    chrome.storage.local.set({ customTemplates: customTemplatesData });
    renderTemplates();

    // Clear form
    document.getElementById('tpl-name').value = '';
    document.getElementById('tpl-label').value = '';
    document.getElementById('tpl-fields').value = '';
    document.getElementById('tpl-template').value = '';
  });

  // --- Open dashboard ---
  btnOpen.addEventListener('click', () => {
    chrome.tabs.create({ url: chrome.runtime.getURL('app/app.html') });
  });

  // --- Helpers ---
  function updateIndicator(backend, url) {
    if (backend === 'webllm') {
      indicator.textContent = 'Backend: In-Browser LLM (WebLLM)';
      indicator.style.color = '#1976d2';
    } else if (backend === 'llm' && url) {
      indicator.textContent = `LLM: ${url}`;
      indicator.style.color = '#1976d2';
    } else {
      indicator.textContent = 'Backend: Built-in NER';
      indicator.style.color = '#43a047';
    }
  }

  function normalizeUrl(url) {
    url = url.replace(/\/+$/, '');
    if (!url.endsWith('/v1')) {
      url += url.endsWith('/') ? 'v1' : '/v1';
    }
    return url;
  }
});
