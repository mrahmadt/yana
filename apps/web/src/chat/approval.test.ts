import type { AssistantView, ChatMessage, ToolCall } from '@app/contracts';
import { stateOf } from '@app/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement, isValidElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api';
import { activityState, activityWords, heard, readAssistants, withEvents } from '../app/activity';
import { startI18n } from '../i18n';
import { ApprovalCard, Approvals, answerAndReload } from './approval-card';
import { Reply, ToolLine } from './chat-view';

beforeAll(() => startI18n(['en']));

const nothing = () => {};
const approval = {
  id: 'ap1',
  action: 'run a practice action',
  detail: 'It does nothing. It is here to try approvals.',
};
const waiting: ToolCall = {
  id: 'c1',
  name: 'practice_action',
  offset: 5,
  status: 'waiting',
  summary: 'Waiting: run a practice action',
  approval,
};
const reply = (tools: ToolCall[], over: Partial<ChatMessage> = {}): ChatMessage => ({
  id: 'r1',
  seq: 2,
  role: 'assistant',
  text: 'Sure.',
  status: 'streaming',
  attempt: 1,
  error: null,
  tools,
  sources: [],
  continuable: false,
  delivery: null,
  createdAt: '2026-12-19T10:00:00Z',
  ...over,
});
const inChat = (element: ReactElement, name = 'Nora') =>
  renderToStaticMarkup(createElement(Approvals.Provider, { value: { name, reload: nothing } }, element));
const card = (over: Partial<Parameters<typeof ApprovalCard>[0]> = {}) =>
  renderToStaticMarkup(
    createElement(ApprovalCard, { call: { ...waiting, approval }, name: 'Nora', reload: nothing, ...over }),
  );

