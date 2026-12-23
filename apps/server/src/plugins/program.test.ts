import net from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ComputerServiceError } from '../computers/client';
import { connectProgram } from './program';

// A program at the other end of a stream, as the computer service gives it: `answer` gets each message.
type Message = { id?: number; method: string; params?: Record<string, unknown> };
describe('a program over a stream', () => {
  let answer: (message: Message, socket: net.Socket) => void = () => {};
  let starts = 0;
  const server = net.createServer((socket) => {
    starts++;
    socket.on('error', () => {});
    let text = '';
    socket.on('data', (part) => {
      text += part;
      for (let at = text.indexOf('\n'); at >= 0; at = text.indexOf('\n')) {
        const line = text.slice(0, at);
        text = text.slice(at + 1);
        answer(JSON.parse(line), socket);
      }
    });
  });
  beforeAll(() => new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve)));
  afterAll(() => void server.close());
  const open = async () => net.connect((server.address() as net.AddressInfo).port, '127.0.0.1');
  const connect = () => connectProgram(open, 'Notes', { secrets: ['key-12345'] });
  const say = (socket: net.Socket, id: number | undefined, rest: object) =>
    socket.write(`${JSON.stringify({ jsonrpc: '2.0', id, ...rest })}\n`);
  // One that speaks the protocol with `initialize`, and has one tool.
  const older = (message: Message, socket: net.Socket) => {
    if (message.method === 'initialize')
      say(socket, message.id, {
        result: {
          protocolVersion: message.params?.protocolVersion,
          capabilities: { tools: {} },
          serverInfo: { name: 'notes', version: '1' },
        },
      });
    else if (message.method === 'tools/list')
      say(socket, message.id, { result: { tools: [{ name: 'add', inputSchema: { type: 'object' } }] } });
    else if (message.id !== undefined)
      say(socket, message.id, { error: { code: -32601, message: 'Method not found' } });
  };

  it('speaks to it, past what it prints besides and in pieces, and closes the stream', async () => {
    let closed = false;
    answer = (message, socket) => {
      socket.on('close', () => {
        closed = true;
      });
      socket.write('Starting…\n\n');
      if (message.method !== 'tools/list') return older(message, socket);
      const text = `${JSON.stringify({
        jsonrpc: '2.0',
        id: message.id,
        result: { tools: [{ name: 'add', description: 'أضف ملاحظة', inputSchema: { type: 'object' } }] },
      })}\n`;
      const bytes = Buffer.from(text);
      // Cut inside a letter of two bytes.
      const cut = bytes.indexOf(Buffer.from('أ')) + 1;
      socket.write(bytes.subarray(0, cut));
      setTimeout(() => socket.write(bytes.subarray(cut)), 30);
    };
    const client = await connect();
    expect((await client.listTools()).tools).toMatchObject([{ name: 'add', description: 'أضف ملاحظة' }]);
    await client.close();
    await expect.poll(() => closed).toBe(true);
  });

  it('starts again a program that ends at the question which protocol it speaks', async () => {
    starts = 0;
    answer = (message, socket) => (message.method === 'server/discover' ? void socket.end() : older(message, socket));
    const client = await connect();
    expect(client.getServerVersion()?.name).toBe('notes');
    expect(starts).toBe(2);
    await client.close();
  });

  it('says why a program could not be used, without its keys', async () => {
    answer = (_message, socket) =>
      void socket.end(`\n${JSON.stringify({ yana: 'ended', code: 3, said: 'Bad key: key-12345\n' })}\n`);
    await expect(connect()).rejects.toThrow('Notes stopped (exit code 3): Bad key: [hidden]');
    await expect(
      connectProgram(
        async () => {
          throw new ComputerServiceError('no-room', 'There is no room for another computer');
        },
        'Notes',
        { secrets: [] },
      ),
    ).rejects.toThrow('Notes could not start: There is no room for another computer.');
  });

  it('stops while the program starts, and does not start it again', async () => {
    starts = 0;
    answer = () => {};
    const stop = new AbortController();
    const waiting = connectProgram(open, 'Notes', { secrets: [], signal: stop.signal });
    await expect.poll(() => starts).toBe(1);
    stop.abort();
    await expect(waiting).rejects.toThrow();
    expect(starts).toBe(1);
  });

  it('ends a call whose program stopped', async () => {
    answer = (message, socket) => (message.method === 'tools/call' ? void socket.end() : older(message, socket));
    const client = await connect();
    await expect(client.callTool({ name: 'add', arguments: {} })).rejects.toThrow();
  });
});
