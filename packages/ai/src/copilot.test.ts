import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { listModels, streamReply, testModel } from './ai';
import { type CopilotAttempt, copilotApi, pollCopilotSignIn, startCopilotSignIn } from './copilot';
import { type Call, chunk, json, sse, stubFetch } from './test-helpers';
import type { CopilotCredential } from './types';

const COPILOT_TOKEN = 'tid=1;exp=2;proxy-ep=proxy.individual.githubcopilot.com;sig=x';

function attempt(): CopilotAttempt {
  return { deviceCode: 'dev-1', intervalMs: 5000, expiresAt: new Date(Date.now() + 900_000).toISOString() };
}

// A GitHub whose answer to a poll is `poll`.
function fakeGithub(poll: Record<string, unknown>, copilotStatus = 200) {
  return stubFetch(({ url }: Call) => {
    if (url === 'https://github.com/login/device/code') {
      return json({
        device_code: 'dev-1',
        user_code: 'ABCD-1234',
        verification_uri: 'https://github.com/login/device',
        expires_in: 900,
        interval: 5,
      });
    }
    if (url === 'https://github.com/login/oauth/access_token') return json(poll);
    if (url === 'https://api.github.com/copilot_internal/v2/token') {
      return copilotStatus === 200
        ? json({ token: COPILOT_TOKEN, expires_at: Math.floor(Date.now() / 1000) + 1800 })
        : json({ message: 'Not Found' }, copilotStatus);
    }
    if (url === 'https://api.github.com/user') return json({ login: 'octocat' });
    return new Response('unexpected', { status: 500 });
  });
}

describe('GitHub Copilot sign-in', () => {
  it('starts a device flow', async () => {
    const { fetch, calls } = fakeGithub({});
    const started = await startCopilotSignIn({ fetch });
    expect(started).toMatchObject({
      userCode: 'ABCD-1234',
      verificationUri: 'https://github.com/login/device',
      attempt: { deviceCode: 'dev-1', intervalMs: 5000 },
    });
    expect(started.attempt.expiresAt).toBe(started.expiresAt);
    expect(new URLSearchParams(calls[0]?.body).get('client_id')).toBe('Iv1.b507a08c87ecfe98');
  });

  it('is pending until the person enters the code, and slows down when asked', async () => {
    expect(await pollCopilotSignIn(attempt(), fakeGithub({ error: 'authorization_pending' }))).toEqual({
      status: 'pending',
      intervalMs: 5000,
    });
    expect(await pollCopilotSignIn(attempt(), fakeGithub({ error: 'slow_down', interval: 10 }))).toEqual({
      status: 'pending',
      intervalMs: 10_000,
    });
  });

  it('is approved with a credential once the person entered the code', async () => {
    const { fetch, calls } = fakeGithub({ access_token: 'gho_token' });
    const result = await pollCopilotSignIn(attempt(), { fetch });
    expect(result).toEqual({
      status: 'approved',
      credential: {
        provider: 'github-copilot',
        tokens: {
          githubToken: 'gho_token',
          login: 'octocat',
          copilotToken: COPILOT_TOKEN,
          apiUrl: 'https://api.individual.githubcopilot.com',
          expiresAt: expect.any(Number),
        },
      },
    });
    const exchange = calls.find(({ url }) => url.endsWith('/copilot_internal/v2/token'));
    expect(exchange?.headers.get('authorization')).toBe('Bearer gho_token');
  });

  it('fails for an account without Copilot, a declined sign-in and an expired code', async () => {
    expect(await pollCopilotSignIn(attempt(), fakeGithub({ access_token: 'gho_token' }, 404))).toEqual({
      status: 'failed',
      message: 'This GitHub account has no Copilot subscription.',
    });
    expect(await pollCopilotSignIn(attempt(), fakeGithub({ error: 'access_denied' }))).toMatchObject({
      status: 'failed',
    });
    const expired = { ...attempt(), expiresAt: new Date(Date.now() - 1000).toISOString() };
    expect(await pollCopilotSignIn(expired, fakeGithub({}))).toMatchObject({ status: 'failed' });
  });
});

