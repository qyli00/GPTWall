/**
 * Sidebar Component
 * Right panel with saved policies (top) and suggestions (bottom).
 */

import { getState, setState, addRecord, removeRecord, toggleRecord } from '../../lib/store.js';
import { snowball } from '../../lib/privacy-engine.js';

let container = null;

export function mount(el) {
  container = el;
  render();
}

export function unmount() {
  container = null;
}

export function refresh() {
  render();
}

function render() {
  if (!container) return;
  const { records, suggestions, currentTransform, method, paramValue, mode, context, prompts } = getState();
  const contexts = [...new Set(prompts.map(p => p.context).filter(Boolean))];

  container.innerHTML = `
    <div class="sidebar">
      <!-- Policies Section -->
      <div class="sidebar-section">
        <div class="sidebar-header">
          <span>Policies</span>
          <button class="btn-icon" id="btn-export" title="Export policies">&#8615;</button>
        </div>
        <div class="sidebar-list" id="policy-list">
          ${records.length === 0
            ? '<div class="empty-hint">No policies yet</div>'
            : records.map(rec => renderRecord(rec)).join('')}
        </div>
      </div>

      <!-- Suggestion Builder Section -->
      <div class="sidebar-section">
        <div class="sidebar-header">
          <span>Suggestions</span>
          <div class="sidebar-header-actions">
            <button class="btn-icon" id="btn-generate" title="Generate policy">&#10003;</button>
            <button class="btn-icon" id="btn-clear-suggestions" title="Clear">&#10005;</button>
            <button class="btn-icon" id="btn-update" title="Update suggestions">&#8635;</button>
          </div>
        </div>
        <div class="sidebar-controls">
          <select id="sel-method" class="control-select">
            <option value="" ${!method ? 'selected' : ''}>Method</option>
            <option value="replace" ${method === 'replace' ? 'selected' : ''}>Replace</option>
            <option value="noisify" ${method === 'noisify' ? 'selected' : ''}>Noisify</option>
            <option value="mask" ${method === 'mask' ? 'selected' : ''}>Mask</option>
            <option value="fuzzy" ${method === 'fuzzy' ? 'selected' : ''}>Fuzzy</option>
            <option value="anonymize" ${method === 'anonymize' ? 'selected' : ''}>Anonymize</option>
          </select>
          ${method === 'noisify' ? `<input type="number" class="control-input" id="inp-param" placeholder="Noise range" step="0.1" min="0" max="1" value="${esc(paramValue)}">` : ''}
          ${method === 'replace' ? `<input type="text" class="control-input" id="inp-param" placeholder="Replacement" value="${esc(paramValue)}">` : ''}
          ${method === 'mask' ? `<input type="text" class="control-input" id="inp-param" placeholder="Mask char" maxlength="3" value="${esc(paramValue)}">` : ''}
          <select id="sel-mode" class="control-select">
            <option value="whitelist" ${mode === 'whitelist' ? 'selected' : ''}>Whitelist</option>
            <option value="blacklist" ${mode === 'blacklist' ? 'selected' : ''}>Blacklist</option>
          </select>
        </div>
        <div class="sidebar-list" id="suggestion-list">
          ${suggestions.length === 0
            ? '<div class="empty-hint">Mark text as sensitive to generate suggestions</div>'
            : suggestions.map(sug => renderSuggestion(sug, currentTransform)).join('')}
        </div>
      </div>
    </div>
  `;

  bindEvents();
}

