import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['src/**/*.test.ts', 'src/**/*.test.tsx', 'scripts/**/*.test.ts'],
    environment: 'node',
    // Keep base.css's real text for `?raw` imports (the shared chat-layout test reads computed widths from it).
    css: { include: [/design-system\/base\.css/] },
    testTimeout: 60_000,
    globalSetup: ['scripts/vitest-global-setup.ts'],
  },
});
