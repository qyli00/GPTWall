import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

import {
  countTemplateEntries,
  getTemplateUsage,
  renderTemplateCatalog,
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
  assert.equal(countTemplateEntries([], customs), 1);
});

test('derives concise usage syntax from template fields', () => {
  assert.equal(getTemplateUsage({ name: 'polish', fields: ['input'] }), '%polish <text>');
  assert.equal(getTemplateUsage({ name: 'translate', fields: ['Language', 'Text'] }), '%translate [Language] … [Text] …');
});
