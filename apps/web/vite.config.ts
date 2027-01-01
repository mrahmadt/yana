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
          // built-assets.json lists them with their copies: the server keeps only these for long.
          const built: string[] = [];
          for (const file of Object.values(bundle)) {
            // A picture is small already: it is listed as it is.
            if (/^assets\/[^/]+\.png$/.test(file.fileName)) built.push(file.fileName);
            if (!/^assets\/[^/]+\.(js|css|ttf)$/.test(file.fileName)) continue;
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
            built.push(file.fileName, `${file.fileName}.br`, `${file.fileName}.gz`);
          }
          this.emitFile({ type: 'asset', fileName: 'built-assets.json', source: JSON.stringify(built.sort()) });
        },
      },
    },
  ],
  // Workspace packages are read from their TypeScript source.
  resolve: { conditions: ['development', ...defaultClientConditions] },
  server: { proxy: { '/api': 'http://localhost:3000' } },
  build: { outDir: 'dist', emptyOutDir: true },
});
