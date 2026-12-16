import { defineConfig } from 'vite';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('.', import.meta.url));

export default defineConfig({
  // Same two build-time flags as electron.vite.config.ts main.
  define: {
    __LABEO_BUILD_CHANNEL__: JSON.stringify(process.env.LABEO_BUILD_CHANNEL === 'staging' ? 'staging' : 'stable'),
    __LABEO_GITHUB_CLIENT_ID__: JSON.stringify(/^[A-Za-z0-9._-]{0,64}$/.test(process.env.LABEO_GITHUB_CLIENT_ID ?? '') ? (process.env.LABEO_GITHUB_CLIENT_ID ?? '') : ''),
  },
  build: {
    ssr: true,
    outDir: resolve(root, 'out/sidecar'),
    emptyOutDir: true,
    rollupOptions: {
      input: {
        index: resolve(root, 'src/sidecar/index.ts'),
        'cursor-worker': resolve(root, 'src/adapters/cursor-cli/worker.ts'),
      },
      output: { format: 'es', entryFileNames: '[name].js' },
      // Bare specifiers stay in node_modules (better-sqlite3, keyring, the Cursor SDK).
      external: (id) => id.startsWith('node:') || (!id.startsWith('.') && !id.startsWith('/') && !/^[A-Za-z]:[\\/]/.test(id) && !id.startsWith('\0')),
    },
  },
});
