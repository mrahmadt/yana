// Builds the brand kit: node brand/scripts/build.mjs [step ...]
// With no step named it runs DEFAULT_ORDER. The outlines step needs Swift and runs only when named.
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const DEFAULT_ORDER = ['tokens', 'logo', 'icons', 'assistants', 'motion', 'social', 'computer', 'book'];
export const STEPS = ['outlines', ...DEFAULT_ORDER];

const kitDir = fileURLToPath(new URL('..', import.meta.url));

export function createContext() {
  let rasterizer;
  return {
    kitDir,
    async write(rel, data) {
      const file = join(kitDir, rel);
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, data);
    },
    raster() {
      rasterizer ??= import('./lib/raster.mjs').then((m) => m.createRasterizer());
      return rasterizer;
    },
    async close() {
      if (rasterizer) await (await rasterizer).close();
    },
  };
}

export async function build(steps) {
  const unknown = steps.filter((step) => !STEPS.includes(step));
  if (unknown.length > 0) throw new Error(`unknown step: ${unknown.join(', ')}`);
  const ctx = createContext();
  try {
    for (const step of steps) {
      const started = Date.now();
      const { run } = await import(`./steps/${step}.mjs`);
      await run(ctx);
      console.log(`${step}: done in ${Date.now() - started} ms`);
    }
  } finally {
    await ctx.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const steps = process.argv.slice(2);
  await build(steps.length > 0 ? steps : DEFAULT_ORDER);
}
