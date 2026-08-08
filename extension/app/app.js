/**
 * GPTWall App — Main entry point for the full-page extension UI.
 * Coordinates view routing and component lifecycle.
 */

import { getState, setState, subscribe, reset, loadDataset, loadRecordsFromStorage } from '../lib/store.js';
import { cleanup } from '../lib/backend.js';
import * as PromptTable from './components/prompt-table.js';
import * as TextAnnotator from './components/text-annotator.js';
import * as PreviewTable from './components/preview-table.js';
import * as Sidebar from './components/sidebar.js';

let currentView = null;
const unsubscribers = [];

/** Bootstrap the app into the DOM. */
export function init() {
  const mainEl = document.getElementById('main-content');
  const sidebarEl = document.getElementById('sidebar-content');

  if (!mainEl || !sidebarEl) {
    console.error('GPTWall: Missing #main-content or #sidebar-content elements.');
    return;
  }

  // Mount sidebar (always visible)
  Sidebar.mount(sidebarEl);

  // React to view changes
  unsubscribers.push(subscribe('view', () => renderView(mainEl)));
  unsubscribers.push(subscribe('records', () => Sidebar.refresh()));
  unsubscribers.push(subscribe('suggestions', () => Sidebar.refresh()));
  unsubscribers.push(subscribe('currentTransform', () => Sidebar.refresh()));

  // Also refresh annotator when examples change
  unsubscribers.push(subscribe('posExamples', () => {
    if (getState().view === 'local') renderView(mainEl);
  }));
  unsubscribers.push(subscribe('negExamples', () => {
    if (getState().view === 'local') renderView(mainEl);
  }));

  // Initial render
  renderView(mainEl);

  // Load saved policies from storage
  loadRecordsFromStorage();

  // Load bundled sample data
  loadBundledData();
}

function renderView(mainEl) {
  const { view } = getState();

  // Unmount previous view
  if (currentView && currentView.unmount) {
    currentView.unmount();
  }

  // Mount new view
  switch (view) {
    case 'local':
      currentView = TextAnnotator;
      break;
    case 'preview':
      currentView = PreviewTable;
      break;
    default:
      currentView = PromptTable;
  }

  currentView.mount(mainEl);
}

async function loadBundledData() {
  try {
    const url = chrome.runtime.getURL('sample/eval_dataset.json');
    const response = await fetch(url);
    const data = await response.json();
    loadDataset(data);
  } catch (e) {
    // Not critical — user can load their own dataset
    console.log('No bundled dataset found; user can load manually.');
  }
}

/** Cleanup everything. */
export function destroy() {
  for (const unsub of unsubscribers) unsub();
  unsubscribers.length = 0;
  if (currentView?.unmount) currentView.unmount();
  Sidebar.unmount();
  cleanup();
  reset();
}

// Auto-init when DOM is ready
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init);
} else {
  init();
}
