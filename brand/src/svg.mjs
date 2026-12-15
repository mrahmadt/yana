// Shared helpers for the SVG strings that the kit writes.

export const fmt = (value) => String(Math.round(value * 100) / 100);

export function escapeXml(text) {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export function svgDocument({ width, height, title, body, style }) {
  const w = fmt(width);
  const h = fmt(height);
  const lines = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img">`,
    `<title>${escapeXml(title)}</title>`,
  ];
  if (style) lines.push(`<style>${style}</style>`);
  lines.push(body, '</svg>', '');
  return lines.join('\n');
}

export const points = (list) => list.map(([x, y]) => `${fmt(x)},${fmt(y)}`).join(' ');

export function viewBoxSize(svg) {
  const match = /viewBox="0 0 ([\d.]+) ([\d.]+)"/.exec(svg);
  if (!match) throw new Error('the SVG has no viewBox starting at 0 0');
  return { width: Number(match[1]), height: Number(match[2]) };
}

// The x and y coordinates of a path made only of M, L, Q, C and Z commands with absolute pairs.
export function pathPoints(d) {
  const numbers = d.match(/-?\d+(?:\.\d+)?/g)?.map(Number) ?? [];
  const pairs = [];
  for (let i = 0; i + 1 < numbers.length; i += 2) pairs.push([numbers[i], numbers[i + 1]]);
  return pairs;
}

export function cubicPoints(p0, p1, p2, p3, steps = 24) {
  const out = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const u = 1 - t;
    out.push([
      u ** 3 * p0[0] + 3 * u * u * t * p1[0] + 3 * u * t * t * p2[0] + t ** 3 * p3[0],
      u ** 3 * p0[1] + 3 * u * u * t * p1[1] + 3 * u * t * t * p2[1] + t ** 3 * p3[1],
    ]);
  }
  return out;
}

export function bounds(list) {
  const xs = list.map(([x]) => x);
  const ys = list.map(([, y]) => y);
  return { minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys) };
}
