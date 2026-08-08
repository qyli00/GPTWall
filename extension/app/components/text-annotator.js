/**
 * TextAnnotator Component
 * Renders prompt text with annotation highlighting.
 * Handles marking text as sensitive/non-sensitive without DOM mutation leaks.
 */

import { getState, setState } from '../../lib/store.js';
import { snowball, getTargets } from '../../lib/privacy-engine.js';

let container = null;
let selectionData = null;

export function mount(el) {
  container = el;
  render();
}

export function unmount() {
  selectionData = null;
  container = null;
}

function render() {
  if (!container) return;
  const { currentPrompt, posExamples, negExamples, suggestions, currentTransform, records } = getState();
  if (!currentPrompt) return;

  const annotatedHtml = buildAnnotatedHtml(
    currentPrompt.prompt,
    currentPrompt.title,
    currentPrompt.graph,
    posExamples,
    negExamples,
    suggestions,
    currentTransform,
    records
  );

  container.innerHTML = `
    <div class="annotator">
      <div class="annotator-toolbar">
        <button class="btn btn-sm" id="btn-back-to-list" title="Back to list">
          <span class="icon">&#8592;</span> Back
        </button>
        <div class="annotator-actions">
          <button class="btn btn-sensitive" id="btn-mark-pos" title="Mark as sensitive">
            <span class="icon">&#9888;</span> Sensitive
          </button>
          <button class="btn btn-safe" id="btn-mark-neg" title="Mark as non-sensitive">
            <span class="icon">&#10003;</span> Non-sensitive
          </button>
          <button class="btn btn-sm" id="btn-clear-mark" title="Clear marking">
            <span class="icon">&#10005;</span> Clear
          </button>
        </div>
      </div>
      <div class="annotator-header">
        <h3>${esc(currentPrompt.title)}</h3>
        <span class="context-tag">${esc(currentPrompt.context || '')}</span>
      </div>
      <div class="annotator-body" id="annotator-text">${annotatedHtml}</div>
    </div>
  `;

  bindEvents();
}

function buildAnnotatedHtml(text, title, graph, posExamples, negExamples, suggestions, currentTransform, records) {
  // Collect all spans to highlight, with priority
  const spans = [];

  // Applied policy effects (lowest priority)
  for (const record of records) {
    if (!record.done) continue;
    for (const nodeId of getTargets(graph, record)) {
      spans.push({ text: nodeId, cls: 'effect', priority: 1 });
    }
  }

  // Current suggestion preview
  const activeSuggestion = suggestions.find(s => s.id === currentTransform);
  if (activeSuggestion) {
    for (const nodeId of getTargets(graph, activeSuggestion)) {
      spans.push({ text: nodeId, cls: 'predict', priority: 2 });
    }
  }

  // Negative examples
  for (const neg of negExamples) {
    if (neg.prompt === title) {
      spans.push({ text: neg.id, cls: 'negative', priority: 3 });
    }
  }

  // Positive examples (highest priority)
  for (const pos of posExamples) {
    if (pos.prompt === title) {
      spans.push({ text: pos.id, cls: 'positive', priority: 4 });
    }
  }

  // Sort by priority (higher overrides lower)
  spans.sort((a, b) => b.priority - a.priority);

  // Apply annotations to text — use a simple non-overlapping approach
  let result = escHtml(text);
  const applied = new Set();

  for (const span of spans) {
    const escapedSpan = escHtml(span.text);
    if (applied.has(escapedSpan.toLowerCase())) continue;
    applied.add(escapedSpan.toLowerCase());

    const regex = new RegExp(`(?<!<[^>]*)${escapeRegex(escapedSpan)}`, 'gi');
    result = result.replace(regex, `<mark class="ann-${span.cls}">${escapedSpan}</mark>`);
  }

  return result;
}

function bindEvents() {
  if (!container) return;

  container.querySelector('#btn-back-to-list')?.addEventListener('click', () => {
    setState({ view: 'list', currentPrompt: null });
  });

  const textEl = container.querySelector('#annotator-text');
  textEl?.addEventListener('mouseup', handleTextSelection);

  container.querySelector('#btn-mark-pos')?.addEventListener('click', () => markSelection('pos'));
  container.querySelector('#btn-mark-neg')?.addEventListener('click', () => markSelection('neg'));
  container.querySelector('#btn-clear-mark')?.addEventListener('click', () => clearSelection());
}

function handleTextSelection() {
  const selection = window.getSelection();
  const text = selection.toString().trim();
  if (text) {
    selectionData = text;
  } else {
    selectionData = null;
  }
}

function markSelection(type) {
  if (!selectionData) return;
  const { currentPrompt, posExamples, negExamples, prompts, suggestions, currentTransform } = getState();
  const example = { prompt: currentPrompt.title, id: selectionData };

  let newPos = [...posExamples];
  let newNeg = [...negExamples];

  if (type === 'pos') {
    if (!newPos.find(p => p.prompt === example.prompt && p.id === example.id)) {
      newPos = [example, ...newPos];
    }
    newNeg = newNeg.filter(x => x.id !== selectionData || x.prompt !== currentPrompt.title);
  } else {
    if (!newNeg.find(n => n.prompt === example.prompt && n.id === example.id)) {
      newNeg = [example, ...newNeg];
    }
    newPos = newPos.filter(x => x.id !== selectionData || x.prompt !== currentPrompt.title);
  }

  const activeSuggestion = suggestions.find(s => s.id === currentTransform);
  const paramsList = snowball(prompts, newPos, newNeg, activeSuggestion);
  const newSuggestions = paramsList.map((params, i) => ({ id: Date.now() + i, fields: params }));

  setState({
    posExamples: newPos,
    negExamples: newNeg,
    suggestions: newSuggestions,
  });

  selectionData = null;
  window.getSelection().removeAllRanges();
  render();
}

function clearSelection() {
  if (!selectionData) return;
  const { currentPrompt, posExamples, negExamples, prompts, suggestions, currentTransform } = getState();

  const newPos = posExamples.filter(x => x.id !== selectionData || x.prompt !== currentPrompt.title);
  const newNeg = negExamples.filter(x => x.id !== selectionData || x.prompt !== currentPrompt.title);

  const activeSuggestion = suggestions.find(s => s.id === currentTransform);
  const paramsList = snowball(prompts, newPos, newNeg, activeSuggestion);
  const newSuggestions = paramsList.map((params, i) => ({ id: Date.now() + i, fields: params }));

  setState({
    posExamples: newPos,
    negExamples: newNeg,
    suggestions: newSuggestions,
  });

  selectionData = null;
  window.getSelection().removeAllRanges();
  render();
}

function esc(str) {
  const div = document.createElement('div');
  div.textContent = str;
  return div.innerHTML;
}

function escHtml(str) {
  return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
