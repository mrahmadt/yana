import { describe, expect, it } from 'vitest';
import { type BrowserAnswer, type BrowserRequest, ComputerServiceError } from '../computers/client';
import type { ComputersService, WorkState } from '../computers/computers.service';
import type { PayBook } from '../vault/payments';
import { computerGuide, computerTools } from './computer-tools';
import { NO_LIMITS } from './no-limits.test-helper';

// The browser tools against a computers service in memory: what they send, and what the model and the page get.
function setup(
  answers: { answer: BrowserAnswer; handedBack?: boolean }[],
  options: { firstSend?: boolean; payments?: PayBook; alone?: boolean } = {},
) {
  const sent: BrowserRequest[] = [];
  const lines: string[] = [];
  const computers = {
    takeNotice: async () => null,
    firstSend: async () => options.firstSend ?? true,
    async browser(_assistant: string, request: BrowserRequest, _signal: AbortSignal, state: (now: WorkState) => void) {
      sent.push(request);
      state('queued');
      state('running');
      const next = answers.shift();
      if (!next) throw new Error('no answer');
      return { answer: next.answer, handedBack: next.handedBack ?? false };
    },
  } as unknown as ComputersService;
  const tools = computerTools({
    payments: options.payments ?? NO_LIMITS,
    computers,
    assistantId: 'a',
    workflowId: 'w',
    alone: options.alone,
    maxChars: () => 50_000,
    used: () => {},
    hide: (text) => text.replaceAll('s3cret', '[hidden]'),
  });
  const call = (name: string, input: unknown) => {
    const tool = tools[name];
    if (!tool) throw new Error(`no ${name}`);
    return tool.run(input, { signal: new AbortController().signal, callId: 'c1', show: (line) => lines.push(line) });
  };
  return { tools, call, sent, lines };
}

const page = (extra: Partial<BrowserAnswer> = {}): BrowserAnswer => ({
  ok: true,
  url: 'https://www.example.com/shop/',
  title: 'Shop',
  page: 'Welcome\n\nControls:\n- button "Sign in" [ref=e1]',
  ...extra,
});

describe('a device whose certificate the browser does not trust', () => {
  const url = 'https://192.168.1.1/login';
  const refused = (at = url, extra = {}): BrowserAnswer => ({
    ok: false,
    untrusted: true,
    error: 'not trusted',
    page: 'not trusted',
    certificate: { url: at, key: 'KEY', ...extra },
  });
  const using = (...given: Parameters<typeof setup>) => {
    const made = setup(...given);
    const open = async (address: string) => {
      const outcome = await made.call('browser_open', { url: address });
      made.tools.browser_open?.completed?.(outcome);
      return outcome;
    };
    const ask = (address: string) => made.tools.browser_open?.approval?.({ url: address }) ?? null;
    return { ...made, open, ask };
  };

  it('is opened only after a card, once, with the certificate that the card was for', async () => {
    const { open, ask, sent } = using([{ answer: refused() }, { answer: page({ url }) }, { answer: page({ url }) }]);
    expect(ask(url)).toBeNull();
    const first = await open('http://192.168.1.1/');
    expect(JSON.stringify(first.output)).toContain(`call browser_open with ${url}`);
    expect(ask('https://example.com/')).toBeNull();
    expect(ask(url)).toMatchObject({ certAsk: { host: '192.168.1.1' }, onceOnly: true });
    expect((await open(url)).status).toBe('done');
    expect(sent[1]).toEqual({ tool: 'open', url, trust: 'KEY' });
    // Known now: no other card in this reply.
    expect(ask(url)).toBeNull();
    await open(url);
    expect(sent[2]).toEqual({ tool: 'open', url });
  });

  it('is not trusted by a call that showed no card, and a changed certificate says so', async () => {
    const { open, ask, sent } = using([{ answer: refused() }, { answer: refused(url, { changed: true }) }]);
    await open(url);
    await open(url);
    expect(sent[1]).toEqual({ tool: 'open', url });
    expect(ask(url)?.certAsk).toEqual({ host: '192.168.1.1', changed: true });
  });

  it('is never asked for on the internet, nor in a routine', async () => {
    const site = 'https://bank.example.com/';
    const chat = using([{ answer: refused(site) }]);
    const outcome = await chat.open(site);
    expect(outcome.output).toMatchObject({ error: 'not trusted' });
    expect(outcome.summary).toBe('Couldn’t confirm the identity of bank.example.com');
    expect(chat.ask(site)).toBeNull();
    const routine = using([{ answer: refused() }], { alone: true });
    expect(JSON.stringify((await routine.open(url)).output)).toContain('say in the report');
    expect(routine.ask(url)).toBeNull();
  });
});

