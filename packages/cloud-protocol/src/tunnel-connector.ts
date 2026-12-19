import { connect, type Socket } from 'node:net';
import type { Duplex } from 'node:stream';
import WebSocket from 'ws';
import { installationOrigin } from './cloud';
import {
  CONTROL_PATH,
  createTunnelByteStream,
  DATA_PATH,
  MAX_DATA_CHUNK_BYTES,
  MAX_INSTALLATION_STREAMS,
  parseControlMessage,
  TUNNEL_REPLACED,
} from './tunnel';

// The Yana server's side of the tunnel, kept here as the reference the server uses. It reconnects with backoff and
// pipes each request to the local server at `target`.

export type ConnectorStatus = { state: 'offline' } | { state: 'connected'; installationId: string; publicUrl: string };

export type ConnectorOptions = {
  tunnelUrl: string;
  credential: string;
  target: { host: string; port: number };
  onStatus?: (status: ConnectorStatus) => void;
};

const HANDSHAKE_MS = 10_000;
const LOCAL_CONNECT_MS = 5_000;
const FINAL_REPLY_MS = 10_000;
const HEARTBEAT_MS = 20_000;
const MAX_BACKOFF_MS = 30_000;

export function startTunnelConnector(options: ConnectorOptions): {
  ownsLocalPort(port: number): boolean;
  close(replyPort?: number): Promise<void>;
} {
  const { credential, target, tunnelUrl } = options;
  const gateway = new URL(tunnelUrl);
  const wsOrigin = `${gateway.protocol === 'https:' ? 'wss' : 'ws'}://${gateway.host}`;
  const streams = new Set<ReturnType<typeof openDataChannel>>();
  let control: WebSocket | undefined;
  let controlClosed: Promise<void> | undefined;
  let reconnect: NodeJS.Timeout | undefined;
  let failures = 0;
  let connected = false;
  let stopped = false;

  const publish = (status: ConnectorStatus) => {
    try {
      options.onStatus?.(status);
    } catch {}
  };

  const connectControl = () => {
    const socket = dial(`${wsOrigin}${CONTROL_PATH}`, credential, 4096);
    control = socket;
    let heartbeat: NodeJS.Timeout | undefined;
    let awaitingPong = false;
    controlClosed = new Promise((resolve) => socket.once('close', () => resolve()));
    socket.on('pong', () => {
      awaitingPong = false;
    });
    socket.on('error', () => socket.terminate());
    socket.on('message', (data, binary) => {
      if (stopped) return;
      const message = binary ? null : parseControlMessage(String(data));
      if (message?.type === 'hello' && !connected) {
        // The gateway must name this installation's own address on this tunnel.
        const expected = installationOrigin(tunnelUrl, message.installationId);
        if (new URL(message.publicUrl).origin !== expected) {
          socket.terminate();
          return;
        }
        failures = 0;
        connected = true;
        heartbeat = setInterval(() => {
          if (awaitingPong) return socket.terminate();
          awaitingPong = true;
          socket.ping();
        }, HEARTBEAT_MS).unref();
        publish({ state: 'connected', installationId: message.installationId, publicUrl: expected });
      } else if (message?.type === 'open' && connected) {
        if (streams.size >= MAX_INSTALLATION_STREAMS) return;
        const channel = openDataChannel(`${wsOrigin}${DATA_PATH}`, message.ticket, target);
        streams.add(channel);
        void channel.closed.then(() => streams.delete(channel));
      } else {
        socket.terminate();
      }
    });
    socket.once('close', (code) => {
      clearInterval(heartbeat);
      control = undefined;
      for (const channel of streams) channel.stop();
      if (connected) publish({ state: 'offline' });
      connected = false;
      if (stopped) return;
      // Another server holds the same link. Taking it straight back would make the two swap without end.
      if (code === TUNNEL_REPLACED) failures = 6;
      const cap = Math.min(MAX_BACKOFF_MS, 500 * 2 ** Math.min(failures++, 6));
      reconnect = setTimeout(connectControl, cap * (0.5 + Math.random() * 0.5)).unref();
    });
  };

  function channelAt(port: number) {
    for (const channel of streams) if (channel.localPort() === port) return channel;
  }

  publish({ state: 'offline' });
  connectControl();
  return {
    ownsLocalPort: (port) => connected && channelAt(port) !== undefined,
    async close(replyPort) {
      stopped = true;
      clearTimeout(reconnect);
      if (connected) publish({ state: 'offline' });
      connected = false;
      // A request to disconnect can itself be coming through the tunnel. Keep just its channel alive until
      // the gateway receives the reply and closes it. Closing control earlier would abort every channel.
      const reply = replyPort ? channelAt(replyPort) : undefined;
      const closing = Promise.all([controlClosed, ...[...streams].map((channel) => channel.closed)]);
      for (const channel of streams) if (channel !== reply) channel.stop();
      if (reply) {
        const deadline = setTimeout(reply.stop, FINAL_REPLY_MS).unref();
        await reply.closed;
        clearTimeout(deadline);
      }
      control?.terminate();
      await closing;
    },
  };
}

function dial(url: string, bearer: string, maxPayload: number): WebSocket {
  const socket = new WebSocket(url, {
    headers: { authorization: `Bearer ${bearer}` },
    followRedirects: false,
    perMessageDeflate: false,
    maxPayload,
    handshakeTimeout: HANDSHAKE_MS,
  });
  return socket;
}

function openDataChannel(url: string, ticket: string, target: ConnectorOptions['target']) {
  const socket = dial(url, ticket, MAX_DATA_CHUNK_BYTES);
  let local: Socket | undefined;
  let bytes: Duplex | undefined;
  let stopped = false;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    local?.destroy();
    bytes?.destroy();
    socket.terminate();
  };
  const closed = new Promise<void>((resolve) => {
    socket.once('close', () => {
      if (local && !local.closed) local.once('close', () => resolve());
      else resolve();
      stop();
    });
  });
  socket.on('error', stop);
  socket.once('open', () => {
    if (stopped) return;
    const stream = createTunnelByteStream(socket);
    bytes = stream;
    const upstream = connect({ ...target, allowHalfOpen: true, noDelay: true });
    local = upstream;
    const deadline = setTimeout(stop, LOCAL_CONNECT_MS).unref();
    upstream.once('connect', () => clearTimeout(deadline));
    upstream.once('close', () => {
      clearTimeout(deadline);
      if (!upstream.readableEnded) stop();
    });
    upstream.on('error', stop);
    stream.on('error', stop);
    upstream.pipe(stream);
    stream.pipe(upstream);
  });
  return { stop, closed, localPort: () => local?.localPort };
}
