import { describe, expect, it, vi } from 'vitest';
import {
  type AbResult,
  ASKS_PASSWORD,
  BAD_URL,
  DISABLED,
  INTERNAL,
  LAST_TAB,
  NO_ANSWER,
  NO_QUESTION,
  NOT_FILE_FIELD,
  NOT_KEPT,
  NOT_LOADED,
  NOT_STARTED,
  NOT_TRUSTED,
  type Page,
  pageBrowser,
  parseLine,
  questionText,
  STALE,
  STILL_LOADING,
  sent,
  wrongSteps,
} from './browser';

// A page in memory that answers agent-browser's commands: its snapshot, its text, and what each action does.
type Fake = {
  tree: string;
  // The interactive snapshot before each step; the full tree when not given.
  treeNow?: () => string;
  text?: string;
  url?: string;
  title?: string;
  masked?: string[];
  front?: { id: string; url: string; title: string } | null;
  answering?: boolean;
  started?: boolean;
  first?: boolean;
  activeTab?: string;
  enabled?: Record<string, boolean>;
  attrs?: Record<string, Record<string, string>>;
  values?: Record<string, string>;
  texts?: Record<string, string>;
  boxes?: Record<string, { y: number; height: number }>;
  fail?: (command: string[]) => string | null;
  settled?: boolean;
  // The page's dialogs, first open first; a step named in `asks` opens its dialog.
  dialogs?: { type: string; message: string }[];
  asks?: Record<string, { type: string; message: string }>;
  // The tabs; after a step named in `opens`, these tabs are added.
  tabs?: { tabId: string; targetId: string; title?: string; url?: string }[];
  opens?: Record<string, { tabId: string; targetId: string; title?: string; url?: string }[]>;
  // The files of ~/Downloads, and what a step adds to them.
  downloads?: { name: string; size: number; mtime: number }[];
  downloadsAfter?: Record<string, { name: string; size: number; mtime: number }[]>;
  // Files on the computer, for uploads.
  files?: Record<string, number>;
  contentType?: string;
  restarted?: boolean;
  // How many file fields the page has, and the selector the page gives for its hidden one.
  fileFields?: number;
  fileField?: string;
  downloadsSeen?: { files?: Map<string, number> };
};

function fake(options: Fake) {
  const sentCommands: string[][] = [];
  const dialogs = [...(options.dialogs ?? [])];
  let tabs = options.tabs ?? [
    { tabId: 't1', targetId: 'T1' },
    { tabId: 't2', targetId: 'T2' },
  ];
  let active = options.activeTab ?? 'T1';
  let downloads = [...(options.downloads ?? [])];
  let frontId = (options.front === undefined ? 'T1' : options.front?.id) ?? null;
  const restarts: number[] = [];
  const stops: string[] = [];
  const stepDone = (command: string[]) => {
    const key = command.join(' ');
    const asked = options.asks?.[key];
    if (asked) dialogs.push(asked);
    const opened = options.opens?.[key];
    if (opened) {
      tabs = [...tabs, ...opened];
      frontId = (opened.at(-1) as { targetId: string }).targetId;
    }
    const arrived = options.downloadsAfter?.[key];
    if (arrived) downloads = [...downloads, ...arrived];
  };
  const refsOf = (tree: string) =>
    Object.fromEntries([...tree.matchAll(/ref=(e\d+)/g)].map((match) => [match[1], { role: 'x', name: 'y' }]));
  const answer = (command: string[]): AbResult => {
    const failure = options.fail?.(command);
    if (failure) return { success: false, error: failure, result: null };
    const [name, a, b, c] = command;
    const ok = (result: Record<string, unknown>) => ({ success: true, error: null, result });
    if (name === 'dialog' && a === 'status')
      return ok(dialogs[0] ? { hasDialog: true, ...dialogs[0] } : { hasDialog: false });
    if (name === 'dialog') {
      if (!dialogs.length) return { success: false, error: 'No dialog is showing', result: null };
      dialogs.shift();
      return ok({ handled: true });
    }
    if (dialogs.length && ['snapshot', 'eval', 'get', 'click', 'fill', 'type'].includes(String(name)))
      return { success: false, error: 'A JavaScript confirm dialog is blocking the page', result: null };
    if (name === 'tab' && a === 'list')
      return ok({
        tabs: tabs.map((tab) => ({
          title: 'Tab',
          url: 'https://example.com/',
          ...tab,
          active: tab.targetId === active,
        })),
      });
    if (name === 'tab' && a === 'close') {
      tabs = tabs.filter((tab) => tab.tabId !== b);
      if (!tabs.some((tab) => tab.targetId === frontId)) frontId = tabs[0]?.targetId ?? null;
      return ok({ closed: true });
    }
    if (name === 'tab' && a && /^t\d+$/.test(a)) {
      const tab = tabs.find((each) => each.tabId === a);
      if (tab) active = frontId = tab.targetId;
      return ok({});
    }
    if (name === 'upload') return ok({ uploaded: command.length - 2 });
    if (name === 'eval' && a === 'document.contentType') return ok({ result: options.contentType ?? 'text/html' });
    if (name === 'eval' && a?.includes('CSS.escape')) return ok({ result: options.fileField ?? '' });
    if (name === 'eval' && a?.includes('link.download')) {
      downloads = [...downloads, { name: 'invoice.pdf', size: 2048, mtime: 99 }];
      return ok({ result: true });
    }
    if (name === 'eval' && a?.includes('performance.getEntriesByType')) return ok({ result: options.settled ?? true });
    if (name === 'eval')
      return ok({
        result: {
          url: options.url ?? 'https://example.com/',
          title: options.title ?? 'Example',
          ready: 'complete',
          text: options.text ?? 'Hello page',
          masked: options.masked ?? [],
          type: options.contentType ?? 'text/html',
          files: options.fileFields ?? 0,
        },
      });
    if (name === 'snapshot') {
      const tree = a === '-i' && options.treeNow ? options.treeNow() : options.tree;
      return ok({ snapshot: tree, refs: refsOf(tree), origin: options.url ?? 'https://example.com/' });
    }
    if (name === 'is') return ok({ enabled: options.enabled?.[String(b).slice(1)] ?? true });
    if (name === 'get' && a === 'attr') return ok({ value: options.attrs?.[String(b).slice(1)]?.[String(c)] ?? null });
    if (name === 'get' && a === 'value') return ok({ value: options.values?.[String(b).slice(1)] ?? '' });
    if (name === 'get' && a === 'text') return ok({ text: options.texts?.[String(b).slice(1)] ?? '' });
    if (name === 'get' && a === 'box') return ok(options.boxes?.[String(b).slice(1)] ?? { y: 100, height: 20 });
    return ok({});
  };
  const front = () => ({
    started: options.started ?? false,
    ...(options.first && { first: true }),
    restarted: options.restarted ?? false,
    answering: options.answering ?? true,
    front:
      options.front === null || frontId === null
        ? null
        : { id: frontId, url: options.url ?? 'https://example.com/', title: options.title ?? 'Example' },
  });
  const page: Page = {
    front: async () => front(),
    restart: async () => {
      restarts.push(1);
      return { ...front(), restarted: true };
    },
    stop: async (targetId) => {
      stops.push(targetId);
    },
    files: async (paths) => ({
      downloads,
      paths: (paths ?? []).map((path) => {
        const full = path.startsWith('/') ? path : `/home/yana/${path.replace(/^~\//, '')}`;
        const size = options.files?.[full];
        return size === undefined ? { path: full, missing: true as const } : { path: full, size };
      }),
    }),
    saved: new Map(),
    ...(options.downloadsSeen && { downloadsSeen: options.downloadsSeen }),
    batch: async (commands, batchOptions) => {
      const results: AbResult[] = [];
      for (const command of commands) {
        sentCommands.push(command);
        const result = answer(command);
        results.push(result);
        if (result.success) stepDone(command);
        if (!result.success && batchOptions?.bail) break;
      }
      return results;
    },
    // Time moves on by the wait, when the clock is faked.
    sleep: async (ms) => {
      if (vi.isFakeTimers()) vi.setSystemTime(Date.now() + ms);
    },
  };
  // The commands that act on the page, as `click @e1`.
  const actions = () =>
    sentCommands
      .filter((command) =>
        ['click', 'fill', 'select', 'type', 'press', 'focus', 'open', 'tab'].includes(command[0] ?? ''),
      )
      .filter((command) => !(command[0] === 'tab' && command[1] === 'list'))
      .map((command) => command.join(' '));
  return { browser: pageBrowser(page), page, sent: sentCommands, actions, restarts, stops, tabs: () => tabs };
}

