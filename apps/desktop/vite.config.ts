import react from '@vitejs/plugin-react';
import { defaultClientConditions, defineConfig } from 'vite';

// The app's own page (the connection screens). Its code is in apps/web/src/desktop, with the web app's components and
// texts; this builds it into the app.
export default defineConfig({
  root: 'renderer',
  base: './',
  plugins: [react()],
  // Workspace packages are read from their TypeScript source.
  resolve: { conditions: ['development', ...defaultClientConditions] },
  build: { outDir: '../dist/renderer', emptyOutDir: true, rollupOptions: { input: 'renderer/connect.html' } },
});
