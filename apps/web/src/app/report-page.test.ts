import { type DebugReport, debugReportText } from '@app/contracts';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, expect, it } from 'vitest';
import { startI18n } from '../i18n';
import { Report } from './report-page';

beforeAll(() => startI18n(['en', 'es']));

const report: DebugReport = {
  at: '2026-12-26T10:00:00.000Z',
  version: '1.0.0',
  install: 'release',
  lastUpdate: 'none',
  server: { os: 'Linux', processor: 'ARM64', cpus: 4, memoryGb: 8, freeDiskGb: null, database: 'PostgreSQL 18.1' },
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
  errors: [{ at: '2026-12-26T09:00:00.000Z', code: '23505', place: 'dist/chat/chat.service.js:12' }],
  failedReplies: [{ at: '2026-12-26T09:30:00.000Z', code: 'chat.tooLong', model: 'openai/custom' }],
};
const page = (repositoryPublic?: boolean) => renderToStaticMarkup(h(Report, { report, repositoryPublic }));

it('writes the report as Markdown', () => {
  const text = debugReportText(report);
  for (const line of [
    'Made 2026-12-26 10:00 UTC',
    '- Free disk: not known',
    '- Plugins: none',
    '- 2026-12-26 09:00 UTC: 23505 at dist/chat/chat.service.js:12',
    '- 2026-12-26 09:30 UTC: chat.tooLong, openai/custom',
  ])
    expect(text.split('\n')).toContain(line);
});

it('shows the whole report, and says that issues are public', () => {
  for (const html of [page(), page(true)]) {
    expect(html).toContain(debugReportText(report));
    expect(html).toContain('Issues on GitHub are public. Do not add passwords or private chats.');
    expect(html).toContain('Copy report');
  }
});

it('opens an issue only once the repository is public, and never with the report in its address', () => {
  expect(page()).not.toContain('github.com');
  expect(page(true).match(/href="[^"]*"/g)).toEqual(['href="https://github.com/mrahmadt/yana/issues/new"']);
});
