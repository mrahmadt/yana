import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { Markdown } from './markdown';
import { WithMentions } from './mention-chip';
import { type Mentionable, Mentionables, mentionPieces } from './mentions';

const nora: Mentionable = { id: 'n', label: 'Nora', about: '', pictures: ['/nora.svg'], page: '/s/1/a/n' };
const wren: Mentionable = { id: 'w', label: 'Wren Bell', about: '', pictures: ['/wren.svg'], page: '/s/1/a/w' };
const everyone: Mentionable = { id: 'everyone', label: 'everyone', about: '', pictures: ['/nora.svg', '/wren.svg'] };
const team = [nora, wren, everyone];

describe('mentionPieces', () => {
  it('cuts a text at the names in it and keeps every character', () => {
    const text = '@nora find it, then @Wren Bell. Not me@nora.example or @Norah';
    const pieces = mentionPieces(text, team);
    expect(pieces).toEqual([
      { text: '@nora', member: nora },
      { text: ' find it, then ' },
      { text: '@Wren Bell', member: wren },
      { text: '. Not me@nora.example or @Norah' },
    ]);
    expect(pieces.map((piece) => piece.text).join('')).toBe(text);
  });

  it('takes only a name that starts the message to the main assistant', () => {
    expect(mentionPieces(' @Nora ask @Wren Bell', team, true)).toEqual([
      { text: ' ' },
      { text: '@Nora', member: nora },
      { text: ' ask @Wren Bell' },
    ]);
    expect(mentionPieces('@Nora’s flight is late', team, true)).toEqual([{ text: '@Nora’s flight is late' }]);
    expect(mentionPieces('Ask @Nora', team, true)).toEqual([{ text: 'Ask @Nora' }]);
  });
});

const page = (element: ReturnType<typeof createElement>) =>
  renderToStaticMarkup(createElement(MemoryRouter, null, element));
const words = (html: string) => html.replace(/<[^>]+>/g, '');

describe('a name in a message', () => {
  it('is a link to the assistant; everyone is not', () => {
    const html = page(createElement(WithMentions, { text: '@nora and @everyone', team, start: false }));
    expect(html).toContain('<a class="mention-chip" href="/s/1/a/n"');
    expect(html).toContain('<span class="mention-chip">');
    expect(words(html)).toBe('@Nora and @everyone');
  });

  it('is a chip in a reply, but not in code, in a link or in an address', () => {
    const reply = (text: string) =>
      page(createElement(Mentionables.Provider, { value: team }, createElement(Markdown, { text })));
    expect(reply('Ask **@Nora** or @Wren Bell').match(/mention-chip/g)).toHaveLength(2);
    expect(reply('`@Nora` [@Nora](https://x.example) me@nora.example')).not.toContain('mention-chip');
    expect(reply('```\n@Nora\n```')).not.toContain('mention-chip');
  });

  it('stays text where the chat names no one', () => {
    expect(page(createElement(Markdown, { text: 'Ask @Nora' }))).not.toContain('mention-chip');
  });
});
