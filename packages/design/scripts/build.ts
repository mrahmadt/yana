import { writeFileSync } from 'node:fs';
import { renderCss, renderNative } from '../src/generate.ts';

const out = new URL('../generated/', import.meta.url);
writeFileSync(new URL('clarity.css', out), renderCss());
writeFileSync(new URL('clarity.native.ts', out), renderNative());
