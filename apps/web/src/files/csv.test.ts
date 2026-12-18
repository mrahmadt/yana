import { describe, expect, it } from 'vitest';
import { parseCsv, separatorOf } from './csv';

describe('parseCsv', () => {
  it('reads plain rows, with or without a last line break', () => {
    expect(parseCsv('a,b\n1,2\n')).toEqual({
      rows: [
        ['a', 'b'],
        ['1', '2'],
      ],
      total: 2,
    });
    expect(parseCsv('a,b\n1,2')).toEqual({
      rows: [
        ['a', 'b'],
        ['1', '2'],
      ],
      total: 2,
    });
  });

  it('reads quoted fields with separators, line breaks and doubled quotes inside', () => {
    const text = 'name,note\r\n"Rashid, Omar","He said ""hello""\r\nand left"\r\n';
    expect(parseCsv(text).rows).toEqual([
      ['name', 'note'],
      ['Rashid, Omar', 'He said "hello"\r\nand left'],
    ]);
  });

  it('reads CRLF, LF and CR line ends, and empty fields', () => {
    expect(parseCsv('a,,c\r\nd,e,\rf\n').rows).toEqual([['a', '', 'c'], ['d', 'e', ''], ['f']]);
  });

  it('leaves out a byte order mark, and reads Arabic as it is', () => {
    expect(parseCsv('﻿الاسم,المدينة\nعمر,الدمام').rows).toEqual([
      ['الاسم', 'المدينة'],
      ['عمر', 'الدمام'],
    ]);
  });

  it('keeps at most maxRows rows and counts them all', () => {
    const text = Array.from({ length: 250 }, (_, index) => `${index},x`).join('\n');
    const table = parseCsv(text, { maxRows: 200 });
    expect(table.rows).toHaveLength(200);
    expect(table.total).toBe(250);
    expect(table.rows[199]).toEqual(['199', 'x']);
  });

  it('reads tab-separated text when the file is .tsv', () => {
    expect(separatorOf('log.TSV')).toBe('\t');
    expect(separatorOf('log.csv')).toBe(',');
    expect(parseCsv('a\tb,c\n1\t2', { separator: separatorOf('x.tsv') }).rows).toEqual([
      ['a', 'b,c'],
      ['1', '2'],
    ]);
  });

  it('reads an empty file as no rows', () => {
    expect(parseCsv('')).toEqual({ rows: [], total: 0 });
  });
});