const FORM = [
  '- heading "Order" [level=1, ref=e1]',
  '- form "Pizza"',
  '  - textbox "Name" [ref=e2]',
  '  - textbox "Password" [ref=e3]: •••••',
  '  - combobox [expanded=false, ref=e4] hint="id:size": Medium',
  '    - option "Small" [ref=e5]',
  '    - option "Medium" [selected, ref=e6]',
  '  - checkbox "Bacon" [checked=true, ref=e7]',
  '  - button "Send" [ref=e8]',
].join('\n');

describe('reading a snapshot line', () => {
  it('reads quoted names with quotes, brackets and colons, attributes, what follows and the value', () => {
    const node = parseLine('  - textbox "Say \\"hi\\" [now]: ok" [ref=e3, required] hint="x": hello: there');
    expect(node).toMatchObject({
      depth: 1,
      role: 'textbox',
      name: 'Say "hi" [now]: ok',
      attrs: 'ref=e3, required',
      extra: ' hint="x"',
      value: 'hello: there',
    });
    expect(node?.ref).toBe('e3');
    expect(parseLine('not a line')).toBeNull();
  });
});

describe('browser_read', () => {
  it('gives the page text first, then the controls with their numbers; headings are not listed', async () => {
    const { browser } = fake({ tree: FORM, text: 'Order\nChoose your pizza' });
    const answer = await browser.read();
    expect(answer).toMatchObject({ ok: true, url: 'https://example.com/', title: 'Example' });
    const page = answer.page ?? '';
    expect(page.indexOf('Choose your pizza')).toBeLessThan(page.indexOf('Controls:'));
    expect(page).toContain('- textbox "Name" [ref=e2]');
    expect(page).toContain('- button "Send" [ref=e8]');
    expect(page).not.toContain('heading');
  });

  it('lists a native dropdown’s options on its own line, not as lines of their own', async () => {
    const { browser } = fake({ tree: FORM });
    const page = (await browser.read()).page ?? '';
    expect(page).toContain(
      '- combobox [expanded=false, ref=e4] hint="id:size": Medium options: "Small", "Medium" (selected)',
    );
    expect(page).not.toContain('- option');
  });

  it('shows a long dropdown’s first options, the chosen one and how many more', async () => {
    const options = Array.from(
      { length: 150 },
      (_, index) => `  - option "Option ${index}" [${index === 140 ? 'selected, ' : ''}ref=e${index + 10}]`,
    );
    const { browser } = fake({ tree: ['- combobox "Pick" [ref=e1]: Option 140', ...options].join('\n') });
    const page = (await browser.read()).page ?? '';
    expect(page).toContain('"Option 0"');
    expect(page).toContain('"Option 99"');
    expect(page).not.toContain('"Option 100"');
    expect(page).toContain('"Option 140" (selected), and 49 more');
  });

  it('never shows a password, a value drawn as dots, or a value the page masks; a checkbox keeps its state', async () => {
    const tree = [
      '- textbox "Password" [ref=e1]: •••••',
      '- textbox "Secret code" [ref=e2]: 4417',
      '- checkbox "Bacon" [checked=true, ref=e3]',
    ].join('\n');
    const { browser } = fake({ tree, masked: ['4417'] });
    const page = (await browser.read()).page ?? '';
    expect(page).not.toContain('•');
    expect(page).not.toContain('4417');
    expect(page).toContain('- textbox "Password" [ref=e1]\n');
    expect(page).toContain('checked=true');
  });

  it('keeps the controls and the page text within the size, and says what was cut', async () => {
    const tree = Array.from(
      { length: 200 },
      (_, index) => `- link "A fairly long link name number ${index}" [ref=e${index + 1}]`,
    ).join('\n');
    const { browser } = fake({ tree, text: 'word '.repeat(20_000) });
    const page = (await browser.read()).page ?? '';
    expect(sent(page)).toBeLessThanOrEqual(10_000);
    expect(page).toMatch(/\[controls: showing \d+ of 200\. Read with a query to find the rest\.\]/);
    expect(page).toMatch(/\[page text: showing the first \d+ of 100000 characters\]/);
  });

  it('on a long page, lists the controls in view first, then fills up with those above', async () => {
    const tree = Array.from(
      { length: 200 },
      (_, index) => `- link "A fairly long link name number ${index}" [ref=e${index + 1}]`,
    ).join('\n');
    // The first 120 are above the view.
    const boxes = Object.fromEntries(
      Array.from({ length: 200 }, (_, index) => [`e${index + 1}`, { y: index < 120 ? -500 : 50, height: 20 }]),
    );
    const { browser } = fake({ tree, boxes });
    const page = (await browser.read()).page ?? '';
    expect(page).toContain('number 125"');
    expect(page).toContain('number 190"');
    expect(page).not.toContain('number 0"');
  });

  it('a query lists the matching controls from anywhere on the page, with the rest of their small form', async () => {
    const tree = [
      ...Array.from({ length: 100 }, (_, index) => `- link "Story ${index}" [ref=e${index + 1}]`),
      '- form "Newsletter"',
      '  - textbox "Email address" [ref=e200]',
      '  - button "Subscribe" [ref=e201]',
    ].join('\n');
    const { browser } = fake({ tree });
    const page = (await browser.read('email')).page ?? '';
    expect(page.split('\n')).toEqual([
      '[controls matching "email"]',
      '- textbox "Email address" [ref=e200]',
      '- button "Subscribe" [ref=e201]',
    ]);
  });

  it('a query finds a control by the text near it, and says when nothing matches', async () => {
    const tree = ['- paragraph', '  - StaticText "Delivery date"', '- textbox [ref=e5]', '- button "Go" [ref=e6]'].join(
      '\n',
    );
    const { browser } = fake({ tree });
    expect((await browser.read('delivery')).page).toBe('[controls matching "delivery"]\n- textbox [ref=e5]');
    expect((await browser.read('zebra')).page).toBe('[no controls match "zebra"]');
  });

  it('a query matches words without case or accents, and by their start', async () => {
    const { browser } = fake({ tree: '- button "Café Résumé" [ref=e1]\n- button "Other" [ref=e2]' });
    expect((await browser.read('CAFE resu')).page).toBe(
      '[controls matching "CAFE resu"]\n- button "Café Résumé" [ref=e1]',
    );
  });

  it('says when the page is still loading', async () => {
    const { browser } = fake({ tree: FORM, settled: false });
    expect(await browser.read()).toMatchObject({ ok: true, loading: true });
  });

  it('does not read Chrome’s own pages, and says when no tab is open or the browser did not start', async () => {
    expect(await fake({ tree: FORM, url: 'chrome://newtab/' }).browser.read()).toEqual({ ok: false, error: INTERNAL });
    expect((await fake({ tree: FORM, front: null }).browser.read()).ok).toBe(false);
    expect(await fake({ tree: FORM, answering: false }).browser.read()).toEqual({ ok: false, error: NOT_STARTED });
  });

  it('moves to the tab in front before reading', async () => {
    const { browser, actions } = fake({ tree: FORM, activeTab: 'T2' });
    await browser.read();
    expect(actions()).toEqual(['tab t1']);
  });
});

