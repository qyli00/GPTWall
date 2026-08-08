import test from 'node:test';
import assert from 'node:assert/strict';

import {
  addRecord,
  getState,
  loadDataset,
  reset,
  setState,
  updateRecord,
} from '../extension/lib/store.js';

test('loadDataset normalizes incomplete rows and gives each row a stable unique id', () => {
  reset();
  loadDataset([
    { title: 'Duplicate', prompt: 'First' },
    { title: 'Duplicate', prompt: 'Second' },
    { prompt: 42 },
  ]);

  const { prompts } = getState();
  assert.equal(prompts.length, 3);
  assert.equal(new Set(prompts.map(prompt => prompt.id)).size, 3);
  assert.equal(prompts[2].prompt, '42');
  assert.deepEqual(prompts[2].graph, { nodes: [], edges: [] });
});

test('loadDataset accepts the documented prompts object wrapper', () => {
  reset();
  loadDataset({
    prompts: [
      { id: 'wrapped', title: 'Wrapped prompt', prompt: 'Imported from an object.' },
    ],
  });

  assert.equal(getState().prompts.length, 1);
  assert.equal(getState().prompts[0].id, 'wrapped');
  assert.equal(getState().prompts[0].prompt, 'Imported from an object.');
});

test('editing a policy updates it in place and preserves it until save', () => {
  reset();
  addRecord({ id: 7, method: 'mask', fields: [], done: true });
  updateRecord(7, { method: 'anonymize', note: 'Safer default' });

  assert.equal(getState().records.length, 1);
  assert.equal(getState().records[0].id, 7);
  assert.equal(getState().records[0].method, 'anonymize');
  assert.equal(getState().records[0].note, 'Safer default');
});

test('replacing a dataset clears its draft but preserves activated policies and workspace preferences', () => {
  reset();
  const record = { id: 88, fields: [], method: 'mask', done: true };
  setState({
    posExamples: [{ promptId: 'old', id: 'Alice' }],
    negExamples: [{ promptId: 'old', id: 'Public' }],
    suggestions: [{ id: 4, fields: [] }],
    currentTransform: 4,
    method: 'replace',
    paramValue: 'Example',
    context: ['employment'],
    policyNote: 'old draft',
    editingRecordId: 88,
    sidebarCollapsed: true,
    records: [record],
  });

  loadDataset([{ id: 'new', prompt: 'A new dataset' }], { name: 'new.json' });
  const state = getState();

  assert.deepEqual(state.posExamples, []);
  assert.deepEqual(state.negExamples, []);
  assert.deepEqual(state.suggestions, []);
  assert.equal(state.currentTransform, null);
  assert.equal(state.method, 'anonymize');
  assert.equal(state.paramValue, '');
  assert.deepEqual(state.context, []);
  assert.equal(state.policyNote, '');
  assert.equal(state.editingRecordId, null);
  assert.equal(state.sidebarCollapsed, true);
  assert.deepEqual(state.records, [record]);
});
