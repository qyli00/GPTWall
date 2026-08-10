import assert from 'node:assert/strict';
import { access, readFile } from 'node:fs/promises';

const root = new URL('../', import.meta.url);
const manifest = JSON.parse(await readFile(new URL('extension/manifest.json', root), 'utf8'));

assert.equal(manifest.manifest_version, 3);
for (const path of [
  manifest.action.default_popup,
  manifest.background.service_worker,
  'app/app.html',
  'content/conversation-scope.js',
  'lib/ner.js',
  'lib/policy-matching.js',
  'lib/protection-plan.js',
  'popup/policy-view.js',
  'popup/template-view.js',
  'vendor/webllm-client.js',
  'vendor/webllm-worker.js',
]) {
  await access(new URL(`extension/${path}`, root));
}

console.log(`Extension ${manifest.name} v${manifest.version}: manifest and runtime assets verified.`);
