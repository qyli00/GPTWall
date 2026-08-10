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

test('a renamed built-in answers to its new command and drops the old one', () => {
  const overrides = {
    tldr: { name: 'sum', label: 'Summarize', fields: ['input'], template: 'Condense:\n\n{input}' },
  };

  const renamed = templates.expandTemplate('%sum some notes', [], overrides);
  assert.equal(renamed.matched, true);
  assert.equal(renamed.valid, true);
  assert.match(renamed.expanded, /Condense:/);

  assert.equal(templates.expandTemplate('%tldr some notes', [], overrides).matched, false);
  const names = templates.getCommandSuggestions('%', [], overrides).map(item => item.name);
  assert.ok(names.includes('sum'));
  assert.ok(!names.includes('tldr'));
});

test('changing a built-in’s fields replaces its parsing, shorthand, and aliases', () => {
  const overrides = {
    rewrite: { fields: ['Tone', 'Body'], template: 'In a {Tone} tone:\n\n{Body}' },
  };

  const result = templates.expandTemplate('%rewrite [Tone] warm [Body] my draft', [], overrides);
  assert.equal(result.valid, true);
  assert.match(result.expanded, /In a warm tone:/);
  assert.match(result.expanded, /my draft/);

  // "Style" aliased to Requirement on the stock template; that field is gone.
  const stale = templates.expandTemplate('%rewrite [Style] warm [Text] my draft', [], overrides);
  assert.equal(stale.valid, false);
});

test('a hidden built-in stops expanding and leaves the autocomplete list', () => {
  const overrides = { polish: { hidden: true } };

  assert.equal(templates.expandTemplate('%polish some text', [], overrides).matched, false);
  assert.ok(!templates.getCommandSuggestions('%', [], overrides).map(item => item.name).includes('polish'));
  // Untouched built-ins are unaffected.
  assert.equal(templates.expandTemplate('%tldr some text', [], overrides).matched, true);
});

test('a rename onto another built-in falls back rather than shadowing it', () => {
  const overrides = {
    polish: { name: 'tldr', label: 'Polish', fields: ['input'], template: 'Polish:\n\n{input}' },
  };

  // %tldr must still be the real summarizer, and %polish must survive.
  assert.match(templates.expandTemplate('%tldr some text', [], overrides).expanded, /Summarize the key points/);
  assert.match(templates.expandTemplate('%polish some text', [], overrides).expanded, /Polish:/);
});

test('an override missing a placeholder for its own fields is ignored', () => {
  const overrides = { tldr: { fields: ['input'], template: 'No placeholder here.' } };
  assert.match(templates.expandTemplate('%tldr some text', [], overrides).expanded, /Summarize the key points/);
});
