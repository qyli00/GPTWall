import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

import {
  getPolicyStats,
  renderPolicyCatalog,
  updatePolicyActivation,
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
