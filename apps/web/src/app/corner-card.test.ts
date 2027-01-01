import { type CornerCard, FEATURE_TIPS, type SpaceView } from '@app/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { beforeAll, describe, expect, it } from 'vitest';
import { ShareYana, shareLinks } from '../components/share-yana';
import { startI18n } from '../i18n';
import { CornerCards, cornerCard } from './corner-card';

beforeAll(() => startI18n(['en']));

const space: SpaceView = { id: '1', name: 'Home', photo: null, timeZone: null, mainAssistantId: 'nora' };
const page = (card: CornerCard | null, path = '/s/1') => {
  const client = new QueryClient();
  client.setQueryData([...cornerCard, 'sam'], { card });
  return renderToStaticMarkup(
    h(
      QueryClientProvider,
      { client },
      h(MemoryRouter, { initialEntries: [path] }, h(CornerCards, { userId: 'sam', space })),
    ),
  );
};

describe('the corner card', () => {
  const update: CornerCard = { kind: 'update', version: '1.1.0', installed: '1.0.0' };

  it('tells of a new version and leads to Updates', () => {
    const html = page(update);
    expect(html).toContain('Yana 1.1.0 is ready');
    expect(html).toContain('This server has Yana 1.0.0.');
    expect(html).toContain('href="/settings/server/updates"');
    expect(html).toContain('Remind me in a week');
    expect(html).toContain('aria-label="Close"');
  });

  it('is announced politely and is no dialog', () => {
    expect(page(update)).toContain('role="status"');
    expect(page(update)).not.toContain('dialog');
    // The place for the words is there before the card is.
    expect(page(null)).toContain('role="status"');
  });

  it('is not on the Updates page itself', () => {
    expect(page(update, '/settings/server/updates')).not.toContain('Yana 1.1.0');
  });

  it('asks for support with the share links', () => {
    const html = page({ kind: 'support' });
    expect(html).toContain('Help more people find Yana');
    expect(html).toContain('Star on GitHub');
  });

  it('tells of a feature and leads to its page, except on that page', () => {
    const html = page({ kind: 'tip', tip: 'routines' });
    expect(html).toContain('Let an assistant work while you are away');
    expect(html).toContain('href="/s/1/a/nora/routines"');
    expect(page({ kind: 'tip', tip: 'routines' }, '/s/1/a/nora/routines')).not.toContain('corner-card-title');
  });

  it('has a way on for every tip', () => {
    for (const tip of FEATURE_TIPS) {
      const html = page({ kind: 'tip', tip });
      expect(html).toMatch(/class="button primary ?"/);
      expect(html).not.toContain('cards.tips');
    }
  });
});

describe('the ways to share Yana', () => {
  const said = 'I use Yana, an open source AI assistant that runs on my own server.';

  it('are plain links with the site and the words', () => {
    const links = Object.fromEntries(shareLinks(said).map(({ id, href }) => [id, new URL(href)]));
    const { x, linkedin, facebook, reddit, whatsapp } = links;
    const site = 'https://yana-assistants.com';
    expect(x?.origin).toBe('https://x.com');
    expect(x?.pathname).toBe('/intent/post');
    expect(Object.fromEntries(x?.searchParams ?? [])).toEqual({ text: said, url: site });
    expect(linkedin?.href).toBe(
      'https://www.linkedin.com/sharing/share-offsite/?url=https%3A%2F%2Fyana-assistants.com',
    );
    expect(facebook?.href).toBe('https://www.facebook.com/sharer/sharer.php?u=https%3A%2F%2Fyana-assistants.com');
    expect(reddit?.pathname).toBe('/submit');
    expect(Object.fromEntries(reddit?.searchParams ?? [])).toEqual({ url: site, title: said });
    expect(whatsapp?.origin).toBe('https://wa.me');
    expect(whatsapp?.searchParams.get('text')).toBe(`${said} ${site}`);
    // Some of these sites show a plus as a plus.
    for (const { href } of shareLinks(said)) expect(href).not.toContain('+');
  });

  it('open outside, each with a name and a tooltip', () => {
    const html = renderToStaticMarkup(h(ShareYana));
    const links = html.match(/<a [^>]*>/g) ?? [];
    expect(links).toHaveLength(6);
    for (const link of links) expect(link).toMatch(/target="_blank" rel="noopener noreferrer"/);
    expect(html).toContain('href="https://github.com/mrahmadt/yana"');
    for (const site of ['X', 'LinkedIn', 'Facebook', 'Reddit', 'WhatsApp'])
      expect(html).toContain(`aria-label="Share on ${site}" title="Share on ${site}"`);
    expect(html).toContain('aria-label="Copy link" title="Copy link"');
    expect(html).not.toMatch(/<(script|img|iframe)/);
  });
});
