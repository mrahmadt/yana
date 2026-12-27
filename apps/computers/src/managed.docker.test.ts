import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { expect, it } from 'vitest';
import { docker } from './docker';
import { managedStream } from './managed';
import { IMAGE, LABEL } from './names';

// A loopback-only relay fixture. No managed launch or firewall changes. Requires the local
// computer image and a compatible OpenBSD nc executable on the host.
it.runIf(process.env.MANAGED_RELAY_TEST === '1')(
  'passes HTTP through a real Docker exec and releases a held connection',
  async () => {
    const api = docker((process.env.DOCKER_HOST ?? 'unix:///var/run/docker.sock').replace('unix://', ''));
    const id = randomUUID();
    const name = `yana-plugin-${id}`;
    const route = { owner: 'test', plugin: 'probe', image: `ghcr.io/example/probe@sha256:${'a'.repeat(64)}` };
    const server = `import socket
s=socket.socket()
s.bind(('127.0.0.1',8080))
s.listen()
open('/tmp/ready','w').close()
c,_=s.accept()
assert c.recv(4096).startswith(b'GET /mcp ')
c.sendall(b'HTTP/1.1 200 OK\\r\\nContent-Type: text/event-stream\\r\\n\\r\\n')
c.settimeout(10)
assert not c.recv(1)
open('/tmp/closed','w').close()
import time
time.sleep(30)`;
    await api.call('POST', `/containers/create?name=${name}`, {
      Image: IMAGE,
      Entrypoint: ['python3', '-c', server],
      User: '10001:10001',
      Labels: {
        [LABEL.installation]: id,
        'yana.managed': id,
        'yana.managed.image': route.image,
        'yana.managed.port': '8080',
        'yana.owner': route.owner,
        'yana.plugin': route.plugin,
      },
      HostConfig: {
        NetworkMode: 'none',
        ReadonlyRootfs: true,
        CapDrop: ['ALL'],
        Tmpfs: { '/tmp': 'rw,nosuid,nodev,noexec,size=1m' },
        Binds: ['/usr/bin/nc:/usr/local/bin/nc:ro'],
      },
    });
    const exists = async (file: string) => {
      for (let i = 0; i < 15; i++) {
        if ((await api.exec(name, ['test', '-e', file], { user: '10001:10001' })).code === 0) return true;
        await delay(75);
      }
      return false;
    };
    try {
      await api.call('POST', `/containers/${name}/start`);
      expect(await exists('/tmp/ready')).toBe(true);
      const stream = await managedStream(api, id)(id, route);
      try {
        stream.write('GET /mcp HTTP/1.1\r\nHost: 127.0.0.1:8080\r\n\r\n');
        const [chunk] = await once(stream, 'data', { signal: AbortSignal.timeout(5000) });
        expect(chunk.toString()).toContain('HTTP/1.1 200 OK');
      } finally {
        stream.destroy();
      }
      expect(await exists('/tmp/closed')).toBe(true);
    } finally {
      await api.call('DELETE', `/containers/${name}?force=1&v=1`);
    }
  },
);
