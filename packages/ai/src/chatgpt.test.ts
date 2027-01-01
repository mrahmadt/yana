import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { describe, expect, it, vi } from 'vitest';
import { listModels, ownSearchTools, streamReply, testModel } from './ai';
import { type ChatGptAttempt, finishChatGptSignIn, startChatGptSignIn } from './chatgpt';
import { type Call, json, stubFetch } from './test-helpers';
import type { ChatGptTokens, Credential } from './types';

const CLIENT_ID = 'client_issued_1';

async function fakeOpenAi(attempt: ChatGptAttempt, scope = 'openid email chatgpt.tokens.use.direct') {
  const { privateKey, publicKey } = await generateKeyPair('RS256');
  const jwk = { ...(await exportJWK(publicKey)), kid: 'key-1', alg: 'RS256' };
  const idToken = await new SignJWT({ nonce: attempt.nonce, email: 'person@example.com' })
    .setProtectedHeader({ alg: 'RS256', kid: 'key-1' })
    .setIssuer('https://auth.openai.com')
    .setAudience(CLIENT_ID)
    .setSubject('user-123')
    .setIssuedAt()
    .setExpirationTime('1h')
    .sign(privateKey);
  return stubFetch(({ url }) => {
    if (url === 'https://auth.openai.com/.well-known/jwks.json') return json({ keys: [jwk] });
    if (url === 'https://auth.openai.com/api/accounts/oauth/token') {
      return json({ id_token: idToken, access_token: 'at-1', refresh_token: 'rt-1', expires_in: 3600, scope });
    }
    return new Response('unexpected', { status: 500 });
  });
}

function callbackUrl(attempt: ChatGptAttempt, query: Record<string, string>): string {
  return `${attempt.redirectUri}?${new URLSearchParams(query)}`;
}

describe('ChatGPT sign-in', () => {
  it('starts with PKCE and a callback on 127.0.0.1', () => {
    const { attempt, authorizeUrl } = startChatGptSignIn({ hostId: '0b0f7a52-3c0e-4d4e-9a61-1f2b8c9d0e1f' });
    const url = new URL(authorizeUrl);
    expect(url.origin + url.pathname).toBe('https://auth.openai.com/api/accounts/authorize');
    expect(url.searchParams.get('client_id')).toBe('dynamic_agent_client');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('redirect_uri')).toBe(attempt.redirectUri);
    expect(url.searchParams.get('state')).toBe(attempt.state);
    expect(url.searchParams.get('ext_agent_host_id')).toBe('urn:uuid:0b0f7a52-3c0e-4d4e-9a61-1f2b8c9d0e1f');
    expect(attempt.redirectUri).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/auth\/callback$/);
    expect(JSON.parse(JSON.stringify(attempt))).toEqual(attempt);
  });

  it('refuses an address that is not the callback, and says which one to paste', async () => {
    const { attempt } = startChatGptSignIn();
    for (const pasted of ['hello', 'https://chatgpt.com/', `${attempt.redirectUri}?code=abc`]) {
      await expect(finishChatGptSignIn(attempt, pasted)).rejects.toMatchObject({
        code: 'auth',
        message: expect.stringContaining(attempt.redirectUri),
      });
    }
  });

  it("refuses another sign-in's address and a declined sign-in", async () => {
    const { attempt } = startChatGptSignIn();
    await expect(finishChatGptSignIn(attempt, callbackUrl(attempt, { code: 'c', state: 'other' }))).rejects.toThrow(
      'This address belongs to another sign-in to ChatGPT.',
    );
    await expect(
      finishChatGptSignIn(attempt, callbackUrl(attempt, { error: 'access_denied', state: attempt.state })),
    ).rejects.toThrow("The sign-in was declined on OpenAI's page");
  });

  it('refuses an attempt that has expired', async () => {
    const { attempt } = startChatGptSignIn();
    const old = { ...attempt, createdAt: new Date(Date.now() - 60 * 60_000).toISOString() };
    await expect(
      finishChatGptSignIn(old, callbackUrl(old, { code: 'c', state: old.state, client_id: CLIENT_ID })),
    ).rejects.toThrow('This sign-in has expired. Start it again.');
  });

  it('finishes with a verified account and its tokens', async () => {
    const { attempt } = startChatGptSignIn();
    const { fetch, calls } = await fakeOpenAi(attempt);
    const pasted = `  ${callbackUrl(attempt, { code: 'code-1', state: attempt.state, client_id: CLIENT_ID })}  `;
    const credential = await finishChatGptSignIn(attempt, pasted, { fetch });
    expect(credential).toEqual({
      provider: 'chatgpt',
      tokens: {
        clientId: CLIENT_ID,
        subject: 'user-123',
        email: 'person@example.com',
        accessToken: 'at-1',
        refreshToken: 'rt-1',
        expiresAt: expect.any(Number),
      },
    });
    const exchange = new URLSearchParams(calls.find(({ url }) => url.endsWith('/oauth/token'))?.body);
    expect(exchange.get('code')).toBe('code-1');
    expect(exchange.get('code_verifier')).toBe(attempt.codeVerifier);
    expect(exchange.get('client_id')).toBe(CLIENT_ID);
  });

  it('refuses a sign-in that did not allow the plan', async () => {
    const { attempt } = startChatGptSignIn();
    const { fetch } = await fakeOpenAi(attempt, 'openid email');
    const pasted = callbackUrl(attempt, { code: 'code-1', state: attempt.state, client_id: CLIENT_ID });
    await expect(finishChatGptSignIn(attempt, pasted, { fetch })).rejects.toThrow(
      'The sign-in did not allow the use of the ChatGPT plan.',
    );
  });
});

