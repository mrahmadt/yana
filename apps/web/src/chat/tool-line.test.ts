import type { BackgroundState, ChatMessage, ToolCall } from '@app/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter, Route, Routes } from 'react-router';
import { beforeAll, describe, expect, it } from 'vitest';
import { startI18n } from '../i18n';
import { AnswerNow, AskCost, pictureGalleries, Reply, ReplyTo, ToolLine } from './chat-view';
import { mentionAt, mentionOptions } from './mention-menu';

beforeAll(() => startI18n(['en']));

const render = (call: Parameters<typeof ToolLine>[0]['call']) =>
  renderToStaticMarkup(createElement(ToolLine, { call }));
const base = { id: 'c1', name: 'web_search', offset: 0, status: 'done' as const };

describe('ToolLine', () => {
  it('opens to the whole query of a long search, also when it found nothing', () => {
    const query = `${'travel insurance for a family of four '.repeat(4)}HL-229177`;
    const html = render({ ...base, summary: `Searched the web: ${query.slice(0, 79)}…`, query });
    expect(html).toContain('Full search');
    expect(html).toContain(query);
  });

  it('shows each provider search in order and gives mixed text its own direction', () => {
    const queries = ['React أفضل طريقة لكتابة المكونات', 'Version history'];
    const html = render({ ...base, summary: 'Searched the web: React أفضل طريقة لكتابة المكونات', queries });
    expect(html).toContain('2 searches');
    expect(html).toContain('aria-expanded="false"');
    expect(html).toMatch(/dir="rtl">React أفضل طريقة لكتابة المكونات<\/p>.*dir="ltr">Version history<\/p>/);
  });

  it('starts the line with the app’s words, and gives the whole query its own direction', () => {
    const query =
      'React Server Components كيف تعمل مكونات الخادم في التطبيقات الحديثة وما الفرق بينها وبين مكونات العميل؟';
    const html = render({ ...base, summary: 'Searched the web: React Server…', query });
    expect(html).toContain('dir="auto">Searched the web: React Server…');
    expect(html).toContain(`dir="rtl">${query}</p>`);
  });

  it('shows the whole query above the results', () => {
    const html = render({
      ...base,
      summary: 'Searched the web: travel…',
      query: 'travel insurance',
      links: [{ title: 'Offers', url: 'https://example.com/offers' }],
    });
    expect(html).toContain('1 result');
    expect(html.indexOf('travel insurance')).toBeLessThan(html.indexOf('example.com/offers'));
  });

  it('has nothing to open for a short search that found nothing', () => {
    expect(render({ ...base, summary: 'Searched the web: weather' })).not.toContain('button');
    const query = 'React Native شرح بالعربي';
    const html = render({ ...base, summary: `Searched the web: ${query}`, query });
    expect(html).toContain(`dir="auto">Searched the web: ${query}`);
    expect(html).not.toContain('button');
  });
});

describe('the browser tools’ lines', () => {
  it('a page opened or read on the computer links to it; an act is a plain line', () => {
    const opened = render({
      ...base,
      name: 'browser_open',
      summary: 'Opened example.com/shop',
      links: [{ title: 'Shop', url: 'https://example.com/shop' }],
    });
    expect(opened).toContain('href="https://example.com/shop"');
    expect(opened).toContain('Opened example.com/shop');
    expect(opened).not.toContain('1 result');
    const acted = render({ ...base, name: 'browser_act', summary: 'Clicked “Sign in” · Pressed Enter' });
    expect(acted).toContain('Clicked “Sign in” · Pressed Enter');
    expect(acted).not.toContain('href');
  });
});

