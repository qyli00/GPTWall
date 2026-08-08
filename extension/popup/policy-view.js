/** Pure saved-policy catalog rendering for the popup. */

import { describePolicy } from '../lib/privacy-engine.js';

export function getPolicyStats(records = []) {
  const policies = normalizePolicies(records);
  return {
    total: policies.length,
    active: policies.filter(policy => policy.done === true).length,
  };
}

export function updatePolicyActivation(records = [], storageIndex, active) {
  if (!Array.isArray(records) || !records[storageIndex] || typeof records[storageIndex] !== 'object') {
    return Array.isArray(records) ? [...records] : [];
  }
  return records.map((record, index) =>
    index === storageIndex ? { ...record, done: Boolean(active) } : record
  );
}

export function renderPolicyCatalog(records = [], filter = 'all') {
  const policies = normalizePolicies(records);
  const visible = filter === 'active'
    ? policies.filter(policy => policy.done === true)
    : policies;

  if (!visible.length) {
    const message = filter === 'active' && policies.length
      ? 'No policies are active. Switch to All to review paused policies.'
      : 'No policies yet. Create one from annotated examples in the dashboard.';
    return `<div class="policy-empty">${message}</div>`;
  }

  return visible.map(renderPolicyEntry).join('');
}

function renderPolicyEntry(policy) {
  const active = policy.done === true;
  const method = humanize(policy.method || 'anonymize');
  const scope = describeScope(policy);
  const contexts = policy.context.length ? policy.context.join(', ') : 'All contexts';
  const posCount = policy.examples?.pos?.length || 0;
  const negCount = policy.examples?.neg?.length || 0;
  return `
    <details class="popup-policy ${active ? 'is-active' : 'is-paused'}" data-policy-index="${policy.storageIndex}">
      <summary class="popup-policy-summary">
        <span class="policy-state-dot" aria-hidden="true"></span>
        <span class="popup-policy-copy">
          <strong>${escapeHtml(describePolicy(policy))}</strong>
          <small>${escapeHtml(method)} · ${escapeHtml(scope)}</small>
        </span>
        <span class="policy-status-badge">${active ? 'Active' : 'Paused'}</span>
        <span class="policy-chevron" aria-hidden="true">⌄</span>
      </summary>
      <div class="popup-policy-details">
        <dl>
          <div><dt>Method</dt><dd>${escapeHtml(method)}${policy.param ? ` · ${escapeHtml(policy.param)}` : ''}</dd></div>
          <div><dt>Scope</dt><dd>${escapeHtml(scope)}</dd></div>
          <div><dt>Context</dt><dd>${escapeHtml(contexts)}</dd></div>
          <div><dt>Examples</dt><dd>${posCount} protect · ${negCount} allow</dd></div>
          ${policy.note ? `<div><dt>Rationale</dt><dd>${escapeHtml(policy.note)}</dd></div>` : ''}
        </dl>
        <label class="policy-activation">
          <span><strong>Active on send</strong><small>Apply this policy in supported chat composers.</small></span>
          <span class="mini-toggle"><input type="checkbox" data-policy-toggle="${policy.storageIndex}" ${active ? 'checked' : ''}><span></span></span>
        </label>
      </div>
    </details>
  `;
}

function normalizePolicies(records) {
  return (Array.isArray(records) ? records : [])
    .map((record, storageIndex) => record && typeof record === 'object'
      ? {
          ...record,
          storageIndex,
          fields: Array.isArray(record.fields) ? record.fields : [],
          context: Array.isArray(record.context) ? record.context.filter(Boolean).map(String) : [],
          examples: {
            pos: Array.isArray(record.examples?.pos) ? record.examples.pos : [],
            neg: Array.isArray(record.examples?.neg) ? record.examples.neg : [],
          },
        }
      : null
    )
    .filter(Boolean);
}

function describeScope(policy) {
  const typeValues = policy.fields
    .filter(field => field?.type === 'type')
    .flatMap(field => Array.isArray(field.data) ? field.data : [])
    .filter(item => (item?.label || 'pos') !== 'neg')
    .map(item => item?.val)
    .filter(Boolean);
  if (typeValues.length) return typeValues.map(humanize).join(', ');

  const exactValues = policy.fields
    .filter(field => field?.type === 'label_pos')
    .flatMap(field => Array.isArray(field.data) ? field.data : [])
    .map(item => item?.val)
    .filter(Boolean);
  if (exactValues.length === 1) return `Exact value: “${exactValues[0]}”`;
  if (exactValues.length > 1) return `${exactValues.length} exact values`;
  return 'No targets';
}

function humanize(value) {
  return String(value || '')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\w/, letter => letter.toUpperCase());
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}