describe('ChatGPT connection', () => {
  const tokens = (refreshToken: string, expiresAt: number): ChatGptTokens => ({
    clientId: CLIENT_ID,
    subject: 'user-123',
    email: null,
    accessToken: 'old-access',
    refreshToken,
    expiresAt,
  });

  function fakeApi() {
    return stubFetch(({ url }) => {
      if (url.endsWith('/oauth/token')) {
        return json({ access_token: 'new-access', refresh_token: 'new-refresh', expires_in: 3600 });
      }
      return json({
        models: [
          { slug: 'gpt-5.1', display_name: 'GPT-5.1', visibility: 'list' },
          { slug: 'hidden', visibility: 'hide' },
        ],
      });
    });
  }

  it('renews expired tokens once, saves them, and lists the plan models', async () => {
    const { fetch, calls } = fakeApi();
    const saved: Credential[] = [];
    const onCredentialChange = vi.fn((credential: Credential) => {
      saved.push(credential);
    });
    const credential = { provider: 'chatgpt' as const, tokens: tokens('rt-expired', Date.now() - 1000) };
    const [a, b] = await Promise.all([
      listModels(credential, 'chat', { fetch, onCredentialChange }),
      listModels(credential, 'chat', { fetch, onCredentialChange }),
    ]);
    expect(a).toEqual([{ id: 'gpt-5.1', name: 'GPT-5.1', contextWindow: null }]);
    expect(b).toEqual(a);
    expect(calls.filter(({ url }) => url.endsWith('/oauth/token'))).toHaveLength(1);
    expect(onCredentialChange).toHaveBeenCalledTimes(1);
    expect(saved[0]).toMatchObject({ tokens: { accessToken: 'new-access', refreshToken: 'new-refresh' } });
    const listCalls = calls.filter(({ url }) => url === 'https://api.openai.com/v1/models');
    expect(listCalls.map(({ headers }) => headers.get('authorization'))).toEqual([
      'Bearer new-access',
      'Bearer new-access',
    ]);
  });

  it('ends the sign-in when OpenAI refuses the renewal', async () => {
    const { fetch } = stubFetch(() => json({ error: 'invalid_grant' }, 400));
    const credential = { provider: 'chatgpt' as const, tokens: tokens('rt-spent', Date.now() - 1000) };
    await expect(listModels(credential, 'chat', { fetch, onCredentialChange: () => {} })).rejects.toMatchObject({
      code: 'auth',
      message: 'The ChatGPT sign-in has ended. Sign in to ChatGPT again.',
    });
  });

  it('does not diagnose an unexplained HTTP 400 as a search refusal on a routine', async () => {
    const { fetch, calls } = stubFetch(() => json({ error: { message: 'Bad Request' } }, 400));
    const credential = { provider: 'chatgpt' as const, tokens: tokens('rt-valid', Date.now() + 3600000) };
    const tools = ownSearchTools(credential, 'test-model', 1);
    if (!tools) throw new Error('Expected provider search');
    const request = {
      system: '',
      messages: [{ role: 'user' as const, content: 'News?' }],
      maxRetries: 0,
      ownSearch: { tools, replaces: ['web_search'], requireExplicitRefusal: true },
    };
    const parts: unknown[] = [];
    const collect = async () => {
      for await (const part of streamReply(credential, 'test-model', request, { fetch })) parts.push(part);
    };
    await expect(collect()).rejects.toMatchObject({ status: 400 });
    expect(calls).toHaveLength(1);
    expect(parts).toEqual([]);
  });

  it('sends a reply request that a plan takes', async () => {
    const { fetch, calls } = stubFetch(() => json({ error: { message: 'stop here' } }, 500));
    const credential = { provider: 'chatgpt' as const, tokens: tokens('rt-valid', Date.now() + 3_600_000) };
    const result = await testModel(credential, 'gpt-5.1', { fetch });
    expect(result).toMatchObject({ ok: false, message: 'ChatGPT returned an error (HTTP 500).' });
    const body = JSON.parse(calls[0]?.body ?? '{}');
    expect(calls[0]?.url).toBe('https://api.openai.com/v1/responses');
    expect(calls[0]?.headers.get('authorization')).toBe('Bearer old-access');
    expect(body).toMatchObject({ store: false, stream: true });
    expect(body.max_output_tokens).toBeUndefined();
    expect(body.tools).toEqual([expect.objectContaining({ type: 'namespace', name: 'tools' })]);
  });

  it('names the session of a reply, and none when there is none', async () => {
    const { fetch, calls } = stubFetch(() => json({ error: { message: 'stop here' } }, 500));
    const credential = { provider: 'chatgpt' as const, tokens: tokens('rt-valid', Date.now() + 3_600_000) };
    const request = { system: '', messages: [{ role: 'user' as const, content: 'Hi' }], maxRetries: 0 };
    for (const session of ['chat-1', undefined]) {
      await expect(async () => {
        for await (const _ of streamReply(credential, 'test-model', request, { fetch, session })) void _;
      }).rejects.toMatchObject({ status: 500 });
    }
    expect(calls.map(({ headers }) => headers.get('session-id'))).toEqual(['chat-1', null]);
  });

  describe('with an access token that OpenAI refuses while it has time left', () => {
    const MODELS = 'https://api.openai.com/v1/models';
    const TOKEN = 'https://auth.openai.com/api/accounts/oauth/token';
    const sent = (calls: Call[]) => calls.map(({ url, headers }) => [url, headers.get('authorization')]);
    const refused = (refreshToken: string) => ({
      provider: 'chatgpt' as const,
      tokens: tokens(refreshToken, Date.now() + 3_600_000),
    });

    // An OpenAI that answers 401 to the access token `old-access`, and `answer` to any other.
    function refusingApi(answer: () => Response) {
      return stubFetch(({ url, headers }) => {
        if (url === TOKEN) return json({ access_token: 'new-access', refresh_token: 'new-refresh', expires_in: 3600 });
        return headers.get('authorization') === 'Bearer old-access'
          ? json({ error: { message: 'Invalid token' } }, 401)
          : answer();
      });
    }
    const list = () => json({ models: [{ slug: 'gpt-5.1', display_name: 'GPT-5.1', visibility: 'list' }] });

    it('renews the tokens once for concurrent calls, saves them, and lists the models', async () => {
      const { fetch, calls } = refusingApi(list);
      const onCredentialChange = vi.fn();
      const credential = refused('rt-refused-list');
      const [a, b] = await Promise.all([
        listModels(credential, 'chat', { fetch, onCredentialChange }),
        listModels(credential, 'chat', { fetch, onCredentialChange }),
      ]);
      expect(a).toEqual([{ id: 'gpt-5.1', name: 'GPT-5.1', contextWindow: null }]);
      expect(b).toEqual(a);
      const renewals = calls.filter(({ url }) => url === TOKEN);
      expect(renewals).toHaveLength(1);
      expect(new URLSearchParams(renewals[0]?.body).get('refresh_token')).toBe('rt-refused-list');
      expect(onCredentialChange).toHaveBeenCalledTimes(1);
      expect(onCredentialChange).toHaveBeenCalledWith({
        provider: 'chatgpt',
        tokens: expect.objectContaining({ accessToken: 'new-access', refreshToken: 'new-refresh' }),
      });
      expect(sent(calls.filter(({ url }) => url === MODELS)).map(([, token]) => token)).toEqual([
        'Bearer old-access',
        'Bearer old-access',
        'Bearer new-access',
        'Bearer new-access',
      ]);
    });

    it('sends a reply request again with the renewed access token', async () => {
      const { fetch, calls } = refusingApi(() => json({ error: { message: 'stop here' } }, 500));
      const result = await testModel(refused('rt-refused-reply'), 'gpt-5.1', { fetch, onCredentialChange: () => {} });
      expect(result).toMatchObject({ ok: false, message: 'ChatGPT returned an error (HTTP 500).' });
      expect(sent(calls)).toEqual([
        ['https://api.openai.com/v1/responses', 'Bearer old-access'],
        [TOKEN, null],
        ['https://api.openai.com/v1/responses', 'Bearer new-access'],
      ]);
      expect(JSON.parse(calls[2]?.body ?? '{}').model).toBe('gpt-5.1');
      expect(calls[2]?.body).toBe(calls[0]?.body);
    });

    it('renews once only: a refusal of the renewed token too is reported', async () => {
      const { fetch, calls } = stubFetch(({ url }) =>
        url === TOKEN
          ? json({ access_token: 'new-access', refresh_token: 'new-refresh', expires_in: 3600 })
          : json({ error: { message: 'Invalid token' } }, 401),
      );
      await expect(
        listModels(refused('rt-refused-twice'), 'chat', { fetch, onCredentialChange: () => {} }),
      ).rejects.toMatchObject({ code: 'auth' });
      expect(sent(calls)).toEqual([
        [MODELS, 'Bearer old-access'],
        [TOKEN, null],
        [MODELS, 'Bearer new-access'],
      ]);
    });

    it('renews nothing when renewed tokens could not be saved', async () => {
      const { fetch, calls } = refusingApi(list);
      await expect(listModels(refused('rt-refused-unsaved'), 'chat', { fetch })).rejects.toMatchObject({
        code: 'auth',
      });
      expect(sent(calls)).toEqual([[MODELS, 'Bearer old-access']]);
    });
  });
});
