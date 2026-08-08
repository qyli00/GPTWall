import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

import {
  getPolicyStats,
  renderPolicyCatalog,
  updatePolicyActivation,
  updatePolicyDefinition,
} from '../extension/popup/policy-view.js';

const popupHtml = await readFile(new URL('../extension/popup/popup.html', import.meta.url), 'utf8');

const policies = [
  {
    id: 1,
    done: true,
    method: 'mask',
    param: '•',
    fields: [{ type: 'type', label: 'Email addresses', data: [{ label: 'pos', val: 'email' }] }],
    context: ['work'],
    note: 'Protect <customer> contacts',
    examples: { pos: [{ id: 'a@example.com' }], neg: [] },
  },
  {
    id: 2,
    done: false,
    method: 'replace',
    fields: [{ type: 'label_pos', data: [{ val: 'Project Finch' }] }],
    context: [],
  },
];

test('reports total and currently active policy counts', () => {
  assert.deepEqual(getPolicyStats(policies), { total: 2, active: 1 });
});

test('popup layout separates settings, templates, and policies', () => {
  assert.match(popupHtml, /data-popup-tab="settings"/);
  assert.match(popupHtml, /data-popup-tab="templates"/);
  assert.match(popupHtml, /data-popup-tab="policies"/);
  assert.match(popupHtml, /id="panel-policies"[^>]+aria-labelledby="tab-policies"/);
  assert.match(popupHtml, /data-policy-filter="active"/);
  assert.match(popupHtml, /id="policy-list"/);
  assert.match(popupHtml, /id="policy-status"[^>]+role="status"/);
});

test('renders all policies with status, details, and activation controls', () => {
  const html = renderPolicyCatalog(policies, 'all');

  assert.equal((html.match(/<details class="popup-policy/g) || []).length, 2);
  assert.match(html, /Active/);
  assert.match(html, /Paused/);
  assert.match(html, /data-policy-toggle="0"/);
  assert.match(html, /Exact value: “Project Finch”/);
  assert.match(html, /Protect &lt;customer&gt; contacts/);
  assert.doesNotMatch(html, /<customer>/);
});

test('the active filter hides paused policies without changing storage indices', () => {
  const html = renderPolicyCatalog(policies, 'active');

  assert.equal((html.match(/<details class="popup-policy/g) || []).length, 1);
  assert.match(html, /data-policy-toggle="0"/);
  assert.doesNotMatch(html, /data-policy-toggle="1"/);
});

test('explains empty policy collections and active-filter results', () => {
  assert.match(renderPolicyCatalog([], 'all'), /No policies yet/);
  assert.match(renderPolicyCatalog(policies.map(policy => ({ ...policy, done: false })), 'active'), /No policies are active/);
});

test('activation controls update only the selected stored policy', () => {
  const updated = updatePolicyActivation(policies, 1, true);

  assert.equal(updated[0].done, true);
  assert.equal(updated[1].done, true);
  assert.equal(policies[1].done, false);
  assert.deepEqual(getPolicyStats(updated), { total: 2, active: 2 });
});

test('renders a selected policy as an in-place scope and method editor', () => {
  const html = renderPolicyCatalog(policies, 'all', 1);

  assert.match(html, /data-policy-edit-form="1"/);
  assert.match(html, /name="exactValues"/);
  assert.match(html, /Project Finch/);
  assert.match(html, /Exceptions and advanced scope/);
  assert.match(html, /Save changes/);
});

test('policy edits preserve identity, activation, examples, and unknown fields', () => {
  const records = [{
    ...policies[0],
    fields: [
      ...policies[0].fields,
      { type: 'future_scope', data: [{ val: 'preserve me' }] },
    ],
  }, policies[1]];
  const result = updatePolicyDefinition(records, 0, {
    positiveTypes: 'email, person, EMAIL',
    negativeTypes: 'public_person',
    exactValues: 'Project Finch\nAlice Chen',
    allowedValues: 'public@example.com',
    method: 'replace',
    param: 'Private contact',
    contexts: 'work, support',
    note: 'Updated rationale',
  });

  assert.equal(result.valid, true);
  assert.equal(result.record.id, records[0].id);
  assert.equal(result.record.done, true);
  assert.equal(result.record.examples, records[0].examples);
  assert.equal(result.record.method, 'replace');
  assert.equal(result.record.param, 'Private contact');
  assert.deepEqual(result.record.context, ['work', 'support']);
  assert.ok(result.record.fields.some(field => field.type === 'future_scope'));
  assert.deepEqual(
    result.record.fields.find(field => field.type === 'type').data,
    [
      { label: 'pos', val: 'email' },
      { label: 'pos', val: 'person' },
      { label: 'neg', val: 'public_person' },
    ],
  );
  assert.equal(result.records[1], records[1]);
  assert.equal(records[0].method, 'mask');
});

test('policy editor rejects empty targets and unsafe transformation parameters', () => {
  const noTargets = updatePolicyDefinition(policies, 0, { method: 'mask' });
  const longMask = updatePolicyDefinition(policies, 0, { method: 'mask', positiveTypes: 'email', param: 'MASK' });
  const badNoise = updatePolicyDefinition(policies, 0, { method: 'noisify', positiveTypes: 'money', param: '150' });
  const conflictingValue = updatePolicyDefinition(policies, 0, {
    method: 'anonymize', exactValues: 'Alice Chen', allowedValues: 'alice chen',
  });
  const conflictingType = updatePolicyDefinition(policies, 0, {
    method: 'anonymize', positiveTypes: 'email', negativeTypes: 'EMAIL',
  });

  assert.equal(noTargets.valid, false);
  assert.match(noTargets.error, /at least one/);
  assert.match(longMask.error, /two mask/);
  assert.match(badNoise.error, /between 1 and 100/);
  assert.match(conflictingValue.error, /both protected and always allowed/);
  assert.match(conflictingType.error, /both protected and excluded/);
});
