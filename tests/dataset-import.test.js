import test from 'node:test';
import assert from 'node:assert/strict';

import { createDatasetImporter } from '../extension/lib/dataset-import.js';

test('a newer dataset import safely supersedes an in-flight older import', async () => {
  let releaseOld;
  let markOldStarted;
  const oldStarted = new Promise(resolve => { markOldStarted = resolve; });
  const oldGate = new Promise(resolve => { releaseOld = resolve; });
  const importer = createDatasetImporter({
    normalizeDataset: data => data.map(item => ({ ...item, graph: { nodes: [], edges: [] } })),
    getSettings: async () => ({ backend: 'ner' }),
    extractGraph: async prompt => {
      if (prompt === 'old') {
        markOldStarted();
        await oldGate;
      }
      return { nodes: [{ id: prompt, type: 'value' }], edges: [] };
    },
  });

  const oldResultPromise = importer.prepare([{ prompt: 'old' }], { fileName: 'old.json' });
  await oldStarted;
  const newResult = await importer.prepare([{ prompt: 'new' }], { fileName: 'new.json' });
  releaseOld();
  const oldResult = await oldResultPromise;

  assert.equal(newResult.status, 'complete');
  assert.equal(newResult.data[0].graph.nodes[0].id, 'new');
  assert.equal(oldResult.status, 'superseded');
  assert.equal(oldResult.data, null);
  assert.equal(importer.getActiveJob(), null);
});
