// GPTWall Background Service Worker
// Handles extension lifecycle events.

import './vendor/webllm-worker.js';
import { executeExternalRequest, getOriginPattern } from './lib/external-request.js';

const externalRequests = new Map();

// API credentials are kept in memory for this browser session instead of
// persisted to extension storage on disk.
chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type === 'gptwall:get-api-key') {
    chrome.storage.session.get('apiKey').then(result => {
      sendResponse({ apiKey: result.apiKey || '' });
    });
    return true;
  }
  if (message?.type === 'gptwall:set-api-key') {
    const apiKey = typeof message.apiKey === 'string' ? message.apiKey.trim() : '';
    const operation = apiKey
      ? chrome.storage.session.set({ apiKey })
      : chrome.storage.session.remove('apiKey');
    operation.then(() => sendResponse({ ok: true }));
    return true;
  }
  if (message?.type === 'gptwall:external-request') {
    handleExternalRequest(message, sendResponse);
    return true;
  }
  if (message?.type === 'gptwall:external-cancel') {
    const controller = externalRequests.get(message.requestId);
    controller?.abort();
    sendResponse({ ok: true });
    return false;
  }
  return false;
});

async function handleExternalRequest(message, sendResponse) {
  const requestId = String(message.requestId || '');
  const controller = new AbortController();
  let timeout;
  try {
    if (!requestId) throw new Error('External request ID is missing.');
    if (externalRequests.has(requestId)) throw new Error('Duplicate external request ID.');
    externalRequests.set(requestId, controller);

    const origin = getOriginPattern(message.request?.url);
    const permitted = await chrome.permissions.contains({ origins: [origin] });
    if (!permitted) throw new Error(`GPTWall does not have permission to contact ${origin}`);

    const timeoutMs = Math.max(1000, Math.min(Number(message.request?.timeoutMs) || 30000, 120000));
    timeout = setTimeout(() => controller.abort(), timeoutMs);
    sendResponse(await executeExternalRequest(message.request, { signal: controller.signal }));
  } catch (error) {
    const messageText = error?.name === 'AbortError'
      ? 'External model request was cancelled or timed out.'
      : error?.message || String(error);
    sendResponse({ ok: false, status: 0, error: messageText });
  } finally {
    clearTimeout(timeout);
    externalRequests.delete(requestId);
  }
}

chrome.runtime.onInstalled.addListener((details) => {
  if (details.reason === 'install') {
    // Open the dashboard on first install
    chrome.tabs.create({ url: chrome.runtime.getURL('app/app.html') });
  }
});
