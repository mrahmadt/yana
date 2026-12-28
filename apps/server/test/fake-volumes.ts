import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { buffer } from 'node:stream/consumers';

export const VOLUMES_SECRET = 'a-computers-secret-that-is-long-enough';

// A computer service with only its volumes: each is some bytes instead of a tar.gz.
export async function startFakeVolumes() {
  const volumes = new Map<string, { files: Buffer; loaded: Buffer | null }>();
  // By `kind/id`: how a copy of it goes wrong.
  const wrong = new Map<string, 'refused' | 'breaks' | 'hangs' | 'load' | 'loadHangs' | 'swap'>();
  const state = { up: true };
  // Computers that run: the space of each assistant.
  const running = new Map<string, string>();
  const managed: { id: string; action: string; owner: string; plugin: string }[] = [];
  const server = createServer(async (request, response) => {
    const send = (status: number, body?: unknown) => {
      response.writeHead(status, { 'content-type': 'application/json' });
      response.end(body === undefined ? undefined : JSON.stringify(body));
    };
    if (request.headers.authorization !== `Bearer ${VOLUMES_SECRET}`) return send(401);
    if (!state.up) return send(503, { error: 'docker', message: 'Docker is not running' });
    const [, root, kind, id, action] = (request.url ?? '').split('/');
    if (root === 'managed' && kind && id) {
      managed.push({ ...JSON.parse((await buffer(request)).toString()), id: kind, action: id });
      return send(200, { state: 'stopped' });
    }
    if (root === 'computers') {
      if (kind && id === 'stop') running.delete(kind);
      if (kind && id === 'ensure') {
        running.set(kind, JSON.parse((await buffer(request)).toString()).spaceId);
        return send(200, { result: 'started' });
      }
      if (kind) return send(200, { exists: true, running: running.has(kind) });
      return send(
        200,
        [...running].map(([assistantId, spaceId]) => ({ assistantId, spaceId, running: true })),
      );
    }
    if (!kind)
      return send(
        200,
        [...volumes.keys()].map((name) => ({ kind: name.split('/')[0], id: name.split('/')[1] })),
      );
    const name = `${kind}/${id}`;
    const volume = volumes.get(name);
    const fault = wrong.get(name);
    if (action === 'content') {
      if (!volume) return send(404, { error: 'gone', message: 'It has no files' });
      if (fault === 'refused') return send(503, { error: 'image', message: 'The computer image is missing' });
      response.writeHead(200);
      if (fault === 'breaks') return void response.write(volume.files.subarray(0, 3), () => response.destroy());
      if (fault === 'hangs') return void response.write(volume.files.subarray(0, 3));
      return void response.end(volume.files);
    }
    if (fault === 'loadHangs' && action === 'loaded') return;
    const body = await buffer(request);
    if (fault === action || (fault === 'load' && action === 'loaded'))
      return send(502, { error: 'docker', message: 'It broke off' });
    if (action === 'loaded') volumes.set(name, { files: volume?.files ?? Buffer.alloc(0), loaded: body });
    if (action === 'swap' && volume?.loaded) volumes.set(name, { files: volume.loaded, loaded: null });
    if (action === 'discard' && volume) volume.loaded = null;
    send(204);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    volumes,
    wrong,
    state,
    running,
    managed,
    put: (name: string, text: string) => volumes.set(name, { files: Buffer.from(text), loaded: null }),
    text: (name: string) => volumes.get(name)?.files.toString(),
    config: {
      COMPUTERS_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
      COMPUTERS_SECRET: VOLUMES_SECRET,
    },
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}
