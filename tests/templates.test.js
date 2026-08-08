import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const source = await readFile(new URL('../extension/content/templates.js', import.meta.url), 'utf8');
const sandbox = { window: {} };
vm.runInNewContext(source, sandbox);
const templates = sandbox.window.__gptwall_templates;

test('rewrite keeps a concise single-field shortcut', () => {
  const result = templates.expandTemplate('%rewrite My rough paragraph.', []);
  assert.equal(result.matched, true);
  assert.equal(result.valid, true);
  assert.match(result.expanded, /natural.*concise/i);
  assert.match(result.expanded, /My rough paragraph\./);
});

test('rewrite accepts optional requirement and text parameters in either order', () => {
  const first = templates.expandTemplate(
    '%rewrite [Requirement] natural and concise [Text] A long draft',
    [],
  );
  const second = templates.expandTemplate(
    '%rewrite [text] A long draft\n[style] warm and direct',
    [],
  );

  assert.equal(first.valid, true);
  assert.match(first.expanded, /requirement: natural and concise\./i);
  assert.match(first.expanded, /natural and concise/);
  assert.match(first.expanded, /A long draft/);
  assert.equal(second.valid, true);
  assert.match(second.expanded, /warm and direct/);
});

test('field values preserve brackets and escaped reserved field markers', () => {
  const result = templates.expandTemplate(
    '%rewrite [Requirement] keep [[Text]] literally and preserve [a, b]\n[Text] Use [] and [name] in the result.',
    [],
  );

  assert.equal(result.valid, true);
  assert.match(result.expanded, /keep \[Text\] literally and preserve \[a, b\]/);
  assert.match(result.expanded, /Use \[\] and \[name\] in the result\./);
  assert.match(
    templates.expandTemplate('%polish Keep [[ordinary brackets]] and literal [[input]].', []).expanded,
    /Keep \[\[ordinary brackets\]\] and literal \[input\]\./,
  );
});

test('multi-field templates reject missing required fields with a useful error', () => {
  const result = templates.expandTemplate('%reply2 [Email] Hello there', []);
  assert.equal(result.matched, true);
  assert.equal(result.valid, false);
  assert.deepEqual([...result.missingFields], ['Draft']);
  assert.match(result.error, /\[Draft\]/);
});

test('malformed or built-in-shadowing custom templates are ignored safely', () => {
  const customTemplates = [
    null,
    { name: 'rewrite', label: 'Shadow built-in', fields: ['input'], template: 'Bad {input}' },
    { name: 'unsafe\" onclick=\"alert(1)', fields: ['input'], template: '{input}' },
    { name: 'review', label: 'Review', fields: ['Text'], template: 'Review this: {Text}' },
  ];

  const builtIn = templates.expandTemplate('%rewrite Keep this concise.', customTemplates);
  const custom = templates.expandTemplate('%review [Text] Hello', customTemplates);
  const suggestions = templates.getCommandSuggestions('%rev', customTemplates);

  assert.match(builtIn.expanded, /natural.*concise/i);
  assert.equal(custom.valid, true);
  assert.match(custom.expanded, /Review this: Hello/);
  assert.deepEqual([...suggestions].map(item => item.name), ['review']);
});

test('validated built-in overrides change expansion and autocomplete labels', () => {
  const overrides = {
    rewrite: {
      label: 'Rewrite my way',
      template: 'Apply this rule: {Requirement}\n\nReworked input: {Text}',
    },
  };
  const result = templates.expandTemplate('%rewrite Keep this short.', [], overrides);
  const suggestion = templates.getCommandSuggestions('%rew', [], overrides)[0];

  assert.equal(result.valid, true);
  assert.match(result.expanded, /Apply this rule: natural, concise, and clear/);
  assert.match(result.expanded, /Reworked input: Keep this short\./);
  assert.equal(suggestion.label, 'Rewrite my way');
  assert.deepEqual([...suggestion.fields], ['Requirement', 'Text']);
});

test('malformed built-in overrides fall back to the source template', () => {
  const result = templates.expandTemplate('%rewrite Keep this short.', [], {
    rewrite: { label: 'Broken', template: 'No placeholders here' },
  });

  assert.equal(result.valid, true);
  assert.match(result.expanded, /preserving its meaning/);
  assert.doesNotMatch(result.expanded, /No placeholders here/);
});