describe('the approval card', () => {
  it('names the member that asks, not the group whose chat it is in', () => {
    const html = inChat(createElement(Reply, { message: reply([waiting]), name: 'Travel' }), 'Istanbul trip');
    expect(html).toContain('<bdi>Travel</bdi> asks');
    expect(html).not.toContain('Istanbul trip');
  });

  it('takes the place of a waiting call in the reply, with its title, detail and both answers', () => {
    const html = inChat(createElement(Reply, { message: reply([waiting]), name: 'Nora' }));
    expect(html).toContain('<li class="tool-line approval"><section class="approval-card"');
    expect(html).toContain('<bdi>Run a practice action</bdi>?');
    expect(html).toContain('<bdi>Nora</bdi> asks');
    expect(html).toContain('It does nothing. It is here to try approvals.');
    expect(html).toContain('Sending a message counts as Deny.');
    expect(html).toMatch(/class="button primary[^"]*"[^>]*>Allow once<\/button>/);
    expect(html).toMatch(/>Deny<\/button>/);
    expect(html).not.toContain('Waiting: run a practice action');
    // No typing dots while it waits for the person.
    expect(html).not.toContain('class="typing"');
  });

  it('asks before a device whose identity cannot be confirmed, and says when its certificate changed', () => {
    const ask = (certAsk: { host: string; changed?: true }) =>
      card({ call: { ...waiting, approval: { id: 'a1', action: 'open it', certAsk } } });
    expect(ask({ host: '192.168.1.1' })).toContain('Continue to <bdi dir="ltr">192.168.1.1</bdi>?');
    expect(ask({ host: '192.168.1.1' })).toContain('Continue only if this is your device.');
    expect(ask({ host: '192.168.1.1', changed: true })).toContain(
      'another certificate than the one you allowed before',
    );
    expect(ask({ host: '192.168.1.1' })).not.toContain('Always allow');
  });

  it('asks for a code with a box the phone can fill, and names the site', () => {
    const html = inChat(
      createElement(ToolLine, {
        call: {
          ...waiting,
          name: 'browser_act',
          approval: {
            id: 'ap2',
            action: 'type your code into github.com',
            detail: 'GitHub sent a code to your phone.',
            codeAsk: { host: 'github.com' },
          },
        },
      }),
    );
    expect(html).toContain('What is the code for <bdi dir="ltr">github.com</bdi>?');
    expect(html).toContain('GitHub sent a code to your phone.');
    expect(html).toContain('autoComplete="one-time-code"');
    expect(html).toContain('>Not now</button>');
    expect(html).not.toContain('Allow once');
    // Without a computer to open, only the box is offered.
    expect(html).not.toContain('I’ll do it on the computer');
  });

  it('asks before a payment card is filled in, with a box for a security code that is not saved', () => {
    const asked = (cvc: boolean) =>
      inChat(
        createElement(ToolLine, {
          call: {
            ...waiting,
            name: 'browser_act',
            approval: {
              id: 'ap3',
              action: 'fill in Visa ·· 4242 on shop.example',
              detail: 'It will type: number, security code.',
              cardAsk: { host: 'shop.example', reason: '2 tickets, 84 SAR', cvc },
            },
          },
        }),
      );
    expect(asked(false)).toContain('<bdi>Fill in Visa ·· 4242 on shop.example</bdi>?');
    expect(asked(false)).toMatch(/Nora says<\/dt><dd><span dir="auto">“2 tickets, 84 SAR”/);
    expect(asked(false)).toContain('This does not pay yet: Nora asks you again before the press that pays.');
    expect(asked(false)).toContain('Allow once');
    expect(asked(false)).not.toContain('<input');
    expect(asked(true)).toContain('Security code');
    expect(asked(true)).toContain('typed into shop.example once and not kept');
  });

  it('asks before an identity document is filled in, and says who gets it', () => {
    const html = inChat(
      createElement(ToolLine, {
        call: {
          ...waiting,
          name: 'browser_act',
          approval: {
            id: 'ap5',
            action: 'fill in Passport on visa.example',
            detail: 'It will type: number, date of birth.',
            docAsk: { host: 'visa.example', reason: 'Your visa application' },
            unsure: true,
          },
        },
      }),
    );
    expect(html).toContain('<bdi>Fill in Passport on visa.example</bdi>?');
    expect(html).toContain('It will type: number, date of birth.');
    expect(html).toContain('Nora doesn’t see these details. visa.example gets them as soon as they are typed.');
    expect(html).toContain('The safety check wasn’t sure');
    expect(html).not.toContain('does not pay yet');
    expect(html).not.toContain('Always allow');
  });

  it('asks before a press that pays, with the total and the button of the page', () => {
    const asked = (total: string | null) =>
      inChat(
        createElement(ToolLine, {
          call: {
            ...waiting,
            name: 'browser_pay',
            approval: {
              id: 'ap4',
              action: 'pay on shop.example',
              payAsk: { host: 'shop.example', button: 'Place order', total, reason: '2 tickets' },
            },
          },
        }),
      );
    expect(asked('84.00 SAR')).toContain('<bdi>Nora</bdi> asks · <bdi dir="ltr">shop.example</bdi>');
    expect(asked('84.00 SAR')).toMatch(/Nora says<\/dt><dd><span dir="auto">“2 tickets”/);
    expect(asked('84.00 SAR')).toContain('Pay <bdi>84.00 SAR</bdi>?');
    expect(asked('84.00 SAR')).toContain('<bdi>“Place order”</bdi>');
    expect(asked('84.00 SAR')).toContain('>Pay 84.00 SAR</button>');
    expect(asked(null)).toContain('Pay on <bdi dir="ltr">shop.example</bdi>?');
    expect(asked(null)).toContain('>Allow this payment</button>');
    expect(asked(null)).toContain('Yana could not read a total on this page.');
  });

  it('asks to add a place that the work needs, under its Arabic name, and never writes for the person', () => {
    const html = renderToStaticMarkup(
      createElement(
        QueryClientProvider,
        { client: new QueryClient() },
        createElement(
          MemoryRouter,
          null,
          createElement(
            Approvals.Provider,
            { value: { name: 'Neo', reload: nothing } },
            createElement(ToolLine, {
              call: {
                ...waiting,
                name: 'place_offer',
                approval: { id: 'ap5', action: 'add the place “البيت”', placeAsk: { name: 'البيت' } },
              },
            }),
          ),
        ),
      ),
    );
    expect(html).toContain('<li class="tool-line approval"><section class="approval-card"');
    expect(html).toContain('Add <bdi>البيت</bdi>?');
    expect(html).toContain('<bdi>Neo</bdi> needs to know where it is');
    expect(html).toMatch(/class="button primary[^"]*"[^>]*>Add place<\/button>/);
    expect(html).toMatch(/>Not now<\/button>/);
    expect(html).toContain('Sending a message counts as Not now.');
  });

  it('asks for a login, and names one of the site that the assistant may not use', () => {
    const html = renderToStaticMarkup(
      createElement(
        QueryClientProvider,
        { client: new QueryClient() },
        createElement(
          MemoryRouter,
          null,
          createElement(
            Approvals.Provider,
            { value: { name: 'Nora', reload: nothing } },
            createElement(ToolLine, {
              call: {
                ...waiting,
                name: 'vault_ask_login',
                approval: {
                  id: 'ap4',
                  action: 'save your login for shop.example in your vault',
                  loginAsk: {
                    spaceId: 's1',
                    title: 'Shop',
                    address: 'https://www.shop.example',
                    username: 'omar',
                    reason: 'To open your orders.',
                    kept: [{ id: 'v1', title: 'My shop', expired: false }],
                  },
                },
              },
            }),
          ),
        ),
      ),
    );
    expect(html).toContain('Give your login for <bdi dir="ltr">shop.example</bdi>?');
    expect(html).toContain('value="omar"');
    expect(html).toContain('type="password"');
    expect(html).toContain('Your vault has My shop for this site, but Nora may not use it.');
    expect(html).toContain('href="/settings/space/s1/vault/v1"');
    expect(html).toContain('Use My shop');
    expect(html).toContain('Save to the vault');
  });

  it('becomes the call’s ordinary line once answered', () => {
    const allowed = inChat(
      createElement(ToolLine, { call: { ...waiting, status: 'done', summary: 'Ran the practice action' } }),
    );
    expect(allowed).not.toContain('approval-card');
    expect(allowed).toContain('Ran the practice action');
    const denied = inChat(
      createElement(ToolLine, { call: { ...waiting, status: 'done', summary: 'Not allowed: run a practice action' } }),
    );
    expect(denied).toContain('Not allowed: run a practice action');
    expect(denied).not.toContain('Allow once');
  });

  it('shows a call that was not allowed with a muted Ban sign, not as an error', () => {
    for (const decision of ['denied', 'stopped', 'replaced', 'expired'] as const) {
      const html = inChat(
        createElement(ToolLine, {
          call: {
            ...waiting,
            status: 'failed',
            summary: 'Not allowed: run a practice action',
            approval: { ...approval, decision },
          },
        }),
      );
      expect(html).toContain('<li class="tool-line refused">');
      expect(html).toContain('lucide-ban');
      expect(html).not.toContain('lucide-circle-alert');
    }
  });

  it('keeps the error look for an allowed call that then failed', () => {
    const html = inChat(
      createElement(ToolLine, {
        call: {
          ...waiting,
          status: 'failed',
          summary: 'The practice action failed',
          approval: { ...approval, decision: 'allowed' },
        },
      }),
    );
    expect(html).toContain('<li class="tool-line failed">');
    expect(html).toContain('lucide-circle-alert');
    expect(html).not.toContain('lucide-ban');
  });

  it('shows Allow once on its way in its own look, with Deny held', () => {
    const html = card({ initial: { busy: 'allow' } });
    expect(html).toMatch(
      /<button type="button" class="button primary "[^>]*disabled=""[^>]*aria-busy="true"><svg[^>]*spinner/,
    );
    expect(html).toMatch(/<button type="button" class="button {2}"[^>]*disabled="">Deny<\/button>/);
  });

  it('shows the server’s line when the request was answered already', () => {
    const html = card({ initial: { error: 'This request was already answered.' } });
    expect(html).toContain('<p role="alert" class="field-error">This request was already answered.</p>');
  });

  it('offers Always allow on a plugin tool’s card, and says why an allowed tool asks again', () => {
    const plain = card();
    expect(plain).not.toContain('Always allow');
    const always = card({ call: { ...waiting, approval: { ...approval, always: true } } });
    expect(always).toMatch(/>Always allow<\/button>/);
    expect(always).toContain('without asking, whatever it sends');
    const again = card({ call: { ...waiting, approval: { ...approval, again: true } } });
    expect(again).not.toContain('>Always allow<');
    expect(again).toContain('It asks again because this reply has read outside material');
  });

  it('says Save for a reminder or a place that the card shows in full', () => {
    const html = card({ call: { ...waiting, approval: { ...approval, saves: true } } });
    expect(html).toMatch(/class="button primary[^"]*"[^>]*>Save<\/button>/);
    expect(html).not.toContain('Allow once');
  });

  it('says when Auto’s safety check left it to the person', () => {
    const html = card({ call: { ...waiting, approval: { ...approval, unsure: true } } });
    expect(html).toContain('The safety check wasn’t sure');
    expect(card()).not.toContain('safety check');
  });

  it('shows what a plugin’s tool would get as facts, with nothing left out', () => {
    const detail = (text: string) => card({ call: { ...waiting, approval: { ...approval, detail: text } } });
    const html = detail('{"title":"Trip","tags":["a","b"],"note":"","draft":false}');
    expect(html.match(/<dt>/g)).toHaveLength(4);
    expect(html).toContain('<dt>Title</dt><dd><span class="reminder-text" dir="auto">Trip</span>');
    // A name that Yana does not know stays as the plugin wrote it.
    expect(html).toContain('<dt><bdi class="vault-mono">tags</bdi></dt>');
    expect(html).toContain('[&quot;a&quot;,&quot;b&quot;]');
    expect(html).toContain('>&quot;&quot;</span>');
    expect(html).toContain('>false</span>');
    // `text` is the message of a mail, and only there.
    expect(detail('{"to":"a@b.example","text":"Hi"}')).toContain('<dt>Message</dt>');
    expect(detail('{"text":"Hi"}')).toContain('>text</bdi>');
    expect(detail('{"to":"a@b.example","text":"Hi","body":"Hi"}')).not.toContain('<dt>Message</dt>');
    // No two rows read alike.
    const both = detail('{"to":"a@b.example","To":"c@d.example","message":"Hi","body":"Secret"}');
    for (const name of ['to', 'To', 'message', 'body']) expect(both).toContain(`<bdi class="vault-mono">${name}</bdi>`);
    expect(detail('{}')).not.toContain('<dl');
    // Cut off by the server: shown as it is.
    expect(detail('{"title":"Tr…')).toContain('{&quot;title&quot;:&quot;Tr…');
  });

  it('says what Always allow covers on a card for a vault item', () => {
    const always = card({ call: { ...waiting, approval: { ...approval, always: true, vaultUse: 'change' } } });
    expect(always).toMatch(/>Always allow<\/button>/);
    expect(always).toContain('make any change with this key without asking, deleting included');
    const again = card({ call: { ...waiting, approval: { ...approval, again: true, vaultUse: 'change' } } });
    expect(again).toContain('You allowed changes with this key.');
    // A command is shown as it is, also one that looks like JSON.
    const run = card({
      call: { ...waiting, approval: { ...approval, always: true, vaultUse: 'run', detail: '{"a":1}' } },
    });
    expect(run).toContain('dir="ltr">{&quot;a&quot;:1}</pre>');
    expect(run).toContain('run any command on this server without asking');
  });

  it('shows an Always allowed call as allowed, not refused', () => {
    const html = inChat(
      createElement(ToolLine, {
        call: { ...waiting, status: 'done', summary: 'Used add_note', approval: { ...approval, decision: 'always' } },
      }),
    );
    expect(html).not.toContain('refused');
  });

  it('names an Arabic assistant in its own direction', () => {
    expect(card({ name: 'نورة' })).toContain('<bdi>نورة</bdi> asks');
  });
});

