import test from 'node:test';
import assert from 'node:assert/strict';

import {
  addRecord,
  getState,
  loadDataset,
  reset,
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

test('editing a policy updates it in place and preserves it until save', () => {
  reset();
  addRecord({ id: 7, method: 'mask', fields: [], done: true });
  updateRecord(7, { method: 'anonymize', note: 'Safer default' });

  assert.equal(getState().records.length, 1);
  assert.equal(getState().records[0].id, 7);
  assert.equal(getState().records[0].method, 'anonymize');
  assert.equal(getState().records[0].note, 'Safer default');
});
