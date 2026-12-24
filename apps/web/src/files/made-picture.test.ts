import type { ChatMessage } from '@app/contracts';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, expect, it } from 'vitest';
import { madeIn, sharedFiles } from '../chat/chat-view';
import { startI18n } from '../i18n';
import { MadePicture } from './files';

beforeAll(() => startI18n(['en']));

it('shows a made picture whole, named in its own direction, and as a removed card once deleted', () => {
  const name = 'طائرة-حمراء.png';
  const shown = renderToStaticMarkup(createElement(MadePicture, { file: { id: 'f1', name, kind: 'image' } }));
  expect(shown).toContain('src="/api/files/f1/sized"');
  expect(shown).toContain(name);
  const gone = renderToStaticMarkup(createElement(MadePicture, { file: { id: null, name, kind: 'image' } }));
  expect(gone).toContain('removed');
  expect(gone).not.toContain('<img');
});

it('tells the pictures a reply made from the files it shared', () => {
  const call = (toolName: string, id: string) => ({
    id: `call-${id}`,
    name: toolName,
    offset: 0,
    status: 'done',
    summary: '',
    file: { id, name: `${id}.png`, kind: 'image' },
  });
  const message = { tools: [call('generate_image', 'made'), call('file_share', 'shared')] } as unknown as ChatMessage;
  expect(sharedFiles(message).map(({ id }) => id)).toEqual(['made', 'shared']);
  expect([...madeIn(message)]).toEqual(['made']);
});
