import type { SetupProgress, StepState } from '@app/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, describe, expect, it } from 'vitest';
import { startI18n } from '../i18n';
import { ReviewStep } from './step-review';

beforeAll(() => startI18n(['en']));

const page = (ai: StepState, rest: StepState = 'done') => {
  const progress: SetupProgress = {
    steps: { server: 'done', ai, memory: 'done', search: rest, remote: rest },
    finished: false,
    serverName: 'Home',
    publicUrl: 'https://home.example.com',
    backupDir: './backups',
    timeZone: 'UTC',
    analytics: false,
  };
  const client = new QueryClient();
  client.setQueryData(['setup', 'assistant'], { id: 'felix', name: 'Felix', kite: 'delta-sky', photo: null });
  const step = createElement(ReviewStep, { progress, onNext: () => {}, onConnectAi: () => {} });
  return renderToStaticMarkup(createElement(QueryClientProvider, { client }, step));
};

describe('the last page of the setup', () => {
  it('has one button, which starts the chat', () => {
    const html = page('done');
    expect(html).toContain('You’re all set');
    expect(html).toContain('Chat with Felix');
    expect(html.match(/<button/g)).toHaveLength(1);
    expect(html).not.toContain('Not set up yet');
  });

  it('names in one sentence what was left for later', () => {
    expect(page('done', 'later')).toContain('Not set up yet: Web search and Access from anywhere.');
  });

  it('leads to the AI, which the assistant cannot answer without', () => {
    const html = page('later');
    expect(html).toMatch(/Felix needs an AI.*Connect an AI/);
    expect(html).not.toContain('Chat with');
  });
});
