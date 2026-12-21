import { describe, expect, it } from 'vitest';
import { guardedFetch, offeredName, problemOf, resultOf, schemaProblem, serverAddress, slugFor, toolHash } from './mcp';
import { chooseServerTools } from './server-tools';

describe('server tools', () => {
  it('leaves out an input a provider may refuse', () => {
    expect(schemaProblem({ type: 'object', properties: { a: { type: 'string' } } })).toBeNull();
    expect(schemaProblem({ type: 'array' })).toMatch(/not an object/);
    expect(schemaProblem({ type: 'object', properties: { a: { $ref: '#/$defs/x' } } })).toMatch(/references/);
    expect(schemaProblem({ type: 'object', description: 'x'.repeat(9_000) })).toMatch(/longer than/);
    // A root oneOf converts to an allOf without a root object, which a provider may refuse.
    expect(
      schemaProblem({ type: 'object', oneOf: [{ properties: { a: { type: 'string' } } }, { properties: { b: {} } }] }),
    ).not.toBeNull();
  });

  it('hashes a definition the same whatever the order of its keys', () => {
    const one = toolHash({ name: 'a', description: 'd', schema: { type: 'object', properties: { x: {}, y: {} } } });
    const two = toolHash({ name: 'a', description: 'd', schema: { properties: { y: {}, x: {} }, type: 'object' } });
    expect(one).toBe(two);
    expect(toolHash({ name: 'a', description: 'changed', schema: {} })).not.toBe(one);
  });

  it('names a tool by its server’s slug, in the characters providers take, unique and at most 64', () => {
    expect(offeredName('linear', 'issues.create')).toBe('linear__issues_create');
    expect(offeredName('x', 'y'.repeat(100))).toHaveLength(64);
    expect(slugFor('Linear Issues!', [])).toBe('linearissues');
    expect(slugFor('Linear', ['linear', 'linear2'])).toBe('linear3');
    expect(slugFor('مهام', [])).toBe('server');
    const rows = Array.from({ length: 25 }, (_, n) => ({
      id: `t${n}`,
      pluginId: 'p',
      plugin: 'P',
      slug: 'p',
      name: n < 2 ? 'same.name' : `tool${n}`,
      hash: 'h',
    }));
    const chosen = chooseServerTools(rows);
    expect(chosen).toHaveLength(20);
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
    expect(problemOf(Object.assign(new Error('x'), { status: 401 }), 'https://a.example/mcp').kind).toBe('refused');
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
});
