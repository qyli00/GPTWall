/** Candidate coverage review with real before/after transformations. */

import { getState, setState } from '../../lib/store.js';
import { applyPolicyPreview, snowball } from '../../lib/privacy-engine.js';

let container = null;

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
  const candidate = active ? {
    ...active,
    method: state.method || 'anonymize',
    param: state.paramValue,
    context: state.context,
  } : null;
  const rows = [];

  if (candidate) {
    for (const prompt of state.prompts) {
      const preview = applyPolicyPreview(prompt.prompt, prompt.graph, candidate, prompt);
      if (preview.replacements.length > 0) rows.push({ prompt, preview });
    }
  }
  const replacementCount = rows.reduce((sum, row) => sum + row.preview.replacements.length, 0);

  container.innerHTML = `
    <section class="preview-table">
      <div class="page-heading">
        <div>
          <p class="page-eyebrow">Coverage test</p>
          <h2>Review what would leave the browser</h2>
          <p>Compare original and transformed prompts. Mark incorrect matches as allowed, or missed intent as sensitive, then update the candidate.</p>
        </div>
      </div>

      <div class="preview-toolbar">
        <button class="btn btn-sm" id="btn-back-preview"><span aria-hidden="true">←</span> Continue annotating</button>
        <button class="btn btn-sm" id="btn-update-preview" ${active ? '' : 'disabled'}><span aria-hidden="true">↻</span> Update from feedback</button>
        <span class="preview-summary"><strong>${replacementCount}</strong> transformations across <strong>${rows.length}</strong> prompts</span>
      </div>

      ${!active ? '<div class="empty-hint">Choose a candidate policy in the studio to preview its effects.</div>' : ''}
      ${active && rows.length === 0 ? '<div class="empty-hint">This candidate does not match the current dataset. Add another sensitive example or widen its context.</div>' : ''}
      <div class="preview-grid">
        ${rows.map(({ prompt, preview }) => renderPreviewCard(prompt, preview, state.posExamples, state.negExamples)).join('')}
      </div>
    </section>
  `;

  bindEvents();
}

function renderPreviewCard(prompt, preview, posExamples, negExamples) {
  return `
    <article class="preview-card">
      <header class="preview-card-header">
        <div class="preview-card-title">
          <strong>${esc(prompt.title)}</strong>
          <small>${esc(prompt.context || 'All contexts')} · ${preview.replacements.length} change${preview.replacements.length === 1 ? '' : 's'}</small>
        </div>
        <button class="btn btn-sm btn-ghost btn-open-prompt" data-prompt-id="${escapeAttr(prompt.id)}">Open prompt</button>
      </header>
      <div class="preview-diff">
        <span class="diff-label">Original</span>
        <p class="diff-text before">${highlightTokens(prompt.prompt, preview.replacements.map(item => item.original), 'diff-removed')}</p>
        <span class="diff-label">Sent to the model</span>
        <p class="diff-text">${highlightTokens(preview.transformed, preview.replacements.map(item => item.replacement), 'diff-added')}</p>
      </div>
      <div class="preview-label-list">
        ${preview.replacements.map(item => {
          const label = getLabel(prompt, item.original, posExamples, negExamples);
          return `<label class="preview-label-row">
            <span><strong>${esc(item.original)}</strong><small>${esc(item.type)} → ${esc(item.replacement)}</small></span>
            <select class="label-select" data-field="${escapeAttr(item.original)}" data-prompt-id="${escapeAttr(prompt.id)}">
              <option value="" ${label === '' ? 'selected' : ''}>Unreviewed</option>
              <option value="pos" ${label === 'pos' ? 'selected' : ''}>Protect</option>
              <option value="neg" ${label === 'neg' ? 'selected' : ''}>Allow</option>
            </select>
          </label>`;
        }).join('')}
      </div>
    </article>
  `;
}

function bindEvents() {
  if (!container) return;
  container.querySelector('#btn-back-preview')?.addEventListener('click', () => {
    setState({ view: getState().currentPrompt ? 'local' : 'list' });
  });
  container.querySelector('#btn-update-preview')?.addEventListener('click', refineCandidate);

  container.querySelectorAll('.label-select').forEach(select => {
    select.addEventListener('change', event => {
      const { field, promptId } = event.target.dataset;
      const prompt = getState().prompts.find(item => item.id === promptId);
      if (!prompt) return;
      const example = { promptId, prompt: prompt.title, id: field };
      let { posExamples, negExamples } = getState();
      posExamples = posExamples.filter(item => !sameExample(item, example));
      negExamples = negExamples.filter(item => !sameExample(item, example));
      if (event.target.value === 'pos') posExamples = [example, ...posExamples];
      if (event.target.value === 'neg') negExamples = [example, ...negExamples];
      setState({ posExamples, negExamples });
    });
  });

  container.querySelectorAll('.btn-open-prompt').forEach(button => {
    button.addEventListener('click', () => {
      const prompt = getState().prompts.find(item => item.id === button.dataset.promptId);
      if (prompt) setState({ currentPrompt: prompt, view: 'local' });
    });
  });
}

function refineCandidate() {
  const { prompts, posExamples, negExamples, suggestions, currentTransform } = getState();
  const active = suggestions.find(suggestion => suggestion.id === currentTransform);
  const paramsList = snowball(prompts, posExamples, negExamples, active);
  const createdAt = Date.now();
  const nextSuggestions = paramsList.map((fields, index) => ({ id: createdAt + index, fields }));
  setState({
    suggestions: nextSuggestions,
    currentTransform: nextSuggestions[0]?.id || null,
  });
  render();
  showToast(nextSuggestions.length ? 'Candidate updated from your feedback.' : 'Add a sensitive example to continue.');
}

function getLabel(prompt, field, posExamples, negExamples) {
  const candidate = { promptId: prompt.id, prompt: prompt.title, id: field };
  if (posExamples.some(item => sameExample(item, candidate))) return 'pos';
  if (negExamples.some(item => sameExample(item, candidate))) return 'neg';
  return '';
}

function sameExample(left, right) {
  const samePrompt = left.promptId && right.promptId
    ? left.promptId === right.promptId
    : left.prompt === right.prompt;
  return samePrompt && left.id === right.id;
}

function highlightTokens(text, tokens, className) {
  const ranges = [];
  const input = String(text || '');
  for (const token of [...new Set(tokens)].sort((a, b) => b.length - a.length)) {
    const query = token.toLocaleLowerCase();
    const haystack = input.toLocaleLowerCase();
    let index = 0;
    while (query && (index = haystack.indexOf(query, index)) !== -1) {
      if (!ranges.some(range => index < range.end && index + token.length > range.start)) {
        ranges.push({ start: index, end: index + token.length });
      }
      index += Math.max(token.length, 1);
    }
  }
  ranges.sort((a, b) => a.start - b.start);
  let cursor = 0;
  let html = '';
  for (const range of ranges) {
    html += escHtml(input.slice(cursor, range.start));
    html += `<span class="${className}">${escHtml(input.slice(range.start, range.end))}</span>`;
    cursor = range.end;
  }
  return html + escHtml(input.slice(cursor));
}

function showToast(message) {
  const region = document.getElementById('toast-region');
  if (!region) return;
  const toast = document.createElement('div');
  toast.className = 'toast';
  toast.textContent = message;
  region.appendChild(toast);
  setTimeout(() => toast.remove(), 3000);
}

function esc(value) {
  const div = document.createElement('div');
  div.textContent = String(value || '');
  return div.innerHTML;
}
function escHtml(value) { return String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }
function escapeAttr(value) { return esc(value).replace(/"/g, '&quot;'); }
