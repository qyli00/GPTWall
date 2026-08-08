/** Collapsible policy studio: author candidates, preview, save, and manage. */

import {
  getState,
  setState,
  addRecord,
  updateRecord,
  removeRecord,
  toggleRecord,
} from '../../lib/store.js';
import {
  describePolicy,
  getPolicyCoverage,
  snowball,
} from '../../lib/privacy-engine.js';

let container = null;
let activeTab = 'author';

const METHODS = [
  ['anonymize', 'Anonymize', 'Typed aliases; strong default'],
  ['mask', 'Mask', 'Hide characters, keep format'],
  ['replace', 'Replace', 'Use a fixed safe substitute'],
  ['noisify', 'Noisify', 'Perturb numeric values'],
  ['fuzzy', 'Generalize', 'Keep only coarse meaning'],
];

export function mount(element) {
  container = element;
  render();
}

export function unmount() { container = null; }
export function refresh() { render(); }

function render() {
  if (!container) return;
  const state = getState();
  const active = state.suggestions.find(suggestion => suggestion.id === state.currentTransform);
  const activePolicy = active ? draftPolicy(active, state) : null;
  const contexts = collectContextOptions(state.prompts);
  const isCollapsed = state.sidebarCollapsed;

  container.innerHTML = `
    <div class="sidebar">
      <div class="sidebar-topbar">
        <div class="sidebar-title">
          <span class="sidebar-title-mark" aria-hidden="true">P</span>
          <span>
            <strong>Policy studio</strong>
            <small>${state.editingRecordId ? 'Editing an existing policy' : 'Turn examples into enforceable rules'}</small>
          </span>
        </div>
        <span class="collapsed-policy-count">${state.records.length}</span>
        <button class="btn-icon" id="btn-collapse-sidebar" title="${isCollapsed ? 'Expand policy studio' : 'Minimize policy studio'}" aria-label="${isCollapsed ? 'Expand policy studio' : 'Minimize policy studio'}">
          ${isCollapsed ? '&#8249;' : '&#8250;'}
        </button>
      </div>

      <div class="sidebar-rail-actions" aria-label="Collapsed policy actions">
        <button class="rail-button" id="rail-author" title="Build a policy">＋</button>
        <button class="rail-button" id="rail-policies" title="${state.records.length} saved policies">${state.records.length}</button>
        <button class="rail-button" id="rail-export" title="Export policies">⇩</button>
      </div>

      <div class="sidebar-body">
        <div class="sidebar-tabs" role="tablist">
          <button class="sidebar-tab ${activeTab === 'author' ? 'is-active' : ''}" id="tab-author" role="tab">Build policy</button>
          <button class="sidebar-tab ${activeTab === 'policies' ? 'is-active' : ''}" id="tab-policies" role="tab">Saved · ${state.records.length}</button>
        </div>

        ${activeTab === 'author'
          ? renderAuthoring(state, activePolicy, contexts)
          : renderPolicies(state)}
      </div>
    </div>
  `;

  bindCommonEvents();
  if (activeTab === 'author') bindAuthoringEvents();
  else bindPolicyEvents();
}

