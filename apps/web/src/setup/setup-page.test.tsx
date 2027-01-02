import type { SetupProgress } from '@app/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { startI18n } from '../i18n';
import { SetupPage } from './setup-page';
import { ModelsDialog } from './step-ai';

let admin = false;
vi.mock('../auth', () => ({
  authClient: { useSession: () => ({ data: admin ? { user: { role: 'admin' } } : null }) },
}));

beforeAll(() => {
  vi.stubGlobal('sessionStorage', { getItem: () => 'setup-token' });
  return startI18n(['en']);
});
afterAll(() => {
  vi.unstubAllGlobals();
});

const progress: SetupProgress = {
  steps: { server: 'done', ai: 'later', memory: 'pending', search: 'pending', remote: 'pending' },
  finished: false,
  serverName: 'Home',
  publicUrl: 'https://home.example',
  backupDir: '/mnt/backups',
  timeZone: 'UTC',
  analytics: false,
};

function page(step: string, signedIn = false) {
  admin = signedIn;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  client.setQueryData(['setup', 'status'], { state: admin ? 'in-progress' : 'needs-admin', serverName: 'Home' });
  client.setQueryData(['setup', 'progress'], progress);
  client.setQueryData(['settings', 'memory'], { memory: null });
  client.setQueryData(['settings', 'search'], { settings: null, engines: [] });
  client.setQueryData(['ai', 'connections'], []);
  client.setQueryData(['ai', 'defaults'], { defaults: null, recommendedJudge: null });
  client.setQueryData(['setup', 'assistant'], { id: 'one', name: 'Maya', kite: 'rokkaku-meadow', photo: null });
  const render = () =>
    renderToStaticMarkup(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[`/setup?step=${step}`]}>
          <SetupPage />
        </MemoryRouter>
      </QueryClientProvider>,
    );
  return { client, render };
}

const failure = { id: 'database', label: 'Database', detail: 'Unavailable', required: true, status: 'failed' };
const warning = { id: 'disk', label: 'Storage', detail: 'Low disk space', required: false, status: 'warning' };

it.each(['welcome', 'checks', 'account'])('keeps %s on welcome until required checks pass', (step) => {
  const { client, render } = page(step);
  client.setQueryData(['setup', 'checks'], [failure]);
  const html = render();
  expect(html).toContain('Welcome to Home');
  expect(html).toContain('Unavailable');
  expect(html).toContain('Check again');
  expect(html).toMatch(/<button[^>]*disabled[^>]*>Create your account/);
  expect(html).not.toContain('new-password');
});

it('allows account creation after a successful retry with an optional warning', async () => {
  const { client, render } = page('welcome');
  client.setQueryData(['setup', 'checks'], [failure]);
  await client.fetchQuery({
    queryKey: ['setup', 'checks'],
    staleTime: 0,
    queryFn: async () => [{ ...failure, status: 'passed', detail: 'Connected' }, warning],
  });
  const html = render();
  expect(html).toContain('Low disk space');
  expect(html).toContain('Create your account');
  expect(html).not.toContain('disabled');
});

it('shows the host configuration to the admin as text', () => {
  const { client, render } = page('server', true);
  const html = render();
  expect(html).toContain('>https://home.example<');
  expect(html).toContain('>/mnt/backups<');
  expect(html).not.toContain('inside the Yana folder');
  client.setQueryData(['setup', 'progress'], { ...progress, backupDir: './backups' });
  expect(render()).toContain('inside the Yana folder');
});

it('blocks account creation if checking again fails after a pass', async () => {
  const { client, render } = page('welcome');
  client.setQueryData(['setup', 'checks'], [{ ...failure, status: 'passed' }]);
  await client.prefetchQuery({
    queryKey: ['setup', 'checks'],
    staleTime: 0,
    queryFn: async () => {
      throw new Error('Offline');
    },
  });
  expect(render()).toMatch(/<button[^>]*disabled[^>]*>Create your account/);
});

it('does not offer to overwrite choices when the defaults could not be read', async () => {
  const { client, render } = page('ai', true);
  await client.prefetchQuery({
    queryKey: ['ai', 'defaults'],
    staleTime: 0,
    queryFn: async () => {
      throw new Error('Offline');
    },
  });
  expect(render()).toContain('Try again');
});

