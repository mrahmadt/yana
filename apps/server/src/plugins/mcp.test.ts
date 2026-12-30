import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { ProtocolError, ProtocolErrorCode } from '@modelcontextprotocol/client';
import { toNodeHandler } from '@modelcontextprotocol/node';
import { createMcpHandler, McpServer } from '@modelcontextprotocol/server';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { eventHash, pollEvents, readEvents, streamEvents } from './events';
import {
  connect,
  guardedFetch,
  offeredName,
  problemOf,
  readServer,
  resultOf,
  serverAddress,
  slugFor,
  toolChanges,
  toolHash,
  toolInput,
} from './mcp';
import { type ChoiceAccount, chooseServerTools, FIND_TOOL, serverRunTools, USE_TOOL } from './server-tools';

it('pins only the chosen account settings in direct and searched approvals', () => {
  const release = { image: 'pin', configuration: { assistant: 'assistant', tool: 'read', version: 'work' } };
  const accounts = [
    { id: 'work', label: 'Work', rule: 'ask' as const, release },
    {
      id: 'home',
      label: 'Home',
      rule: 'ask' as const,
      release: { ...release, configuration: { ...release.configuration, version: 'home' } },
    },
  ];
  for (const count of [1, 25]) {
    const choices = chooseServerTools(
      Array.from({ length: count }, (_, i) => ({
        id: `id${i}`,
        pluginId: 'demo',
        plugin: 'Demo',
        slug: 'demo',
        name: i ? `read${i}` : 'read',
        hash: 'h',
        readOnly: true,
        several: true,
        accounts,
      })),
    );
    const { tools } = serverRunTools({
      choices,
      definitions: new Map(choices.map((c) => [c.toolId, { description: 'Reads', schema: { type: 'object' } }])),
      account: async () => null,
      noted: async () => {},
      allowLoopback: false,
      maxChars: () => 10000,
      used: () => {},
    });
    const args = { account: 'Work' };
    const ask =
      count === 1
        ? tools.demo__read?.approval?.(args)
        : tools[USE_TOOL]?.approval?.({ name: 'demo__read', arguments: args });
    expect(ask?.pluginRelease).toEqual(release);
  }
});