function renderAuthoring(state, activePolicy, contexts) {
  const protectCount = state.posExamples.length;
  const allowCount = state.negExamples.length;
  const canSave = Boolean(activePolicy && state.method);
  return `
    <div class="sidebar-scroll">
      <section class="studio-section">
        <div class="studio-section-heading">
          <strong>1 · Examples</strong>
          <span>${protectCount} protect · ${allowCount} allow</span>
        </div>
        ${protectCount
          ? `<div class="annotation-counts">
              <span class="annotation-count sensitive">${protectCount} sensitive</span>
              <span class="annotation-count allowed">${allowCount} exceptions</span>
            </div>`
          : '<div class="empty-hint">Open a prompt and select sensitive text to generate candidates.</div>'}
      </section>

      <section class="studio-section">
        <div class="studio-section-heading">
          <strong>2 · Candidate scope</strong>
          ${state.suggestions.length ? `<span>${state.suggestions.length} options</span>` : ''}
        </div>
        <div class="suggestion-list">
          ${state.suggestions.length
            ? state.suggestions.map(suggestion => renderSuggestion(suggestion, state)).join('')
            : '<div class="empty-hint">Candidates will appear after the first sensitive example.</div>'}
        </div>
      </section>

      <section class="studio-section">
        <div class="studio-section-heading"><strong>3 · Protection method</strong><span>What the model receives</span></div>
        <div class="method-grid">
          ${METHODS.map(([value, label, help]) => `
            <button class="method-card ${state.method === value ? 'is-active' : ''}" data-method="${value}">
              <strong>${label}</strong><small>${help}</small>
            </button>
          `).join('')}
        </div>
        ${renderMethodParameter(state.method, state.paramValue)}
      </section>

      <section class="studio-section">
        <div class="studio-section-heading"><strong>4 · Only when present</strong><span>${state.context.length ? `${state.context.length} conditions` : 'No condition'}</span></div>
        ${contexts.length
          ? `<div class="context-options">
              ${contexts.map(context => `
                <label class="check-chip">
                  <input type="checkbox" class="context-check" value="${escapeAttr(context)}" ${state.context.includes(context) ? 'checked' : ''}>
                  <span>${esc(context)}</span>
                </label>
              `).join('')}
            </div>
            <span class="field-help">Optional co-occurring data types. Leave all unchecked to apply everywhere.</span>`
          : '<span class="field-help">No other semantic types were found, so the policy applies everywhere.</span>'}
      </section>

      <section class="studio-section">
        <label class="field-label" for="policy-note">Rationale <span style="font-weight:400;color:var(--ink-muted)">optional</span></label>
        <textarea id="policy-note" class="control-textarea" placeholder="Why this data needs protection…">${esc(state.policyNote)}</textarea>
        <span class="field-help">Saved with the policy to make later audits and edits easier.</span>
      </section>
    </div>

    <div class="studio-footer">
      <div class="studio-footer-actions">
        <button class="btn" id="btn-preview-policy" ${activePolicy ? '' : 'disabled'}>Preview</button>
        <button class="btn btn-primary" id="btn-save-policy" ${canSave ? '' : 'disabled'}>${state.editingRecordId ? 'Save changes' : 'Activate policy'}</button>
        ${state.editingRecordId ? '<button class="btn btn-danger-ghost" id="btn-cancel-edit">Cancel</button>' : ''}
      </div>
      <span class="save-help">${activePolicy ? esc(describePolicy(activePolicy)) : 'Select a candidate to continue'}</span>
    </div>
  `;
}

function renderMethodParameter(method, value) {
  if (method === 'replace') {
    return `<div style="margin-top:9px"><label class="field-label" for="inp-param">Safe substitute</label><input class="control-input" id="inp-param" value="${escapeAttr(value)}" placeholder="e.g. Example Company"><span class="field-help">Blank uses a typed synthetic placeholder.</span></div>`;
  }
  if (method === 'mask') {
    return `<div style="margin-top:9px"><label class="field-label" for="inp-param">Mask character</label><input class="control-input" id="inp-param" value="${escapeAttr(value)}" maxlength="2" placeholder="•"><span class="field-help">Punctuation and spacing remain visible.</span></div>`;
  }
  if (method === 'noisify') {
    return `<div style="margin-top:9px"><label class="field-label" for="inp-param">Noise scale (%)</label><input type="number" class="control-input" id="inp-param" value="${escapeAttr(value || '10')}" min="1" max="100" step="1"><span class="field-help">Larger values improve concealment but reduce numeric utility.</span></div>`;
  }
  return '';
}