describe('browser_open', () => {
  it('opens only http and https addresses without a user name or password', async () => {
    for (const url of ['file:///etc/passwd', 'javascript:alert(1)', 'https://ali:pw@example.com/', 'not a url']) {
      const { browser, sent: commands } = fake({ tree: FORM });
      expect(await browser.open(url)).toEqual({ ok: false, error: BAD_URL });
      expect(commands).toEqual([]);
    }
  });

  it('opens the address in the tab in front and returns the page; a page that does not finish is still read', async () => {
    const { browser, actions } = fake({
      tree: FORM,
      fail: (command) => (command[0] === 'open' ? 'Timed out waiting for load' : null),
    });
    const answer = await browser.open('https://example.com/');
    expect(actions()).toEqual(['open https://example.com/']);
    expect(answer).toMatchObject({ ok: true, page: expect.stringContaining('ref=e2') });
  });

  it('says when the page did not load, as the browser shows its own error page', async () => {
    expect(
      await fake({ tree: FORM, url: 'chrome-error://chromewebdata/' }).browser.open('https://nowhere.example/'),
    ).toEqual({ ok: false, error: NOT_LOADED });
  });

  it('never gives the warning about a certificate as a page, and names the certificate to allow', async () => {
    const warning = {
      tree: '- button "Advanced" [ref=e1]',
      url: 'chrome-error://chromewebdata/',
      title: 'Privacy error',
    };
    const { browser, page, actions } = fake(warning);
    const { front } = page;
    page.front = async () => {
      const now = await front();
      return { ...now, front: now.front && { ...now.front, url: 'https://192.168.1.1/login' } };
    };
    const KEY = `${'A'.repeat(43)}=`;
    const asked: string[][] = [];
    let known: 'same' | 'other' | null = null;
    page.certificate = async (...device) => {
      asked.push(device);
      return { key: KEY, known };
    };
    const certificate = { url: 'https://192.168.1.1/login', key: KEY };
    expect(await browser.open('http://192.168.1.1/')).toMatchObject({ ok: false, error: NOT_TRUSTED, certificate });
    expect(asked).toEqual([['192.168.1.1', '443']]);
    const read = await browser.read();
    expect(read).toMatchObject({ ok: false, page: NOT_TRUSTED, certificate });
    expect(JSON.stringify(read)).not.toContain('Advanced');
    // Nor does it take a step, by a guessed number or by keys.
    for (const step of [{ kind: 'click', ref: 'e1' } as const, { kind: 'press', key: 't' } as const])
      expect(await browser.act([step])).toMatchObject({ ok: false, completed: 0, error: NOT_TRUSTED });
    expect(actions().filter((one) => !one.startsWith('open'))).toEqual([]);
    known = 'other';
    expect((await browser.read()).certificate).toEqual({ ...certificate, changed: true });
    // Allowed already: it has another problem, and is not asked for again.
    known = 'same';
    expect((await browser.read()).certificate).toBeUndefined();
  });

  it('keeps an allowed certificate before it opens the address, not while a file downloads', async () => {
    const { browser, page, actions } = fake({ tree: FORM });
    const kept: string[][] = [];
    let trusted = false;
    page.trust = async (...one) => {
      kept.push(one);
      return { trusted };
    };
    expect(await browser.open('https://nas.lan:5001/', 'KEY')).toMatchObject({ ok: false, error: STILL_LOADING });
    expect(actions()).toEqual([]);
    trusted = true;
    expect(await browser.open('https://nas.lan:5001/', 'KEY')).toMatchObject({ ok: true });
    expect(kept[1]).toEqual(['nas.lan', '5001', 'KEY']);
    expect(actions()).toEqual(['open https://nas.lan:5001/']);
  });

  it('stops opening a site that does not answer, and says so', async () => {
    const {
      browser,
      stops,
      sent: commands,
    } = fake({
      tree: FORM,
      fail: ([name]) => (name === 'open' ? 'Timed out after 15000ms waiting for the page to start navigating' : null),
    });
    expect(await browser.open('https://silent.example/')).toEqual({ ok: false, error: NO_ANSWER });
    expect(stops).toEqual(['T1']);
    // The page before it is not read as if it were the site's.
    expect(commands.some(([name]) => name === 'snapshot')).toBe(false);
  });

  it('says when a site asks for a password in a box of Chrome’s own', async () => {
    const { browser } = fake({
      tree: FORM,
      fail: ([name]) => (name === 'open' ? 'Navigation failed: net::ERR_INVALID_AUTH_CREDENTIALS' : null),
    });
    expect(await browser.open('https://router.example/')).toEqual({ ok: false, error: ASKS_PASSWORD });
  });

  it('frees a tab that hangs on a site that does not answer, and reads the page it shows', async () => {
    let hangs = true;
    const { browser, page, stops } = fake({
      tree: FORM,
      fail: ([name]) =>
        name === 'snapshot' && hangs ? 'page_wedged: the active tab (https://example.com/) stopped responding' : null,
    });
    const stop = page.stop;
    page.stop = async (id) => {
      hangs = false;
      await stop?.(id);
    };
    expect(await browser.read()).toMatchObject({ ok: true, notes: [expect.stringContaining('did not answer')] });
    expect(stops).toEqual(['T1']);
  });

  it('says when the browser was started again, and not at its first start since the computer woke', async () => {
    expect(await fake({ tree: FORM, started: true }).browser.open('https://example.com/')).toMatchObject({
      ok: true,
      started: true,
    });
    const first = await fake({ tree: FORM, started: true, first: true }).browser.open('https://example.com/');
    expect(first).toMatchObject({ ok: true });
    expect(first).not.toHaveProperty('started');
  });
});