describe('GitHub Copilot connection', () => {
  const credential: CopilotCredential = {
    provider: 'github-copilot',
    tokens: { githubToken: 'gho_token', login: 'octocat', copilotToken: 'expired', apiUrl: 'https://x', expiresAt: 0 },
  };

  it('renews the Copilot token and lists the models that the picker shows', async () => {
    const { fetch, calls } = stubFetch(({ url }) => {
      if (url.endsWith('/copilot_internal/v2/token')) {
        return json({ token: COPILOT_TOKEN, expires_at: Math.floor(Date.now() / 1000) + 1800 });
      }
      const chat = { type: 'chat', supports: { tool_calls: true }, limits: { max_prompt_tokens: 128000 } };
      return json({
        data: [
          {
            id: 'gpt-5.1',
            name: 'GPT-5.1',
            model_picker_enabled: true,
            capabilities: { ...chat, supports: { tool_calls: true, vision: true } },
          },
          { id: 'claude-sonnet-5', model_picker_enabled: true, capabilities: chat, policy: { state: 'enabled' } },
          { id: 'claude-opus-5', model_picker_enabled: true, capabilities: chat, policy: { state: 'unconfigured' } },
          { id: 'gpt-4o-mini', model_picker_enabled: false, capabilities: chat },
          { id: 'text-embedding-3', model_picker_enabled: true, capabilities: { type: 'embeddings' } },
          {
            id: 'gemini-3-pro',
            model_picker_enabled: true,
            capabilities: chat,
            supported_endpoints: ['/responses'],
          },
        ],
      });
    });
    const onCredentialChange = vi.fn();
    const models = await listModels(credential, 'chat', { fetch, onCredentialChange });
    // Whether a model sees pictures, where Copilot says so.
    expect(models).toEqual([
      { id: 'gpt-5.1', name: 'GPT-5.1', contextWindow: 128000, vision: true },
      { id: 'claude-sonnet-5', name: 'claude-sonnet-5', contextWindow: 128000 },
    ]);
    expect(onCredentialChange).toHaveBeenCalledWith({
      provider: 'github-copilot',
      tokens: expect.objectContaining({
        copilotToken: COPILOT_TOKEN,
        apiUrl: 'https://api.individual.githubcopilot.com',
      }),
    });
    const list = calls.find(({ url }) => url === 'https://api.individual.githubcopilot.com/models');
    expect(list?.headers.get('authorization')).toBe(`Bearer ${COPILOT_TOKEN}`);
    expect(list?.headers.get('copilot-integration-id')).toBe('vscode-chat');
  });

  it('sends each model family to its API with Copilot headers', async () => {
    expect(copilotApi('claude-sonnet-4.5')).toBe('messages');
    expect(copilotApi('gpt-5.1')).toBe('responses');
    expect(copilotApi('gemini-3-pro')).toBe('chat');
    const fresh: CopilotCredential = {
      provider: 'github-copilot',
      tokens: {
        ...credential.tokens,
        copilotToken: 'ct',
        apiUrl: 'https://api.githubcopilot.com',
        expiresAt: Date.now() + 1_800_000,
      },
    };
    const { fetch, calls } = stubFetch(() => json({ error: { message: 'stop' } }, 500));
    await testModel(fresh, 'claude-sonnet-5', { fetch });
    await testModel(fresh, 'gemini-3-pro', { fetch });
    expect(calls.map(({ url }) => url)).toEqual([
      'https://api.githubcopilot.com/v1/messages',
      'https://api.githubcopilot.com/chat/completions',
    ]);
    expect(calls[0]?.headers.get('authorization')).toBe('Bearer ct');
    expect(calls[0]?.headers.get('x-api-key')).toBeNull();
    expect(calls[0]?.headers.get('x-initiator')).toBe('user');
    // Claude through Copilot caches only when asked, as at Anthropic.
    expect(JSON.parse(calls[0]?.body ?? '{}').cache_control).toEqual({ type: 'ephemeral' });
    // A Claude model that ties its thinking to what came before is asked to leave out thinking whose start changed, as
    // at Anthropic; an earlier model is sent nothing about it.
    expect(JSON.parse(calls[0]?.body ?? '{}').thinking).toBeUndefined();
    await testModel(fresh, 'claude-sonnet-5.6', { fetch });
    expect(JSON.parse(calls.at(-1)?.body ?? '{}').thinking).toEqual({
      type: 'adaptive',
      block_binding: { prefix_mismatch_behavior: 'drop_block' },
    });
    expect(calls.at(-1)?.headers.get('anthropic-beta')).toContain('thinking-binding-controls-2026-08-01');

    // The person's new message after a reply that only called a tool is the person's, though Anthropic's package puts
    // the earlier tool result in the same message.
    const request = {
      system: '',
      messages: [
        { role: 'user' as const, content: 'Remember x' },
        {
          role: 'assistant' as const,
          content: '',
          tools: [{ name: 'remember', input: { content: 'x' }, result: 'Saved to memory: x' }],
        },
        { role: 'user' as const, content: 'Thanks' },
      ],
      tools: { remember: { description: 'Save.', input: z.object({ content: z.string() }), run: async () => ({}) } },
    };
    await expect(
      (async () => {
        for await (const _ of streamReply(fresh, 'claude-sonnet-5', request, { fetch })) {
        }
      })(),
    ).rejects.toThrow();
    const last = calls.at(-1);
    expect(
      JSON.parse(last?.body ?? '{}')
        .messages.at(-1)
        .content.map((part: { type: string }) => part.type),
    ).toEqual(['tool_result', 'text']);
    expect(last?.headers.get('x-initiator')).toBe('user');
  });
});

