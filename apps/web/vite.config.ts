import { brotliCompressSync, constants, gzipSync } from 'node:zlib';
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
            if (!/\.(js|css|ttf)$/.test(file.fileName)) continue;
            const source = file.type === 'chunk' ? Buffer.from(file.code) : Buffer.from(file.source);
            const mode = file.fileName.endsWith('.ttf') ? constants.BROTLI_MODE_FONT : constants.BROTLI_MODE_TEXT;
            const brotli = brotliCompressSync(source, {
              params: {
                [constants.BROTLI_PARAM_QUALITY]: constants.BROTLI_MAX_QUALITY,
                [constants.BROTLI_PARAM_MODE]: mode,
                [constants.BROTLI_PARAM_SIZE_HINT]: source.length,
              },
            });
            this.emitFile({ type: 'asset', fileName: `${file.fileName}.br`, source: brotli });
            this.emitFile({ type: 'asset', fileName: `${file.fileName}.gz`, source: gzipSync(source) });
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