function renderSuggestion(suggestion, state) {
  const policy = draftPolicy(suggestion, state);
  const coverage = getPolicyCoverage(state.prompts, policy);
  const typeField = suggestion.fields.find(field => field.type === 'type');
  const valueField = suggestion.fields.find(field => field.type === 'label_pos');
  const exceptionCount = suggestion.fields
    .filter(field => field.type === 'label_neg')
    .reduce((count, field) => count + (field.data?.length || 0), 0);
  const title = typeField?.label || `${valueField?.data?.length || 0} selected value${valueField?.data?.length === 1 ? '' : 's'}`;
  const description = typeField
    ? `Matches ${typeField.data.filter(item => item.label !== 'neg').map(item => humanize(item.val)).join(', ')}`
    : `Matches only ${valueField?.data?.map(item => `“${item.val}”`).join(', ') || 'your examples'}`;

  return `
    <div class="suggestion-item ${suggestion.id === state.currentTransform ? 'active' : ''}" data-id="${suggestion.id}" role="radio" aria-checked="${suggestion.id === state.currentTransform}">
      <div class="suggestion-title">
        <span>${esc(title)}</span>
        <input type="radio" name="candidate" tabindex="-1" ${suggestion.id === state.currentTransform ? 'checked' : ''}>
      </div>
      <div class="suggestion-description">${esc(description)}</div>
      <div class="suggestion-metrics">
        <span class="metric-chip">${coverage.targetCount} fields</span>
        <span class="metric-chip">${coverage.promptCount} prompts</span>
        <span class="metric-chip">${coverage.typeCount} types</span>
        ${exceptionCount ? `<span class="metric-chip">${exceptionCount} exceptions</span>` : ''}
      </div>
    </div>
  `;
}

function renderPolicies(state) {
  return `
    <div class="sidebar-scroll">
      <div class="studio-section" style="display:flex;gap:8px">
        <button class="btn btn-block" id="btn-export">Export JSON</button>
      </div>
      <div class="policy-list">
        ${state.records.length
          ? state.records.map(record => renderRecord(record, state.prompts)).join('')
          : '<div class="empty-hint">No policies yet. Build one from annotated examples.</div>'}
      </div>
    </div>
  `;
}

export function renderRecord(record, prompts) {
  const coverage = getPolicyCoverage(prompts, record);
  return `
    <article class="policy-card ${record.done ? '' : 'policy-disabled'}" data-id="${record.id}">
      <div class="policy-card-main">
        <input type="checkbox" class="policy-toggle" data-id="${record.id}" ${record.done ? 'checked' : ''} aria-label="Enable policy">
        <div class="policy-summary">
          <strong>${esc(describePolicy(record))}</strong>
          <small>${coverage.targetCount} fields across ${coverage.promptCount} prompts${record.context?.length ? ` · ${esc(record.context.join(', '))}` : ' · all contexts'}</small>
          ${record.note ? `<div class="policy-note">${esc(record.note)}</div>` : ''}
        </div>
        <div class="policy-actions">
          <button class="btn-icon btn-edit" data-id="${record.id}" title="Edit policy">✎</button>
          <button class="btn-icon btn-delete" data-id="${record.id}" title="Delete policy">×</button>
        </div>
      </div>
    </article>
  `;
}

function bindCommonEvents() {
  container.querySelector('#btn-collapse-sidebar')?.addEventListener('click', () => {
    setState({ sidebarCollapsed: !getState().sidebarCollapsed });
    render();
  });
  container.querySelector('#tab-author')?.addEventListener('click', () => { activeTab = 'author'; render(); });
  container.querySelector('#tab-policies')?.addEventListener('click', () => { activeTab = 'policies'; render(); });
  container.querySelector('#rail-author')?.addEventListener('click', expandToAuthor);
  container.querySelector('#rail-policies')?.addEventListener('click', () => {
    activeTab = 'policies';
    setState({ sidebarCollapsed: false });
    render();
  });
  container.querySelector('#rail-export')?.addEventListener('click', exportPolicies);
}

function bindAuthoringEvents() {
  container.querySelectorAll('.suggestion-item').forEach(item => {
    item.addEventListener('click', () => {
      setState({ currentTransform: Number(item.dataset.id) });
      render();
    });
  });
  container.querySelectorAll('.method-card').forEach(button => {
    button.addEventListener('click', () => {
      const nextMethod = button.dataset.method;
      setState({ method: nextMethod, paramValue: nextMethod === 'noisify' ? '10' : '' });
      render();
    });
  });
  container.querySelector('#inp-param')?.addEventListener('input', event => {
    setState({ paramValue: event.target.value });
  });
  container.querySelectorAll('.context-check').forEach(checkbox => {
    checkbox.addEventListener('change', () => {
      const context = [...container.querySelectorAll('.context-check:checked')].map(input => input.value);
      setState({ context });
      render();
    });
  });
  container.querySelector('#policy-note')?.addEventListener('input', event => {
    setState({ policyNote: event.target.value });
  });
  container.querySelector('#btn-preview-policy')?.addEventListener('click', () => setState({ view: 'preview' }));
  container.querySelector('#btn-save-policy')?.addEventListener('click', savePolicy);
  container.querySelector('#btn-cancel-edit')?.addEventListener('click', resetDraft);
}