describe('A Copilot token that Copilot refuses while it has time left', () => {
  const API = 'https://api.individual.githubcopilot.com';
  const EXCHANGE = 'https://api.github.com/copilot_internal/v2/token';
  const refused: CopilotCredential = {
    provider: 'github-copilot',
    tokens: {
      githubToken: 'gho_token',
      login: 'octocat',
      copilotToken: 'refused',
      apiUrl: API,
      expiresAt: Date.now() + 1_800_000,
    },
  };
  const saved = { provider: 'github-copilot', tokens: expect.objectContaining({ copilotToken: COPILOT_TOKEN }) };

  // A Copilot that refuses the token `refused` with `status` and gives `answer` to any other, and a GitHub that
  // exchanges a new token unless `exchangeStatus` says otherwise.
  function refusingCopilot(status: number, answer: () => Response, exchangeStatus = 200) {
    return stubFetch(({ url, headers }) => {
      if (url === EXCHANGE) {
        return exchangeStatus === 200
          ? json({ token: COPILOT_TOKEN, expires_at: Math.floor(Date.now() / 1000) + 1800 })
          : json({ message: 'Bad credentials' }, exchangeStatus);
      }
      return headers.get('authorization') === 'Bearer refused' ? new Response('forbidden', { status }) : answer();
    });
  }
  const sent = (calls: Call[]) => calls.map(({ url, headers }) => [url, headers.get('authorization')]);
  const hello = () => sse([chunk({ role: 'assistant', content: 'Hello' }), chunk({}, 'stop')]);

  it.each([401, 403])('is exchanged for a new one, and the request goes again (HTTP %i)', async (status) => {
    const { fetch, calls } = refusingCopilot(status, hello);
    const onCredentialChange = vi.fn();
    const result = await testModel(refused, 'gemini-3-pro', { fetch, onCredentialChange });
    expect(result).toMatchObject({ ok: true, reply: 'Hello' });
    expect(sent(calls)).toEqual([
      [`${API}/chat/completions`, 'Bearer refused'],
      [EXCHANGE, 'Bearer gho_token'],
      [`${API}/chat/completions`, `Bearer ${COPILOT_TOKEN}`],
    ]);
    expect(JSON.parse(calls[2]?.body ?? '{}').model).toBe('gemini-3-pro');
    expect(calls[2]?.body).toBe(calls[0]?.body);
    expect(onCredentialChange).toHaveBeenCalledWith(saved);
  });

  it('is exchanged for a new one when the models are listed', async () => {
    const chat = { type: 'chat', supports: { tool_calls: true }, limits: { max_prompt_tokens: 128000 } };
    const { fetch, calls } = refusingCopilot(403, () =>
      json({ data: [{ id: 'gpt-5.1', name: 'GPT-5.1', model_picker_enabled: true, capabilities: chat }] }),
    );
    const onCredentialChange = vi.fn();
    expect(await listModels(refused, 'chat', { fetch, onCredentialChange })).toEqual([
      { id: 'gpt-5.1', name: 'GPT-5.1', contextWindow: 128000 },
    ]);
    expect(sent(calls)).toEqual([
      [`${API}/models`, 'Bearer refused'],
      [EXCHANGE, 'Bearer gho_token'],
      [`${API}/models`, `Bearer ${COPILOT_TOKEN}`],
    ]);
    expect(onCredentialChange).toHaveBeenCalledWith(saved);
  });

  it('is exchanged once only: a refusal of the new token too is reported', async () => {
    const { fetch, calls } = stubFetch(({ url }) =>
      url === EXCHANGE
        ? json({ token: COPILOT_TOKEN, expires_at: Math.floor(Date.now() / 1000) + 1800 })
        : new Response('forbidden', { status: 403 }),
    );
    expect(await testModel(refused, 'gemini-3-pro', { fetch })).toMatchObject({
      ok: false,
      message: expect.stringContaining('did not accept the credentials'),
    });
    expect(sent(calls)).toEqual([
      [`${API}/chat/completions`, 'Bearer refused'],
      [EXCHANGE, 'Bearer gho_token'],
      [`${API}/chat/completions`, `Bearer ${COPILOT_TOKEN}`],
    ]);
  });

  it('is reported as the end of the sign-in when GitHub exchanges no new one', async () => {
    const { fetch, calls } = refusingCopilot(403, hello, 401);
    expect(await testModel(refused, 'gemini-3-pro', { fetch })).toMatchObject({
      ok: false,
      message: 'This GitHub account has no Copilot subscription.',
    });
    expect(sent(calls)).toEqual([
      [`${API}/chat/completions`, 'Bearer refused'],
      [EXCHANGE, 'Bearer gho_token'],
    ]);
  });
});
