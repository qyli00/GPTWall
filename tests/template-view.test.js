import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

import {
  countTemplateEntries,
  hideBuiltinTemplate,
  getTemplateUsage,
  renderTemplateCatalog,
  resetBuiltinTemplateOverride,
  updateBuiltinTemplateOverride,
  updateCustomTemplate,
  validateCustomTemplate,
} from '../extension/popup/template-view.js';

const source = await readFile(new URL('../extension/content/templates.js', import.meta.url), 'utf8');
const popupHtml = await readFile(new URL('../extension/popup/popup.html', import.meta.url), 'utf8');
const sandbox = { window: {} };
vm.runInNewContext(source, sandbox);
const builtins = sandbox.window.__gptwall_templates.BUILTIN_TEMPLATES;

test('renders every built-in as its own expandable catalog entry', () => {
  const html = renderTemplateCatalog(builtins, []);

  assert.equal((html.match(/<details class="template-entry"/g) || []).length, builtins.length);
  assert.match(html, /data-template-name="rewrite"/);
  assert.match(html, /%rewrite &lt;text&gt; or %rewrite \[Requirement\]/);
  assert.match(html, /Full prompt/);
  assert.match(html, /Rewrite the following text while preserving its meaning/);
  assert.match(html, /data-template-edit="builtin:rewrite"/);
});

test('loads the shared built-in catalog before the popup module', () => {
  assert.ok(popupHtml.indexOf('../content/templates.js') < popupHtml.indexOf('popup.js'));
});

test('custom entries expose their complete escaped prompt and a scoped delete action', () => {
  const customs = [null, {
      name: 'review',
      label: 'Review <carefully>',
      fields: ['Text'],
      template: 'Review this safely: <script>{Text}</script>',
    }];
  const html = renderTemplateCatalog([], customs);

  assert.match(html, /Your templates/);
  assert.match(html, /Review &lt;carefully&gt;/);
  assert.match(html, /&lt;script&gt;\{Text\}&lt;\/script&gt;/);
  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /data-template-delete="1"/);
  assert.match(html, /data-template-edit="custom:1"/);
  assert.equal(countTemplateEntries([], customs), 1);
});

test('edits a built-in prompt and keeps its stock command when none is given', () => {
  const result = updateBuiltinTemplateOverride({}, 'rewrite', {
    label: 'Rewrite my way',
    template: 'Apply {Requirement} to this text:\n\n{Text}',
  }, builtins);

  assert.equal(result.valid, true);
  assert.deepEqual(result.override, {
    name: 'rewrite',
    label: 'Rewrite my way',
    fields: ['Requirement', 'Text'],
    template: 'Apply {Requirement} to this text:\n\n{Text}',
  });
  const html = renderTemplateCatalog(builtins, [], 'builtin:rewrite', result.overrides);
  assert.match(html, /data-template-edit-form="builtin:rewrite"/);
  assert.match(html, /Edit built-in template/);
  assert.match(html, /Customized/);
  assert.deepEqual(resetBuiltinTemplateOverride(result.overrides, 'rewrite'), {});

  const invalid = updateBuiltinTemplateOverride({}, 'rewrite', {
    template: 'Missing the text placeholder: {Requirement}',
  }, builtins);
  assert.equal(invalid.valid, false);
  assert.match(invalid.error, /\{Text\}/);
});

test('a built-in command and its fields are editable, and stay keyed to the stock name', () => {
  const result = updateBuiltinTemplateOverride({}, 'rewrite', {
    name: 'Redo It',
    label: 'Redo',
    fields: 'Tone, Body',
    template: 'In a {Tone} tone:\n\n{Body}',
  }, builtins);

  assert.equal(result.valid, true);
  assert.equal(result.override.name, 'redo-it');
  assert.deepEqual(result.override.fields, ['Tone', 'Body']);
  // Storage stays keyed on the stock name so the override survives a rename.
  assert.deepEqual(Object.keys(result.overrides), ['rewrite']);

  const html = renderTemplateCatalog(builtins, [], null, result.overrides);
  assert.match(html, /%redo-it/);
  assert.match(html, /data-template-edit="builtin:rewrite"/);
  assert.doesNotMatch(html, /value="rewrite"[^>]+readonly/);
});

