// GPTWall Background Service Worker
// Handles extension lifecycle events.

import './vendor/webllm-worker.js';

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
  return false;
});

chrome.runtime.onInstalled.addListener((details) => {
  if (details.reason === 'install') {
    // Open the dashboard on first install
    chrome.tabs.create({ url: chrome.runtime.getURL('app/app.html') });
  }
});
