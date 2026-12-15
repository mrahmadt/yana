// The brand fonts as @font-face rules with the variable TTFs embedded, for pages that must render offline.
import { readFileSync } from 'node:fs';

const embed = (file) => readFileSync(new URL(`../../fonts/${file}`, import.meta.url)).toString('base64');

export function fontFaceCss() {
  return [
    `@font-face{font-family:"Gabarito";src:url(data:font/ttf;base64,${embed('Gabarito-VF.ttf')}) format("truetype");font-weight:400 900;font-display:block}`,
    `@font-face{font-family:"Rethink Sans";src:url(data:font/ttf;base64,${embed('RethinkSans-VF.ttf')}) format("truetype");font-weight:400 800;font-display:block}`,
  ].join('\n');
}
