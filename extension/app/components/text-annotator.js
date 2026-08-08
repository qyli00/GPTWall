/** Text annotation workspace for positive (protect) and negative (allow) examples. */

import { getState, setState } from '../../lib/store.js';
import { snowball, getTargets } from '../../lib/privacy-engine.js';

let container = null;
let selectionData = '';

export function mount(element) {
  container = element;
  render();
}

export function unmount() {
  selectionData = '';
  container = null;
}

function render() {
  if (!container) return;
  const { currentPrompt, posExamples, negExamples, suggestions, currentTransform, records } = getState();
  if (!currentPrompt) {
    setState({ view: 'list' });
    return;
  }

  const promptPos = posExamples.filter(exampleMatchesPrompt(currentPrompt));
  const promptNeg = negExamples.filter(exampleMatchesPrompt(currentPrompt));
  const annotatedHtml = buildAnnotatedHtml(
    currentPrompt.prompt,
    currentPrompt,
    posExamples,
    negExamples,
    suggestions,
    currentTransform,
    records,
  );

  container.innerHTML = `
    <section class="annotator">
      <div class="page-heading">
        <div>
          <p class="page-eyebrow">Teach by example</p>
          <h2>What should GPTWall protect here?</h2>
          <p>Select the smallest meaningful phrase. Mark it sensitive to expand coverage, or allowed to teach an exception.</p>
        </div>
      </div>

      <div class="annotator-toolbar">
        <button class="btn btn-sm" id="btn-back-to-list"><span aria-hidden="true">←</span> Prompt library</button>
        <div class="annotator-actions">
          <span class="selection-hint" id="selection-hint">Select text below to label it</span>
          <button class="btn btn-sensitive" id="btn-mark-pos" disabled><span aria-hidden="true">●</span> Protect</button>
          <button class="btn btn-safe" id="btn-mark-neg" disabled><span aria-hidden="true">✓</span> Allow</button>
          <button class="btn btn-sm" id="btn-clear-mark" disabled>Remove label</button>
          ${(posExamples.length || negExamples.length) ? '<button class="btn btn-sm btn-danger-ghost" id="btn-reset-examples">Reset examples</button>' : ''}
        </div>
      </div>

      <article class="annotator-card">
        <header class="annotator-header">
          <div>
            <h3>${esc(currentPrompt.title)}</h3>
            <div class="annotator-meta">
              ${currentPrompt.context ? `<span class="context-tag">${esc(currentPrompt.context)}</span>` : ''}
              ${currentPrompt.user ? `<span class="selection-hint">${esc(currentPrompt.user)}</span>` : ''}
            </div>
          </div>
          <div class="annotation-counts">
            <span class="annotation-count sensitive">${promptPos.length} protected</span>
            <span class="annotation-count allowed">${promptNeg.length} allowed</span>
          </div>
        </header>
        <div class="annotator-body" id="annotator-text" tabindex="0">${annotatedHtml}</div>
        <footer class="annotation-legend" aria-label="Annotation legend">
          <span class="legend-item"><span class="legend-swatch sensitive"></span>Your sensitive examples</span>
          <span class="legend-item"><span class="legend-swatch allowed"></span>Your allowed exceptions</span>
          <span class="legend-item"><span class="legend-swatch predicted"></span>Candidate policy coverage</span>
          <span class="legend-item"><span class="legend-swatch active"></span>Active policy coverage</span>
        </footer>
      </article>
    </section>
  `;

  bindEvents();
}

export function buildAnnotatedHtml(text, prompt, posExamples, negExamples, suggestions, currentTransform, records) {
  const spans = [];

  for (const record of records) {
    if (!record.done) continue;
    for (const value of getTargets(prompt.graph, record, prompt.prompt)) {
      spans.push({ text: value, cls: 'effect', priority: 1 });
    }
  }

  const activeSuggestion = suggestions.find(suggestion => suggestion.id === currentTransform);
  if (activeSuggestion) {
    for (const value of getTargets(prompt.graph, activeSuggestion, prompt.prompt)) {
      spans.push({ text: value, cls: 'predict', priority: 2 });
    }
  }

  for (const example of negExamples.filter(exampleMatchesPrompt(prompt))) {
    spans.push({ text: example.id, cls: 'negative', priority: 3 });
  }
  for (const example of posExamples.filter(exampleMatchesPrompt(prompt))) {
    spans.push({ text: example.id, cls: 'positive', priority: 4 });
  }

  return applyHighlights(String(text || ''), spans);
}

