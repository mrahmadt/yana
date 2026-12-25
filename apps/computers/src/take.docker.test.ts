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
  }, 60_000);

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

  it('gives the person a file of any size', async () => {
    const size = 300 * 1024 ** 2;
    await sh(`head -c ${size} /dev/urandom > ~/huge`);
    const sum = (await sh('sha256sum < ~/huge')).output.slice(0, 64);
    const { createHash } = await import('node:crypto');
    const hash = createHash('sha256');
    const answer = await fetch(`${url('/home/yana/huge')}&whole=1`, { headers });
    expect(answer.headers.get('content-length')).toBe(String(size));
    for await (const part of answer.body as unknown as AsyncIterable<Uint8Array>) hash.update(part);
    expect(hash.digest('hex')).toBe(sum);
    const outside = await fetch(`${url('/etc/passwd')}&whole=1`, { headers });
    expect(outside.status).toBe(422);
    await sh('rm ~/huge');
  });

  it('lists the newest files, without what programs keep, in a large home too', async () => {
    await sh(`rm -rf ~/* /shared/*; mkdir -p ~/many ~/app/node_modules/x ~/env/lib ~/.hidden ~/Downloads
      cd ~/many; python3 -c 'import os
for i in range(200):
    os.mkdir(str(i))
    for j in range(100): open(f"{i}/{j}", "w").close()'
      touch ~/app/node_modules/x/a ~/env/pyvenv.cfg ~/env/lib/b ~/.hidden/c ~/.d ~/Downloads/film.mp4.crdownload; ln -s /etc/passwd ~/link
      mkdir ~/Files; echo x > ~/Files/copy.pdf; chmod 444 ~/Files/copy.pdf
      printf abc > "/shared/ملف.txt"; sleep 0.1; printf 12345 > ~/Downloads/report.pdf; touch -d 2001-01-01 ~/Downloads/report.pdf`);
    const { port } = server.address() as AddressInfo;
    const began = Date.now();
    const answer = await fetch(`http://127.0.0.1:${port}/computers/${id}/recent`, { headers });
    const took = Date.now() - began;
    const { files, partial } = (await answer.json()) as Awaited<ReturnType<typeof service.recent>>;
    console.log(`20,000 files listed in ${took} ms`);
    expect([partial, files.length]).toEqual([false, 30]);
    expect(files.slice(0, 2)).toMatchObject([
      { path: '/home/yana/Downloads/report.pdf', size: 5 },
      { path: '/shared/ملف.txt', size: 3 },
    ]);
    expect(Math.abs((files[0]?.changed ?? 0) - Date.now())).toBeLessThan(60_000);
    expect(files.slice(2).every(({ path }) => path.startsWith('/home/yana/many/'))).toBe(true);
  });

  it('ends the read when its caller leaves', async () => {
    const reading = async () => (await sh('pgrep -cf "[p]ython3 -I -c"')).output.trim();
    await sh(`head -c ${MAX_TAKEN_BYTES} /dev/zero > ~/big`);
    const request = http.get(`${url('/home/yana/big')}&whole=1`, { headers });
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