describe('browser_act', () => {
  it('checks every step before any runs', () => {
    expect(wrongSteps([])).toMatch(/at least one/);
    expect(wrongSteps(Array.from({ length: 25 }, () => ({ kind: 'click', ref: 'e1' })))).toMatch(
      /at most 24.*none ran/,
    );
    expect(
      wrongSteps([
        { kind: 'click', ref: 'e1' },
        { kind: 'fill', ref: 'e2' },
      ]),
    ).toBe('Step 2: fill needs text.');
    expect(wrongSteps([{ kind: 'click', ref: '#login' }])).toMatch(/Step 1: click needs ref/);
    expect(wrongSteps([{ kind: 'press' }])).toMatch(/press needs a key/);
    expect(wrongSteps([{ kind: 'hover', ref: 'e1' }])).toMatch(/needs kind/);
    expect(
      wrongSteps([
        { kind: 'press', key: 'Enter' },
        { kind: 'type', ref: 'e2', text: 'x' },
      ]),
    ).toBeNull();
  });

  it('a wrong step: nothing is sent to the page', async () => {
    const { browser, sent: commands } = fake({ tree: FORM });
    const answer = await browser.act([{ kind: 'click', ref: 'e2' }, { kind: 'fill', ref: 'e2' } as never]);
    expect(answer).toMatchObject({ ok: false, completed: 0, uncertain: false });
    expect(commands).toEqual([]);
  });

  it('clicks, fills, chooses in a native dropdown and presses keys, and returns the page after', async () => {
    const { browser, actions } = fake({ tree: FORM, values: { e2: 'Ali' } });
    const answer = await browser.act([
      { kind: 'fill', ref: 'e2', text: 'Ali' },
      { kind: 'fill', ref: 'e4', text: 'Small' },
      { kind: 'click', ref: 'e7' },
      { kind: 'click', ref: 'e8' },
      { kind: 'press', key: 'Enter' },
    ]);
    expect(actions()).toEqual(['fill @e2 Ali', 'select @e4 Small', 'click @e7', 'click @e8', 'press Enter']);
    expect(answer).toMatchObject({
      ok: true,
      completed: 5,
      uncertain: false,
      page: expect.stringContaining('Controls:'),
    });
    expect(answer.targets).toEqual([
      { role: 'textbox', name: 'Name' },
      { role: 'combobox', name: '' },
      { role: 'checkbox', name: 'Bacon' },
      { role: 'button', name: 'Send' },
      null,
    ]);
  });

  it('a native dropdown is focused, not clicked open', async () => {
    const { browser, actions } = fake({ tree: FORM });
    await browser.act([{ kind: 'click', ref: 'e4' }]);
    expect(actions()).toEqual(['focus @e4']);
  });

  it('marks a password box, so its text is never shown', async () => {
    const { browser } = fake({ tree: FORM, attrs: { e3: { type: 'password' } }, values: { e3: 'pw' } });
    const answer = await browser.act([{ kind: 'fill', ref: 'e3', text: 'pw' }]);
    expect(answer.targets).toEqual([{ role: 'textbox', name: 'Password', secret: true }]);
  });

  it('a number the page no longer has is refused: nothing sent, the count of steps done, and the page', async () => {
    let reads = 0;
    const { browser, actions } = fake({
      tree: FORM,
      // After the first step the page has changed: e8 is gone.
      treeNow: () => (reads++ === 0 ? FORM : FORM.replace('ref=e8', 'ref=e9')),
    });
    const answer = await browser.act([
      { kind: 'click', ref: 'e7' },
      { kind: 'click', ref: 'e8' },
    ]);
    expect(actions()).toEqual(['click @e7']);
    expect(answer).toMatchObject({
      ok: false,
      completed: 1,
      uncertain: false,
      error: STALE,
      page: expect.stringContaining('Controls:'),
    });
  });

  it('a step agent-browser declines before acting is refused with the page, not uncertain', async () => {
    for (const error of [
      'Element @e8 is covered by <div#consent>',
      'No option matched "Huge"',
      'not_editable: Element @e7 cannot be filled',
    ]) {
      const { browser } = fake({
        tree: FORM,
        fail: (command) => (command[0] === 'click' || command[0] === 'select' || command[0] === 'fill' ? error : null),
      });
      const answer = await browser.act([{ kind: 'click', ref: 'e8' }]);
      expect(answer).toMatchObject({ ok: false, completed: 0, uncertain: false, error });
    }
  });

  it('a disabled field, natively or by aria-disabled, is refused and nothing is typed', async () => {
    for (const setting of [{ enabled: { e2: false } }, { attrs: { e2: { 'aria-disabled': 'true' } } }]) {
      const { browser, actions } = fake({ tree: FORM, ...setting });
      const answer = await browser.act([{ kind: 'fill', ref: 'e2', text: 'Ali' }]);
      expect(answer).toMatchObject({ ok: false, completed: 0, uncertain: false, error: DISABLED });
      expect(actions()).toEqual([]);
    }
  });

  it('a field with aria-disabled false still takes text', async () => {
    const { browser, actions } = fake({
      tree: FORM,
      attrs: { e2: { 'aria-disabled': 'false' } },
      values: { e2: 'Ali' },
    });
    expect(await browser.act([{ kind: 'fill', ref: 'e2', text: 'Ali' }])).toMatchObject({ ok: true });
    expect(actions()).toEqual(['fill @e2 Ali']);
  });

  it('any other failure keeps the count and marks the step uncertain; nothing is done again', async () => {
    const { browser, actions } = fake({
      tree: FORM,
      fail: (command) => (command[0] === 'click' && command[1] === '@e8' ? 'Target closed' : null),
    });
    const answer = await browser.act([
      { kind: 'click', ref: 'e7' },
      { kind: 'click', ref: 'e8' },
      { kind: 'click', ref: 'e7' },
    ]);
    expect(actions()).toEqual(['click @e7', 'click @e8']);
    expect(answer).toMatchObject({ ok: false, completed: 1, uncertain: true, error: 'Target closed' });
  });

  it('a field that formats the text it was given has kept it; one left empty did certainly not', async () => {
    const formatted = fake({ tree: FORM, values: { e2: '050-123 4567' } });
    expect(await formatted.browser.act([{ kind: 'fill', ref: 'e2', text: '0501234567' }])).toMatchObject({ ok: true });
    const empty = fake({ tree: FORM, values: { e2: '' } });
    expect(await empty.browser.act([{ kind: 'fill', ref: 'e2', text: 'Ali' }])).toMatchObject({
      ok: false,
      completed: 0,
      uncertain: false,
      error: NOT_KEPT,
    });
  });

  it('a date box, listed by its parts without a value, has kept the date when the part shows one', async () => {
    const tree = '- spinbutton "Month Month" [ref=e1]: 0\n- spinbutton "Nights" [ref=e2]: 0';
    const act = (part: string, ref = 'e1', values = {}) =>
      fake({ tree, values: { e1: '', ...values }, texts: { e1: part } }).browser.act([
        { kind: 'fill', ref, text: '2027-03-10' },
      ]);
    expect(await act('03')).toMatchObject({ ok: true, completed: 1 });
    expect(await act('mm')).toMatchObject({ ok: false, uncertain: false, error: NOT_KEPT });
    // A number box has a value, and is compared as before.
    expect(await act('', 'e2', { e2: '7' })).toMatchObject({ ok: false, error: NOT_KEPT });
  });

  it('a step whose page did not answer may have been done: the model is told to read first', async () => {
    const clicked = fake({
      tree: FORM,
      fail: (command) => (command[0] === 'click' ? 'Timed out after 15000ms' : null),
    });
    expect(await clicked.browser.act([{ kind: 'click', ref: 'e8' }])).toMatchObject({
      ok: false,
      uncertain: true,
      error: 'Timed out after 15000ms. The page did not answer in time; read it before going on.',
    });
  });

  it('a rich-text box, which has no value, has kept what its text shows', async () => {
    const { browser } = fake({ tree: FORM, texts: { e2: 'Hello there' } });
    expect(
      await browser.act([
        { kind: 'fill', ref: 'e2', text: 'Hello there' },
        { kind: 'type', ref: 'e2', text: 'Hello there' },
      ]),
    ).toMatchObject({ ok: true, completed: 2 });
  });

  it('a fill the field did not keep is a failure, not done', async () => {
    const { browser } = fake({ tree: FORM, values: { e2: 'Al' } });
    expect(await browser.act([{ kind: 'fill', ref: 'e2', text: 'Ali' }])).toMatchObject({
      ok: false,
      completed: 0,
      uncertain: true,
      error: NOT_KEPT,
    });
  });

  it('types key by key into a field, replacing its text; typing the field did not keep is done but said', async () => {
    const kept = fake({ tree: FORM, values: { e2: 'louvre' } });
    expect(await kept.browser.act([{ kind: 'type', ref: 'e2', text: 'louvre' }])).toMatchObject({
      ok: true,
      completed: 1,
    });
    expect(kept.actions()).toEqual(['type @e2 --clear -- louvre']);
    const lost = fake({ tree: FORM, values: { e2: '' } });
    expect(await lost.browser.act([{ kind: 'type', ref: 'e2', text: 'louvre' }])).toMatchObject({
      ok: false,
      completed: 0,
      uncertain: false,
      error: NOT_KEPT,
    });
  });

  it('does not act on Chrome’s own pages', async () => {
    const { browser, actions } = fake({ tree: FORM, url: 'chrome://settings/' });
    expect(await browser.act([{ kind: 'click', ref: 'e2' }])).toMatchObject({ ok: false, error: INTERNAL });
    expect(actions()).toEqual([]);
  });
});