describe('answering', () => {
  // The card's buttons, as drawn, to press them.
  const buttons = (tree: ReactNode): ReactElement<{ onClick?: () => void; children?: ReactNode }>[] => {
    const found: ReactElement<{ onClick?: () => void; children?: ReactNode }>[] = [];
    const walk = (node: ReactNode) => {
      if (Array.isArray(node)) return node.forEach(walk);
      if (!isValidElement<{ children?: ReactNode; onClick?: () => void }>(node)) return;
      if (node.props.onClick) found.push(node);
      walk(node.props.children);
    };
    walk(tree);
    return found;
  };

  it('sends Allow once or Deny to the request, then reads the chat again', async () => {
    for (const decision of ['allow', 'deny'] as const) {
      const request = vi.fn(async () => undefined);
      const reload = vi.fn();
      expect(await answerAndReload('ap1', decision, reload, request as never)).toBeNull();
      expect(request).toHaveBeenCalledWith('POST', '/api/approvals/ap1', { decision });
      expect(reload).toHaveBeenCalledOnce();
    }
  });

  it('gives the line of a refusal (409, 404) and reads the chat again', async () => {
    for (const [status, words] of [
      [409, 'This request was already answered.'],
      [409, 'This reply is no longer waiting.'],
      [404, 'Not found'],
    ] as const) {
      const reload = vi.fn();
      const request = vi.fn(async () => {
        throw new ApiError(words, status);
      });
      expect(await answerAndReload('ap1', 'allow', reload, request as never)).toBe(words);
      expect(reload).toHaveBeenCalledOnce();
    }
  });

  it('wires Allow once and Deny to their answers', async () => {
    const fetch = vi.fn(async () => new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetch);
    vi.stubGlobal('sessionStorage', { getItem: () => null, setItem: nothing, removeItem: nothing });
    const [allow, deny] = buttons(ApprovalCardTree());
    allow?.props.onClick?.();
    deny?.props.onClick?.();
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    const sent = fetch.mock.calls.map((args) => {
      const [path, init] = args as unknown as [string, RequestInit];
      return [path, JSON.parse(String(init.body))];
    });
    expect(sent).toEqual([
      ['/api/approvals/ap1', { decision: 'allow' }],
      ['/api/approvals/ap1', { decision: 'deny' }],
    ]);
    vi.unstubAllGlobals();
  });
});

