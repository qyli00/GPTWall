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

test('NER types non-USD and code-qualified amounts as money, not as a generic number', () => {
  // A `number` node cannot satisfy a `money` policy — `number` is a generic
  // type word, so typesMatch() rejects it. Anything not typed `money` here is
  // sent to the provider unredacted.
  const cases = [
    ['My salary is €85,000 per year.', '€85,000'],
    ['We pay £45000 for the contract.', '£45000'],
    ['The bonus is 12000 GBP.', '12000 GBP'],
    ['Our revenue was 3.5 billion USD.', '3.5 billion USD'],
    ['We raised 2.5 million last quarter.', '2.5 million'],
    ['Their salary is $85,000 per year.', '$85,000'],
    ['The write-off was ¥90000 total.', '¥90000'],
  ];

  for (const [text, expected] of cases) {
    const { nodes } = extractEntities(text);
    assert.ok(
      nodes.some(node => node.id === expected && node.type === 'money'),
      `expected ${JSON.stringify(expected)} typed money in ${JSON.stringify(text)}, got ${JSON.stringify(nodes)}`,
    );
  }
});

test('NER keeps the full name when the surname is also a common English word', () => {
  // Rejecting these at the surname position still emitted the bare first name,
  // so the prompt went out half-redacted with the surname intact.
  for (const surname of ['Young', 'Long', 'Little', 'Small', 'Best', 'May']) {
    const text = `Please review the contract for Grace ${surname} before Friday.`;
    const { nodes } = extractEntities(text);

    assert.ok(
      nodes.some(node => node.id === `Grace ${surname}` && node.type === 'person'),
      `expected "Grace ${surname}" typed person, got ${JSON.stringify(nodes)}`,
    );
    assert.ok(!nodes.some(node => node.id === 'Grace' && node.type === 'person'));
  }
});

test('NER still rejects grammatical words in the surname position', () => {
  const { nodes } = extractEntities('We told Grace The Hague office was closed.');

  assert.ok(!nodes.some(node => node.id === 'Grace The'));
  assert.ok(nodes.some(node => node.id === 'Grace' && node.type === 'person'));
});

test('NER annotation escapes source HTML and highlights from source offsets', () => {
  const html = annotateText('<script>alert(1)</script> Contact alice@example.com?a=1&b=2');

  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /&lt;script&gt;/);
  assert.match(html, /<mark class="ner-entity"[^>]*>alice@example\.com<\/mark>/);
  assert.match(html, /&amp;b=2/);
});
