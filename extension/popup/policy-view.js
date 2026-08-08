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

const POLICY_METHODS = ['anonymize', 'mask', 'replace', 'noisify', 'fuzzy'];
const EDITABLE_FIELD_TYPES = new Set(['type', 'label_pos', 'label_neg']);

export function renderPolicyCatalog(records = [], filter = 'all', editingIndex = null) {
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

  return visible.map(policy => renderPolicyEntry(policy, policy.storageIndex === editingIndex)).join('');
}

export function updatePolicyDefinition(records = [], storageIndex, draft = {}) {
  const originalRecords = Array.isArray(records) ? records : [];
  const record = originalRecords[storageIndex];
  if (!record || typeof record !== 'object') {
    return { valid: false, error: 'This policy no longer exists.', records: [...originalRecords] };
  }

  const method = String(draft.method || '').trim().toLowerCase();
  if (!POLICY_METHODS.includes(method)) {
    return { valid: false, error: 'Choose a supported protection method.', records: [...originalRecords] };
  }

  const positiveTypes = parseDelimited(draft.positiveTypes, /[,\n]/);
  const negativeTypes = parseDelimited(draft.negativeTypes, /[,\n]/);
  const exactValues = parseDelimited(draft.exactValues, /\n/);
  const allowedValues = parseDelimited(draft.allowedValues, /\n/);
  const contexts = parseDelimited(draft.contexts, /[,\n]/);
  if (!positiveTypes.length && !exactValues.length) {
    return { valid: false, error: 'Add at least one protected data type or exact value.', records: [...originalRecords] };
  }
  const conflictingType = findOverlap(positiveTypes, negativeTypes);
  if (conflictingType) {
    return { valid: false, error: `“${conflictingType}” cannot be both protected and excluded.`, records: [...originalRecords] };
  }
  const conflictingValue = findOverlap(exactValues, allowedValues);
  if (conflictingValue) {
    return { valid: false, error: `“${conflictingValue}” cannot be both protected and always allowed.`, records: [...originalRecords] };
  }

  let param = String(draft.param || '').trim();
  if (method === 'mask' && [...param].length > 2) {
    return { valid: false, error: 'Use at most two mask characters.', records: [...originalRecords] };
  }
  if (method === 'noisify') {
    const percent = Number(param || 10);
    if (!Number.isFinite(percent) || percent < 1 || percent > 100) {
      return { valid: false, error: 'Noise scale must be between 1 and 100 percent.', records: [...originalRecords] };
    }
    param = String(percent);
  }
  if (!['mask', 'replace', 'noisify'].includes(method)) param = '';

  const preservedFields = (Array.isArray(record.fields) ? record.fields : [])
    .filter(field => !EDITABLE_FIELD_TYPES.has(field?.type));
  const fields = [...preservedFields];
  if (positiveTypes.length || negativeTypes.length) {
    fields.push({
      type: 'type',
      label: positiveTypes.map(humanize).join(', ') || 'Selected data types',
      data: [
        ...positiveTypes.map(val => ({ label: 'pos', val })),
        ...negativeTypes.map(val => ({ label: 'neg', val })),
      ],
    });
  }
  if (exactValues.length) {
    fields.push({ type: 'label_pos', label: 'Selected values', data: exactValues.map(val => ({ val })) });
  }
  if (allowedValues.length) {
    fields.push({ type: 'label_neg', label: 'Allowed values', data: allowedValues.map(val => ({ val })) });
  }

  const updated = {
    ...record,
    fields,
    method,
    param,
    context: contexts,
    note: String(draft.note || '').trim(),
  };
  return {
    valid: true,
    error: '',
    record: updated,
    records: originalRecords.map((item, index) => index === storageIndex ? updated : item),
  };
}

function renderPolicyEntry(policy, editing = false) {
  const active = policy.done === true;
  const method = humanize(policy.method || 'anonymize');
  const scope = describeScope(policy);
  const contexts = policy.context.length ? policy.context.join(', ') : 'All contexts';
  const posCount = policy.examples?.pos?.length || 0;
  const negCount = policy.examples?.neg?.length || 0;
  return `
    <details class="popup-policy ${active ? 'is-active' : 'is-paused'}${editing ? ' is-editing' : ''}" data-policy-index="${policy.storageIndex}"${editing ? ' open' : ''}>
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
          <span class="mini-toggle"><input type="checkbox" data-policy-toggle="${policy.storageIndex}" ${active ? 'checked' : ''}${editing ? ' disabled' : ''}><span></span></span>
        </label>
        ${editing
          ? renderPolicyEditor(policy)
          : `<div class="inline-entry-actions"><button class="inline-action" type="button" data-policy-edit="${policy.storageIndex}">Edit policy</button></div>`}
      </div>
    </details>
  `;
}

