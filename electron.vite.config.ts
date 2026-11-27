import { defineConfig } from 'electron-vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('.', import.meta.url));

export default defineConfig({
  main: {
    // Decision M1-6: staging-only behaviour is compiled in, not switched by the environment at run time.
    // The GitHub OAuth Client ID is public (Device Flow, no client secret); set LABEO_GITHUB_CLIENT_ID at build time.
    define: {
      __LABEO_BUILD_CHANNEL__: JSON.stringify(process.env.LABEO_BUILD_CHANNEL === 'staging' ? 'staging' : 'stable'),
      __LABEO_GITHUB_CLIENT_ID__: JSON.stringify(/^[A-Za-z0-9._-]{0,64}$/.test(process.env.LABEO_GITHUB_CLIENT_ID ?? '') ? (process.env.LABEO_GITHUB_CLIENT_ID ?? '') : ''),
    },
    build: {
      externalizeDeps: true, // better-sqlite3, @napi-rs/keyring and electron-updater stay in node_modules (native / large)
      // The Cursor worker is its own entry: Labeo runs it on its Node runtime inside the supervisor (docs/05, M4).
      rollupOptions: { input: { index: resolve(root, 'src/main/index.ts'), 'cursor-worker': resolve(root, 'src/adapters/cursor-cli/worker.ts') } },
    },
  },
  preload: {
    build: {
      externalizeDeps: true,
      // Sandboxed preloads must be CommonJS scripts.
      rollupOptions: { input: { index: resolve(root, 'src/preload/index.ts'), browser: resolve(root, 'src/preload/browser.ts'), overlay: resolve(root, 'src/preload/overlay.ts') }, output: { format: 'cjs', entryFileNames: '[name].cjs' } },
    },
  },
  renderer: {
    root: resolve(root, 'src/renderer'),
    plugins: [
      react(),
      // Dev server only: the React Refresh preamble is an inline script, so the <meta> CSP must allow it while serving.
      // `vite build` skips this plugin, so the packaged renderer keeps script-src 'self'. Mirrors DEV_CSP in src/main/window.ts.
      {
        name: 'labeo-dev-csp',
        apply: 'serve',
        transformIndexHtml: (html: string) => html.replace("script-src 'self';", "script-src 'self' 'unsafe-inline';"),
      },
    ],
    build: { rollupOptions: { input: { index: resolve(root, 'src/renderer/index.html'), overlay: resolve(root, 'src/renderer/overlay.html') } } },
  },
});
