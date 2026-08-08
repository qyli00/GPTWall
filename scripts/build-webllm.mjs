import { build } from 'esbuild';
import { mkdir, rm } from 'node:fs/promises';

const outputDirectory = new URL('../extension/vendor/', import.meta.url);
await rm(outputDirectory, { recursive: true, force: true });
await mkdir(outputDirectory, { recursive: true });

const shared = {
  bundle: true,
  platform: 'browser',
  target: ['chrome124'],
  sourcemap: false,
  minify: true,
  legalComments: 'none',
};

await build({
  ...shared,
  entryPoints: {
    'webllm-client': new URL('./webllm-client-entry.js', import.meta.url).pathname,
    'webllm-worker': new URL('./webllm-worker-entry.js', import.meta.url).pathname,
  },
  outdir: outputDirectory.pathname,
  format: 'esm',
  splitting: true,
  chunkNames: 'chunks/[name]-[hash]',
});
