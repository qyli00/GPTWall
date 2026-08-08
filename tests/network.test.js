import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

import { chatCompletion, testConnection } from '../extension/lib/llm-client.js';
import { executeExternalRequest, getOriginPattern } from '../extension/lib/external-request.js';

test('the service-worker request boundary validates destinations and preserves JSON responses', async () => {
  let captured;
  const result = await executeExternalRequest({
    url: 'https://models.example.test:8443/v1/models',
    headers: { Authorization: 'Bearer test', 'X-Untrusted': 'drop-me' },
  }, {
    fetchImpl: async (url, options) => {
      captured = { url, options };
      return new Response(JSON.stringify({ data: [{ id: 'model-a' }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    },
  });

  assert.equal(getOriginPattern('https://models.example.test:8443/v1'), 'https://models.example.test/*');
  assert.equal(captured.url, 'https://models.example.test:8443/v1/models');
  assert.equal(captured.options.headers.Authorization, 'Bearer test');
  assert.equal(captured.options.headers['X-Untrusted'], undefined);
  assert.equal(result.data.data[0].id, 'model-a');
  await assert.rejects(
    () => executeExternalRequest({ url: 'file:///private/model' }, { fetchImpl: async () => null }),
    /Only HTTP\(S\)/,
  );
});

test('external LLM requests use the extension service-worker broker, never page fetch', async () => {
  const originalChrome = globalThis.chrome;
  const originalFetch = globalThis.fetch;
  const messages = [];
  let pageFetches = 0;
  globalThis.fetch = async () => {
    pageFetches += 1;
    throw new Error('content-page fetch should not run');
  };
  globalThis.chrome = {
    runtime: {
      sendMessage: async message => {
        messages.push(message);
        if (message.request.url.endsWith('/models')) {
          return { ok: true, status: 200, data: { data: [{ id: 'local-model' }] } };
        }
        return {
          ok: true,
          status: 200,
          data: { choices: [{ message: { content: 'protected response' } }] },
        };
      },
    },
  };

  try {
    const settings = { serverUrl: 'https://models.example.test', model: 'local-model', apiKey: 'secret' };
    const completion = await chatCompletion(settings, 'hello');
    const connection = await testConnection(settings);

    assert.equal(completion, 'protected response');
    assert.deepEqual(connection, { ok: true, models: ['local-model'] });
    assert.equal(pageFetches, 0);
    assert.equal(messages.length, 2);
    assert.ok(messages.every(message => message.type === 'gptwall:external-request'));
  } finally {
    globalThis.chrome = originalChrome;
    globalThis.fetch = originalFetch;
  }
});

test('extension CSP permits user-approved HTTP and HTTPS model hosts', async () => {
  const manifest = JSON.parse(await readFile(
    new URL('../extension/manifest.json', import.meta.url),
    'utf8',
  ));
  const csp = manifest.content_security_policy.extension_pages;
  const connectDirective = csp.split(';')
    .map(part => part.trim())
    .find(part => part.startsWith('connect-src'));
  const sources = connectDirective.split(/\s+/).slice(1);

  assert.ok(sources.includes('http:'), 'connect-src should allow approved HTTP origins');
  assert.ok(sources.includes('https:'), 'connect-src should allow approved HTTPS origins');
  assert.deepEqual(manifest.optional_host_permissions, ['http://*/*', 'https://*/*']);
});
