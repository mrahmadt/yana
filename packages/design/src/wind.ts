// The lines of wind in the free space of the side menu, in the sky look. `strength`: 1 on the light sky, less in the dark.
export function wind(strength: number) {
  const line = (opacity: number, path: string) =>
    `<path stroke-opacity='${Number((opacity * strength).toFixed(3))}' d='${path}'/>`;
  const lines = [
    line(0.75, 'M-10 96C60 60 110 128 176 96S236 40 206 34S176 62 200 68'),
    line(0.55, 'M40 150C110 120 160 176 274 138'),
    line(0.4, 'M-10 204C50 182 96 226 150 204'),
  ];
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='264' height='300' viewBox='0 0 264 300'><g fill='none' stroke='#fff' stroke-width='2' stroke-linecap='round'>${lines.join('')}</g></svg>`;
  return `url("data:image/svg+xml,${svg.replace(/#/g, '%23').replace(/</g, '%3C').replace(/>/g, '%3E')}")`;
}