function applyHighlights(text, spans) {
  const candidates = [];
  for (const span of spans) {
    const needle = String(span.text || '');
    if (!needle) continue;
    const haystack = text.toLocaleLowerCase();
    const query = needle.toLocaleLowerCase();
    let index = 0;
    while ((index = haystack.indexOf(query, index)) !== -1) {
      candidates.push({ ...span, start: index, end: index + needle.length });
      index += Math.max(needle.length, 1);
    }
  }

  candidates.sort((left, right) =>
    right.priority - left.priority || (right.end - right.start) - (left.end - left.start)
  );
  const accepted = [];
  for (const candidate of candidates) {
    if (accepted.some(item => candidate.start < item.end && candidate.end > item.start)) continue;
    accepted.push(candidate);
  }
  accepted.sort((left, right) => left.start - right.start);

  let cursor = 0;
  let html = '';
  for (const item of accepted) {
    html += escHtml(text.slice(cursor, item.start));
    html += `<mark class="ann-${item.cls}">${escHtml(text.slice(item.start, item.end))}</mark>`;
    cursor = item.end;
  }
  html += escHtml(text.slice(cursor));
  return html;
}

function bindEvents() {
  if (!container) return;
  container.querySelector('#btn-back-to-list')?.addEventListener('click', () => {
    setState({ view: 'list', currentPrompt: null });
  });

  const textElement = container.querySelector('#annotator-text');
  textElement?.addEventListener('mouseup', captureSelection);
  textElement?.addEventListener('keyup', captureSelection);
  container.querySelector('#btn-mark-pos')?.addEventListener('click', () => markSelection('pos'));
  container.querySelector('#btn-mark-neg')?.addEventListener('click', () => markSelection('neg'));
  container.querySelector('#btn-clear-mark')?.addEventListener('click', clearSelectionLabel);
  container.querySelector('#btn-reset-examples')?.addEventListener('click', () => {
    setState({ posExamples: [], negExamples: [], suggestions: [], currentTransform: null });
    render();
  });
}

function captureSelection() {
  const selection = window.getSelection();
  const textElement = container?.querySelector('#annotator-text');
  if (!selection || !textElement || selection.rangeCount === 0) return updateSelection('');
  const range = selection.getRangeAt(0);
  const withinAnnotator = textElement.contains(range.commonAncestorContainer)
    || range.commonAncestorContainer === textElement;
  updateSelection(withinAnnotator ? selection.toString().trim() : '');
}

function updateSelection(text) {
  selectionData = text;
  const hasSelection = Boolean(text);
  const hint = container?.querySelector('#selection-hint');
  if (hint) {
    hint.textContent = hasSelection ? `Selected: “${truncate(text, 48)}”` : 'Select text below to label it';
    hint.classList.toggle('has-selection', hasSelection);
  }
  for (const selector of ['#btn-mark-pos', '#btn-mark-neg', '#btn-clear-mark']) {
    const button = container?.querySelector(selector);
    if (button) button.disabled = !hasSelection;
  }
}

function markSelection(type) {
  if (!selectionData) return;
  const { currentPrompt, posExamples, negExamples, prompts, suggestions, currentTransform } = getState();
  const example = { promptId: currentPrompt.id, prompt: currentPrompt.title, id: selectionData };
  let nextPos = [...posExamples];
  let nextNeg = [...negExamples];

  if (type === 'pos') {
    if (!nextPos.some(matchesExample(example))) nextPos.unshift(example);
    nextNeg = nextNeg.filter(item => !matchesExample(example)(item));
  } else {
    if (!nextNeg.some(matchesExample(example))) nextNeg.unshift(example);
    nextPos = nextPos.filter(item => !matchesExample(example)(item));
  }

  updateSuggestions(prompts, nextPos, nextNeg, suggestions, currentTransform);
}

function clearSelectionLabel() {
  if (!selectionData) return;
  const { currentPrompt, posExamples, negExamples, prompts, suggestions, currentTransform } = getState();
  const example = { promptId: currentPrompt.id, prompt: currentPrompt.title, id: selectionData };
  const nextPos = posExamples.filter(item => !matchesExample(example)(item));
  const nextNeg = negExamples.filter(item => !matchesExample(example)(item));
  updateSuggestions(prompts, nextPos, nextNeg, suggestions, currentTransform);
}

function updateSuggestions(prompts, posExamples, negExamples, suggestions, currentTransform) {
  const active = suggestions.find(suggestion => suggestion.id === currentTransform);
  const paramsList = snowball(prompts, posExamples, negExamples, active);
  const createdAt = Date.now();
  const nextSuggestions = paramsList.map((fields, index) => ({ id: createdAt + index, fields }));
  setState({
    posExamples,
    negExamples,
    suggestions: nextSuggestions,
    currentTransform: nextSuggestions[0]?.id || null,
  });
  selectionData = '';
  window.getSelection()?.removeAllRanges();
  render();
}

function exampleMatchesPrompt(prompt) {
  return example => example.promptId
    ? example.promptId === prompt.id
    : example.prompt === prompt.title;
}

function matchesExample(expected) {
  return actual => {
    const samePrompt = expected.promptId && actual.promptId
      ? expected.promptId === actual.promptId
      : expected.prompt === actual.prompt;
    return samePrompt && expected.id === actual.id;
  };
}

function esc(value) {
  const div = document.createElement('div');
  div.textContent = String(value || '');
  return div.innerHTML;
}

function escHtml(value) {
  return String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function truncate(value, length) {
  return value.length > length ? `${value.slice(0, length)}…` : value;
}
