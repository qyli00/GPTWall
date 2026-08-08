import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const source = await readFile(new URL('../extension/content/conversation-scope.js', import.meta.url), 'utf8');
const sandbox = { window: {} };
vm.runInNewContext(source, sandbox);
const conversations = sandbox.window.__gptwall_conversations;

function identity(hostname, pathname, search = '') {
  return conversations.getConversationIdentity({ hostname, pathname, search });
}

test('preserves mappings only for an armed new-chat canonicalization', () => {
  const fresh = identity('chatgpt.com', '/');
  const canonical = identity('chatgpt.com', '/c/conversation-123');
  const deadline = conversations.getCanonicalizationDeadline(fresh, 10_000);

  assert.equal(fresh.kind, 'new');
  assert.equal(canonical.kind, 'conversation');
  assert.equal(deadline, 40_000);
  assert.equal(conversations.shouldResetConversation(fresh, canonical, deadline, 10_000), false);
  assert.equal(conversations.shouldResetConversation(fresh, canonical, 0, 10_000), true);
  assert.equal(conversations.shouldResetConversation(fresh, canonical, 5_000, 10_000), true);
});

test('resets mappings when switching between established conversations', () => {
  const first = identity('claude.ai', '/chat/first');
  const second = identity('claude.ai', '/chat/second');

  assert.equal(conversations.getCanonicalizationDeadline(first, 10_000), 0);
  assert.equal(conversations.shouldResetConversation(first, second, 20_000, 10_000), true);
  assert.equal(conversations.shouldResetConversation(first, first, 0, 10_000), false);
});

test('recognizes canonical conversation routes on every supported site', () => {
  assert.equal(identity('chatgpt.com', '/g/custom-gpt/c/chat-id').kind, 'conversation');
  assert.equal(identity('claude.ai', '/chat/claude-id').kind, 'conversation');
  assert.equal(identity('gemini.google.com', '/app/gemini-id').kind, 'conversation');
});