test('a built-in rename is refused when it collides with another command', () => {
  const ontoBuiltin = updateBuiltinTemplateOverride({}, 'rewrite', {
    name: 'tldr', fields: 'Requirement, Text', template: '{Requirement} {Text}',
  }, builtins);
  assert.equal(ontoBuiltin.valid, false);
  assert.match(ontoBuiltin.error, /already used/);

  const customs = [{ name: 'memo', label: 'Memo', fields: ['topic'], template: 'About {topic}' }];
  const ontoCustom = updateBuiltinTemplateOverride({}, 'rewrite', {
    name: 'memo', fields: 'Requirement, Text', template: '{Requirement} {Text}',
  }, builtins, customs);
  assert.equal(ontoCustom.valid, false);
  assert.match(ontoCustom.error, /already used/);
});

test('a built-in can be removed from the composer and restored', () => {
  const hidden = hideBuiltinTemplate({}, 'polish');
  assert.deepEqual(hidden, { polish: { hidden: true } });

  const html = renderTemplateCatalog(builtins, [], null, hidden);
  assert.match(html, /data-template-restore="polish"/);
  assert.match(html, /Removed/);
  // A removed template offers restore instead of edit or delete.
  assert.doesNotMatch(html, /data-template-hide="polish"/);

  assert.deepEqual(resetBuiltinTemplateOverride(hidden, 'polish'), {});
  assert.match(renderTemplateCatalog(builtins, [], null, {}), /data-template-hide="polish"/);
});

test('renders a selected custom template as an in-place editor', () => {
  const customs = [{
    name: 'review',
    label: 'Review carefully',
    fields: ['Text'],
    template: 'Review this: {Text}',
  }];
  const html = renderTemplateCatalog(builtins, customs, 0);

  assert.match(html, /data-template-edit-form="custom:0"/);
  assert.match(html, /name="fields" value="Text"/);
  assert.match(html, /Review this: \{Text\}/);
  assert.match(html, /Save changes/);
});

test('validates and updates custom templates without mutating the stored list', () => {
  const customs = [
    { name: 'review', label: 'Review', fields: ['Text'], template: 'Review: {Text}' },
    { name: 'outline', label: 'Outline', fields: ['input'], template: 'Outline: {input}' },
  ];
  const result = updateCustomTemplate(customs, 0, {
    name: 'critique',
    label: 'Critique draft',
    fields: 'Requirement, Text',
    template: 'Critique {Text}. Follow: {Requirement}',
  }, builtins);

  assert.equal(result.valid, true);
  assert.equal(result.templates[0].name, 'critique');
  assert.deepEqual(result.templates[0].fields, ['Requirement', 'Text']);
  assert.equal(result.templates[1], customs[1]);
  assert.equal(customs[0].name, 'review');

  assert.match(validateCustomTemplate({
    name: 'rewrite', fields: 'input', template: '{input}',
  }, builtins, customs).error, /built-in/);
  assert.match(validateCustomTemplate({
    name: 'critique', fields: 'Text, Requirement', template: 'Only {Text}',
  }, builtins, customs).error, /\{Requirement\}/);
  assert.match(validateCustomTemplate({
    name: 'critique', fields: 'Text] [Injected', template: '{Text] [Injected}',
  }, builtins, customs).error, /must start with a letter/);
});

test('derives concise usage syntax from template fields', () => {
  assert.equal(getTemplateUsage({ name: 'polish', fields: ['input'] }), '%polish <text>');
  assert.equal(getTemplateUsage({ name: 'translate', fields: ['Language', 'Text'] }), '%translate [Language] … [Text] …');
});