describe('a press that pays', () => {
  const facts = (name: string, text = 'Total: $9.00') => ({
    url: 'https://example.com/pay',
    name,
    sends: true,
    cardForm: false,
    text,
  });
  const TREE = '- textbox "Name" [ref=e1]\n- button "Pay" [ref=e2]\n- button "Help" [ref=e3]';

  it('is not done and says what it would pay; the steps before it are done', async () => {
    const { browser, page, actions } = fake({ tree: TREE, values: { e1: 'Ali' } });
    page.press = async () => facts('Pay');
    const answer = await browser.act([
      { kind: 'fill', ref: 'e1', text: 'Ali' },
      { kind: 'click', ref: 'e2' },
    ]);
    expect(answer).toMatchObject({
      ok: false,
      completed: 1,
      uncertain: false,
      payment: { button: 'Pay', total: { thousandths: 9000, currency: 'USD' } },
    });
    expect(actions()).not.toContain('click @e2');
  });

  it('is done when the person allowed exactly this one', async () => {
    const { browser, page, actions } = fake({ tree: TREE });
    page.press = async () => facts('Pay');
    const first = await browser.act([{ kind: 'click', ref: 'e2' }]);
    if (!first.payment) throw new Error('no payment');
    page.press = async () => facts('Pay', 'Total: $90.00');
    const changed = await browser.act([{ kind: 'click', ref: 'e2', pay: first.payment }]);
    expect(changed).toMatchObject({ ok: false, payment: { total: { thousandths: 90_000 } } });
    expect(actions()).not.toContain('click @e2');
    page.press = async () => facts('Pay');
    expect(await browser.act([{ kind: 'click', ref: 'e2', pay: first.payment }])).toMatchObject({ ok: true });
    expect(actions()).toContain('click @e2');
  });

  it('Enter in a form that pays is stopped too; other clicks and keys go on', async () => {
    const { browser, page, actions } = fake({ tree: TREE });
    page.press = async (_tab, by) => (by === 'enter' ? facts('Pay') : facts('Help'));
    expect((await browser.act([{ kind: 'press', key: 'Enter' }])).payment).toBeDefined();
    expect(
      await browser.act([
        { kind: 'press', key: 'Tab' },
        { kind: 'click', ref: 'e3' },
      ]),
    ).toMatchObject({ ok: true });
    expect(actions()).toContain('click @e3');
    expect(actions()).not.toContain('press Enter');
  });

  it('a control that cannot be read, or takes no focus, is judged by its words', async () => {
    const { browser, page } = fake({ tree: TREE });
    page.press = async () => {
      throw new Error('gone');
    };
    expect((await browser.act([{ kind: 'click', ref: 'e2' }])).payment).toMatchObject({ button: 'Pay', total: null });
    page.press = async () => facts('Some other box');
    expect((await browser.act([{ kind: 'click', ref: 'e2' }])).payment).toMatchObject({ button: 'Pay' });
  });
});

