import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('.', import.meta.url));

export default defineConfig({
  root: resolve(repo, 'src/renderer'),
  base: './',
  plugins: [
    react(),
    {
      name: 'labeo-tauri-html',
      // `pre`: Vite collects module scripts before later hooks, and would drop the bridge from the build.
      transformIndexHtml: {
        order: 'pre',
        handler: (html: string) => html
          .replace(
            '<script type="module" src="./main.tsx"></script>',
            '<script type="module" src="./tauri-bridge.ts"></script>\n    <script type="module" src="./main.tsx"></script>',
          )
          .replace(
            "connect-src 'self' ws://localhost:*;",
            "connect-src 'self' ws://localhost:* ipc: http://ipc.localhost;",
          ),
      },
    },
    // Dev server only: the React Refresh preamble is an inline script. `vite build` skips this plugin.
    {
      name: 'labeo-dev-csp',
      apply: 'serve',
      transformIndexHtml: (html: string) => html.replace("script-src 'self';", "script-src 'self' 'unsafe-inline';"),
    },
  ],
  server: { port: 1420, strictPort: true },
  build: {
    outDir: resolve(repo, 'out/tauri-renderer'),
    emptyOutDir: true,
    rollupOptions: { input: resolve(repo, 'src/renderer/index.html') },
  },
});