// Draws the card once and keeps the elements it drew.
let drawn: ReactNode = null;
function Capture() {
  drawn = ApprovalCard({ call: { ...waiting, approval }, name: 'Nora', reload: nothing });
  return drawn;
}
function ApprovalCardTree() {
  renderToStaticMarkup(createElement(Capture));
  return drawn;
}

describe('Needs you', () => {
  const assistant = (newest: AssistantView['newest']): AssistantView => ({
    id: 'a-needs',
    spaceId: 's1',
    name: 'Nora',
    personality: null,
    kite: 'rokkaku-saffron',
    photo: null,
    voice: null,
    about: '',
    isMain: true,
    chatId: 'chat-needs',
    newest,
    read: { seq: 0, attempt: 0 },
  });

  it('is said in the header and to screen readers in the sidebar, and wins over Working', () => {
    expect(activityWords('needs-you')).toBe('Needs you');
    expect(activityState('needs-you')).toBe('needs you');
    expect(stateOf({ id: 'r1', seq: 2, attempt: 1, status: 'streaming', needsYou: true })).toBe('needs-you');
    // The kite reads the same state: the needs-you motion, and no Working outline.
    expect(stateOf({ id: 'r1', seq: 2, attempt: 1, status: 'streaming' })).toBe('working');
  });

  it.each([true, false])('recovers a missed approval transition on the same streaming attempt: %s', (needsYou) => {
    const mark = { id: 'r1', seq: 2, attempt: 1, status: 'streaming' as const };
    const row = (waiting: boolean) => ({
      ...assistant(waiting ? { ...mark, needsYou: true } : mark),
      id: `missed-${needsYou}`,
      chatId: `missed-chat-${needsYou}`,
    });
    withEvents([row(!needsYou)]);
    const refreshed = withEvents([row(needsYou)]);
    expect(stateOf(refreshed[0]?.newest ?? null)).toBe(needsYou ? 'needs-you' : 'working');
  });

  it.each([true, false])('keeps a live approval transition that arrived during the list read: %s', async (needsYou) => {
    const mark = { id: 'r1', seq: 2, attempt: 1, status: 'streaming' as const };
    const id = `during-${needsYou}`;
    const chatId = `during-chat-${needsYou}`;
    const row = { ...assistant(needsYou ? mark : { ...mark, needsYou: true }), id, chatId };
    const client = new QueryClient();
    client.setQueryData(['assistants', 's1'], withEvents([row]));
    const response = Promise.withResolvers<Response>();
    vi.stubGlobal('sessionStorage', { getItem: () => null });
    vi.stubGlobal('fetch', () => response.promise);
    try {
      const loading = readAssistants('s1');
      heard(client, {
        type: 'tool',
        chatId,
        messageId: 'r1',
        attempt: 1,
        call: needsYou ? waiting : { ...waiting, status: 'running', summary: 'Running the practice action' },
      });
      response.resolve(Response.json([row]));
      const refreshed = await loading;
      expect(stateOf(refreshed[0]?.newest ?? null)).toBe(needsYou ? 'needs-you' : 'working');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('follows the reply the page hears of: on with a waiting call, off once it is answered', () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData(['assistants', 's1'], [assistant({ id: 'r1', seq: 2, attempt: 1, status: 'streaming' })]);
    const newest = () => queryClient.getQueryData<AssistantView[]>(['assistants', 's1'])?.[0]?.newest;
    heard(queryClient, { type: 'message', chatId: 'chat-needs', assistantId: 'a-needs', message: reply([waiting]) });
    expect(newest()?.needsYou).toBe(true);
    expect(stateOf(newest() ?? null)).toBe('needs-you');
    heard(queryClient, {
      type: 'tool',
      chatId: 'chat-needs',
      messageId: 'r1',
      attempt: 1,
      call: { ...waiting, status: 'running', summary: 'Running the practice action' },
    });
    expect(newest()?.needsYou).toBeUndefined();
    expect(stateOf(newest() ?? null)).toBe('working');
    heard(queryClient, { type: 'tool', chatId: 'chat-needs', messageId: 'r1', attempt: 1, call: waiting });
    expect(stateOf(newest() ?? null)).toBe('needs-you');
  });
});