describe('the pictures of a page read', () => {
  const pictures = [
    { url: 'https://cdn.example/share.jpg', alt: 'كبسة على طبق' },
    { url: 'https://food.example/two.jpg', alt: '' },
    { url: 'https://food.example/three.jpg', alt: 'Third' },
  ];
  const read = {
    ...base,
    name: 'web_fetch',
    summary: 'Read food.example',
    links: [{ title: 'Riyadh food', url: 'https://food.example/riyadh', pictures }],
  };
  const images = (html: string) => html.match(/<img [^>]*>/g) ?? [];

  it('shows the first picture large, its description and site, and the rest on request', () => {
    const html = render(read);
    const [first, ...others] = images(html);
    expect(others).toEqual([]);
    expect(first).toContain('src="https://cdn.example/share.jpg"');
    expect(first).toContain('loading="lazy"');
    expect(first).toContain('referrerPolicy="no-referrer"');
    expect(html).toContain('<bdi>كبسة على طبق</bdi> · <bdi>cdn.example</bdi>');
    expect(html).toContain('Show 2 more');
  });

  it('starts folded when the reply read several pages', () => {
    const html = renderToStaticMarkup(createElement(ToolLine, { call: read, pictures: 'folded' }));
    expect(images(html)).toEqual([]);
    expect(html).toContain('Show 3 pictures');
  });

  it('shows none for a page read that failed, a page without pictures, or another read of the page', () => {
    expect(images(render({ ...read, status: 'failed' }))).toEqual([]);
    expect(renderToStaticMarkup(createElement(ToolLine, { call: read, pictures: 'none' }))).not.toContain('picture');
    expect(images(render({ ...read, links: [{ title: 'Riyadh food', url: 'https://food.example/riyadh' }] }))).toEqual(
      [],
    );
  });

  it('shows each page once, opens one page when the reply ends, and folds while it is written or read several', () => {
    const other = {
      ...base,
      id: 'c2',
      name: 'web_fetch',
      summary: 'Read news.example',
      links: [{ title: 'News', url: 'https://news.example/a' }],
    };
    const again = { ...read, id: 'c3' };
    const reply = (status: 'streaming' | 'complete', tools: ToolCall[]) =>
      pictureGalleries({ status, tools } as unknown as Parameters<typeof pictureGalleries>[0]);
    expect(reply('complete', [read, again])).toEqual({ shownWith: new Set(['c1']), folded: false });
    expect(reply('streaming', [read]).folded).toBe(true);
    // Two pages, also when only one has pictures.
    expect(reply('complete', [read, other])).toEqual({ shownWith: new Set(['c1']), folded: true });
  });
});

