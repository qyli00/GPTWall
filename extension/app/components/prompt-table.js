/** Prompt browser with validated imports, progress, search and stable row IDs. */

import { getState, setState, loadDataset, normalizeDataset } from '../../lib/store.js';
import { extractGraph, getSettings } from '../../lib/backend.js';

const PAGE_SIZE = 40;
let currentPage = 0;
let filterText = '';
let container = null;
let filterTimeout = null;
let importJob = null;

export function mount(element) {
  container = element;
  render();
}

export function unmount() {
  if (filterTimeout) clearTimeout(filterTimeout);
  filterTimeout = null;
  container = null;
}

function getFilteredRows() {
  const prompts = getState().prompts;
  if (!filterText) return prompts;
  const query = filterText.toLocaleLowerCase();
  return prompts.filter(prompt => [prompt.title, prompt.prompt, prompt.user, prompt.context]
    .some(value => String(value || '').toLocaleLowerCase().includes(query)));
}

function render() {
  if (!container) return;
  const rows = getFilteredRows();
  const totalPages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  currentPage = Math.min(currentPage, totalPages - 1);
  const pageRows = rows.slice(currentPage * PAGE_SIZE, (currentPage + 1) * PAGE_SIZE);
  const { prompts, datasetName } = getState();

  container.innerHTML = `
    <section class="prompt-table">
      <div class="page-heading">
        <div>
          <p class="page-eyebrow">Example library</p>
          <h1>Find a prompt that shows your privacy intent</h1>
          <p>Select a real example, mark what should be protected, and GPTWall will generalize your choices into testable policy candidates.</p>
        </div>
      </div>

      <div class="table-toolbar">
        <button class="btn btn-primary" id="btn-load">
          <span aria-hidden="true">＋</span> Import JSON
        </button>
        <input type="file" id="file-input" accept="application/json,.json" hidden>
        <div class="search-wrap">
          <input type="search" class="search-input" aria-label="Search prompts" placeholder="Search content, people, or context…" value="${escapeAttr(filterText)}">
        </div>
        <span class="row-count">${rows.length.toLocaleString()} of ${prompts.length.toLocaleString()} prompts${datasetName ? ` · ${esc(datasetName)}` : ''}</span>
      </div>
      <div id="import-status-slot"></div>

      <div class="table-shell">
        <table>
          <thead>
            <tr>
              <th class="col-user">Author</th>
              <th>Prompt</th>
              <th class="col-context">Context</th>
              <th class="col-time">Time</th>
            </tr>
          </thead>
          <tbody>
            ${pageRows.map(row => `
              <tr class="prompt-row" data-id="${escapeAttr(row.id)}" tabindex="0" role="button" aria-label="Annotate ${escapeAttr(row.title)}">
                <td class="col-user">${esc(row.user)}</td>
                <td>
                  <span class="content-title">${esc(row.title)}</span>
                  <span class="content-body">${esc(truncate(row.prompt, 170))}</span>
                </td>
                <td class="col-context">${row.context ? `<span class="context-chip">${esc(row.context)}</span>` : '<span aria-hidden="true">—</span>'}</td>
                <td class="col-time">${esc(row.timestamp || '—')}</td>
              </tr>
            `).join('')}
            ${pageRows.length === 0 ? `
              <tr><td colspan="4" class="empty-state">
                ${prompts.length ? 'No prompts match this search.' : 'Import a JSON dataset to begin authoring a policy.'}
              </td></tr>
            ` : ''}
          </tbody>
        </table>
        <div class="pagination">
          <button class="btn btn-sm" id="btn-prev" ${currentPage === 0 ? 'disabled' : ''}>Previous</button>
          <span>Page ${currentPage + 1} of ${totalPages}</span>
          <button class="btn btn-sm" id="btn-next" ${currentPage >= totalPages - 1 ? 'disabled' : ''}>Next</button>
        </div>
      </div>
    </section>
  `;

  bindEvents();
  if (importJob) updateImportStatus();
}

