// The background of an assistant's computer: fine lines like the strings of kites, one of them saffron, and the logo's
// kite in the middle. As large as the computer's screen (apps/computers/image/start.sh).
import { masterKite } from './kite.mjs';
import { CORE, MONO } from './palette.mjs';
import { fmt, svgDocument } from './svg.mjs';

const width = 1280;
const height = 800;
const gap = 26;
const bright = 21;
const kiteHeight = 150;

// Each line is the sum of two waves.
function line(index) {
  const point = (x) => {
    const turn = (2 * Math.PI * x) / width;
    const long = (15 + 6 * Math.sin(index * 0.7)) * Math.sin(turn + index * 0.21);
    const short = (7 + 3 * Math.cos(index * 0.9)) * Math.sin(2 * turn + index * 0.33 + 1);
    return `${x},${fmt(gap * (index + 0.5) + long + short)}`;
  };
  const points = Array.from({ length: width / 10 + 1 }, (_, step) => point(step * 10)).join(' ');
  return index === bright
    ? `<polyline points="${points}" stroke="${CORE.saffron}" stroke-opacity="0.75" stroke-width="1.6"/>`
    : `<polyline points="${points}" stroke="${MONO.white}" stroke-opacity="0.1" stroke-width="1.1"/>`;
}

export function computerBackground() {
  const lines = Array.from({ length: height / gap + 4 }, (_, index) => line(index - 2)).join('');
  const kite = masterKite({ variant: 'color-dark' });
  const scale = kiteHeight / kite.height;
  const left = (width - kite.width * scale) / 2;
  const top = height / 2 - 20 - kiteHeight / 2;
  return {
    width,
    height,
    svg: svgDocument({
      width,
      height,
      title: 'Background of a computer',
      body: `<rect width="${width}" height="${height}" fill="${CORE.deepSky}"/><g fill="none">${lines}</g><g transform="translate(${fmt(left)} ${fmt(top)}) scale(${scale.toFixed(4)})">${kite.body}</g>`,
    }),
  };
}
