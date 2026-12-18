// A small reader of comma- (or tab-) separated text for a file's preview: quoted fields, doubled quotes inside them,
// and lines that end in CRLF, LF or CR. It reads at most `maxRows` rows and counts the rest.
export type CsvTable = { rows: string[][]; total: number };

export function parseCsv(text: string, { separator = ',', maxRows = 200 } = {}): CsvTable {
  const rows: string[][] = [];
  let total = 0;
  let row: string[] = [];
  let field = '';
  let quoted = false;
  // Whether the current row has anything yet, so that a last line break makes no empty row.
  let started = false;
  const endRow = () => {
    row.push(field);
    total += 1;
    if (rows.length < maxRows) rows.push(row);
    row = [];
    field = '';
    started = false;
  };
  // A byte order mark is not part of the first field.
  const start = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  for (let index = start; index < text.length; index += 1) {
    const char = text[index];
    if (quoted) {
      if (char === '"') {
        if (text[index + 1] === '"') {
          field += '"';
          index += 1;
        } else quoted = false;
      } else field += char;
      continue;
    }
    if (char === '"' && field === '') {
      quoted = true;
      started = true;
    } else if (char === separator) {
      row.push(field);
      field = '';
      started = true;
    } else if (char === '\r' || char === '\n') {
      if (char === '\r' && text[index + 1] === '\n') index += 1;
      endRow();
    } else {
      field += char;
      started = true;
    }
  }
  if (started || field !== '') endRow();
  return { rows, total };
}

// The separator of a file by its name: tabs for .tsv, commas otherwise.
export const separatorOf = (name: string) => (/\.tsv$/i.test(name) ? '\t' : ',');
