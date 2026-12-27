import { type DebugReport, debugReportText, type ReportDevice } from '@app/contracts';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, expect, it } from 'vitest';
import { startI18n } from '../i18n';
import { appOf } from './report-device';
import { Report } from './report-page';

beforeAll(() => startI18n(['en', 'es']));

const report: DebugReport = {
  at: '2026-12-26T10:00:00.000Z',
  version: '1.0.0',
  install: 'source',
  commit: '78f5ff9b',
  lastUpdate: 'none',
  server: {
    os: 'Linux',
    processor: 'ARM64',
    cpus: 4,
    memoryGb: 8,
    freeDiskGb: null,
    database: 'PostgreSQL 18.1',
    upMinutes: 12,
  },
  ai: {
    providers: ['openai'],
    chat: 'openai/gpt-6.3-astra',
    background: 'same-as-chat',
    dictation: 'device',
    readAloud: 'automatic',
    pictures: 'automatic',
    videos: 'off',
    embedding: 'none',
  },
  setup: { memory: 'basic', search: 'off', effort: 'balanced', plugins: [], remoteAccess: 'local' },
  computers: { on: true, network: 'open', ready: '1', problem: '0', problems: [] },
  backups: { on: true, last: 'worked' },
  size: { people: '2-5', assistants: '6-10', groups: '0', routines: '1' },
  errors: [
    {
      area: 'memory',
      code: 'AiError.rate_limited',
      status: 429,
      place: 'dist/memory/facts.js:12',
      count: 14,
      first: '2026-12-26T08:00:00.000Z',
      last: '2026-12-26T09:00:00.000Z',
    },
  ],
  failedReplies: [
    {
      at: '2026-12-26T09:30:00.000Z',
      code: 'providers.limited',
      model: 'openai/custom',
      status: 429,
      chat: 'group',
      attempt: 1,
      seconds: 7,
      tool: 'web',
    },
  ],
  failedRuns: [{ at: '2026-12-26T09:40:00.000Z', code: 'offline', tries: 3 }],
};
const device: ReportDevice = { app: 'Safari 26', system: 'iPhone', language: 'ar', direction: 'rtl', theme: 'dark' };
const page = (repositoryPublic?: boolean) => renderToStaticMarkup(h(Report, { report, device, repositoryPublic }));

it('writes the report as Markdown', () => {
  const text = debugReportText(report, device);
  for (const line of [
    'Made 2026-12-26 10:00 UTC',
    '- Free disk: not known',
    '- Plugins: none',
    '- Commit: 78f5ff9b',
    '- Running for: 12 minutes',
    '- App: Safari 26',
    '- Language: ar, rtl',
    '- 2026-12-26 09:00 UTC: memory: AiError.rate_limited, HTTP 429 at dist/memory/facts.js:12, 14 times since 2026-12-26 08:00 UTC',
    '- 2026-12-26 09:30 UTC: providers.limited, HTTP 429, openai/custom, group chat, try 1, after 7 s, last tool: web',
    '- 2026-12-26 09:40 UTC: offline, 3 tries',
  ])
    expect(text.split('\n')).toContain(line);
});

it('shows the whole report, and says that issues are public', () => {
  for (const html of [page(), page(true)]) {
    expect(html).toContain(debugReportText(report, device));
    expect(html).toContain('Issues on GitHub are public. Do not add passwords or private chats.');
    expect(html).toContain('Copy report');
  }
});

it('opens an issue only once the repository is public, and never with the report in its address', () => {
  expect(page()).not.toContain('github.com');
  expect(page(true).match(/href="[^"]*"/g)).toEqual([
    'href="https://github.com/mrahmadt/yana/issues/new?template=bug.yml"',
  ]);
});

it('names the browser with its version, or the phone app', () => {
  const safari = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/26.1 Safari/605.1.15';
  const webView = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148';
  expect(appOf(safari)).toEqual({ app: 'Safari 26', system: 'Mac' });
  expect(appOf(webView, '1.2.0')).toEqual({ app: 'Yana app 1.2.0', system: 'iPhone' });
  expect(appOf('something')).toEqual({ app: null, system: null });
});
