/**
 * GPTWall LLM Client
 * Generic client for any OpenAI-compatible API — works with:
 *   - Ollama (http://localhost:11434/v1)
 *   - LM Studio (http://localhost:1234/v1)
 *   - vLLM, LocalAI, text-generation-webui
 *   - OpenAI API
 *   - Any server exposing /v1/chat/completions
 *
 * All requests are cancellable via AbortController.
 */

const activeControllers = new Set();

/**
 * Send a chat completion request.
 * @param {object} settings - { serverUrl, model, apiKey }
 * @param {string} prompt - The user prompt
 * @param {object} options - Additional params (temperature, etc.)
 * @returns {Promise<string>} The response text
 */
export async function chatCompletion(settings, prompt, options = {}) {
  const { serverUrl, model, apiKey } = settings;

  if (!serverUrl) throw new Error('LLM server URL not configured.');

  const controller = new AbortController();
  activeControllers.add(controller);

  const url = normalizeUrl(serverUrl) + '/chat/completions';

  const body = {
    model: model || 'default',
    messages: [{ role: 'user', content: prompt }],
    temperature: 0.0,
    ...options,
  };

  const headers = { 'Content-Type': 'application/json' };
  if (apiKey) headers['Authorization'] = `Bearer ${apiKey}`;

  try {
    const response = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: controller.signal,
    });

    if (!response.ok) {
      const text = await response.text().catch(() => '');
      throw new Error(`LLM server error ${response.status}: ${text.slice(0, 200)}`);
    }

    const data = await response.json();
    return data.choices[0].message.content.trim();
  } finally {
    activeControllers.delete(controller);
  }
}

/**
 * Test connection to the LLM server.
 * @returns {Promise<{ok: boolean, models?: string[], error?: string}>}
 */
export async function testConnection(settings) {
  const { serverUrl, apiKey } = settings;

  try {
    const url = normalizeUrl(serverUrl) + '/models';
    const headers = { 'Content-Type': 'application/json' };
    if (apiKey) headers['Authorization'] = `Bearer ${apiKey}`;

    const response = await fetch(url, { headers, signal: AbortSignal.timeout(5000) });
    if (!response.ok) throw new Error(`Status ${response.status}`);

    const data = await response.json();
    const models = (data.data || []).map(m => m.id);
    return { ok: true, models };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

/** Cancel all in-flight requests. */
export function cancelAll() {
  for (const controller of activeControllers) {
    controller.abort();
  }
  activeControllers.clear();
}

/** Normalize server URL to end with /v1 (no trailing slash). */
function normalizeUrl(url) {
  url = url.replace(/\/+$/, '');
  if (!url.endsWith('/v1')) {
    url += url.endsWith('/') ? 'v1' : '/v1';
  }
  return url;
}
