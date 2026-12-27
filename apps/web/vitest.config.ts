import { defineConfig } from 'vitest/config';

// The web app's logic that needs no browser.
export default defineConfig({
  test: { name: 'web', environment: 'node', include: ['src/**/*.test.{ts,tsx}'] },
});