function renderPolicyEditor(policy) {
  const typeItems = policy.fields
    .filter(field => field?.type === 'type')
    .flatMap(field => Array.isArray(field.data) ? field.data : []);
  const positiveTypes = typeItems.filter(item => (item?.label || 'pos') !== 'neg').map(item => item?.val).filter(Boolean);
  const negativeTypes = typeItems.filter(item => item?.label === 'neg').map(item => item?.val).filter(Boolean);
  const exactValues = fieldDataValues(policy.fields, 'label_pos');
  const allowedValues = fieldDataValues(policy.fields, 'label_neg');
  return `
    <form class="inline-editor policy-inline-editor" data-policy-edit-form="${policy.storageIndex}">
      <div class="inline-editor-heading"><strong>Edit policy</strong><span>Update scope and transformation without leaving the page.</span></div>
      <label>Protect data types<input name="positiveTypes" value="${escapeAttr(positiveTypes.join(', '))}" placeholder="email, person"></label>
      <label>Protect exact values<textarea name="exactValues" rows="3" placeholder="One value per line">${escapeHtml(exactValues.join('\n'))}</textarea></label>
      <div class="inline-editor-split">
        <label>Method<select name="method">${renderMethodOptions(policy.method)}</select></label>
        <label>Parameter<input name="param" value="${escapeAttr(policy.param || '')}" placeholder="•, substitute, or 10"><small>Mask character, fixed replacement, or 1–100 noise percent; ignored by other methods.</small></label>
      </div>
      <label>Only in contexts<input name="contexts" value="${escapeAttr(policy.context.join(', '))}" placeholder="work, email"></label>
      <details class="inline-editor-advanced">
        <summary>Exceptions and advanced scope</summary>
        <label>Excluded data types<input name="negativeTypes" value="${escapeAttr(negativeTypes.join(', '))}" placeholder="public person"></label>
        <label>Always-allowed values<textarea name="allowedValues" rows="3" placeholder="One value per line">${escapeHtml(allowedValues.join('\n'))}</textarea></label>
      </details>
      <label>Rationale<textarea name="note" rows="3" placeholder="Why this data needs protection">${escapeHtml(policy.note || '')}</textarea></label>
      <div class="inline-editor-actions">
        <button class="btn btn-primary btn-sm" type="submit">Save changes</button>
        <button class="btn btn-secondary btn-sm" type="button" data-policy-edit-cancel>Cancel</button>
      </div>
    </form>
  `;
}

function renderMethodOptions(selected) {
  return [
    ['anonymize', 'Anonymize'],
    ['mask', 'Mask'],
    ['replace', 'Replace'],
    ['noisify', 'Noisify'],
    ['fuzzy', 'Generalize'],
  ].map(([value, label]) => `<option value="${value}"${selected === value ? ' selected' : ''}>${label}</option>`).join('');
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

function fieldDataValues(fields, type) {
  return fields
    .filter(field => field?.type === type)
    .flatMap(field => Array.isArray(field.data) ? field.data : [])
    .map(item => item?.val)
    .filter(Boolean)
    .map(String);
}

function parseDelimited(value, delimiter) {
  const seen = new Set();
  const result = [];
  const values = Array.isArray(value) ? value : String(value || '').split(delimiter);
  for (const item of values) {
    const trimmed = String(item || '').trim();
    const key = trimmed.toLowerCase();
    if (!trimmed || seen.has(key)) continue;
    seen.add(key);
    result.push(trimmed);
  }
  return result;
}

function findOverlap(left, right) {
  const rightValues = new Set(right.map(value => value.toLowerCase()));
  return left.find(value => rightValues.has(value.toLowerCase())) || '';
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

function escapeAttr(value) {
  return escapeHtml(value).replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