describe('asking another assistant', () => {
  const inSpace = (element: ReturnType<typeof createElement>) =>
    renderToStaticMarkup(
      createElement(
        MemoryRouter,
        { initialEntries: ['/s/space-1/a/nora'] },
        createElement(Routes, null, createElement(Route, { path: '/s/:spaceId/a/:assistantId', element })),
      ),
    );
  const asked: ToolCall = {
    id: 'a1',
    name: 'ask_assistant',
    offset: 0,
    status: 'done',
    summary: 'Asked Travel: Find a flight to Istanbul.',
    ask: { assistantId: 'travel-1', name: 'Travel', answer: 'SV263 lands **08:05**.' },
  };

  it('opens to the answer and links the other assistant’s chat', () => {
    const html = inSpace(createElement(ToolLine, { call: asked }));
    expect(html).toContain('dir="auto">Asked Travel: Find a flight to Istanbul.');
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('class="text-toggle" aria-expanded="false" aria-controls="_R_0_">Answer<svg');
    expect(html).toContain('<strong>08:05</strong>');
    expect(html).toContain('href="/s/space-1/a/travel-1" data-discover="true">Open <bdi>Travel</bdi>’s chat</a>');
  });

  it('has no answer to open when the ask failed', () => {
    const html = inSpace(
      createElement(ToolLine, {
        call: { ...asked, status: 'failed', summary: 'Travel didn’t finish in time', ask: undefined },
      }),
    );
    expect(html).not.toContain('Answer');
    expect(html).toContain('Travel didn’t finish in time');
  });

  it('shows the card in the asked assistant’s chat: who asked, the task, then the answer', () => {
    const message: ChatMessage = {
      id: 'm1',
      seq: 4,
      role: 'assistant',
      text: 'SV263 lands 08:05.',
      routine: { kind: 'ask', askId: 'x', fromId: 'nora', fromName: 'Nora', task: 'Find a flight.' },
      status: 'complete',
      attempt: 1,
      error: null,
      tools: [],
      sources: [],
      continuable: false,
      delivery: null,
      createdAt: '2026-12-21T09:00:00Z',
    };
    const html = inSpace(createElement(Reply, { message, name: 'Travel' }));
    const order = ['<bdi>Nora</bdi> asked', 'Find a flight.', 'SV263 lands 08:05.'].map((part) => html.indexOf(part));
    expect(order.every((at) => at >= 0)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  it('opens what the person asked with @ until they fold it, and offers a reply in the main assistant’s chat', () => {
    const direct: ToolCall = {
      ...asked,
      summary: 'You asked Travel: business class?',
      ask: { ...asked.ask, assistantId: 'travel-1', name: 'Travel', direct: true },
    };
    const html = inSpace(
      createElement(
        ReplyTo.Provider,
        { value: { can: (id) => id === 'travel-1', reply: () => {} } },
        createElement(ToolLine, { call: direct }),
      ),
    );
    expect(html).toContain('aria-expanded="true"');
    expect(html).not.toMatch(/class="tool-line-more" hidden/);
    expect(html).toContain('Reply to <bdi>Travel</bdi>');
    // Outside the main assistant's chat there is no one to reply through.
    expect(inSpace(createElement(ToolLine, { call: direct }))).not.toContain('Reply to');
  });

  it('says on the card when the person asked, in the main assistant’s chat', () => {
    const message: ChatMessage = {
      id: 'm2',
      seq: 5,
      role: 'assistant',
      text: 'Business is 4,950 SAR.',
      routine: { kind: 'ask', askId: 'y', fromId: 'nora', fromName: 'Nora', task: 'business class?', direct: true },
      status: 'complete',
      attempt: 1,
      error: null,
      tools: [],
      sources: [],
      continuable: false,
      delivery: null,
      createdAt: '2026-12-21T09:00:00Z',
    };
    expect(inSpace(createElement(Reply, { message, name: 'Travel' }))).toContain('You asked in <bdi>Nora</bdi>’s chat');
  });

  it('offers the assistants whose name fits what follows @, until the message goes on', () => {
    const team = [
      { id: '1', label: 'Travel', about: 'Trips', pictures: [] },
      { id: '2', label: 'Travel Plus', about: '', pictures: [] },
      { id: '3', label: 'Money', about: 'Budget', pictures: [] },
    ];
    const labels = (draft: string) => mentionOptions(draft, team).map((member) => member.label);
    expect(labels('@')).toEqual(['Travel', 'Travel Plus', 'Money']);
    expect(labels('@tr')).toEqual(['Travel', 'Travel Plus']);
    expect(labels('@Travel P')).toEqual(['Travel Plus']);
    expect(labels('@Travel find a flight')).toEqual([]);
    expect(labels('Hello @')).toEqual([]);
  });

  it('offers a group’s members for the name that ends at the caret, anywhere in the message', () => {
    const team = [
      { id: '1', label: 'Travel', about: 'Trips', pictures: [] },
      { id: '2', label: 'Travel Plus', about: '', pictures: [] },
      { id: '3', label: 'Money', about: 'Budget', pictures: [] },
    ];
    const near = (draft: string, caret = draft.length) => {
      const found = mentionAt(draft, caret, team);
      return found && { at: found.at, labels: found.options.map((member) => member.label) };
    };
    expect(near('Is it refundable, @')).toEqual({ at: 18, labels: ['Travel', 'Travel Plus', 'Money'] });
    expect(near('@Money check it, and @tr')).toEqual({ at: 21, labels: ['Travel', 'Travel Plus'] });
    // The name at the caret, not one further on.
    expect(near('@mo and @Travel', 3)).toEqual({ at: 0, labels: ['Money'] });
    // A name written in full that can be no other is done: Enter sends. One that may go on is still offered.
    expect(near('Is that right @money')).toBeNull();
    expect(near('Is that right @Travel')).toEqual({ at: 14, labels: ['Travel', 'Travel Plus'] });
    // Not once the message goes on after the name, on a new line, in an address or without "@".
    expect(near('@Travel find a flight')).toBeNull();
    expect(near('@\nTravel')).toBeNull();
    expect(near('Write to omar@mo')).toBeNull();
    expect(near('Hello')).toBeNull();
  });

  it('offers Answer now only after a wait, and shows a left-out assistant as the person’s choice', () => {
    const running: ToolCall = { ...asked, status: 'running', summary: 'Asking Travel…', ask: undefined };
    const waiting = inSpace(
      createElement(AnswerNow.Provider, { value: async () => {} }, createElement(ToolLine, { call: running })),
    );
    expect(waiting).toContain('Asking Travel…');
    expect(waiting).not.toContain('Answer now');
    const left = inSpace(
      createElement(ToolLine, {
        call: {
          ...asked,
          status: 'failed',
          summary: 'Left out: Travel',
          ask: { assistantId: 'travel-1', name: 'Travel', left: true },
        },
      }),
    );
    expect(left).toContain('tool-line refused');
    expect(left).toContain('lucide-ban');
    expect(left).not.toContain('Open <bdi>Travel</bdi>');
  });

  it('says under a reply that asked how many assistants it asked and what it took', () => {
    const message = { id: 'r1', attempt: 1, status: 'complete', tools: [] as ToolCall[] } as ChatMessage;
    const line = (cost: Record<string, unknown>) => {
      const client = new QueryClient();
      client.setQueryData(['reply-cost', 'r1', 1, 'complete', ''], cost);
      return renderToStaticMarkup(
        createElement(QueryClientProvider, { client }, createElement(AskCost, { chatId: 'c1', message })),
      );
    };
    const totals = { calls: 3, input: 9000, output: 400, cacheRead: null, cacheWrite: null, unpriced: 0 };
    expect(line({ ...totals, asked: 2, usd: '0.04' })).toMatch(
      /Asked 2 assistants.*9,400 tokens.*Estimated cost: \$0\.04/,
    );
    expect(line({ ...totals, asked: 1, usd: '0.004', unpriced: 1 })).toMatch(
      /Asked 1 assistant<.*Partial estimate: Less than \$0\.01/,
    );
    expect(line({ ...totals, asked: 1, usd: null })).toMatch(/Asked 1 assistant<.*9,400 tokens.*No price/);
    expect(line({ ...totals, asked: 2, usd: null, input: null, output: null })).toBe('');
    expect(line({ ...totals, asked: 0, usd: null })).toBe('');
  });

  it('shows a background ask working with Stop, then stopped as the person’s choice', () => {
    const line = (state: 'running' | 'stopped' | 'done') =>
      inSpace(
        createElement(ToolLine, {
          call: {
            ...asked,
            summary: 'Asked Travel in the background: Hotels near Taksim',
            ask: { assistantId: 'travel-1', name: 'Travel', background: { id: 'w:1', state } },
          },
        }),
      );
    expect(line('running')).toContain('lucide-loader-2 spinner');
    expect(line('running')).toContain('>Stop</button>');
    expect(line('stopped')).toContain('tool-line refused');
    expect(line('stopped')).toContain('Stopped');
    expect(line('stopped')).not.toContain('>Stop</button>');
    expect(line('done')).not.toContain('Stop');
  });

  it('shows a background ask’s end as its line, with the answer folded, not as text of its own', () => {
    const message: ChatMessage = {
      id: 'm3',
      seq: 6,
      role: 'assistant',
      text: 'Hotel Lazziya, 780 SAR.',
      routine: {
        kind: 'answered',
        askId: 'w:1',
        assistantId: 'travel-1',
        name: 'Travel',
        task: 'Hotels near Taksim for 14–16 March',
      },
      status: 'complete',
      attempt: 1,
      error: null,
      tools: [],
      sources: [],
      continuable: false,
      delivery: null,
      createdAt: '2026-12-21T09:00:00Z',
    };
    const html = inSpace(createElement(Reply, { message, name: 'Nora' }));
    expect(html).toContain('Travel finished: Hotels near Taksim for 14–16 March');
    expect(html).toContain('aria-expanded="false"');
    expect(html.match(/Hotel Lazziya/g)).toHaveLength(1);
    const failed = inSpace(
      createElement(Reply, {
        message: {
          ...message,
          text: '',
          routine: { ...message.routine, failed: 'Timed out' } as ChatMessage['routine'],
        },
        name: 'Nora',
      }),
    );
    expect(failed).toContain('Travel couldn’t finish: Hotels near Taksim for 14–16 March');
    expect(failed).not.toContain('>Answer<');
  });

  it('shows a background job: how long it runs, Stop, and its end with the output folded', () => {
    const call = (state: BackgroundState): ToolCall => ({
      id: 'j1',
      name: 'computer_run',
      offset: 0,
      status: 'done',
      summary: 'In the background: `npm run build`',
      computer: {
        command: 'npm run build',
        exitCode: null,
        output: 'compiling',
        job: { id: 'job-1', state, startedAt: new Date(Date.now() - 3 * 60_000 - 5_000).toISOString() },
      },
    });
    expect(render(call('running'))).toContain('3 min');
    expect(render(call('running'))).toContain('>Stop</button>');
    expect(render(call('stopped'))).toContain('tool-line refused');
    expect(render(call('done'))).toContain('Finished');
    expect(render(call('done'))).not.toContain('>Stop</button>');
    const end = (routine: object) =>
      inSpace(
        createElement(Reply, {
          name: 'Nora',
          message: {
            id: 'm4',
            seq: 7,
            role: 'assistant',
            text: '',
            routine: {
              kind: 'job',
              jobId: 'job-1',
              command: 'npm run build',
              exitCode: 0,
              output: 'built in 40 s',
              startedAt: '2026-12-21T09:00:00Z',
              ...routine,
            },
            status: 'complete',
            attempt: 1,
            error: null,
            tools: [],
            sources: [],
            continuable: false,
            delivery: null,
            createdAt: '2026-12-21T09:10:00Z',
          },
        }),
      );
    expect(end({})).toContain('Finished in the background: ');
    expect(end({})).toContain('built in 40 s');
    expect(end({ exitCode: 1 })).toContain('Didn’t succeed in the background: ');
    expect(end({ exitCode: null, ended: 'lost' })).toContain('Lost in the background: ');
    expect(end({})).not.toContain('waits for you');
    expect(end({ waits: true })).toContain('Nora has replied to many background jobs in a row, so it waits for you.');
  });
});
