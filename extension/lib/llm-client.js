/**
 * OpenAI-compatible model client.
 *
 * Every network request is delegated to the extension service worker. This
 * keeps calls out of chat-site content-script realms and gives host permission,
 * cancellation, and error handling one authoritative boundary.
 */

const activeRequestIds = new Set();
let requestSequence = 0;

export async function chatCompletion(settings, prompt, options = {}) {
  const { serverUrl, model, apiKey } = settings;
  const { timeoutMs = 120000, ...completionOptions } = options;
  if (!serverUrl) throw new Error('LLM server URL not configured.');

  const headers = { 'Content-Type': 'application/json' };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  const response = await brokerRequest({
    url: `${normalizeUrl(serverUrl)}/chat/completions`,
    method: 'POST',
    headers,
    body: JSON.stringify({
      model: model || 'default',
      messages: [{ role: 'user', content: prompt }],
      temperature: 0,
      ...completionOptions,
    }),
    timeoutMs,
  });

  if (!response.ok) throw modelRequestError(response);
  const content = response.data?.choices?.[0]?.message?.content;
  if (typeof content !== 'string') throw new Error('The model server returned an invalid completion response.');
  return content.trim();
}

export async function testConnection(settings) {
  const { serverUrl, apiKey } = settings;
  try {
    if (!serverUrl) throw new Error('LLM server URL not configured.');
    const headers = { 'Content-Type': 'application/json' };
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
    const response = await brokerRequest({
      url: `${normalizeUrl(serverUrl)}/models`,
      method: 'GET',
      headers,
      timeoutMs: 7000,
    });
    if (!response.ok) throw modelRequestError(response);
    const models = Array.isArray(response.data?.data)
      ? response.data.data.map(item => item?.id).filter(Boolean)
      : [];
    return { ok: true, models };
  } catch (error) {
    return { ok: false, error: error?.message || String(error) };
  }
}

export function cancelAll() {
  if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) {
    activeRequestIds.clear();
    return;
  }
  for (const requestId of activeRequestIds) {
    chrome.runtime.sendMessage({ type: 'gptwall:external-cancel', requestId }).catch(() => {});
  }
  activeRequestIds.clear();
}

async function brokerRequest(request) {
  if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) {
    throw new Error('The extension network broker is unavailable.');
  }
  const uniquePart = globalThis.crypto?.randomUUID?.() || `${Date.now()}-${requestSequence += 1}`;
  const requestId = `external-${uniquePart}`;
  activeRequestIds.add(requestId);
  try {
    const response = await chrome.runtime.sendMessage({
      type: 'gptwall:external-request',
      requestId,
      request,
    });
    if (!response) throw new Error('The extension network broker returned no response.');
    return response;
  } finally {
    activeRequestIds.delete(requestId);
  }
}

function modelRequestError(response) {
  const detail = response.error || response.data?.error?.message || response.text || response.statusText;
  return new Error(`LLM server error${response.status ? ` ${response.status}` : ''}: ${detail || 'Unknown error'}`);
}

function normalizeUrl(value) {
  const url = String(value || '').replace(/\/+$/, '');
  return url.endsWith('/v1') ? url : `${url}/v1`;
}