function bindPolicyEvents() {
  container.querySelector('#btn-export')?.addEventListener('click', exportPolicies);
  container.querySelectorAll('.policy-toggle').forEach(input => {
    input.addEventListener('change', () => toggleRecord(Number(input.dataset.id), input.checked));
  });
  container.querySelectorAll('.btn-edit').forEach(button => {
    button.addEventListener('click', () => editPolicy(Number(button.dataset.id)));
  });
  container.querySelectorAll('.btn-delete').forEach(button => {
    button.addEventListener('click', () => {
      const id = Number(button.dataset.id);
      const record = getState().records.find(item => item.id === id);
      if (record && confirm(`Delete “${describePolicy(record)}”?`)) removeRecord(id);
    });
  });
}

function savePolicy() {
  const state = getState();
  const suggestion = state.suggestions.find(item => item.id === state.currentTransform);
  if (!suggestion) return;
  const record = {
    fields: suggestion.fields,
    method: state.method || 'anonymize',
    param: state.paramValue,
    context: state.context,
    note: state.policyNote,
    done: true,
    examples: { pos: [...state.posExamples], neg: [...state.negExamples] },
  };

  if (state.editingRecordId) updateRecord(state.editingRecordId, record);
  else addRecord({ ...record, id: Date.now() });
  showToast(state.editingRecordId ? 'Policy changes saved.' : 'Policy activated and ready for prompt protection.');
  activeTab = 'policies';
  resetDraft();
}

function editPolicy(id) {
  const record = getState().records.find(item => item.id === id);
  if (!record) return;
  const suggestionId = Date.now();
  activeTab = 'author';
  setState({
    suggestions: [{ id: suggestionId, fields: record.fields }],
    currentTransform: suggestionId,
    method: record.method,
    paramValue: record.param || '',
    context: record.context || [],
    policyNote: record.note || '',
    posExamples: record.examples?.pos || [],
    negExamples: record.examples?.neg || [],
    editingRecordId: id,
  });
  render();
}

function resetDraft() {
  setState({
    currentTransform: null,
    suggestions: [],
    method: 'anonymize',
    paramValue: '',
    context: [],
    policyNote: '',
    posExamples: [],
    negExamples: [],
    editingRecordId: null,
    view: 'list',
  });
  render();
}

function draftPolicy(suggestion, state) {
  return {
    ...suggestion,
    method: state.method || 'anonymize',
    param: state.paramValue,
    context: state.context,
    note: state.policyNote,
  };
}

function expandToAuthor() {
  activeTab = 'author';
  setState({ sidebarCollapsed: false });
  render();
}

function exportPolicies() {
  const { records, uuid } = getState();
  const blob = new Blob([JSON.stringify({ version: 1, exportedAt: new Date().toISOString(), policies: records }, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `gptwall-policies-${uuid}.json`;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  showToast(`Exported ${records.length} polic${records.length === 1 ? 'y' : 'ies'}.`);
}

function showToast(message) {
  const region = document.getElementById('toast-region');
  if (!region) return;
  const toast = document.createElement('div');
  toast.className = 'toast';
  toast.textContent = message;
  region.appendChild(toast);
  setTimeout(() => toast.remove(), 3200);
}

function humanize(value) { return String(value || '').replace(/[_-]+/g, ' '); }
function collectContextOptions(prompts) {
  const counts = new Map();
  for (const prompt of prompts) {
    for (const node of Array.isArray(prompt?.graph?.nodes) ? prompt.graph.nodes : []) {
      if (!node?.type) continue;
      counts.set(node.type, (counts.get(node.type) || 0) + 1);
    }
  }
  return [...counts.entries()]
    .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
    .slice(0, 18)
    .map(([type]) => type);
}
function esc(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}
function escapeAttr(value) { return esc(value).replace(/"/g, '&quot;'); }
