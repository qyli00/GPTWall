import test from 'node:test';
import assert from 'node:assert/strict';

import {
  applyProtectionPlan,
  buildProtectionPlan,
} from '../extension/lib/protection-plan.js';

const emailPolicy = {
  id: 10,
  done: true,
  method: 'replace',
  param: '[Email]',
  note: 'Protect contact details',
  fields: [{ type: 'type', label: 'email', data: [{ label: 'pos', val: 'email' }] }],
};

test('builds one independently editable match per occurrence with policy explanations', () => {
  const text = 'Email alice@example.com, then repeat alice@example.com.';
  const graph = { nodes: [{ id: 'alice@example.com', type: 'email', confidence: 0.98 }], edges: [] };
  const plan = buildProtectionPlan({ text, graph, policies: [emailPolicy], backend: 'ner' });

  assert.equal(plan.matches.length, 2);
  assert.notEqual(plan.matches[0].id, plan.matches[1].id);
  assert.equal(plan.matches[0].winner.title, 'Policy #10');
  assert.match(plan.matches[0].winner.explanation, /Protect contact details/);
  assert.ok(plan.matches.every(match => match.risks.some(risk => risk.code === 'new')));

  plan.matches[0].replacement = '[Work email]';
  plan.matches[1].replacement = '[Backup email]';
  assert.equal(
    applyProtectionPlan(text, plan.matches),
    'Email [Work email], then repeat [Backup email].',
  );
});

test('reviews low-confidence and irreversible matches but trusts an approved reversible decision', () => {
  const text = 'Alice Chen joined.';
  const graph = { nodes: [{ id: 'Alice Chen', type: 'person', confidence: 0.7 }], edges: [] };
  const replacePolicy = {
    ...emailPolicy,
    id: 11,
    fields: [{ type: 'type', data: [{ label: 'pos', val: 'person' }] }],
  };
  const first = buildProtectionPlan({ text, graph, policies: [replacePolicy], backend: 'ner' });
  assert.deepEqual(first.matches[0].risks.map(risk => risk.code), ['new', 'low-confidence']);

  const approved = buildProtectionPlan({
    text,
    graph,
    policies: [replacePolicy],
    backend: 'ner',
    approvedValues: ['alice chen'],
  });
  assert.deepEqual(approved.matches[0].risks, []);

  const masked = buildProtectionPlan({
    text,
    graph,
    policies: [{ ...replacePolicy, method: 'mask' }],
    backend: 'ner',
    approvedValues: ['alice chen'],
  });
  assert.deepEqual(masked.matches[0].risks.map(risk => risk.code), ['irreversible']);

  const anonymized = buildProtectionPlan({
    text,
    graph,
    policies: [{ ...replacePolicy, method: 'anonymize' }],
    backend: 'ner',
    approvedValues: ['alice chen'],
  });
  assert.deepEqual(anonymized.matches[0].risks, []);

  const generalized = buildProtectionPlan({
    text,
    graph,
    policies: [{ ...replacePolicy, method: 'fuzzy' }],
    backend: 'ner',
    approvedValues: ['alice chen'],
  });
  assert.deepEqual(generalized.matches[0].risks.map(risk => risk.code), ['irreversible']);
});

test('identifies policy conflicts and explains that the first active policy wins', () => {
  const text = 'Project Finch is delayed.';
  const exactField = [{ type: 'label_pos', data: [{ val: 'Project Finch' }] }];
  const firstPolicy = { id: 20, done: true, method: 'replace', param: 'Project Cedar', fields: exactField };
  const secondPolicy = { id: 21, done: true, method: 'mask', fields: exactField };
  const plan = buildProtectionPlan({ text, graph: { nodes: [], edges: [] }, policies: [firstPolicy, secondPolicy] });

  assert.equal(plan.matches.length, 1);
  assert.equal(plan.matches[0].winner.id, 20);
  assert.equal(plan.matches[0].competingPolicies[0].id, 21);
  assert.match(plan.matches[0].resolution, /first active policy wins/i);
  assert.ok(plan.matches[0].risks.some(risk => risk.code === 'conflict'));
});

test('keeps the winning policy source range when nested detections overlap', () => {
  const text = 'Alice Chen joined.';
  const graph = { nodes: [] };
  const exactPolicy = {
    id: 30,
    done: true,
    method: 'replace',
    param: '[First name]',
    fields: [{ type: 'label_pos', data: [{ val: 'Alice' }] }],
  };
  const typePolicy = {
    id: 31,
    done: true,
    method: 'mask',
    fields: [{ type: 'label_pos', data: [{ val: 'Alice Chen' }] }],
  };
  const plan = buildProtectionPlan({ text, graph, policies: [exactPolicy, typePolicy] });

  assert.equal(plan.matches.length, 1);
  assert.equal(plan.matches[0].original, 'Alice');
  assert.equal(plan.matches[0].winner.id, 30);
  assert.deepEqual(plan.matches[0].competingPolicies.map(policy => policy.id), [31]);
  assert.ok(plan.matches[0].risks.some(risk => risk.code === 'conflict'));
});

test('Allow always values and policy exceptions suppress all matching policies', () => {
  const text = 'Contact alice@example.com.';
  const graph = { nodes: [{ id: 'alice@example.com', type: 'email' }], edges: [] };
  const globallyAllowed = buildProtectionPlan({
    text,
    graph,
    policies: [emailPolicy],
    alwaysAllowedValues: ['alice@example.com'],
  });
  assert.equal(globallyAllowed.matches.length, 0);

  const exceptionPolicy = {
    ...emailPolicy,
    fields: [
      ...emailPolicy.fields,
      { type: 'label_neg', data: [{ val: 'alice@example.com' }] },
    ],
  };
  const policyAllowed = buildProtectionPlan({ text, graph, policies: [exceptionPolicy] });
  assert.equal(policyAllowed.matches.length, 0);
});
