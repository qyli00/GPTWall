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
let backendLabel = 'Built-in detection';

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
  unsubscribers.push(subscribe('view', renderAppChrome));
  unsubscribers.push(subscribe('prompts', renderAppChrome));
  unsubscribers.push(subscribe('datasetName', renderAppChrome));
  unsubscribers.push(subscribe('records', renderAppChrome));
  unsubscribers.push(subscribe('sidebarCollapsed', renderAppChrome));
  unsubscribers.push(subscribe('records', () => Sidebar.refresh()));
  unsubscribers.push(subscribe('suggestions', () => Sidebar.refresh()));
  unsubscribers.push(subscribe('currentTransform', () => Sidebar.refresh()));
  const refreshPreview = () => {
    if (getState().view === 'preview') PreviewTable.refresh();
  };
  unsubscribers.push(subscribe('suggestions', refreshPreview));
  unsubscribers.push(subscribe('currentTransform', refreshPreview));
  unsubscribers.push(subscribe('method', refreshPreview));
  unsubscribers.push(subscribe('paramValue', refreshPreview));
  unsubscribers.push(subscribe('context', refreshPreview));

  // Also refresh annotator when examples change
  unsubscribers.push(subscribe('posExamples', () => {
    if (getState().view === 'local') renderView(mainEl);
  }));
  unsubscribers.push(subscribe('negExamples', () => {
    if (getState().view === 'local') renderView(mainEl);
  }));

  // Initial render
  renderAppChrome();
  renderView(mainEl);

  // Load saved policies from storage
  loadRecordsFromStorage();

  loadBackendSummary();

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
    // Do not overwrite a dataset the user imported while the sample was loading.
    if (getState().prompts.length === 0) {
      loadDataset(data, { name: 'Bundled evaluation sample' });
    }
  } catch (e) {
    // Not critical — user can load their own dataset
    console.log('No bundled dataset found; user can load manually.');
  }
}

function renderAppChrome() {
  const { view, prompts, records, datasetName, sidebarCollapsed } = getState();
  const datasetSummary = document.getElementById('dataset-summary');
  const backendSummary = document.getElementById('backend-summary');
  const workflow = document.getElementById('workflow-content');
  const sidebar = document.getElementById('sidebar-content');

  if (datasetSummary) {
    datasetSummary.innerHTML = prompts.length
      ? `<span class="summary-dot"></span><strong>${esc(datasetName || 'Dataset')}</strong><span>${prompts.length.toLocaleString()} prompts</span>`
      : '<span class="summary-dot is-muted"></span><span>No dataset loaded</span>';
  }
  if (backendSummary) backendSummary.textContent = backendLabel;
  sidebar?.classList.toggle('is-collapsed', sidebarCollapsed);

  if (workflow) {
    const activeStep = view === 'local' ? 2 : view === 'preview' ? 3 : records.length ? 4 : 1;
    const steps = [
      ['1', 'Choose examples', 'Browse or import prompts'],
      ['2', 'Teach the policy', 'Mark sensitive and allowed text'],
      ['3', 'Test coverage', 'Review transformations and errors'],
      ['4', 'Activate', 'Save and use the policy'],
    ];
    workflow.innerHTML = steps.map(([number, label, help], index) => {
      const step = index + 1;
      const stateClass = step === activeStep ? 'is-active' : step < activeStep ? 'is-complete' : '';
      return `<div class="workflow-step ${stateClass}">
        <span class="workflow-number">${step < activeStep ? '&#10003;' : number}</span>
        <span><strong>${label}</strong><small>${help}</small></span>
      </div>`;
    }).join('<span class="workflow-line" aria-hidden="true"></span>');
  }
}

function loadBackendSummary() {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) return;
  chrome.storage.local.get(['backend', 'model'], result => {
    backendLabel = result.backend === 'webllm'
      ? `On-device LLM${result.model ? ` · ${result.model}` : ''}`
      : result.backend === 'llm'
        ? `Local/API model${result.model ? ` · ${result.model}` : ''}`
        : 'Built-in detection · local';
    renderAppChrome();
  });
}

function esc(value) {
  const div = document.createElement('div');
  div.textContent = value || '';
  return div.innerHTML;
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