function renderRecord(rec) {
  const typeField = rec.fields.find(f => f.type === 'type');
  const typeName = typeField ? typeField.label : 'custom';
  const paramText = rec.param && rec.method !== 'anonymize'
    ? ` with ${rec.method === 'noisify' ? 'noise range ' : ''}${esc(String(rec.param))}`
    : '';

  return `
    <div class="policy-card ${rec.done ? '' : 'policy-disabled'}" data-id="${rec.id}">
      <div class="policy-summary">
        <span class="policy-method">${esc(rec.method)}</span>
        <span class="policy-type">${esc(typeName)}</span>
        information${paramText}
      </div>
      <div class="policy-actions">
        ${rec.done
          ? `<button class="btn-icon btn-undo" data-id="${rec.id}" title="Undo">&#9100;</button>`
          : `<button class="btn-icon btn-redo" data-id="${rec.id}" title="Redo">&#9654;</button>`}
        <button class="btn-icon btn-edit" data-id="${rec.id}" title="Edit">&#9998;</button>
        <button class="btn-icon btn-delete" data-id="${rec.id}" title="Delete">&#10005;</button>
      </div>
    </div>
  `;
}

function renderSuggestion(sug, activeId) {
  const fieldsHtml = sug.fields.map(f => {
    if (f.type === 'type') return `<span class="field-type">${esc(f.label)}</span>`;
    if (f.type === 'label_pos') return `<span class="field-denylist">${f.data.map(d => esc(d.val)).join(', ')}</span>`;
    if (f.type === 'label_neg') return ` except <span class="field-allowlist">${f.data.map(d => esc(d.val)).join(', ')}</span>`;
    return '';
  }).join(' ');

  const method = getState().method;
  const methodLabel = method || '';

  return `
    <div class="suggestion-item ${sug.id === activeId ? 'active' : ''}" data-id="${sug.id}">
      ${methodLabel ? `<span class="suggestion-method">${esc(methodLabel)}</span> ` : ''}${fieldsHtml}
    </div>
  `;
}

function bindEvents() {
  if (!container) return;

  // Method change
  container.querySelector('#sel-method')?.addEventListener('change', (e) => {
    setState({ method: e.target.value, paramValue: '' });
    render();
  });

  // Param change
  container.querySelector('#inp-param')?.addEventListener('input', (e) => {
    setState({ paramValue: e.target.value });
  });

  // Mode change
  container.querySelector('#sel-mode')?.addEventListener('change', (e) => {
    setState({ mode: e.target.value });
  });

  // Export
  container.querySelector('#btn-export')?.addEventListener('click', exportPolicies);

  // Generate policy
  container.querySelector('#btn-generate')?.addEventListener('click', generatePolicy);

  // Clear suggestions
  container.querySelector('#btn-clear-suggestions')?.addEventListener('click', () => {
    setState({ posExamples: [], negExamples: [], suggestions: [], view: 'list' });
    render();
  });

  // Update suggestions
  container.querySelector('#btn-update')?.addEventListener('click', () => {
    const { prompts, posExamples, negExamples, suggestions, currentTransform } = getState();
    const active = suggestions.find(s => s.id === currentTransform);
    const paramsList = snowball(prompts, posExamples, negExamples, active);
    setState({ suggestions: paramsList.map((p, i) => ({ id: Date.now() + i, fields: p })) });
    render();
  });

  // Suggestion click
  container.querySelectorAll('.suggestion-item').forEach(el => {
    el.addEventListener('click', () => {
      const id = parseInt(el.dataset.id);
      setState({ currentTransform: id, view: 'preview' });
    });
  });

  // Policy actions
  container.querySelectorAll('.btn-undo').forEach(el => {
    el.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleRecord(parseInt(el.dataset.id), false);
      render();
    });
  });

  container.querySelectorAll('.btn-redo').forEach(el => {
    el.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleRecord(parseInt(el.dataset.id), true);
      render();
    });
  });

  container.querySelectorAll('.btn-delete').forEach(el => {
    el.addEventListener('click', (e) => {
      e.stopPropagation();
      removeRecord(parseInt(el.dataset.id));
      render();
    });
  });

  container.querySelectorAll('.btn-edit').forEach(el => {
    el.addEventListener('click', (e) => {
      e.stopPropagation();
      const id = parseInt(el.dataset.id);
      const { records } = getState();
      const record = records.find(r => r.id === id);
      if (!record) return;

      setState({
        suggestions: [{ id: Date.now(), fields: record.fields }],
        method: record.method,
        paramValue: record.param || '',
        context: record.context || [],
        posExamples: record.examples?.pos || [],
        negExamples: record.examples?.neg || [],
      });
      removeRecord(id);
      render();
    });
  });
}

function generatePolicy() {
  const { currentTransform, suggestions, method, paramValue, mode, context, posExamples, negExamples } = getState();
  if (!currentTransform) return;

  const suggestion = suggestions.find(s => s.id === currentTransform);
  if (!suggestion) return;

  addRecord({
    id: Date.now(),
    fields: suggestion.fields,
    method: method || 'anonymize',
    param: paramValue,
    context: context,
    mode: mode,
    done: true,
    examples: { pos: [...posExamples], neg: [...negExamples] },
  });

  setState({
    currentTransform: null,
    suggestions: [],
    method: '',
    paramValue: '',
    context: [],
    posExamples: [],
    negExamples: [],
    view: 'list',
  });

  render();
}

function exportPolicies() {
  const { records, uuid } = getState();
  const content = JSON.stringify({ policy: records }, null, 2);
  const blob = new Blob([content], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${uuid}.json`;
  a.click();
  URL.revokeObjectURL(url);
}

function esc(str) {
  const div = document.createElement('div');
  div.textContent = str || '';
  return div.innerHTML;
}
