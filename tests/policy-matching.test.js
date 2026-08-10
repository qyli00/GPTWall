import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

import {
  adaptReplacementCase,
  findOccurrences,
  generalizeLabel,
  matchCase,
  normalizeType,
  typesMatch,
} from '../extension/lib/policy-matching.js';
import { applyProtectionPlan, buildProtectionPlan } from '../extension/lib/protection-plan.js';
import { applyPolicyPreview, getTargets } from '../extension/lib/privacy-engine.js';
import { extractEntities } from '../extension/lib/ner.js';

test('occurrence offsets index the original text even when case folding changes length', () => {
  // "İ" lower-cases to two code units, so searching a lower-cased copy shifts
  // every later offset and makes callers slice across the real span.
  assert.equal('İ'.toLocaleLowerCase().length, 2);

  const text = 'İstanbul office contact: Acme Corp is the vendor.';
  const policy = {
    id: 4,
    done: true,
    method: 'anonymize',
    fields: [{ type: 'label_pos', label: 'Selected values', data: [{ val: 'Acme Corp' }] }],
  };

  const plan = buildProtectionPlan({ text, graph: { nodes: [] }, policies: [policy] });
  assert.equal(plan.matches.length, 1);
  assert.equal(plan.matches[0].start, text.indexOf('Acme Corp'));
  assert.equal(plan.matches[0].original, 'Acme Corp');

  plan.matches[0].replacement = '[Organization_1]';
  assert.equal(
    applyProtectionPlan(text, plan.matches),
    'İstanbul office contact: [Organization_1] is the vendor.',
  );
});

test('findOccurrences is case-insensitive, non-overlapping, and original-indexed', () => {
  const text = 'Acme Corp bills ACME CORP for acme corp work.';
  const ranges = findOccurrences(text, 'acme corp');

  assert.equal(ranges.length, 3);
  for (const range of ranges) {
    assert.equal(text.slice(range.start, range.end).toLowerCase(), 'acme corp');
  }
  assert.deepEqual(findOccurrences(text, '   '), []);
  assert.deepEqual(findOccurrences('a.b', 'a.b'), [{ start: 0, end: 3 }]);
  assert.deepEqual(findOccurrences('axb', 'a.b'), []);
});

test('authoring targets and enforcement matches agree on fine-grained type labels', () => {
  const text = 'İzmir office: Ada Lovelace can be reached at ada@example.com.';
  const graph = {
    nodes: [
      { id: 'İzmir', type: 'city' },
      { id: 'Ada Lovelace', type: 'personal_name' },
      { id: 'ada@example.com', type: 'business_email' },
    ],
    edges: [],
  };
  const policy = {
    id: 9,
    done: true,
    method: 'anonymize',
    fields: [{
      type: 'type',
      label: 'contact details',
      data: [{ label: 'pos', val: 'person' }, { label: 'pos', val: 'email' }],
    }],
  };

  const authored = getTargets(graph, policy, text).sort();
  const enforced = buildProtectionPlan({ text, graph, policies: [policy] })
    .matches.map(match => match.original).sort();

  assert.deepEqual(authored, ['Ada Lovelace', 'ada@example.com']);
  assert.deepEqual(enforced, authored);
});

test('type normalization is shared and no longer treats every "name" label as a person', () => {
  assert.equal(normalizeType('personal_name'), 'person');
  assert.equal(normalizeType('business_email'), 'email');
  assert.equal(normalizeType('revenue_amount'), 'money');
  assert.equal(normalizeType('ip_address'), 'ip_address');
  assert.equal(normalizeType('postal_address'), 'address');
  // Substring matching used to fold these onto `person`.
  assert.equal(normalizeType('project_codename'), 'project codename');
  assert.equal(normalizeType('username'), 'username');
  // A bare "name" inside an organization label must not win.
  assert.equal(normalizeType('company_name'), 'organization');

  assert.ok(typesMatch('personal_name', 'person'));
  assert.ok(typesMatch('business_email', 'email'));
  assert.equal(typesMatch('project_codename', 'person'), false);
  assert.equal(generalizeLabel('revenue_amount'), '[Approximate amount]');
});

