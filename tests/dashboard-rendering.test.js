import test from 'node:test';
import assert from 'node:assert/strict';

import { buildAnnotatedHtml } from '../extension/app/components/text-annotator.js';
import { renderRecord } from '../extension/app/components/sidebar.js';

test('exact-value policies highlight source text even without a graph node', () => {
  const prompt = { id: 'p1', prompt: 'Project Finch is confidential.', graph: { nodes: [], edges: [] } };
  const policy = {
    id: 1,
    done: true,
    method: 'mask',
    fields: [{ type: 'label_pos', data: [{ val: 'Project Finch' }] }],
  };

  const html = buildAnnotatedHtml(prompt.prompt, prompt, [], [], [], null, [policy]);
  assert.match(html, /<mark class="ann-effect">Project Finch<\/mark>/);

  const suggestionHtml = buildAnnotatedHtml(prompt.prompt, prompt, [], [], [policy], 1, []);
  assert.match(suggestionHtml, /<mark class="ann-predict">Project Finch<\/mark>/);
});

test('saved policy contexts are escaped before dashboard markup insertion', () => {
  const html = renderRecord({
    id: 9,
    done: true,
    method: 'mask',
    fields: [],
    context: ['person<img src=x onerror=alert(1)>'],
  }, []);

  assert.doesNotMatch(html, /<img/i);
  assert.match(html, /&lt;img/);
});
