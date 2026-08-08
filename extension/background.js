// GPTWall Background Service Worker
// Handles extension lifecycle events.

chrome.runtime.onInstalled.addListener((details) => {
  if (details.reason === 'install') {
    // Open the dashboard on first install
    chrome.tabs.create({ url: chrome.runtime.getURL('app/app.html') });
  }
});

// Open dashboard when extension icon is clicked (if popup is not set)
chrome.action.onClicked.addListener(() => {
  chrome.tabs.create({ url: chrome.runtime.getURL('app/app.html') });
});
