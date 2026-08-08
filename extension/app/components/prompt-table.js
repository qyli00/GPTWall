/**
 * PromptTable Component
 * Renders a paginated, searchable table of prompts.
 */

import { getState, setState, loadDataset } from '../../lib/store.js';
import { extractGraph } from '../../lib/backend.js';

const PAGE_SIZE = 50;
let currentPage = 0;
let filterText = '';
let container = null;
let filterTimeout = null;

export function mount(el) {
  container = el;
  render();
}

export function unmount() {
  if (filterTimeout) clearTimeout(filterTimeout);
  filterTimeout = null;
  container = null;
}

function getFilteredRows() {
  const { prompts } = getState();
  if (!filterText) return prompts;
  const lower = filterText.toLowerCase();
  return prompts.filter(p =>
    p.title.toLowerCase().includes(lower) ||
    p.prompt.toLowerCase().includes(lower) ||
    p.user.toLowerCase().includes(lower) ||
    (p.context && p.context.toLowerCase().includes(lower))
  );
}

function render() {
  if (!container) return;

  const rows = getFilteredRows();
  const totalPages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  if (currentPage >= totalPages) currentPage = totalPages - 1;
  const pageRows = rows.slice(currentPage * PAGE_SIZE, (currentPage + 1) * PAGE_SIZE);

  container.innerHTML = `
    <div class="prompt-table">
      <div class="table-toolbar">
        <button class="btn btn-primary" id="btn-load">Load Dataset</button>
        <input type="file" id="file-input" accept=".json" style="display:none">
        <input type="text" class="search-input" placeholder="Search prompts..." value="${escapeAttr(filterText)}">
        <span class="row-count">${rows.length} prompts</span>
      </div>
      <table>
        <thead>
          <tr>
            <th class="col-user">User</th>
            <th class="col-content">Content</th>
            <th class="col-context">Context</th>
            <th class="col-time">Time</th>
          </tr>
        </thead>
        <tbody>
          ${pageRows.map(row => `
            <tr class="prompt-row" data-title="${escapeAttr(row.title)}">
              <td class="col-user">${esc(row.user)}</td>
              <td class="col-content">
                <span class="content-title">${esc(row.title)}</span>
                <span class="content-body">${esc(truncate(row.prompt, 120))}</span>
              </td>
              <td class="col-context">${esc(row.context || '')}</td>
              <td class="col-time">${esc(row.timestamp || '')}</td>
            </tr>
          `).join('')}
          ${pageRows.length === 0 ? '<tr><td colspan="4" class="empty-state">No prompts loaded. Click "Load Dataset" to begin.</td></tr>' : ''}
        </tbody>
      </table>
      <div class="pagination">
        <button class="btn btn-sm" id="btn-prev" ${currentPage === 0 ? 'disabled' : ''}>Prev</button>
        <span>Page ${currentPage + 1} of ${totalPages}</span>
        <button class="btn btn-sm" id="btn-next" ${currentPage >= totalPages - 1 ? 'disabled' : ''}>Next</button>
      </div>
    </div>
  `;

  bindEvents();
}

function bindEvents() {
  if (!container) return;

  // Load button
  const btnLoad = container.querySelector('#btn-load');
  const fileInput = container.querySelector('#file-input');
  btnLoad?.addEventListener('click', () => fileInput?.click());
  fileInput?.addEventListener('change', handleFileLoad);

  // Search
  const searchInput = container.querySelector('.search-input');
  searchInput?.addEventListener('input', (e) => {
    if (filterTimeout) clearTimeout(filterTimeout);
    filterTimeout = setTimeout(() => {
      filterText = e.target.value;
      currentPage = 0;
      render();
    }, 300);
  });

  // Row click
  container.querySelectorAll('.prompt-row').forEach(row => {
    row.addEventListener('click', () => {
      const title = row.dataset.title;
      const prompt = getState().prompts.find(p => p.title === title);
      if (prompt) {
        setState({ currentPrompt: prompt, view: 'local' });
      }
    });
  });

  // Pagination
  container.querySelector('#btn-prev')?.addEventListener('click', () => {
    if (currentPage > 0) { currentPage--; render(); }
  });
  container.querySelector('#btn-next')?.addEventListener('click', () => {
    const totalPages = Math.ceil(getFilteredRows().length / PAGE_SIZE);
    if (currentPage < totalPages - 1) { currentPage++; render(); }
  });
}

async function handleFileLoad(e) {
  const file = e.target.files[0];
  if (!file) return;

  const reader = new FileReader();
  reader.onload = async (evt) => {
    try {
      const data = JSON.parse(evt.target.result);
      // Auto-extract entity graphs for entries missing them
      for (const entry of data) {
        if (!entry.graph || !entry.graph.nodes || entry.graph.nodes.length === 0) {
          entry.graph = await extractGraph(entry.prompt || '');
        }
      }
      loadDataset(data);
      render();
    } catch (err) {
      alert('Invalid JSON file: ' + err.message);
    }
  };
  reader.readAsText(file);
  e.target.value = '';
}

function esc(str) {
  const div = document.createElement('div');
  div.textContent = str;
  return div.innerHTML;
}

function escapeAttr(str) {
  return str.replace(/"/g, '&quot;').replace(/</g, '&lt;');
}

function truncate(str, len) {
  return str.length > len ? str.slice(0, len) + '...' : str;
}