describe('page questions', () => {
  const confirm = { type: 'confirm', message: 'Delete this item?' };

  it('an alert a step opened is closed and its message told; the steps go on', async () => {
    const { browser } = fake({ tree: FORM, asks: { 'click @e8': { type: 'alert', message: 'Saved.' } } });
    expect(
      await browser.act([
        { kind: 'click', ref: 'e8' },
        { kind: 'press', key: 'Enter' },
      ]),
    ).toMatchObject({ ok: true, completed: 2, notes: ['The page showed an alert, now closed: "Saved."'] });
  });

  it('a question a step opened stops the steps: the rest are not done, and the question is named', async () => {
    const { browser, actions } = fake({ tree: FORM, asks: { 'click @e8': confirm } });
    const answer = await browser.act([
      { kind: 'click', ref: 'e8' },
      { kind: 'press', key: 'Enter' },
    ]);
    expect(answer).toMatchObject({ ok: false, completed: 1, uncertain: false, question: confirm });
    expect(answer.error).toBe(`${questionText(confirm)} The step after it was not done.`);
    expect(answer.page).toBeUndefined();
    expect(actions()).toEqual(['click @e8']);
  });

  it('a question as the last step is done; an answer step answers it and the page is read after', async () => {
    const { browser, sent } = fake({ tree: FORM, asks: { 'click @e8': confirm } });
    expect(await browser.act([{ kind: 'click', ref: 'e8' }])).toMatchObject({ ok: true, question: confirm });
    const answered = await browser.act([{ kind: 'answer', choice: 'ok' }]);
    expect(answered).toMatchObject({
      ok: true,
      completed: 1,
      targets: [{ role: 'dialog', name: 'Delete this item?' }],
    });
    expect(answered.page).toContain('Controls:');
    expect(sent).toContainEqual(['dialog', 'accept']);
  });

  it('a question that wants text is answered with it; cancel dismisses', async () => {
    const prompt = { type: 'prompt', message: 'Your name?' };
    const { browser, sent } = fake({ tree: FORM, dialogs: [prompt, confirm] });
    expect(questionText(prompt)).toContain('text: your answer');
    expect(
      await browser.act([
        { kind: 'answer', choice: 'ok', text: 'Ali' },
        { kind: 'answer', choice: 'cancel' },
      ]),
    ).toMatchObject({ ok: true, completed: 2 });
    expect(sent).toContainEqual(['dialog', 'accept', 'Ali']);
    expect(sent).toContainEqual(['dialog', 'dismiss']);
  });

  it('with a question open, a read and other steps name it at once and do nothing', async () => {
    const { browser, actions } = fake({ tree: FORM, dialogs: [confirm] });
    expect(await browser.read()).toMatchObject({ ok: false, question: confirm, error: questionText(confirm) });
    expect(await browser.act([{ kind: 'click', ref: 'e8' }])).toMatchObject({
      ok: false,
      completed: 0,
      question: confirm,
    });
    expect(actions()).toEqual([]);
  });

  it('an answer with no question open is refused, nothing done', async () => {
    const { browser } = fake({ tree: FORM });
    expect(await browser.act([{ kind: 'answer', choice: 'ok' }])).toMatchObject({
      ok: false,
      completed: 0,
      uncertain: false,
      error: NO_QUESTION,
    });
  });

  it('checks answer and upload steps before any runs', () => {
    expect(wrongSteps([{ kind: 'answer' }])).toBe('Step 1: answer needs choice: ok or cancel.');
    expect(wrongSteps([{ kind: 'upload', ref: 'e3' }])).toContain('upload needs paths');
    expect(wrongSteps([{ kind: 'upload', ref: 'e3', paths: Array(11).fill('a') }])).toContain('one to 10 files');
    expect(wrongSteps([{ kind: 'upload', ref: 'e3', paths: ['~/a.jpg'] }])).toBeNull();
  });
});