describe('server tools', () => {
  it('matches a replayed change across direct and discovered tools by account and full ordered input', async () => {
    const choices = Array.from({ length: 25 }, (_, i) => ({
      name: `p__save${i}`,
      toolId: `id${i}`,
      pluginId: 'p',
      plugin: 'Pages',
      tool: `save${i}`,
      hash: 'h',
      readOnly: false,
      accounts: ['Work', 'Home'].map((label) => ({ id: label, label, rule: 'ask' as const })),
    }));
    const options = {
      writes: { secret: 'test', scope: 'chat' },
      definitions: new Map(
        choices.map((c) => [
          c.toolId,
          {
            description: 'Save',
            schema: { type: 'object', properties: { page: { type: 'object' } } },
          },
        ]),
      ),
      account: async () => ({
        address: 'managed:pages',
        access: {
          headers: {},
          managed: async () =>
            ({
              callTool: async () => {
                throw new Error('fetch failed');
              },
              close: async () => {},
            }) as unknown as Awaited<ReturnType<typeof connect>>,
        },
      }),
      noted: async () => {},
      allowLoopback: false,
      maxChars: () => 10000,
      used: () => {},
    };
    const direct = serverRunTools({ ...options, choices: choices.slice(0, 1) }).tools.p__save0;
    const saved = await direct?.run(
      { account: 'Work', page: { title: 'Trip', tags: [1, 2] } },
      { signal: new AbortController().signal },
    );
    expect(saved?.plugin?.uncertain).toBeTruthy();
    const tools = serverRunTools({ ...options, choices }).tools;
    if (saved) tools[USE_TOOL]?.completed?.(saved);
    const check = (account: string, tags = [1, 2], name = 'p__save0') =>
      tools[USE_TOOL]?.beforeApproval?.({ name, arguments: { page: { tags, title: 'Trip' }, account } }, 'call', 2);
    expect(await check('Work')).toMatchObject({ summaryKey: 'toolLines.pluginRepeat' });
    expect(await check('Home')).toBeNull();
    expect(await check('Work', [2, 1])).toBeNull();
    expect(await check('Work', [1, 2], 'p__save1')).toBeNull();
  });

  it('leaves a write available after connection, sign-in and argument refusals or an error reply', async () => {
    let failure = 'connect';
    const { tools } = serverRunTools({
      choices: [
        { name: 'p__save', toolId: 'id', pluginId: 'p', plugin: 'Pages', tool: 'save', hash: 'h', readOnly: false },
      ],
      definitions: new Map([['id', { description: 'Save', schema: { type: 'object' } }]]),
      account: async () => ({
        address: 'managed:pages',
        access: {
          headers: {},
          managed: async () => {
            if (failure === 'connect') throw new Error('fetch failed');
            return {
              callTool: async () => {
                if (failure === 'sign-in') throw Object.assign(new Error('refused'), { status: 401 });
                if (failure === 'arguments') throw new ProtocolError(ProtocolErrorCode.InvalidParams, 'Missing title');
                if (failure === 'rate') throw Object.assign(new Error('slow down'), { status: 429 });
                if (failure === 'protocol') throw new ProtocolError(ProtocolErrorCode.InternalError, 'Server busy');
                if (failure === 'tool') return { isError: true, content: [{ type: 'text', text: 'Check the title' }] };
                return { content: [{ type: 'text', text: 'Saved' }] };
              },
              close: async () => {},
            } as unknown as Awaited<ReturnType<typeof connect>>;
          },
        },
      }),
      noted: async () => {},
      allowLoopback: false,
      maxChars: () => 10000,
      used: () => {},
    });
    const save = tools.p__save;
    for (failure of ['connect', 'sign-in', 'arguments', 'rate', 'protocol', 'tool', 'none']) {
      expect(await save?.beforeApproval?.({}, 'call', 1)).toBeNull();
      const result = await save?.run({}, { signal: new AbortController().signal });
      expect(result?.status).toBe(failure === 'none' ? 'done' : 'failed');
      expect(result?.plugin?.uncertain).toBeUndefined();
      if (['rate', 'protocol', 'tool'].includes(failure)) {
        expect(result?.output).toMatchObject({ error: expect.stringMatching(/only if .*nothing changed/i) });
        expect(result?.summaryKey).toBe('toolLines.pluginError');
      }
      if (result) save?.completed?.(result);
    }
  });

  it('skips tools/list for a managed event source without tool support', async () => {
    const calls: string[] = [];
    const client = {
      getServerCapabilities: () => ({}),
      getServerVersion: () => ({ name: 'Events' }),
      listTools: async () => {
        calls.push('tools/list');
        return { tools: [] };
      },
      close: async () => {
        calls.push('close');
      },
    };
    const result = await readServer('managed:events', {
      headers: {},
      managed: async () => client as unknown as Awaited<ReturnType<typeof connect>>,
    });
    expect(result).toEqual({ name: 'Events', tools: [], more: false });
    expect(calls).toEqual(['close']);
  });
  it('starts at the active cursor and commits push events in order before idle checkpoints', async () => {
    const event = {
      name: 'reading',
      inputSchema: { type: 'object' },
      payloadSchema: { type: 'object' },
      delivery: ['push', 'poll'],
    };
    const calls: unknown[] = [];
    const http = createServer(async (req, res) => {
      if (req.method !== 'POST') return void res.writeHead(405).end();
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk as Buffer);
      const { method, id, params } = JSON.parse(Buffer.concat(chunks).toString());
      if (method === 'events/stream') {
        calls.push(params.cursor);
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        const frame = (type: string, cursor: string | null, fields = {}) =>
          res.write(
            `event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', method: `notifications/events/${type}`, params: { cursor, ...fields, _meta: { 'io.modelcontextprotocol/subscriptionId': id } } })}\n\n`,
          );
        frame('active', params.cursor === 'lost' ? null : (params.cursor ?? 'A'), {
          heartbeatMs: 30000,
          truncated: params.cursor === 'old',
        });
        if (params.cursor === 'quiet') res.end();
        if (params.cursor === 'old') {
          for (const cursor of ['B', 'C'])
            frame('event', cursor, {
              name: event.name,
              eventId: cursor,
              data: { value: 1 },
              timestamp: new Date().toISOString(),
            });
          frame('heartbeat', 'D');
        }
        return;
      }
      const result =
        method === 'server/discover'
          ? {
              supportedVersions: ['2026-07-28'],
              capabilities: { extensions: { 'io.modelcontextprotocol/events': {} } },
              ttlMs: 0,
              cacheScope: 'private',
            }
          : { events: [event] };
      res.writeHead(200, { 'content-type': 'application/json' }).end(
        JSON.stringify({
          id,
          jsonrpc: '2.0',
          result: {
            ...result,
            resultType: 'complete',
            _meta: { 'io.modelcontextprotocol/serverInfo': { name: 'fixture', version: '1' } },
          },
        }),
      );
    });
    await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve));
    const address = `http://127.0.0.1:${(http.address() as AddressInfo).port}/mcp`;
    const source = { name: event.name, hash: eventHash(event), input: {} };
    const saved: unknown[] = [];
    const run = (cursor: string | null) =>
      streamEvents(
        address,
        { headers: {} },
        source,
        cursor,
        async (page) => {
          saved.push([page.cursor, page.events.map((e) => e.eventId), !!page.truncated]);
          return page.cursor !== 'D';
        },
        undefined,
        true,
      );
    try {
      expect(await run(null)).toBe('A');
      expect(saved).toEqual([]);
      await run('old');
      expect(saved).toEqual([
        ['old', [], true],
        ['B', ['B'], false],
        ['C', ['C'], false],
        ['D', [], false],
      ]);
      await expect(run('lost')).rejects.toThrow();
      expect(await run('quiet')).toBe('quiet');
      expect(saved.at(-1)).toEqual(['quiet', [], false]);
      source.hash = 'changed';
      expect(await run('D')).toBeNull();
      expect(calls).toEqual([null, 'old', 'lost', 'quiet']);
    } finally {
      http.closeAllConnections();
      http.close();
    }
  }, 15000);
  it('bounds discovery and polls one approved page without automatically draining the backlog', async () => {
    const descriptor = {
      name: 'changed',
      inputSchema: { type: 'object' },
      payloadSchema: { type: 'object' },
      delivery: ['poll', 'webhook'],
    };
    let events = [descriptor, { ...descriptor, name: 'callback', delivery: ['webhook'] }];
    const polls: unknown[] = [];
    const item = { name: 'changed', eventId: '1', timestamp: '2026-12-28T00:00:00Z', data: { value: 1 } };
    let page: Record<string, unknown> = { events: [], cursor: 'now' };
    const http = createServer(async (request, response) => {
      if (request.method !== 'POST') return void response.writeHead(405).end();
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk as Buffer);
      const { method, id, params } = JSON.parse(Buffer.concat(chunks).toString());
      if (method === 'events/poll') polls.push(params);
      if (method === 'events/poll' && params.cursor === 'denied') {
        response
          .writeHead(200, { 'content-type': 'application/json' })
          .end(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32024, message: 'Refused' } }));
        return;
      }
      const result =
        method === 'server/discover'
          ? {
              supportedVersions: ['2026-07-28'],
              capabilities: { extensions: { 'io.modelcontextprotocol/events': {} } },
              ttlMs: 0,
              cacheScope: 'private',
            }
          : method === 'events/poll'
            ? page
            : { events };
      response.writeHead(200, { 'content-type': 'application/json' }).end(
        JSON.stringify({
          jsonrpc: '2.0',
          id,
          result: {
            ...result,
            resultType: 'complete',
            _meta: { 'io.modelcontextprotocol/serverInfo': { name: 'Fixture', version: '1' } },
          },
        }),
      );
    });
    await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve));
    const address = `http://127.0.0.1:${(http.address() as AddressInfo).port}/mcp`;
    const discover = () => readEvents(address, { headers: {} }, undefined, true);
    try {
      expect(await discover()).toEqual([{ ...descriptor, delivery: ['poll'] }]);
      const input = { folder: 'notes' };
      const source = { name: descriptor.name, hash: eventHash(descriptor), input };
      const poll = (cursor: string | null) => pollEvents(address, { headers: {} }, source, cursor, undefined, true);
      expect(await poll(null)).toMatchObject({ events: [], cursor: 'now' });
      page = { events: [item], cursor: 'next', hasMore: true, truncated: true, nextPollMs: 30000 };
      expect(await poll('now')).toMatchObject(page);
      expect(polls).toEqual(
        [null, 'now'].map((cursor) =>
          expect.objectContaining({
            cursor,
            arguments: input,
            name: 'changed',
            maxEvents: 25,
          }),
        ),
      );
      page = { events: [item], cursor: null };
      await expect(poll('now')).rejects.toThrow();
      page = { events: [item], cursor: 'now', hasMore: true };
      await expect(poll('now')).rejects.toThrow();
      page = { events: Array(26).fill(item), cursor: 'next' };
      await expect(poll('now')).rejects.toThrow();
      page = { events: [{ ...item, name: 'other' }], cursor: 'next' };
      await expect(poll('now')).rejects.toThrow();
      events = [{ ...descriptor, payloadSchema: { type: 'string' } }];
      expect(await poll('now')).toBeNull();
      expect(polls).toHaveLength(6);
      events = [descriptor];
      page = { events: [{ ...item, data: { text: 'é'.repeat(101000) } }], cursor: 'next' };
      await expect(poll('now')).rejects.toThrow('Event page too large');
      await expect(poll('denied')).rejects.toMatchObject({ kind: 'forbidden' });
      await expect(
        pollEvents(
          address,
          { headers: {} },
          { ...source, input: { folder: 'x'.repeat(41000) } },
          'now',
          undefined,
          true,
        ),
      ).rejects.toThrow('Event arguments too large');
      const mirrored = { type: 'object', properties: { folder: { type: 'string', 'x-mcp-header': 'Folder' } } };
      events = [{ ...descriptor, inputSchema: mirrored, delivery: ['poll', 'push'] }];
      expect(await discover()).toMatchObject([{ delivery: ['push'] }]);
      source.hash = eventHash({ ...descriptor, inputSchema: mirrored });
      expect(await poll('now')).toBeNull();
      expect(polls).toHaveLength(8);
      events = [{ ...descriptor, payloadSchema: { type: 'x'.repeat(41000) } }];
      await expect(discover()).rejects.toThrow('Event definition too large');
      events = Array.from({ length: 1001 }, (_, i) => ({ ...descriptor, name: `item${i}` }));
      await expect(discover()).rejects.toThrow('Too many event types');
    } finally {
      http.closeAllConnections();
      http.close();
    }
  });

  it('offers every input: written out, or open with the server’s description of it', () => {
    const sent = (schema: Record<string, unknown>) =>
      z.toJSONSchema(toolInput(schema), { io: 'input' }) as {
        type?: string;
        description?: string;
        properties?: Record<string, unknown>;
      };
    const shared = (x: object) => ({
      type: 'object',
      $defs: { x },
      properties: { a: { $ref: '#/$defs/x' }, b: { type: 'array', items: { $ref: '#/$defs/x' } } },
    });
    const file = { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] };
    expect(sent(shared(file))).toMatchObject({ type: 'object', properties: { a: file, b: { items: file } } });
    const text = { type: 'string', description: 'x'.repeat(9_000) };
    expect(sent({ type: 'object', properties: { text } }).properties).toMatchObject({ text });
    expect(sent({ properties: { a: { type: 'string' } } })).toMatchObject({ properties: { a: { type: 'string' } } });

    // Each definition holds the one before twice: written out, a short schema would never end.
    const doubled = Object.fromEntries(
      Array.from({ length: 60 }, (_, n) => {
        const before = n === 0 ? { type: 'string' } : { $ref: `#/$defs/d${n - 1}` };
        return [`d${n}`, { type: 'object', properties: { a: before, b: before } }];
      }),
    );
    for (const schema of [
      shared({ type: 'object', properties: { in: { $ref: '#/$defs/x' } } }),
      { type: 'object', $defs: doubled, properties: { a: { $ref: '#/$defs/d59' } } },
      { type: 'object', properties: { a: { $ref: '#/$defs/none' } } },
      { type: 'object', oneOf: [{ properties: { a: { type: 'string' } } }, { properties: { b: {} } }] },
      { type: 'object', properties: { 'filter[name]': { type: 'string' } } },
      { type: 'array' },
    ]) {
      const open = sent(schema);
      expect(open.type).toBe('object');
      expect(open.description).toContain(JSON.stringify(schema));
      expect(JSON.stringify({ ...open, description: '' })).not.toContain('$ref');
      expect(toolInput(schema).parse({ a: 1, more: [2] })).toEqual({ a: 1, more: [2] });
    }
    expect(sent({ type: 'object', properties: { a: { const: 'x'.repeat(90_000) } } }).description?.length).toBeLessThan(
      41_000,
    );
    const account = toolInput({ type: 'array' }, { account: z.enum(['Work']) });
    expect(account.safeParse({ a: 1 }).success).toBe(false);
    expect(account.parse({ account: 'Work', a: 1 })).toEqual({ account: 'Work', a: 1 });
  });

  it('hashes a definition the same whatever the order of its keys', () => {
    const one = toolHash({ name: 'a', description: 'd', schema: { type: 'object', properties: { x: {}, y: {} } } });
    const two = toolHash({ name: 'a', description: 'd', schema: { properties: { y: {}, x: {} }, type: 'object' } });
    expect(one).toBe(two);
    expect(toolHash({ name: 'a', description: 'changed', schema: {} })).not.toBe(one);
  });

  it('names a tool by its server’s slug, in the characters providers take, unique and at most 64', () => {
    expect(offeredName('linear', 'issues.create')).toBe('linear__issues_create');
    expect(offeredName('git', 'repo/search [all]')).toBe('git__repo_search__all_');
    expect(offeredName('x', 'y'.repeat(100))).toHaveLength(64);
    expect(slugFor('Linear Issues!', [])).toBe('linearissues');
    expect(slugFor('Linear', ['linear', 'linear2'])).toBe('linear3');
    expect(slugFor('مهام', [])).toBe('server');
    const rows = Array.from({ length: 2_005 }, (_, n) => ({
      id: `t${n}`,
      pluginId: 'p',
      plugin: 'P',
      slug: 'p',
      name: n < 2 ? 'same.name' : `tool${n}`,
      hash: 'h',
      readOnly: false,
      accounts: [{ id: 'a', label: '', rule: 'ask' as const }],
      several: false,
    }));
    const chosen = chooseServerTools(rows);
    expect(chosen).toHaveLength(2_000);
    expect(chosen.slice(0, 2).map((each) => each.name)).toEqual(['p__same_name', 'p__same_name_2']);
  });

  it('gives the text of a result, names other parts, and cuts a long one', () => {
    expect(
      resultOf({
        content: [
          { type: 'text', text: 'one' },
          { type: 'image', data: 'x' },
        ],
        isError: false,
      }),
    ).toEqual({ text: 'one\n\n[a picture, not shown]', failed: false });
    expect(resultOf({ content: [], structuredContent: { a: 1 }, isError: true })).toEqual({
      text: '{"a":1}',
      failed: true,
    });
    expect(resultOf({ content: [{ type: 'text', text: 'x'.repeat(300_000) }] }).text.length).toBeLessThan(200_100);
  });

  it('says why a server could not be used', () => {
    expect(problemOf(Object.assign(new Error('x'), { status: 401 }), 'https://a.example/mcp')).toMatchObject({
      kind: 'refused',
      badKey: true,
    });
    // It may be about this one action.
    expect(problemOf(Object.assign(new Error('x'), { status: 403 }), 'https://a.example/mcp').badKey).toBe(false);
    expect(problemOf(new Error('fetch failed'), 'https://a.example/mcp').message).toBe(
      'a.example could not be reached.',
    );
    expect(problemOf(Object.assign(new Error('x'), { status: 503 }), 'https://a.example/mcp').message).toBe(
      'a.example answered with an error (HTTP 503).',
    );
  });

  it('takes https addresses, and http on this machine only for the tests', () => {
    expect(serverAddress('https://mcp.example.com/mcp')?.href).toBe('https://mcp.example.com/mcp');
    expect(serverAddress('http://mcp.example.com/mcp')).toBeNull();
    expect(serverAddress('https://user:pw@mcp.example.com/')).toBeNull();
    expect(serverAddress('http://127.0.0.1:9/mcp')).toBeNull();
    expect(serverAddress('http://127.0.0.1:9/mcp', true)?.href).toBe('http://127.0.0.1:9/mcp');
  });

  it('never connects to an address that is not public', async () => {
    const fetch = guardedFetch();
    for (const address of ['http://127.0.0.1:9/', 'http://[::1]:9/', 'http://localhost:9/', 'http://10.1.2.3/'])
      await expect(fetch(address), address).rejects.toThrow();
  });

  it('does not follow a redirect to an address that is not public', async () => {
    const http = createServer((_request, response) => response.writeHead(302, { location: 'http://10.1.2.3/' }).end());
    await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve));
    try {
      const port = (http.address() as AddressInfo).port;
      const failed = await guardedFetch(true)(`http://127.0.0.1:${port}/`).catch((error) => error);
      expect(failed?.cause?.code).toBe('EBLOCKED');
    } finally {
      http.close();
    }
  });

  it('connects on the newest protocol, and on the older one to a server that fails on the question which it speaks', async () => {
    const handler = toNodeHandler(createMcpHandler(() => new McpServer({ name: 'S', version: '1' })));
    let old = false;
    const http = createServer(async (request, response) => {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk as Buffer);
      const body = Buffer.concat(chunks).toString();
      if (old && body.includes('server/discover')) return void response.writeHead(500).end();
      await handler(request, response, body ? JSON.parse(body) : undefined);
    });
    await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve));
    const address = `http://127.0.0.1:${(http.address() as AddressInfo).port}/mcp`;
    try {
      for (const version of ['2026-07-28', '2025-11-25']) {
        old = version === '2025-11-25';
        const client = await connect(address, { headers: {} }, true);
        expect(client.getNegotiatedProtocolVersion()).toBe(version);
        await client.close();
        expect(await readEvents(address, { headers: {} }, undefined, true)).toEqual([]);
      }
    } finally {
      http.closeAllConnections();
      http.close();
    }
  });

  it('finds new, changed and gone tools, and names what was read the same whatever its order', () => {
    const tool = (name: string, hash: string) => ({
      name,
      description: name,
      schema: {},
      readOnly: false,
      hash,
      view: null,
      callers: 'both' as const,
    });
    const saved = [
      { name: 'a', description: 'a', hash: '1' },
      { name: 'b', description: 'b', hash: '2' },
    ];
    const found = toolChanges(saved, [tool('b', '3'), tool('c', '4')]);
    expect(found.changes.map((each) => `${each.name}:${each.change}`)).toEqual(['a:gone', 'b:changed', 'c:new']);
    expect(toolChanges(saved, [tool('c', '4'), tool('b', '3')]).seen).toBe(found.seen);
    expect(toolChanges(saved, [tool('a', '1'), tool('b', '2')]).changes).toEqual([]);
  });

  it('asks unless the tool is allowed and says it only reads or comes before outside material', () => {
    const tools = (rule: 'ask' | 'allow' | undefined, readOnly = false) =>
      serverRunTools({
        choices: [
          {
            name: 'p__t',
            toolId: 'id',
            pluginId: 'p',
            plugin: 'P',
            tool: 't',
            hash: 'h',
            ...(rule && { rule }),
            readOnly,
          },
        ],
        definitions: new Map([['id', { description: 'd', schema: { type: 'object' } }]]),
        account: async () => null,
        noted: async () => {},
        allowLoopback: false,
        maxChars: () => 0,
        used: () => {},
      }).tools.p__t?.approval;
    const quiet = { outside: false, always: new Set<string>() };
    expect(tools(undefined)?.({}, quiet)).toMatchObject({ pluginToolId: 'id' });
    expect(tools('ask')?.({}, quiet)?.again).toBeUndefined();
    expect(tools('allow')?.({}, quiet)).toBeNull();
    expect(tools('allow')?.({}, { outside: true, always: new Set<string>() })).toMatchObject({ again: true });
    expect(tools('allow', true)?.({}, { outside: true, always: new Set<string>() })).toBeNull();
    expect(tools('ask')?.({}, { outside: false, always: new Set(['p__t:']) })).toBeNull();
  });

  it('treats a tool accepted with another definition since the reply began as gone', async () => {
    const { tools } = serverRunTools({
      choices: [{ name: 'p__t', toolId: 'id', pluginId: 'p', plugin: 'P', tool: 't', hash: 'old' }],
      definitions: new Map([['id', { description: 'd', schema: { type: 'object' }, hash: 'new' }]]),
      account: async () => null,
      noted: async () => {},
      allowLoopback: false,
      maxChars: () => 0,
      used: () => {},
    });
    const outcome = await tools.p__t?.run({}, { signal: new AbortController().signal });
    expect(outcome?.summary).toBe('t of P is no longer available');
  });

  it('above 20 tools, offers a finder and a caller that asks and checks as the tool itself', async () => {
    const choices = Array.from({ length: 25 }, (_, n) => ({
      name: `p__tool${n}`,
      toolId: `id${n}`,
      pluginId: 'p',
      plugin: 'Pages',
      tool: n === 7 ? 'create_page' : `tool${n}`,
      hash: 'h',
      rule: n === 7 ? ('allow' as const) : ('ask' as const),
      readOnly: false,
    }));
    const definitions = new Map(
      choices.map((each, n) => [
        each.toolId,
        {
          description: n === 7 ? 'Creates a page in a workspace' : `Does thing ${n}`,
          schema: { type: 'object', properties: { title: { type: 'string' } }, required: ['title'] },
        },
      ]),
    );
    const { tools } = serverRunTools({
      choices,
      definitions,
      account: async () => null,
      noted: async () => {},
      allowLoopback: false,
      maxChars: () => 10_000,
      used: () => {},
    });
    expect(Object.keys(tools).sort()).toEqual([FIND_TOOL, USE_TOOL].sort());
    expect(tools[FIND_TOOL]?.description).toMatch(/Pages \(25 tools\)/);
    const signal = new AbortController().signal;
    const found = await tools[FIND_TOOL]?.run({ query: 'create a page' }, { signal });
    const first = (found?.output as { tools: { name: string; input: { required: string[] } }[] } | undefined)?.tools[0];
    expect(first?.name).toBe('p__tool7');
    expect(first?.input.required).toEqual(['title']);
    expect((await tools[FIND_TOOL]?.run({ query: 'zebra' }, { signal }))?.summary).toBe('Found no tools');

    const quiet = { outside: false, always: new Set<string>() };
    // An allowed tool runs without a card; an asking one asks, named as itself, for Always allow and Deny.
    expect(tools[USE_TOOL]?.approval?.({ name: 'p__tool7', arguments: { title: 'x' } }, quiet)).toBeNull();
    expect(tools[USE_TOOL]?.approval?.({ name: 'p__tool3', arguments: { title: 'x' } }, quiet)).toMatchObject({
      action: 'use tool3 of Pages',
      pluginToolId: 'id3',
      as: 'p__tool3',
    });
    expect(
      tools[USE_TOOL]?.approval?.(
        { name: 'p__tool3', arguments: { title: 'x' } },
        { outside: false, always: new Set(['p__tool3:']) },
      ),
    ).toBeNull();
    // A wrong name or wrong arguments: no card, and the call says why.
    expect(tools[USE_TOOL]?.approval?.({ name: 'p__nope', arguments: {} }, quiet)).toBeNull();
    expect((await tools[USE_TOOL]?.run({ name: 'p__nope' }, { signal }))?.output).toEqual({
      error: `There is no tool named "p__nope". Find it with ${FIND_TOOL}.`,
    });
    expect(
      JSON.stringify((await tools[USE_TOOL]?.run({ name: 'p__tool3', arguments: {} }, { signal }))?.output),
    ).toMatch(/do not fit p__tool3: title/);
    // A right call runs the tool's own (here its account is gone).
    expect((await tools[USE_TOOL]?.run({ name: 'p__tool3', arguments: { title: 'x' } }, { signal }))?.summary).toBe(
      'tool3 of Pages is no longer available',
    );
  });

  // `count` tools of a server named Team Pages: `createPage`, then `tool<n>`; each on the accounts given.
  const many = (count: number, accounts: ChoiceAccount[], big = false) =>
    serverRunTools({
      choices: Array.from({ length: count }, (_, n) => ({
        name: n === 0 ? 'pages__createPage' : `pages__tool${n}`,
        toolId: `id${n}`,
        pluginId: 'p',
        plugin: 'Team Pages',
        tool: n === 0 ? 'createPage' : `tool${n}`,
        hash: 'h',
        readOnly: n === 1,
        accounts,
        ...(accounts.length > 1 && { several: true }),
      })),
      definitions: new Map(
        Array.from({ length: count }, (_, n) => [
          `id${n}`,
          {
            description: n === 0 ? 'Makes one' : `Thing ${n}`,
            schema: {
              type: 'object',
              properties: { title: { type: 'string', ...(big && { description: 'x'.repeat(7_000) }) } },
            },
          },
        ]),
      ),
      account: async () => null,
      noted: async () => {},
      allowLoopback: false,
      maxChars: () => 0,
      used: () => {},
    }).tools;
  const one: ChoiceAccount[] = [{ id: 'a', label: '', rule: 'ask' }];
  const context = { signal: new AbortController().signal };

  it('offers 20 tools directly, and 21 through the two tools', () => {
    expect(Object.keys(many(20, one))).toHaveLength(20);
    expect(Object.keys(many(21, one))).toEqual([FIND_TOOL, USE_TOOL]);
  });

  it('finds words inside a name and in the plural, by the server’s name or slug, and lists the names otherwise', async () => {
    const find = many(25, one)[FIND_TOOL];
    const search = async (query: string, server?: string) =>
      (await find?.run({ query, server }, context))?.output as { tools: { name: string }[]; names?: string[] };
    for (const server of [undefined, 'team pages', 'pages', 'Nothing'])
      expect((await search('pages create', server)).tools[0]?.name, server).toBe('pages__createPage');
    for (const query of ['', 'ページを作成']) {
      const none = await search(query);
      expect(none.tools).toEqual([]);
      expect(none.names).toHaveLength(25);
    }
    // One input longer than the room is left out, not sent whole.
    const long = await many(25, one, true)[FIND_TOOL]?.run({ query: 'create' }, context);
    expect(JSON.stringify(long?.output).length).toBeLessThan(4_000);
  });

  it('through the caller, keeps rules per account, and takes arguments written as a string or null', async () => {
    const accounts: ChoiceAccount[] = [
      { id: 'a', label: 'Work', rule: 'allow' },
      { id: 'b', label: 'Home', rule: 'ask' },
    ];
    const use = many(25, accounts)[USE_TOOL];
    const ask = (name: string, account: string, outside = false, always: string[] = []) =>
      use?.approval?.({ name, arguments: { title: 'x', account } }, { outside, always: new Set(always) });
    expect(ask('pages__createPage', 'Work')).toBeNull();
    expect(ask('pages__createPage', 'Home')).toMatchObject({ pluginAccountId: 'b', as: 'pages__createPage' });
    // Always allow on one account does not cover the other, and an allowed tool asks again after outside material
    // unless it only reads.
    expect(ask('pages__createPage', 'Home', false, ['pages__createPage:a'])).not.toBeNull();
    expect(ask('pages__createPage', 'Home', false, ['pages__createPage:b'])).toBeNull();
    expect(ask('pages__createPage', 'Work', true)).toMatchObject({ again: true });
    expect(ask('pages__tool1', 'Work', true)).toBeNull();
    // An account that is not one of them: no card, and no call.
    expect(ask('pages__createPage', 'Other')).toBeNull();
    const wrong = await use?.run({ name: 'pages__createPage', arguments: { account: 'Other' } }, context);
    expect(wrong?.summary).toBe('createPage of Team Pages: wrong input');

    expect(use?.input.parse({ name: 'n', arguments: '{"title":"x"}' })).toEqual({
      name: 'n',
      arguments: { title: 'x' },
    });
    expect(use?.input.parse({ name: 'n', arguments: null })).toEqual({ name: 'n', arguments: {} });
    expect(use?.input.parse({ name: 'n' })).toEqual({ name: 'n' });
    expect(use?.input.safeParse({ name: 'n', arguments: 'words' }).success).toBe(false);
    expect(z.toJSONSchema(use?.input as z.ZodType, { io: 'input' })).toMatchObject({
      properties: { arguments: { type: 'object' } },
      required: ['name'],
    });
  });

  it('with two accounts, takes the account by its label, asks per account, and refuses another label', async () => {
    const { tools } = serverRunTools({
      choices: [
        {
          name: 'p__t',
          toolId: 'id',
          pluginId: 'p',
          plugin: 'P',
          tool: 't',
          hash: 'h',
          readOnly: false,
          accounts: [
            { id: 'w', label: 'Work', rule: 'allow' },
            { id: 'h', label: 'Home', rule: 'ask' },
          ],
        },
      ],
      definitions: new Map([
        ['id', { description: 'd', schema: { type: 'object', properties: { q: { type: 'string' } } } }],
      ]),
      account: async () => null,
      noted: async () => {},
      allowLoopback: false,
      maxChars: () => 0,
      used: () => {},
    });
    const tool = tools.p__t;
    expect(tool?.description).toContain('Accounts: Work, Home.');
    expect(tool?.input.safeParse({ q: 'x' }).success).toBe(false);
    expect(tool?.input.safeParse({ q: 'x', account: 'Elsewhere' }).success).toBe(false);
    expect(tool?.input.safeParse({ q: 'x', account: 'Work' }).success).toBe(true);
    const quiet = { outside: false, always: new Set<string>() };
    expect(tool?.approval?.({ q: 'x', account: 'Work' }, quiet)).toBeNull();
    expect(tool?.approval?.({ q: 'x', account: 'Home' }, quiet)).toEqual({
      action: 'use t of P (Home)',
      whole: 'Use the tool t of P (Home) with {"q":"x"}',
      detail: '{"q":"x"}',
      pluginToolId: 'id',
      pluginAccountId: 'h',
    });
    expect(tool?.approval?.({ q: 'x', account: 'Home' }, { outside: false, always: new Set(['p__t:h']) })).toBeNull();
    const outcome = await tool?.run({ q: 'x', account: 'Elsewhere' }, { signal: new AbortController().signal });
    expect(outcome?.output).toEqual({ error: 'Name one of these accounts of P in "account": Work, Home.' });
  });
});
