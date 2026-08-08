import test from 'node:test';
import assert from 'node:assert/strict';

import { annotateText, extractEntities } from '../extension/lib/ner.js';

test('NER keeps the most specific person match and detects common sensitive formats', () => {
  const text = 'Alice Chen used sk-abcdefghijklmnop for card 4111 1111 1111 1111 in 2024.';
  const graph = extractEntities(text);

  assert.ok(graph.nodes.some(node => node.id === 'Alice Chen' && node.type === 'person'));
  assert.ok(!graph.nodes.some(node => node.id === 'Alice' && node.type === 'person'));
  assert.ok(graph.nodes.some(node => node.type === 'api_key'));
  assert.ok(graph.nodes.some(node => node.type === 'credit_card'));
  assert.ok(graph.nodes.some(node => node.id === '2024' && node.type === 'year'));
});

test('NER annotation escapes source HTML and highlights from source offsets', () => {
  const html = annotateText('<script>alert(1)</script> Contact alice@example.com?a=1&b=2');

  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /&lt;script&gt;/);
  assert.match(html, /<mark class="ner-entity"[^>]*>alice@example\.com<\/mark>/);
  assert.match(html, /&amp;b=2/);
});