describe('uploads', () => {
  const tree = '- button "Attach" [ref=e3]\n- button "Send" [ref=e8]';

  it('attaches files of the computer to a file field', async () => {
    const { browser, sent } = fake({
      tree,
      attrs: { e3: { type: 'file' } },
      files: { '/home/yana/photo.jpg': 1000 },
    });
    expect(await browser.act([{ kind: 'upload', ref: 'e3', paths: ['~/photo.jpg'] }])).toMatchObject({
      ok: true,
      targets: [{ role: 'button', name: 'Attach' }],
    });
    expect(sent).toContainEqual(['upload', '@e3', '/home/yana/photo.jpg']);
  });

  it('a site’s own button for a hidden file field, or no number for the page’s only one, attaches to it', async () => {
    const button = fake({ tree, fileField: '#f', files: { '/home/yana/photo.jpg': 1 }, fileFields: 1 });
    expect(await button.browser.act([{ kind: 'upload', ref: 'e3', paths: ['~/photo.jpg'] }])).toMatchObject({
      ok: true,
      targets: [{ role: 'button', name: 'Attach' }],
    });
    expect(button.sent).toContainEqual(['upload', '#f', '/home/yana/photo.jpg']);
    const bare = fake({ tree, fileField: 'input[type=file]', files: { '/home/yana/photo.jpg': 1 }, fileFields: 1 });
    expect(await bare.browser.act([{ kind: 'upload', paths: ['~/photo.jpg'] }])).toMatchObject({ ok: true });
    expect(bare.sent).toContainEqual(['upload', 'input[type=file]', '/home/yana/photo.jpg']);
    expect((await bare.browser.read()).page).toContain(
      '[file fields on this page: 1. Attach files with an upload step; its ref may be left out.]',
    );
  });

  it('a missing file, a big file or an element that takes no files: nothing attached', async () => {
    const missing = fake({ tree, attrs: { e3: { type: 'file' } } });
    expect(await missing.browser.act([{ kind: 'upload', ref: 'e3', paths: ['~/gone.jpg'] }])).toMatchObject({
      ok: false,
      uncertain: false,
      error: 'There is no file /home/yana/gone.jpg on your computer, so nothing was attached.',
    });
    const big = fake({ tree, attrs: { e3: { type: 'file' } }, files: { '/home/yana/big.mov': 200 * 1024 * 1024 } });
    expect((await big.browser.act([{ kind: 'upload', ref: 'e3', paths: ['big.mov'] }])).error).toContain('100 MB');
    const button = fake({ tree, files: { '/home/yana/photo.jpg': 1 } });
    expect(await button.browser.act([{ kind: 'upload', ref: 'e8', paths: ['~/photo.jpg'] }])).toMatchObject({
      ok: false,
      error: NOT_FILE_FIELD,
    });
    for (const each of [missing, big, button]) expect(each.sent.some((command) => command[0] === 'upload')).toBe(false);
  });
});

describe('downloads and PDFs', () => {
  it('lists what a step downloaded; a download still going on is said so', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const { browser } = fake({
      tree: FORM,
      downloads: [{ name: 'old.txt', size: 5, mtime: 1 }],
      downloadsAfter: {
        'click @e8': [
          { name: 'invoice.pdf', size: 245_760, mtime: 2 },
          { name: 'movie.mp4.crdownload', size: 12_000_000, mtime: 3 },
          { name: '.com.google.Chrome.XPf9R4', size: 10, mtime: 4 },
        ],
      },
    });
    expect((await browser.act([{ kind: 'click', ref: 'e8' }])).downloads).toEqual([
      { name: 'invoice.pdf', path: '~/Downloads/invoice.pdf', size: 245_760, done: true },
      { name: 'movie.mp4', path: '~/Downloads/movie.mp4.crdownload', size: 12_000_000, done: false },
    ]);
    vi.useRealTimers();
  });

  it('a download that was going before the call is neither waited for nor listed again', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const started = Date.now();
    const { browser } = fake({
      tree: FORM,
      downloads: [{ name: 'movie.mp4.crdownload', size: 1, mtime: 1 }],
      downloadsAfter: { 'click @e8': [{ name: 'movie.mp4.crdownload', size: 2, mtime: 2 }] },
    });
    expect((await browser.act([{ kind: 'click', ref: 'e8' }])).downloads).toBeUndefined();
    expect(Date.now() - started).toBeLessThan(5_000);
    vi.useRealTimers();
  });

  it('a download that arrived after a call is named by the next call', async () => {
    const seen = { files: undefined };
    const first = fake({ tree: FORM, downloadsSeen: seen, downloads: [{ name: 'old.txt', size: 1, mtime: 1 }] });
    expect((await first.browser.act([{ kind: 'click', ref: 'e8' }])).downloads).toBeUndefined();
    const next = fake({
      tree: FORM,
      downloadsSeen: seen,
      downloads: [
        { name: 'old.txt', size: 1, mtime: 1 },
        { name: 'export.csv', size: 9, mtime: 2 },
      ],
    });
    expect((await next.browser.act([{ kind: 'press', key: 'Tab' }])).downloads).toEqual([
      { name: 'export.csv', path: '~/Downloads/export.csv', size: 9, done: true },
    ]);
  });

  it('a PDF’s copy is its own file, not one that arrived since the last call, which the next act names', async () => {
    const seen = { files: new Map([['old.txt', 1]]) };
    const { browser } = fake({
      tree: FORM,
      contentType: 'application/pdf',
      url: 'https://x.example/p.pdf',
      downloadsSeen: seen,
      downloads: [
        { name: 'old.txt', size: 1, mtime: 1 },
        { name: 'data.csv', size: 5, mtime: 2 },
      ],
    });
    expect(await browser.read()).toMatchObject({ saved: { name: 'invoice.pdf' } });
    const acted = await browser.act([{ kind: 'press', key: 'Tab' }]);
    expect(acted.downloads?.map((file) => file.name)).toEqual(['data.csv']);
  });

  it('a page that does not answer even after a restart says how to go on, once', async () => {
    const { browser } = fake({
      tree: FORM,
      fail: (command) => (command[0] === 'snapshot' ? 'Timed out after 15000ms' : null),
    });
    expect((await browser.read()).error).toBe(
      'Timed out after 15000ms. The page does not answer even after a restart: open another address with browser_open, or close its tab with browser_tabs.',
    );
  });

  it('a PDF a click opened is named as its saved copy, not again as a download', async () => {
    const { browser } = fake({ tree: FORM, contentType: 'application/pdf', url: 'https://x.example/inv.pdf' });
    const answer = await browser.act([{ kind: 'click', ref: 'e8' }]);
    expect(answer).toMatchObject({ saved: { path: '~/Downloads/invoice.pdf' } });
    expect(answer.downloads).toBeUndefined();
  });

  it('a PDF in front is saved once for reading, and named again when read again', async () => {
    const { browser, sent } = fake({ tree: FORM, contentType: 'application/pdf', url: 'https://x.example/inv.pdf' });
    const first = await browser.read();
    expect(first).toMatchObject({
      ok: true,
      saved: { name: 'invoice.pdf', path: '~/Downloads/invoice.pdf', size: 2048 },
    });
    expect(first.page).toContain('A copy is saved as ~/Downloads/invoice.pdf (2 KB): read it with computer_read.');
    expect(await browser.read()).toMatchObject({ saved: { path: '~/Downloads/invoice.pdf' } });
    expect(sent.filter((command) => command[0] === 'eval' && command[1]?.includes('link.download'))).toHaveLength(1);
  });
});

