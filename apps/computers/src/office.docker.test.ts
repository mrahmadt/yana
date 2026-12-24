import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { IMAGE } from './names';

// Against the real Docker, as docker.test.ts.
const on = process.env.COMPUTERS_DOCKER_TEST === '1';
const fixture = (name: string) => readFileSync(new URL(`../../server/test/fixtures/office/${name}`, import.meta.url));

describe.runIf(on)('the reader of Office files in the computer image', { timeout: 120_000 }, () => {
  const script = readFileSync(new URL('../reader/office.py', import.meta.url), 'utf8');
  const run = (input: Buffer) =>
    spawnSync(
      'docker',
      ['run', '--rm', '-i', '--network=none', '--user=yana', '--entrypoint=python3', IMAGE, '-I', '-c', script],
      { input, maxBuffer: 2 ** 26 },
    );
  const read = (name: string) => {
    const { stdout, stderr, status } = run(fixture(name));
    expect(status, stderr.toString()).toBe(0);
    return JSON.parse(stdout.toString()) as { kind: string; text: string };
  };

  it('reads a Word file: title, tables by row, footnotes and Arabic, without page headers', () => {
    expect(read('contract.docx')).toEqual({
      kind: 'word',
      text: [
        'Flat 12, Salmiya\n\nFor the family\n\nRental contract\n\nThe flat in Salmiya is rented for one year.[1]',
        'مدة العقد سنة واحدة\n\nItem | KWD\nRent | 450\nDeposit | 900\n\nFloor | Lift Stairs\n | Roof\n\n[1] The late fee is capped at 40 KWD.',
      ].join('\n\n'),
    });
  });

  it('reads an Excel file: dates, formulas without a value, hidden sheets, and says where a long sheet is cut', () => {
    const { kind, text } = read('budget.xlsx');
    expect(kind).toBe('excel');
    const [budget, hidden, log = ''] = text.split('\n\n');
    expect(budget).toBe(
      '[Sheet: Budget]\nDate\tItem\tKWD\n2026-03-01\tGroceries\t194\n2026-03-02 14:30:00\tFuel\t21.5\n\tTotal\t=SUM(C2:C3)\n\tHalf\t107.75\n\t\tend',
    );
    expect(hidden).toBe('[Sheet: ميزانية] (hidden)\nمدرسة\t1200');
    const lines = log.split('\n');
    expect(lines.slice(0, 3)).toEqual([
      '[Sheet: Log]',
      '[This sheet is cut: the text holds the first 5000 rows with content. The sheet goes on to row 5200.]',
      '1\treading 1',
    ]);
    expect(lines.at(-1)).toBe('5000\treading 5000');
  });

  it('reads a PowerPoint file in the order on screen, with notes, tables by row, SmartArt and hidden slides', () => {
    expect(read('trip.pptx')).toEqual({
      kind: 'powerpoint',
      text: [
        '[Slide 1]\nFlights\nNotes: Ask for aisle seats 2027',
        '[Slide 2]\nالميزانية\nBudget',
        '[Slide 3] (hidden)\nHotel |  | 50\nTaxi | 9 | 12\nPack, then fly',
      ].join('\n\n'),
    });
  });

  it('tells another kind of file from a broken one', () => {
    // A ZIP file with nothing in it.
    expect(run(Buffer.concat([Buffer.from('PK\x05\x06'), Buffer.alloc(18)])).status).toBe(3);
    const contract = fixture('contract.docx');
    expect(run(contract.subarray(0, Math.floor(contract.length * 0.6))).status).toBe(1);
    expect(run(fixture('locked.docx')).status).toBe(1);
  });
});
