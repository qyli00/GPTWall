/**
 * PreviewTable Component
 * Shows all text snippets affected by the currently selected policy suggestion.
 */

import { getState, setState } from '../../lib/store.js';
import { getTargets } from '../../lib/privacy-engine.js';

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

  const { prompts, suggestions, currentTransform, posExamples, negExamples } = getState();
  const activeSuggestion = suggestions.find(s => s.id === currentTransform);

  const rows = [];
  for (const prompt of prompts) {
    const targets = getTargets(prompt.graph, activeSuggestion);
    for (const field of targets) {
      const label = getLabel(prompt.title, field, posExamples, negExamples);
      rows.push({ id: prompt.id + field, title: prompt.title, text: prompt.prompt, field, context: prompt.context, label });
    }
  }

  container.innerHTML = `
    <div class="preview-table">
      <div class="preview-toolbar">
        <button class="btn btn-sm" id="btn-back-preview" title="Back">
          <span class="icon">&#8592;</span> Back
        </button>
        <span class="row-count">${rows.length} affected snippets</span>
      </div>
      <table>
        <thead>
          <tr>
            <th>Title</th>
            <th>Text</th>
            <th>Label</th>
          </tr>
        </thead>
        <tbody>
          ${rows.map(row => `
            <tr class="preview-row" data-title="${escapeAttr(row.title)}">
              <td>${esc(row.title)}</td>
              <td>${highlightField(row.text, row.field)}</td>
              <td>
                <select class="label-select" data-field="${escapeAttr(row.field)}" data-title="${escapeAttr(row.title)}">
                  <option value="" ${row.label === '' ? 'selected' : ''}>None</option>
                  <option value="pos" ${row.label === 'pos' ? 'selected' : ''}>Sensitive</option>
                  <option value="neg" ${row.label === 'neg' ? 'selected' : ''}>Non-sensitive</option>
                </select>
              </td>
            </tr>
          `).join('')}
          ${rows.length === 0 ? '<tr><td colspan="3" class="empty-state">No matching snippets.</td></tr>' : ''}
        </tbody>
      </table>
    </div>
  `;

  bindEvents();
}

function bindEvents() {
  if (!container) return;

  container.querySelector('#btn-back-preview')?.addEventListener('click', () => {
    setState({ view: 'list' });
  });

  container.querySelectorAll('.label-select').forEach(select => {
    select.addEventListener('change', (e) => {
      const field = e.target.dataset.field;
      const title = e.target.dataset.title;
      const value = e.target.value;

      let { posExamples, negExamples } = getState();
      posExamples = [...posExamples];
      negExamples = [...negExamples];

      // Remove existing
      posExamples = posExamples.filter(x => x.id !== field || x.prompt !== title);
      negExamples = negExamples.filter(x => x.id !== field || x.prompt !== title);

      if (value === 'pos') posExamples.unshift({ prompt: title, id: field });
      else if (value === 'neg') negExamples.unshift({ prompt: title, id: field });

      setState({ posExamples, negExamples });
    });
  });

  container.querySelectorAll('.preview-row').forEach(row => {
    row.addEventListener('click', (e) => {
      if (e.target.tagName === 'SELECT' || e.target.tagName === 'OPTION') return;
      const title = row.dataset.title;
      const prompt = getState().prompts.find(p => p.title === title);
      if (prompt) setState({ currentPrompt: prompt, view: 'local' });
    });
  });
}

function getLabel(title, field, posExamples, negExamples) {
  if (posExamples.some(p => p.id === field && p.prompt === title)) return 'pos';
  if (negExamples.some(n => n.id === field && n.prompt === title)) return 'neg';
  return '';
}

function highlightField(text, field) {
  const idx = text.toLowerCase().indexOf(field.toLowerCase());
  if (idx === -1) return esc(truncate(text, 150));

  const start = Math.max(idx - 40, 0);
  const end = Math.min(idx + field.length + 100, text.length);
  const prefix = start > 0 ? '...' : '';
  const suffix = end < text.length ? '...' : '';

  return `${prefix}${esc(text.substring(start, idx))}<mark class="ann-predict">${esc(text.substring(idx, idx + field.length))}</mark>${esc(text.substring(idx + field.length, end))}${suffix}`;
}

function esc(str) {
  const div = document.createElement('div');
  div.textContent = str;
  return div.innerHTML;
}

function escapeAttr(str) {
  return (str || '').replace(/"/g, '&quot;').replace(/</g, '&lt;');
}

function truncate(str, len) {
  return str.length > len ? str.slice(0, len) + '...' : str;
}
