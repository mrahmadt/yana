import type { SetupProgress, StepState } from '@app/contracts';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, describe, expect, it } from 'vitest';
import { startI18n } from '../i18n';
import { ReviewStep } from './step-review';

beforeAll(() => startI18n(['en']));

const page = (ai: StepState, assistant: StepState) => {
  const progress: SetupProgress = {
    steps: { server: 'done', ai, memory: 'done', search: 'later', remote: 'pending', assistant },
    finished: false,
    serverName: 'Home',
    publicUrl: 'https://home.example.com',
    backupDir: './backups',
    timeZone: 'UTC',
    mobileDownloadUrl: 'https://example.com',
    analytics: false,
  };
  return renderToStaticMarkup(createElement(ReviewStep, { progress, onNext: () => {}, onOpen: () => {} }));
};

describe('the last page of the setup', () => {
  it('starts the chat when an assistant and an AI are there', () => {
    const html = page('done', 'done');
    expect(html).toContain('Start chatting');
    expect(html.match(/Set up</g)).toHaveLength(2);
  });

  it('says what is missing before anyone can chat', () => {
    expect(page('later', 'done')).toContain('need an AI');
    expect(page('done', 'later')).toContain('Create your first assistant');
    expect(page('done', 'later')).not.toContain('Start chatting');
  });
});
