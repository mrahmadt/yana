import { describe, expect, it } from 'vitest';
import {
  type AbResult,
  BAD_URL,
  DIALOG_HINT,
  DISABLED,
  INTERNAL,
  NOT_KEPT,
  NOT_LOADED,
  NOT_STARTED,
  type Page,
  pageBrowser,
  parseLine,
  STALE,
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
  activeTab?: string;
  enabled?: Record<string, boolean>;
  attrs?: Record<string, Record<string, string>>;
  values?: Record<string, string>;
  texts?: Record<string, string>;
  boxes?: Record<string, { y: number; height: number }>;
  fail?: (command: string[]) => string | null;
  settled?: boolean;
};

function fake(options: Fake) {
  const sentCommands: string[][] = [];
  const refsOf = (tree: string) =>
    Object.fromEntries([...tree.matchAll(/ref=(e\d+)/g)].map((match) => [match[1], { role: 'x', name: 'y' }]));
  const answer = (command: string[]): AbResult => {
    const failure = options.fail?.(command);
    if (failure) return { success: false, error: failure, result: null };
    const [name, a, b, c] = command;
    const ok = (result: Record<string, unknown>) => ({ success: true, error: null, result });
    if (name === 'tab' && a === 'list')
      return ok({
        tabs: [
          { active: (options.activeTab ?? 'T1') === 'T1', tabId: 't1', targetId: 'T1' },
          { active: options.activeTab === 'T2', tabId: 't2', targetId: 'T2' },
        ],
      });
    if (name === 'eval' && a?.includes('performance.getEntriesByType')) return ok({ result: options.settled ?? true });
    if (name === 'eval')
      return ok({
        result: {
          url: options.url ?? 'https://example.com/',
          title: options.title ?? 'Example',
          ready: 'complete',
          text: options.text ?? 'Hello page',
          masked: options.masked ?? [],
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
  const page: Page = {
    front: async () => ({
      started: options.started ?? false,
      answering: options.answering ?? true,
      front:
        options.front === undefined
          ? { id: 'T1', url: options.url ?? 'https://example.com/', title: 'Example' }
          : options.front,
    }),
    batch: async (commands, batchOptions) => {
      const results: AbResult[] = [];
      for (const command of commands) {
        sentCommands.push(command);
        const result = answer(command);
        results.push(result);
        if (!result.success && batchOptions?.bail) break;
      }
      return results;
    },
    sleep: async () => {},
  };
  // The commands that act on the page, as `click @e1`.
  const actions = () =>
    sentCommands
      .filter((command) =>
        ['click', 'fill', 'select', 'type', 'press', 'focus', 'open', 'tab'].includes(command[0] ?? ''),
      )
      .filter((command) => !(command[0] === 'tab' && command[1] === 'list'))
      .map((command) => command.join(' '));
  return { browser: pageBrowser(page), sent: sentCommands, actions };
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

  it('says when the browser was started again', async () => {
    expect(await fake({ tree: FORM, started: true }).browser.open('https://example.com/')).toMatchObject({
      ok: true,
      started: true,
    });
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

  it('a page that does not answer may be showing a dialog: the result says how to go on', async () => {
    const stuck = fake({
      tree: FORM,
      fail: (command) => (command[0] === 'snapshot' ? 'Timed out after 15000ms' : null),
    });
    expect(await stuck.browser.read()).toEqual({ ok: false, error: `Timed out after 15000ms. ${DIALOG_HINT}` });
    const clicked = fake({
      tree: FORM,
      fail: (command) => (command[0] === 'click' ? 'Timed out after 15000ms' : null),
    });
    expect(await clicked.browser.act([{ kind: 'click', ref: 'e8' }])).toMatchObject({
      ok: false,
      uncertain: true,
      error: expect.stringContaining('computer_needs_you'),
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