describe('browser tools', () => {
  it('are offered to every model, with or without the screen tools', () => {
    const { tools } = setup([]);
    expect(Object.keys(tools)).toEqual(expect.arrayContaining(['browser_open', 'browser_read', 'browser_act']));
    expect(tools.screen_look).toBeUndefined();
    expect(computerGuide(false)).toContain('browser_open, browser_read and browser_act');
    expect(computerGuide(true)).toContain('browser_open, browser_read and browser_act');
  });

  it('opens a page: a line with its host and path that links to it, and the page for the model', async () => {
    const { call, sent, lines } = setup([{ answer: page() }]);
    const outcome = await call('browser_open', { url: 'https://www.example.com/shop/' });
    expect(sent).toEqual([{ tool: 'open', url: 'https://www.example.com/shop/' }]);
    expect(outcome.status).toBe('done');
    expect(outcome.summary).toBe('Opened example.com/shop/');
    expect(outcome.links).toEqual([{ title: 'Shop', url: 'https://www.example.com/shop/' }]);
    expect(outcome.output).toMatchObject({ address: 'https://www.example.com/shop/', title: 'Shop' });
    expect((outcome.output as { page: string }).page).toContain('ref=e1');
    expect(lines).toEqual(['Waiting for the screen…', 'Opening example.com/shop/…']);
  });

  it('says when an address cannot be opened, and when the page is still loading or the browser was started', async () => {
    const { call } = setup([
      { answer: { ok: false, error: 'Only http and https addresses without a user name or password can be opened.' } },
      { answer: page({ loading: true, started: true }) },
    ]);
    const refused = await call('browser_open', { url: 'file:///etc/passwd' });
    expect(refused.status).toBe('failed');
    expect(refused.summary).toBe(
      'Couldn’t open /etc/passwd: Only http and https addresses without a user name or password can be opened.',
    );
    const loading = await call('browser_read', {});
    expect(loading.output).toMatchObject({
      loading: expect.stringContaining('still loading'),
      browser: expect.stringContaining('started again'),
    });
  });

  it('reads the page, or looks for controls by a query', async () => {
    const { call, sent } = setup([{ answer: page() }, { answer: page() }]);
    expect((await call('browser_read', {})).summary).toBe('Read the page: Shop');
    expect((await call('browser_read', { query: '  sign in ' })).summary).toBe('Looked for “sign in” on Shop');
    expect(sent).toEqual([{ tool: 'read' }, { tool: 'read', query: 'sign in' }]);
  });

  it('acts: one line naming what each step acted on; a password box’s text is never shown', async () => {
    const { call, sent } = setup([
      {
        answer: page({
          completed: 4,
          targets: [
            { role: 'textbox', name: 'Email' },
            { role: 'textbox', name: 'Password', secret: true },
            { role: 'combobox', name: 'Country' },
            null,
          ],
        }),
      },
    ]);
    const steps = [
      { kind: 'fill', ref: 'e2', text: 'ali@example.com' },
      { kind: 'type', ref: 'e3', text: 'hunter2' },
      { kind: 'fill', ref: 'e4', text: 'Oman' },
      { kind: 'press', key: 'Enter' },
    ];
    const outcome = await call('browser_act', { steps });
    expect(sent).toEqual([{ tool: 'act', steps }]);
    expect(outcome.status).toBe('done');
    expect(outcome.summary).toBe(
      'Filled “Email” with “ali@example.com” · Typed in “Password” · Chose “Oman” in “Country” · Pressed Enter',
    );
    expect(outcome.summary).not.toContain('hunter2');
    expect(outcome.output).toMatchObject({ completed: 4, title: 'Shop' });
  });

  it('a long list of steps ends with how many more; vault values are hidden in the line', async () => {
    const steps = Array.from({ length: 7 }, (_, index) => ({ kind: 'fill', ref: `e${index + 1}`, text: 's3cret' }));
    const { call } = setup([
      { answer: page({ completed: 7, targets: steps.map((_, index) => ({ role: 'textbox', name: `F${index}` })) }) },
    ]);
    const outcome = await call('browser_act', { steps });
    expect(outcome.summary).toBe(
      'Filled “F0” with “[hidden]” · Filled “F1” with “[hidden]” · Filled “F2” with “[hidden]” · Filled “F3” with “[hidden]” · and 3 more',
    );
  });

  it('a refused step: nothing done, the page goes back to the model, the line says which step', async () => {
    const { call } = setup([
      {
        answer: page({
          ok: false,
          error: 'The page changed since you read it, so this step was not done. Use a number from the page below.',
          completed: 1,
          uncertain: false,
          targets: [{ role: 'button', name: '\uf08b Add to cart' }],
        }),
      },
    ]);
    const outcome = await call('browser_act', {
      steps: [
        { kind: 'click', ref: 'e1' },
        { kind: 'click', ref: 'e9' },
      ],
    });
    expect(outcome.status).toBe('failed');
    expect(outcome.summary).toBe(
      'Clicked “Add to cart” · Clicked e9: step 2 failed: the page changed since you read it, so this step was not done',
    );
    expect(outcome.output).toMatchObject({ completed: 1, page: expect.stringContaining('ref=e1') });
    expect(outcome.output).not.toHaveProperty('uncertain');
  });

  it('a step that may have been done says so, and tells the model not to repeat it', async () => {
    const { call } = setup([
      {
        answer: page({
          ok: false,
          error: 'The page did not answer in time.',
          completed: 0,
          uncertain: true,
          targets: [{ role: 'button', name: 'Pay' }],
        }),
      },
    ]);
    const outcome = await call('browser_act', { steps: [{ kind: 'click', ref: 'e1' }] });
    expect(outcome.summary).toBe('Clicked “Pay”: step 1 may have been done: the page did not answer in time');
    expect(outcome.output).toMatchObject({ uncertain: expect.stringContaining('Do not repeat') });
  });

  it('after the person used the computer, the steps are not done and the page is read again', async () => {
    const { call } = setup([{ answer: page(), handedBack: true }]);
    const outcome = await call('browser_act', { steps: [{ kind: 'click', ref: 'e1' }] });
    expect(outcome.status).toBe('done');
    expect(outcome.summary).toBe('Read the page after you used the computer');
    expect(outcome.output).toMatchObject({ note: expect.stringContaining('were not done') });
  });

  it('never shows a step’s text when its element is not known, as when the call failed before it', async () => {
    const { call } = setup([
      {
        answer: page({
          ok: false,
          error: 'The page changed since you read it.',
          completed: 0,
          uncertain: false,
          targets: [],
        }),
      },
    ]);
    const outcome = await call('browser_act', {
      steps: [
        { kind: 'fill', ref: 'e7', text: 'hunter2' },
        { kind: 'type', ref: 'e8', text: 'x' },
      ],
    });
    expect(outcome.summary).toBe('Filled e7: step 1 failed: the page changed since you read it');
    expect(JSON.stringify(outcome)).not.toContain('hunter2');
  });

  it('an act whose answer did not come back is unknown: the model is told to read before going on', async () => {
    const tools = computerTools({
      payments: NO_LIMITS,
      computers: {
        takeNotice: async () => null,
        firstSend: async () => true,
        browser: async () => {
          throw new ComputerServiceError('lost', 'Its result did not come back');
        },
      } as unknown as ComputersService,
      assistantId: 'a',
      workflowId: 'w',
      maxChars: () => 50_000,
      used: () => {},
      hide: (text) => text,
    });
    const outcome = await tools.browser_act?.run(
      { steps: [{ kind: 'fill', ref: 'e7', text: 'hunter2' }] },
      { signal: new AbortController().signal, callId: 'c1' },
    );
    expect(outcome?.summary).toBe('Filled e7: result unknown');
    expect(outcome?.output).toMatchObject({ error: expect.stringContaining('do not repeat') });
  });

  it('links only to an http or https page whose address holds no vault value', async () => {
    const { call } = setup([
      { answer: page({ url: 'chrome-error://chromewebdata/' }) },
      { answer: page({ url: 'https://example.com/?token=s3cret' }) },
    ]);
    expect((await call('browser_read', {})).links).toEqual([]);
    expect((await call('browser_read', {})).links).toEqual([]);
  });

  it('steps cut off by a restart are not sent again', async () => {
    const { call, sent } = setup([], { firstSend: false });
    const outcome = await call('browser_act', { steps: [{ kind: 'click', ref: 'e1' }] });
    expect(sent).toEqual([]);
    expect(outcome.status).toBe('failed');
    expect(outcome.output).toMatchObject({ error: expect.stringContaining('Yana restarted') });
  });

  it('page questions: the line names the question, the steps before it, and the answer step', async () => {
    const asked = { type: 'confirm', message: 'Delete “Q3 notes” for good?' };
    const { call } = setup([
      {
        answer: {
          ok: false,
          url: 'https://docs.example.com/',
          title: 'Docs',
          question: asked,
          error: 'The page asks … The step after it was not done.',
          completed: 1,
          uncertain: false,
          targets: [{ role: 'button', name: 'Delete' }],
        },
      },
      {
        answer: page({ completed: 1, targets: [{ role: 'dialog', name: asked.message }] }),
      },
      { answer: { ok: false, url: 'https://docs.example.com/', title: 'Docs', question: asked, error: 'x' } },
    ]);
    const stopped = await call('browser_act', {
      steps: [
        { kind: 'click', ref: 'e4' },
        { kind: 'press', key: 'Enter' },
      ],
    });
    expect(stopped.status).toBe('done');
    expect(stopped.summary).toBe('Clicked “Delete” · The page asks “Delete “Q3 notes” for good?”');
    expect(stopped.output).toMatchObject({
      completed: 1,
      notDone: 'The last 1 of your steps were not done.',
      question: expect.stringContaining('{kind: "answer"'),
    });
    const answered = await call('browser_act', { steps: [{ kind: 'answer', choice: 'ok' }] });
    expect(answered.summary).toBe('Answered OK to “Delete “Q3 notes” for good?”');
    expect((await call('browser_read', {})).summary).toBe('The page asks “Delete “Q3 notes” for good?”');
  });

  it('uploads, downloads, alerts, a saved PDF and a restart end the line; the model gets each', async () => {
    const onPage = { output: { address: 'https://x.example/' }, status: 'done' as const, summary: '' };
    const { call, tools } = setup([
      {
        answer: page({
          completed: 2,
          targets: [
            { role: 'button', name: 'Attach a file' },
            { role: 'button', name: 'Send' },
          ],
          notes: ['The page showed an alert, now closed: "Sent."'],
          downloads: [
            { name: 'invoice-1204.pdf', path: '~/Downloads/invoice-1204.pdf', size: 245_760, done: true },
            { name: 'big.zip', path: '~/Downloads/big.zip.crdownload', size: 12_582_912, done: false },
          ],
        }),
      },
      {
        answer: page({
          url: 'https://x.example/inv.pdf',
          title: 'inv.pdf',
          page: 'This page is a PDF…',
          saved: { name: 'inv.pdf', path: '~/Downloads/inv.pdf', size: 2048 },
          restarted: true,
        }),
      },
    ]);
    tools.browser_open?.completed?.(onPage);
    const acted = await call('browser_act', {
      steps: [
        { kind: 'upload', ref: 'e3', paths: ['~/photos/photo.jpg'] },
        { kind: 'click', ref: 'e8' },
      ],
    });
    expect(acted.summary).toBe(
      'Uploaded photo.jpg to “Attach a file” · Clicked “Send” · The page said “Sent.” · Downloaded invoice-1204.pdf (240.0 KB) · Downloading big.zip (12.0 MB so far)',
    );
    expect(acted.output).toMatchObject({
      notes: ['The page showed an alert, now closed: "Sent."'],
      downloads: [
        { file: '~/Downloads/invoice-1204.pdf', size: '240.0 KB' },
        { file: '~/Downloads/big.zip.crdownload', note: expect.stringContaining('Still downloading') },
      ],
    });
    const several = setup([{ answer: page({ completed: 1, targets: [null] }) }]);
    several.tools.browser_open?.completed?.(onPage);
    expect(
      (
        await several.call('browser_act', {
          steps: [{ kind: 'upload', paths: ['~/a.pdf', '~/b.pdf', '~/c.pdf'] }],
        })
      ).summary,
    ).toBe('Uploaded 3 files to the file field');
    const read = await call('browser_read', {});
    expect(read.summary).toBe('Read the page: inv.pdf · The browser was restarted · Saved a copy (2.0 KB)');
    expect(read.output).toMatchObject({ browser: expect.stringContaining('restarted') });
  });

  it('asks before files go to a website, and once for the same file there', async () => {
    const { tools, call } = setup([
      { answer: page() },
      { answer: page({ ok: false, error: 'No field.', completed: 0 }) },
    ]);
    const steps = (...paths: string[]) => ({ steps: [{ kind: 'upload', paths }] });
    const ask = (input: unknown) => tools.browser_act?.approval?.(input) ?? null;
    expect(ask(steps('~/Files/cv.pdf'))).toBeNull();
    expect((await call('browser_act', steps('~/Files/cv.pdf'))).output).toMatchObject({
      error: expect.stringContaining('Read the page first'),
    });
    tools.browser_open?.completed?.(await call('browser_open', { url: 'https://www.example.com/shop/' }));
    expect(ask({ steps: [{ kind: 'click', ref: 'e1' }] })).toBeNull();
    expect(ask(steps('~/Files/cv.pdf'))).toEqual({ action: 'upload cv.pdf to example.com', as: 'browser_upload' });
    expect(ask(steps('a.pdf', 'b.pdf', '/shared/c.pdf'))).toMatchObject({
      action: 'upload 3 files to example.com',
      detail: 'a.pdf, b.pdf, c.pdf',
    });
    // Allowed, but the page had no file field: the next try does not ask again; another file does.
    tools.browser_act?.completed?.(await call('browser_act', steps('~/Files/cv.pdf')));
    expect(ask(steps('/home/yana/Files/cv.pdf'))).toBeNull();
    expect(ask(steps('~/Files/cv.pdf', '~/letter.pdf'))?.action).toBe('upload cv.pdf and letter.pdf to example.com');
    const mixed = {
      steps: [...steps('~/x').steps, { kind: 'fill_login', ref: 'e1', login: 'Shop', field: 'username' }],
    };
    expect(ask(mixed)).toBeNull();
    expect((await call('browser_act', mixed)).output).toMatchObject({ error: expect.stringContaining('of their own') });
  });

  describe('a press that pays', () => {
    const payment = {
      url: 'https://www.example.com/pay',
      button: 'Pay',
      total: { shown: '$9.00', thousandths: 9000, currency: 'USD' },
    };
    const stopped = page({ ok: false, error: 'This press pays', completed: 0, uncertain: false, payment });
    const steps = [{ kind: 'click', ref: 'e1' }];
    // As the chat does: the card first, then the run, then what it gave.
    const setupPay = (answers: Parameters<typeof setup>[0], payments?: PayBook) => {
      const all = setup(answers, { payments });
      const act = async (name: string, input: unknown) => {
        const outcome = await all.call(name, input);
        all.tools[name]?.completed?.(outcome);
        return outcome;
      };
      return { ...all, act, ask: () => all.tools.browser_pay?.approval?.({ reason: 'A mug' }) ?? null };
    };

    it('is stopped, asks with what the page shows, and one allow is one press', async () => {
      const { act, ask, sent } = setupPay([{ answer: stopped }, { answer: page({ completed: 1 }) }]);
      const outcome = await act('browser_act', { steps: [{ ...steps[0], pay: payment }] });
      // The model cannot allow a press itself.
      expect(sent[0]).toEqual({ tool: 'act', steps });
      expect(outcome).toMatchObject({ status: 'done', summary: 'Stopped before “Pay”, which pays' });
      expect(ask()).toMatchObject({
        action: 'pay $9.00 on example.com',
        payAsk: { host: 'example.com', button: 'Pay', total: '$9.00', reason: 'A mug' },
        as: 'browser_pay:example.com',
      });
      const [paid, again] = await Promise.all([
        act('browser_pay', { reason: 'A mug' }),
        act('browser_pay', { reason: 'A mug' }),
      ]);
      expect(paid.summary).toBe('Pressed “Pay” on example.com · $9.00 allowed by you');
      expect(again.status).toBe('failed');
      expect(sent).toHaveLength(2);
      expect(sent[1]).toEqual({ tool: 'act', steps: [{ ...steps[0], pay: payment }] });
      expect(ask()).toBeNull();
    });

    it('called together with the press that finds it, nothing is pressed: no card was shown', async () => {
      const { act, ask, sent } = setupPay([{ answer: stopped }, { answer: page({ completed: 1 }) }]);
      expect(ask()).toBeNull();
      const [, paid] = await Promise.all([act('browser_act', { steps }), act('browser_pay', { reason: 'A mug' })]);
      expect(paid.status).toBe('failed');
      expect(sent).toHaveLength(1);
    });

    it('a page that changed after the allow is not pressed, and is asked anew with its new total', async () => {
      const dearer = { ...payment, total: { shown: '$90.00', thousandths: 90_000, currency: 'USD' } };
      const { act, ask } = setupPay([{ answer: stopped }, { answer: { ...stopped, payment: dearer } }]);
      await act('browser_act', { steps });
      ask();
      const paid = await act('browser_pay', { reason: 'A mug' });
      expect(paid.summary).toBe('Didn’t pay on example.com: the page changed after you allowed it');
      expect(ask()?.payAsk?.total).toBe('$90.00');
    });

    // A list of payments in memory.
    const bookOf = (refused: { error: string; line: string } | null = null) => {
      const counted = new Map<string, string>();
      const book: PayBook = {
        refusal: async () => null,
        take: async (key, site) => {
          if (!refused) counted.set(key, site);
          return refused;
        },
        putBack: async (key) => void counted.delete(key),
      };
      return { book, counted };
    };

    it('over the limit, the person is not asked and nothing waits', async () => {
      const refusal = { error: 'The person’s spending limit refuses this payment', line: '9 USD is over the limit' };
      const { act, ask } = setupPay([{ answer: stopped }], { ...NO_LIMITS, refusal: async () => refusal });
      const outcome = await act('browser_act', { steps });
      expect(outcome).toMatchObject({
        status: 'failed',
        summary: 'Didn’t pay on example.com: 9 USD is over the limit',
        output: { notDone: refusal.error },
      });
      expect(ask()).toBeNull();
    });

    it('a limit that is reached after the card is shown stops the press', async () => {
      const { book } = bookOf({ error: 'refused', line: 'nothing is left' });
      const { act, ask, sent } = setupPay([{ answer: stopped }], book);
      await act('browser_act', { steps });
      ask();
      expect((await act('browser_pay', { reason: 'A mug' })).summary).toBe(
        'Didn’t pay on example.com: nothing is left',
      );
      expect(sent).toHaveLength(1);
    });

    it.each([
      ['done', page({ completed: 1 }), false, 1],
      ['perhaps done', page({ ok: false, error: 'No answer', completed: 0, uncertain: true }), false, 1],
      ['certainly not done', page({ ok: false, error: 'No such element', completed: 0, uncertain: false }), false, 0],
      ['changed', stopped, false, 0],
      ['not done, as the person used the computer', page(), true, 0],
    ])('a press that was %s counts or not', async (_what, answer, handedBack, count) => {
      const { book, counted } = bookOf();
      const { act, ask } = setupPay([{ answer: stopped }, { answer, handedBack }], book);
      await act('browser_act', { steps });
      ask();
      await act('browser_pay', { reason: 'A mug' });
      expect([...counted]).toEqual(count ? [['w:c1', 'example.com']] : []);
    });

    it('another act or page forgets the waiting press', async () => {
      const { act, ask } = setupPay([{ answer: stopped }, { answer: page({ completed: 1 }) }]);
      await act('browser_act', { steps });
      await act('browser_act', { steps });
      expect(ask()).toBeNull();
    });
  });

  it('browser_tabs lists, switches and closes tabs', async () => {
    const tabs = [
      { id: 'AAAA1111', title: 'Inbox', url: 'https://mail.example/', front: true },
      { id: 'CCCC2222', title: 'Special offer', url: 'https://ad.example/', front: false },
    ];
    const { call, sent } = setup([
      { answer: { ok: true, tabs } },
      { answer: { ok: true, tab: tabs[1], tabs: [tabs[0] as (typeof tabs)[0]] } },
      { answer: page({ tab: { ...(tabs[0] as (typeof tabs)[0]) } }) },
    ]);
    const listed = await call('browser_tabs', { action: 'list' });
    expect(listed.summary).toBe('Listed 2 tabs');
    expect(listed.output).toEqual({
      tabs: ['AAAA1111 (in front) "Inbox" at https://mail.example/', 'CCCC2222 "Special offer" at https://ad.example/'],
    });
    expect((await call('browser_tabs', { action: 'close', tab: 'CCCC2222' })).summary).toBe('Closed “Special offer”');
    const switched = await call('browser_tabs', { action: 'switch', tab: 'AAAA1111' });
    expect(switched.summary).toBe('Switched to “Shop”');
    expect(switched.links).toEqual([{ title: 'Shop', url: 'https://www.example.com/shop/' }]);
    expect(sent).toEqual([
      { tool: 'tabs', action: 'list' },
      { tool: 'tabs', action: 'close', tab: 'CCCC2222' },
      { tool: 'tabs', action: 'switch', tab: 'AAAA1111' },
    ]);
  });
});
