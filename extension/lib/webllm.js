/**
 * WebLLM client for a Manifest V3 extension.
 *
 * The inference engine lives in the extension service worker via WebLLM's
 * official ExtensionServiceWorker handler. Popup and dashboard pages only own
 * reconnectable proxy clients, so closing the popup does not define model life.
 */

import {
  CreateExtensionServiceWorkerMLCEngine,
  prebuiltAppConfig,
} from '../vendor/webllm-client.js';

export const WEBLLM_MODELS = [
  {
    id: 'Llama-3.2-1B-Instruct-q4f16_1-MLC',
    label: 'Llama 3.2 1B · Fast',
    detail: 'Best for integrated graphics and quick annotation',
    vramMB: 879,
  },
  {
    id: 'Llama-3.2-3B-Instruct-q4f16_1-MLC',
    label: 'Llama 3.2 3B · Higher quality',
    detail: 'Better semantic labels; about 2.3 GB runtime VRAM',
    vramMB: 2264,
  },
];

export const DEFAULT_WEBLLM_MODEL = WEBLLM_MODELS[0].id;

let engine = null;
let loadedModel = '';
let loading = false;
let loadError = null;
let activeLoad = null;

/** Status: unloaded | loading | ready | error | unsupported. */
export function getStatus() {
  if (!isWebGPUSupported()) return 'unsupported';
  if (loadError) return 'error';
  if (loading) return 'loading';
  if (engine) return 'ready';
  return 'unloaded';
}

export function getError() { return loadError; }
export function getLoadedModel() { return loadedModel; }

export function isWebGPUSupported() {
  return typeof navigator !== 'undefined' && 'gpu' in navigator;
}

/** Connect to the background engine and download/cache a model when needed. */
export async function loadModel(onProgress, requestedModel) {
  const model = requestedModel || await getConfiguredModel();
  if (engine && loadedModel === model) return true;
  if (activeLoad) return activeLoad;
  if (!isWebGPUSupported()) {
    loadError = 'WebGPU is unavailable. GPTWall requires Chrome 124+ with WebGPU enabled.';
    return false;
  }
  if (!prebuiltAppConfig.model_list.some(record => record.model_id === model)) {
    loadError = `The selected WebLLM model is not supported by this bundled runtime: ${model}`;
    return false;
  }

  activeLoad = (async () => {
    loading = true;
    loadError = null;
    try {
      if (engine) await unloadModel();
      engine = await CreateExtensionServiceWorkerMLCEngine(model, {
        initProgressCallback: report => onProgress?.({
          text: report.text || 'Preparing on-device model…',
          progress: Number(report.progress) || 0,
        }),
      });
      loadedModel = model;
      await saveModelChoice(model);
      return true;
    } catch (error) {
      engine = null;
      loadedModel = '';
      loadError = error?.message || String(error);
      return false;
    } finally {
      loading = false;
      activeLoad = null;
    }
  })();

  return activeLoad;
}

export async function ensureReady(onProgress) {
  if (engine) return true;
  if (!(await hasUserConsent())) {
    loadError = 'Prepare the on-device model from GPTWall settings before using WebLLM.';
    return false;
  }
  return loadModel(onProgress);
}

export async function unloadModel() {
  const current = engine;
  engine = null;
  loadedModel = '';
  activeLoad = null;
  loading = false;
  loadError = null;
  if (current) {
    try { await current.unload(); } catch { /* service worker may already be dormant */ }
  }
}

export async function interrupt() {
  if (!engine?.interruptGenerate) return;
  try { await engine.interruptGenerate(); } catch { /* no active generation */ }
}

export async function chatCompletion(prompt, options = {}) {
  if (!engine && !(await ensureReady())) {
    throw new Error(loadError || 'Unable to initialize the on-device model.');
  }

  const response = await engine.chat.completions.create({
    messages: [{ role: 'user', content: prompt }],
    temperature: options.temperature ?? 0,
    max_tokens: options.max_tokens ?? 700,
    response_format: options.response_format,
  });
  const content = response?.choices?.[0]?.message?.content;
  if (typeof content !== 'string') throw new Error('WebLLM returned an empty response.');
  return content.trim();
}

async function getConfiguredModel() {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) return DEFAULT_WEBLLM_MODEL;
  return new Promise(resolve => {
    chrome.storage.local.get(['webllmModel', 'model'], result => {
      const candidate = result.webllmModel || (WEBLLM_MODELS.some(item => item.id === result.model) ? result.model : '');
      resolve(candidate || DEFAULT_WEBLLM_MODEL);
    });
  });
}

async function saveModelChoice(model) {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) return;
  await chrome.storage.local.set({
    webllmModel: model,
    webllmConsent: true,
    webllmPreparedAt: new Date().toISOString(),
  });
}

async function hasUserConsent() {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) return false;
  return new Promise(resolve => {
    chrome.storage.local.get('webllmConsent', result => resolve(result.webllmConsent === true));
  });
}