it('resumes at each pending option, and ends on a page without the steps', () => {
  const { client, render } = page('', true);
  const steps = { ...progress.steps };
  for (const [step, title] of [
    ['memory', 'Assistant memory'],
    ['search', 'Web search'],
    ['remote', 'Access from anywhere'],
  ] as const) {
    expect(render()).toMatch(new RegExp(`<h1[^>]*>${title}</h1>`));
    steps[step] = 'later';
    client.setQueryData(['setup', 'progress'], { ...progress, steps: { ...steps } });
  }
  const end = render();
  expect(end).toContain('Maya needs an AI');
  expect(end).not.toContain('Setup progress');
});

it('uses the first available assistant model regardless of the safety recommendation and keeps a saved choice', () => {
  const { client, render } = page('ai', true);
  const models = ['first', 'safety', 'manual'].map((id) => ({ id, name: id, efforts: [], contextWindow: null }));
  const connection = {
    label: 'One',
    provider: 'openai',
    enabled: true,
    disabledModels: [],
    embeddingModels: [],
    transcriptionModels: [],
    imageModels: [],
    videoModels: [],
  };
  client.setQueryData(
    ['ai', 'connections'],
    [
      { ...connection, id: 'empty', models: [] },
      { ...connection, id: 'one', models },
    ],
  );
  const recommendedJudge = { connectionId: 'one', model: 'safety' };
  expect(render()).toContain('value="one::first" selected');
  client.setQueryData(['ai', 'defaults'], { defaults: null, recommendedJudge });
  expect(render()).toContain('value="one::first" selected');
  const defaults = {
    assistantModel: { connectionId: 'one', model: 'manual' },
    backgroundModel: null,
    judgeModel: null,
    dictation: { kind: 'device' },
    readAloud: { kind: 'automatic' },
    pictures: { kind: 'automatic' },
    videos: { kind: 'automatic' },
  };
  client.setQueryData(['ai', 'defaults'], { defaults, recommendedJudge });
  expect(render()).toContain('value="one::manual" selected');
});

it('switches each chat model of a connection, and keeps on one that the server uses', () => {
  const model = (id: string) => ({ id, name: id, efforts: [], contextWindow: null });
  const html = renderToStaticMarkup(
    <ModelsDialog
      connection={{
        id: 'one',
        provider: 'openai',
        providerLabel: 'OpenAI',
        label: 'One',
        baseUrl: null,
        enabled: true,
        models: [model('beta'), model('gamma')],
        disabledModels: [model('alpha')],
        embeddingModels: [],
        transcriptionModels: [],
        imageModels: [],
        videoModels: [],
        speech: false,
      }}
      uses={[
        { place: 'Default assistant model', ref: { connectionId: 'one', model: 'beta' } },
        { place: 'Safety check', ref: { connectionId: 'other', model: 'gamma' } },
      ]}
      onClose={() => {}}
      onChanged={async () => {}}
    />,
  );
  const [alpha, beta, gamma] = html.match(/<label class="switch-row">.*?<\/label>/g) ?? [];
  expect(alpha).toContain('alpha');
  expect(alpha).toContain('aria-checked="false"');
  expect(alpha).not.toContain('disabled');
  expect(beta).toContain('In use: Default assistant model.');
  expect(beta).toContain('disabled');
  expect(gamma).toContain('aria-checked="true"');
  expect(gamma).not.toContain('disabled');
});

it('keeps a connection that is off on the page, and offers none of its models', () => {
  const { client, render } = page('ai', true);
  const lists = { disabledModels: [], embeddingModels: [], transcriptionModels: [], imageModels: [], videoModels: [] };
  const connection = (id: string, enabled: boolean) => ({
    ...lists,
    id,
    label: id,
    provider: 'openai',
    providerLabel: id,
    enabled,
    models: [{ id: 'model', name: 'model', efforts: [], contextWindow: null }],
  });
  client.setQueryData(
    ['ai', 'connections'],
    [connection('off', false), connection('on', true), connection('spare', true)],
  );
  client.setQueryData(['ai', 'defaults'], {
    defaults: {
      assistantModel: { connectionId: 'on', model: 'model' },
      backgroundModel: null,
      judgeModel: null,
      dictation: { kind: 'device' },
      readAloud: { kind: 'automatic' },
      pictures: { kind: 'automatic' },
      videos: { kind: 'automatic' },
    },
    recommendedJudge: null,
  });
  const html = render();
  expect(html).not.toContain('off::model');
  expect(html).toContain('spare::model');
  const [off, on, spare] = html.match(/<label class="switch-row">.*?<\/label>/g) ?? [];
  expect(off).toContain('aria-checked="false"');
  expect(off).toContain('Nobody can use it.');
  expect(on).toContain('In use: Default assistant model.');
  expect(on).toContain('disabled');
  expect(spare).not.toContain('disabled');
});