function bindEvents() {
  if (!container) return;
  const fileInput = container.querySelector('#file-input');
  container.querySelector('#btn-load')?.addEventListener('click', () => fileInput?.click());
  fileInput?.addEventListener('change', handleFileLoad);

  container.querySelector('.search-input')?.addEventListener('input', event => {
    if (filterTimeout) clearTimeout(filterTimeout);
    const value = event.target.value;
    filterTimeout = setTimeout(() => {
      filterText = value;
      currentPage = 0;
      render();
    }, 180);
  });

  container.querySelectorAll('.prompt-row').forEach(row => {
    const open = () => {
      const prompt = getState().prompts.find(item => item.id === row.dataset.id);
      if (prompt) {
        // Imported rows may have no graph when extraction was cancelled.
        if (!Array.isArray(prompt.graph?.nodes)) prompt.graph = { nodes: [], edges: [] };
        setState({ currentPrompt: prompt, view: 'local' });
      }
    };
    row.addEventListener('click', open);
    row.addEventListener('keydown', event => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        open();
      }
    });
  });

  container.querySelector('#btn-prev')?.addEventListener('click', () => {
    if (currentPage > 0) { currentPage -= 1; render(); }
  });
  container.querySelector('#btn-next')?.addEventListener('click', () => {
    const totalPages = Math.ceil(getFilteredRows().length / PAGE_SIZE);
    if (currentPage < totalPages - 1) { currentPage += 1; render(); }
  });
}

async function handleFileLoad(event) {
  const file = event.target.files?.[0];
  event.target.value = '';
  if (!file) return;

  try {
    const raw = JSON.parse(await file.text());
    const data = normalizeDataset(raw);
    const pending = data.filter(entry => entry.graph.nodes.length === 0 && entry.prompt.trim());
    importJob = { fileName: file.name, done: 0, total: pending.length, cancelled: false, status: 'extracting' };
    updateImportStatus();

    const settings = await getSettings();
    // Local regex work is cheap; model requests stay serial to avoid GPU/server contention.
    const concurrency = settings.backend === 'ner' ? 4 : 1;
    let cursor = 0;
    const workers = Array.from({ length: Math.min(concurrency, Math.max(1, pending.length)) }, async () => {
      while (cursor < pending.length && !importJob.cancelled) {
        const index = cursor;
        cursor += 1;
        pending[index].graph = await extractGraph(pending[index].prompt);
        importJob.done += 1;
        updateImportStatus();
      }
    });
    await Promise.all(workers);

    loadDataset(data, { name: file.name });
    const wasCancelled = importJob.cancelled;
    importJob = null;
    render();
    showToast(wasCancelled
      ? `Imported ${data.length} prompts; unfinished rows can be annotated manually.`
      : `Imported ${data.length} prompts from ${file.name}.`);
  } catch (error) {
    importJob = null;
    updateImportStatus();
    showToast(error.message || 'Could not import this dataset.', true);
  }
}

function updateImportStatus() {
  const slot = container?.querySelector('#import-status-slot');
  if (!slot) return;
  if (!importJob) {
    slot.innerHTML = '';
    return;
  }

  const percent = importJob.total ? Math.round(importJob.done / importJob.total * 100) : 100;
  slot.innerHTML = `
    <div class="import-status">
      <span>Preparing ${esc(importJob.fileName)} · ${importJob.done}/${importJob.total} prompts analyzed</span>
      <span class="mini-progress" aria-label="${percent}% complete"><span style="width:${percent}%"></span></span>
      <button class="btn btn-sm btn-ghost" id="btn-cancel-import">Cancel</button>
    </div>
  `;
  slot.querySelector('#btn-cancel-import')?.addEventListener('click', () => {
    importJob.cancelled = true;
    updateImportStatus();
  });
}

function showToast(message, isError = false) {
  const region = document.getElementById('toast-region');
  if (!region) return;
  const toast = document.createElement('div');
  toast.className = `toast${isError ? ' is-error' : ''}`;
  toast.textContent = message;
  region.appendChild(toast);
  setTimeout(() => toast.remove(), 3500);
}

function esc(value) {
  const div = document.createElement('div');
  div.textContent = String(value || '');
  return div.innerHTML;
}

function escapeAttr(value) {
  return esc(value).replace(/"/g, '&quot;');
}

function truncate(value, length) {
  const text = String(value || '');
  return text.length > length ? `${text.slice(0, length)}…` : text;
}
