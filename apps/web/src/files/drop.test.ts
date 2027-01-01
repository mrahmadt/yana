import { expect, it } from 'vitest';
import { readDrop } from './drop';

const item = (name: string, isDirectory = false) => ({
  kind: 'file',
  webkitGetAsEntry: () => ({ name, isDirectory }),
  getAsFile: () => new File(['x'], name),
});

it('takes the files in their order, and only the names of folders', () => {
  const text = { kind: 'string', webkitGetAsEntry: () => null, getAsFile: () => null };
  const items = [item('a.pdf'), item('Photos', true), text, item('b.png')] as unknown as DataTransferItemList;
  const { files, folders } = readDrop({ items });
  expect(files.map((file) => file.name)).toEqual(['a.pdf', 'b.png']);
  expect(folders).toEqual(['Photos']);
});
