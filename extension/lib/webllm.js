/**
 * GPTWall WebLLM Module
 * Runs Qwen2.5-3B-Instruct directly in the browser via WebGPU.
 * The model is only downloaded when the user explicitly approves.
 *
 * Uses @mlc-ai/web-llm loaded from CDN — no npm install needed.
 */

const MODEL_ID = 'Qwen2.5-3B-Instruct-q4f16_1-MLC';
const WEBLLM_CDN = 'https://esm.run/@mlc-ai/web-llm';

let engine = null;
let loading = false;
let loadError = null;

/** Status: 'unloaded' | 'loading' | 'ready' | 'error' | 'unsupported' */
export function getStatus() {
  if (!isWebGPUSupported()) return 'unsupported';
  if (loadError) return 'error';
  if (loading) return 'loading';
  if (engine) return 'ready';
  return 'unloaded';
}

export function getError() {
  return loadError;
}

/** Check if WebGPU is available. */
export function isWebGPUSupported() {
  return typeof navigator !== 'undefined' && 'gpu' in navigator;
}

/**
 * Download and initialize the model.
 * @param {function} onProgress — callback with { text, progress } for download updates
 * @returns {Promise<boolean>}
 */
export async function loadModel(onProgress) {
  if (engine) return true;
  if (loading) return false;
  if (!isWebGPUSupported()) {
    loadError = 'WebGPU is not supported in this browser.';
    return false;
  }

  loading = true;
  loadError = null;

  try {
    // Dynamic import from CDN
    const webllm = await import(/* webpackIgnore: true */ WEBLLM_CDN);

    const progressCallback = (report) => {
      if (onProgress) {
        onProgress({
          text: report.text || '',
          progress: report.progress || 0,
        });
      }
    };

    engine = await webllm.CreateMLCEngine(MODEL_ID, {
      initProgressCallback: progressCallback,
    });

    loading = false;
    return true;
  } catch (e) {
    loading = false;
    loadError = e.message;
    engine = null;
    return false;
  }
}

/** Unload the model and free GPU memory. */
export async function unloadModel() {
  if (engine) {
    try {
      await engine.unload();
    } catch { /* ignore */ }
    engine = null;
  }
  loading = false;
  loadError = null;
}

/**
 * Run a chat completion against the in-browser model.
 * @param {string} prompt
 * @param {object} options — { temperature }
 * @returns {Promise<string>}
 */
export async function chatCompletion(prompt, options = {}) {
  if (!engine) {
    throw new Error('WebLLM model not loaded. Load it from Settings first.');
  }

  const response = await engine.chat.completions.create({
    messages: [{ role: 'user', content: prompt }],
    temperature: options.temperature ?? 0.0,
  });

  return response.choices[0].message.content.trim();
}
