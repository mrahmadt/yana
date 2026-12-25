import { randomUUID } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { computers, MAX_TAKEN_BYTES } from './computers';
import { docker } from './docker';
import { handler } from './main';
import { computerName, installationOf } from './names';

// One file of a computer, against the real Docker, as docker.test.ts.
const on = process.env.COMPUTERS_DOCKER_TEST === '1';
const socket = (process.env.DOCKER_HOST ?? 'unix:///var/run/docker.sock').replace('unix://', '');

describe.runIf(on)('taking a file of a computer', { timeout: 180_000 }, () => {
  const secret = `test-${randomUUID()}-${randomUUID()}`;
  const api = docker(socket);
  const service = computers(api, installationOf(secret));
  const server = http.createServer(handler(service, secret));
  const [id, space] = [randomUUID(), randomUUID()];
  const sh = (command: string, user = 'yana') => api.exec(computerName(id), ['sh', '-c', command], { user });
  const url = (path: string) => {
    const { port } = server.address() as AddressInfo;
    return `http://127.0.0.1:${port}/computers/${id}/content?path=${encodeURIComponent(path)}`;
  };
  const headers = { authorization: `Bearer ${secret}` };
  const refused = async (path: string) => {
    const answer = await fetch(url(path), { headers });
    expect(answer.status).toBe(422);
    return ((await answer.json()) as { error: string; message: string }).message;
  };

  beforeAll(async () => {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    await service.ensure(id, { spaceId: space, cpus: 1, memoryGb: 1, timeZone: 'Asia/Riyadh' });
  }, 180_000);
  afterAll(async () => {
    server.close();
    await service.remove(id).catch(() => {});
    await service.removeSpace(space).catch(() => {});
  });

  it('gives the bytes of a file of the home and of the shared folder', async () => {
    await sh(`head -c ${MAX_TAKEN_BYTES} /dev/urandom > ~/big; printf 'سطر\\n\\0' > "/shared/ملف 1.txt"; : > ~/empty`);
    const sum = (await sh('sha256sum < ~/big')).output.slice(0, 64);
    const big = Buffer.from(await (await fetch(url('/home/yana/big'), { headers })).arrayBuffer());
    const { createHash } = await import('node:crypto');
    expect(createHash('sha256').update(big).digest('hex')).toBe(sum);
    expect(await (await fetch(url('/shared/ملف 1.txt'), { headers })).text()).toBe('سطر\n\0');
    expect((await (await fetch(url('/home/yana/empty'), { headers })).arrayBuffer()).byteLength).toBe(0);
  });

  it('refuses what is not an ordinary file there, and says why', async () => {
    await sh(
      `cd ~; mkdir -p folder; ln -sf /etc/passwd link; mkfifo pipe; head -c ${MAX_TAKEN_BYTES + 1} /dev/zero > large; echo x > closed; chmod 000 closed`,
    );
    expect(await refused('/home/yana/nothing')).toContain('does not exist');
    expect(await refused('/home/yana/folder')).toContain('is a folder');
    expect(await refused('/home/yana/pipe')).toContain('not an ordinary file');
    expect(await refused('/dev/zero')).toContain('not an ordinary file');
    for (const path of ['/etc/passwd', '/home/yana/link', '/home/yana/../../etc/passwd'])
      expect(await refused(path)).toContain('outside your home');
    expect(await refused('/home/yana/large')).toContain('at most 100 MB');
    expect(await refused('/home/yana/closed')).toContain('Permission denied');
    expect((await fetch(url('relative'), { headers })).status).toBe(400);
    expect((await fetch(url('/home/yana/big'))).status).toBe(401);
  });

  it('ends the read when its caller leaves', async () => {
    const reading = async () => (await sh('pgrep -cf "[p]ython3 -I -c"')).output.trim();
    const request = http.get(url('/home/yana/big'), { headers });
    request.on('error', () => {});
    await new Promise<void>((resolve) =>
      request.on('response', (response) =>
        response.once('data', () => {
          response.pause();
          resolve();
        }),
      ),
    );
    request.destroy();
    await vi.waitFor(async () => expect(await reading()).toBe('0'), { timeout: 20_000, interval: 300 });
  });

  it('says that the computer is asleep', async () => {
    await service.stop(id);
    const answer = await fetch(url('/home/yana/big'), { headers });
    expect([answer.status, ((await answer.json()) as { error: string }).error]).toEqual([409, 'asleep']);
  });
});
