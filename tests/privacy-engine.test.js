import test from 'node:test';
import assert from 'node:assert/strict';

import {
  applyPolicyPreview,
  getPolicyCoverage,
  getTargets,
  noisifyNumeric,
  snowball,
} from '../extension/lib/privacy-engine.js';

const prompts = [
  {
    id: 'one',
    title: 'Employee note',
    context: 'HR',
    prompt: 'Alice Chen joined in 2021.',
    graph: {
      nodes: [
        { id: 'Alice Chen', type: 'personal_name' },
        { id: '2021', type: 'employment_start_year' },
      ],
      edges: [],
    },
  },
  {
    id: 'two',
    title: 'Public bio',
    context: 'Marketing',
    prompt: 'Bob Smith spoke in 2021.',
    graph: {
      nodes: [
        { id: 'Bob Smith', type: 'personal_name' },
        { id: '2021', type: 'event_year' },
      ],
      edges: [],
    },
  },
];

test('snowball keeps useful candidates while refining a selected policy', () => {
  const firstPass = snowball(
    prompts,
    [{ prompt: 'Employee note', id: 'Alice Chen' }],
    [],
    null,
  );
  assert.ok(firstPass.length >= 2);

  const currentPolicy = { id: 10, fields: firstPass[0] };
  const refined = snowball(
    prompts,
    [{ prompt: 'Employee note', id: 'Alice Chen' }],
    [{ prompt: 'Public bio', id: 'Bob Smith' }],
    currentPolicy,
  );

  assert.ok(refined.length > 0, 'refining should not erase all policy candidates');
  assert.ok(
    refined.some(fields => fields.some(field =>
      field.type === 'label_neg' && field.data.some(item => item.val === 'Bob Smith')
    )),
    'the negative example should become an explicit exception',
  );
});

test('getTargets tolerates incomplete imported graphs and policies', () => {
  assert.deepEqual(getTargets(undefined, undefined), []);
  assert.deepEqual(
    getTargets({ nodes: [{ id: 'Alice', type: 'person' }] }, { fields: undefined }),
    [],
  );
});

test('noisifyNumeric preserves formatted numeric tokens', () => {
  const originalRandom = Math.random;
  Math.random = () => 0.75;
  const noisyMoney = noisifyNumeric('$10,000', 10);
  const noisyPercent = noisifyNumeric('12.5%', 0);
  Math.random = originalRandom;

  assert.equal(noisyMoney, '$10,693');
  assert.equal(noisyPercent, '12.5%');
});

test('exact-value policies preview selected text even when it is absent from the graph', () => {
  const policy = {
    method: 'mask',
    fields: [{ type: 'label_pos', data: [{ val: 'internal-codename' }] }],
  };
  const prompt = {
    id: 'exact-only',
    prompt: 'Discuss internal-codename tomorrow.',
    graph: { nodes: [], edges: [] },
  };

  const preview = applyPolicyPreview(prompt.prompt, prompt.graph, policy, prompt);
  const coverage = getPolicyCoverage([prompt], policy);

  assert.equal(preview.replacements.length, 1);
  assert.doesNotMatch(preview.transformed, /internal-codename/i);
  assert.deepEqual(coverage, { promptCount: 1, targetCount: 1, typeCount: 0 });
});