describe('tabs', () => {
  it('lists the tabs with ids and which is in front', async () => {
    const { browser } = fake({
      tree: FORM,
      tabs: [
        { tabId: 't1', targetId: 'AAAA1111BBBB', title: 'Inbox', url: 'https://mail.example/' },
        { tabId: 't2', targetId: 'CCCC2222DDDD', title: 'Ad', url: 'https://ad.example/' },
      ],
      front: { id: 'AAAA1111BBBB', url: 'https://mail.example/', title: 'Inbox' },
      activeTab: 'AAAA1111BBBB',
    });
    expect((await browser.tabs('list')).tabs).toEqual([
      { id: 'AAAA1111', title: 'Inbox', url: 'https://mail.example/', front: true },
      { id: 'CCCC2222', title: 'Ad', url: 'https://ad.example/', front: false },
    ]);
  });

  it('switches to a tab and reads it; closes one, never the last; a short or unknown id lists the tabs', async () => {
    const one = 'AAAA1111BBBB';
    const two = 'CCCC2222DDDD';
    const { browser, sent, tabs } = fake({
      tree: FORM,
      tabs: [
        { tabId: 't1', targetId: one },
        { tabId: 't2', targetId: two },
      ],
      front: { id: one, url: 'https://example.com/', title: 'Example' },
      activeTab: one,
    });
    expect(await browser.tabs('switch', 'cccc2222')).toMatchObject({ ok: true, tab: { id: 'CCCC2222', front: true } });
    expect(sent).toContainEqual(['tab', 't2']);
    expect(await browser.tabs('close', 'C')).toMatchObject({
      ok: false,
      tabs: [{ id: 'AAAA1111' }, { id: 'CCCC2222' }],
    });
    expect(await browser.tabs('close', 'AAAA1111')).toMatchObject({ ok: true, tab: { id: 'AAAA1111' } });
    expect(tabs().map((tab) => tab.targetId)).toEqual([two]);
    expect(await browser.tabs('close', 'CCCC2222')).toMatchObject({ ok: false, error: LAST_TAB });
  });

  it('a tab a step opened is said, and read as the tab in front', async () => {
    const { browser } = fake({
      tree: FORM,
      opens: { 'click @e8': [{ tabId: 't3', targetId: 'T3', title: 'Invoice', url: 'https://x.example/i' }] },
    });
    const answer = await browser.act([{ kind: 'click', ref: 'e8' }]);
    expect(answer.notes).toEqual([
      'The page opened a new tab, now in front: "Invoice" at https://x.example/i. The tab before it is still open (browser_tabs lists the tabs).',
    ]);
  });

  it('more than three tabs opened at once are closed as pop-ups', async () => {
    const many = [3, 4, 5, 6].map((n) => ({ tabId: `t${n}`, targetId: `T${n}` }));
    const { browser, tabs } = fake({ tree: FORM, opens: { 'click @e8': many } });
    const answer = await browser.act([{ kind: 'click', ref: 'e8' }]);
    expect(answer.notes).toEqual(['The page opened 4 tabs at once; they were closed as pop-ups.']);
    expect(tabs().map((tab) => tab.targetId)).toEqual(['T1', 'T2']);
  });
});

describe('a browser that does not answer', () => {
  it('a read that times out restarts Chrome once and reads again, and says so', async () => {
    let first = true;
    const { browser, restarts } = fake({
      tree: FORM,
      fail: (command) => {
        if (command[0] !== 'snapshot' || !first) return null;
        first = false;
        return 'Timed out after 15000ms';
      },
    });
    expect(await browser.read()).toMatchObject({ ok: true, restarted: true });
    expect(restarts).toHaveLength(1);
  });

  it('a Chrome restarted by yana-page is said so', async () => {
    expect(await fake({ tree: FORM, restarted: true }).browser.read()).toMatchObject({ ok: true, restarted: true });
  });
});