test('a fixed substitute takes the casing of the text it replaces', () => {
  assert.equal(matchCase('example vendor', 'Acme Corp'), 'Example vendor');
  assert.equal(matchCase('example vendor', 'ACME CORP'), 'EXAMPLE VENDOR');
  assert.equal(matchCase('example vendor', 'acme corp'), 'example vendor');
  // Never lowers a deliberately capitalized substitute, which makes it safe to
  // re-apply to a replacement reused from an earlier occurrence.
  assert.equal(matchCase('Example Vendor', 'acme corp'), 'Example Vendor');
  assert.equal(matchCase(matchCase('example vendor', 'Acme'), 'Acme'), 'Example vendor');
  // A single capital is a sentence start, not shouting.
  assert.equal(matchCase('example vendor', 'A'), 'Example vendor');
  // matchCase itself is unconditional; deciding what may be adapted is
  // adaptReplacementCase's job.
  assert.equal(matchCase('[Person_1]', 'ACME CORP'), '[PERSON_1]');
});

test('only free-text substitutes are case-adapted, so aliases stay byte-stable', () => {
  const replacePolicy = { method: 'replace', param: 'example vendor' };
  assert.equal(adaptReplacementCase('example vendor', 'ACME CORP', replacePolicy), 'EXAMPLE VENDOR');

  // Bracketed tokens must not vary: response recovery matches them exactly.
  for (const policy of [
    { method: 'anonymize', param: '' },
    { method: 'fuzzy', param: '' },
    { method: 'replace', param: '' },
  ]) {
    assert.equal(adaptReplacementCase('[Organization_1]', 'ACME CORP', policy), '[Organization_1]');
  }
});

test('preview case-adapts each occurrence and never expands $ replacement patterns', () => {
  const graph = { nodes: [{ id: 'Acme Corp', type: 'organization' }], edges: [] };
  const text = 'ACME CORP billed us. Acme Corp is the vendor.';
  const typeField = { type: 'type', label: 'organization', data: [{ label: 'pos', val: 'organization' }] };

  const preview = applyPolicyPreview(text, graph, {
    method: 'replace',
    param: 'example vendor',
    fields: [typeField],
  });
  assert.equal(preview.transformed, 'EXAMPLE VENDOR billed us. Example vendor is the vendor.');

  // `$&` used to be expanded by String.replace, re-emitting the protected value.
  const injected = applyPolicyPreview(text, graph, {
    method: 'replace',
    param: '$&',
    fields: [typeField],
  });
  assert.equal(injected.transformed, '$& billed us. $& is the vendor.');
  assert.equal(injected.transformed.includes('Acme Corp'), false);
});

test('the composer uses the shared detector instead of its own entity table', async () => {
  const source = await readFile(new URL('../extension/content/content.js', import.meta.url), 'utf8');

  // A second in-file copy of the detector is what let authoring and enforcement
  // disagree; keep the composer pointed at lib/ner.js.
  assert.match(source, /import\(chrome\.runtime\.getURL\('lib\/ner\.js'\)\)/);
  for (const removed of ['NER_PATTERNS', 'extractEntitiesLocal', 'normalizeTypeLocal', 'humanizeTypeLocal']) {
    assert.equal(source.includes(removed), false, `content.js still references ${removed}`);
  }

  // Entities the duplicated table missed are exactly what the composer now sees.
  // (The organization pattern also swallows a trailing sentence period — a
  // pre-existing detector quirk, but one both surfaces now share.)
  const detected = extractEntities('Our contact is Kenneth Alvarez at Northwind Technologies.').nodes;
  assert.ok(detected.some(node => node.id === 'Kenneth Alvarez' && node.type === 'person'));
  assert.ok(detected.some(node => node.id.startsWith('Northwind Technologies') && node.type === 'organization'));
});
