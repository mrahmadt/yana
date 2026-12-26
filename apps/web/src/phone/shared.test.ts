import { expect, it } from 'vitest';
import { giveShared, readShared, sharedText, takeShared } from './shared';

it('gives what was shared once, to the chat it is for', () => {
  giveShared('nora', { text: 'Hello', files: [] });
  expect(takeShared('omar')).toBeNull();
  expect(takeShared('nora')).toBeNull();
  giveShared('nora', { text: 'Hello', files: [] });
  expect(takeShared('nora')?.text).toBe('Hello');
  expect(takeShared('nora')).toBeNull();
});

it('writes a link once when the text has it too', () => {
  const link = 'https://example.com/trip';
  expect(sharedText([{ text: `A trip ${link}` }, { text: link }])).toBe(`A trip ${link}`);
  expect(sharedText([{ text: link }, { text: link }])).toBe(link);
  expect(sharedText([{ text: 'One' }, { file: { name: 'a.pdf', type: '', size: 1 } }, { text: 'Two' }])).toBe(
    'One\nTwo',
  );
});

it('makes a file of the content', async () => {
  const file = await readShared({ name: 'note.txt', type: 'text/plain' }, btoa('Bring water'));
  expect([file.name, await file.text()]).toEqual(['note.txt', 'Bring water']);
});
