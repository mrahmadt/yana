// The fine lines on the navy look's header, like the strings of kites: a tile that repeats both ways without a seam.
const width = 390;
const gap = 7;
const count = 12;
const height = count * gap;

// Each line is the sum of two waves that close at the tile's width.
function line(index: number, down: number) {
  const point = (x: number) => {
    const turn = (2 * Math.PI * x) / width;
    const long = (3.4 + 1.3 * Math.sin(index * 1.7)) * Math.sin(turn + index * 0.9);
    const short = (1.6 + 0.7 * Math.cos(index * 2.3)) * Math.sin(2 * turn + index * 1.9 + 1);
    return `${x},${(gap * index + gap / 2 + long + short + down).toFixed(1)}`;
  };
  return `<polyline points='${Array.from({ length: width / 15 + 1 }, (_, step) => point(step * 15)).join(' ')}'/>`;
}

// The line at one edge is drawn again beyond the other, so that its wave is whole.
const lines = [line(count - 1, -height), ...Array.from({ length: count }, (_, index) => line(index, 0)), line(0, height)];

const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='${width}' height='${height}' viewBox='0 0 ${width} ${height}'><g fill='none' stroke='#fff' stroke-opacity='.07' stroke-width='.7'>${lines.join('')}</g></svg>`;

export const strings = `url("data:image/svg+xml,${svg.replace(/#/g, '%23').replace(/</g, '%3C').replace(/>/g, '%3E')}")`;
