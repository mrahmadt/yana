import { defineConfig } from 'vitest/config';

// The shell's rules that need no Electron.
export default defineConfig({
  test: { name: 'desktop', environment: 'node', include: ['src/**/*.test.ts'] },
});
