import { gzipSync } from 'node:zlib';
import react from '@vitejs/plugin-react';
import { defaultClientConditions, defineConfig } from 'vite';

export default defineConfig({
  plugins: [
    react(),
    {
      name: 'precompress-web',
      apply: 'build',
      generateBundle: {
        order: 'post',
        handler(_options, bundle) {
          // Compress the final assets once, before they cross the tunnel. Keep the originals too.
          for (const file of Object.values(bundle)) {
            if (!/\.(js|css)$/.test(file.fileName)) continue;
            const source = gzipSync(file.type === 'chunk' ? file.code : file.source);
            this.emitFile({ type: 'asset', fileName: `${file.fileName}.gz`, source });
          }
        },
      },
    },
  ],
  // Workspace packages are read from their TypeScript source.
  resolve: { conditions: ['development', ...defaultClientConditions] },
  server: { proxy: { '/api': 'http://localhost:3000' } },
  build: { outDir: 'dist', emptyOutDir: true },
});
