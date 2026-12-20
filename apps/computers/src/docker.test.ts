import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { computers } from './computers';
import { docker } from './docker';
import { computerName, homeVolume, installationOf, networkName, sharedVolume } from './names';

// Against the real Docker of this machine, with the yana-computer:local image built. Run with
//   COMPUTERS_DOCKER_TEST=1 DOCKER_HOST=unix:///run/user/1000/docker.sock pnpm vitest run --project computers
const on = process.env.COMPUTERS_DOCKER_TEST === '1';
const socket = (process.env.DOCKER_HOST ?? 'unix:///var/run/docker.sock').replace('unix://', '');

describe.runIf(on)('computers on the real Docker', { timeout: 180_000 }, () => {
  const api = docker(socket);
  const service = computers(api, installationOf(`test-${randomUUID()}`));
  const space = randomUUID();
  const a = randomUUID();
  const b = randomUUID();
  const spec = { spaceId: space, cpus: 1, memoryGb: 1, timeZone: 'Asia/Riyadh' };

  afterAll(async () => {
    await service.remove(a).catch(() => {});
    await service.remove(b).catch(() => {});
    await service.removeSpace(space).catch(() => {});
  });

  it('makes, stops, starts and removes a computer', async () => {
    const started = Date.now();
    await service.ensure(a, spec);
    console.log(`made and ready in ${Date.now() - started} ms`);
    expect(await service.one(a)).toEqual({ exists: true, running: true });
    const zone = await api.exec(computerName(a), ['date', '+%Z']);
    expect(zone.output.trim()).toBe('+03');
    const user = await api.exec(computerName(a), ['sudo', 'id', '-un'], { user: 'yana' });
    expect(user.output.trim()).toBe('root');
    await api.exec(computerName(a), ['sh', '-c', 'echo kept > /home/yana/kept.txt'], { user: 'yana' });
    await api.exec(computerName(a), ['sudo', 'touch', '/usr/local/bin/installed-with-sudo'], { user: 'yana' });

    await service.stop(a);
    expect(await service.one(a)).toEqual({ exists: true, running: false });
    expect((await service.list()).find((each) => each.assistantId === a)?.running).toBe(false);

    // A new size is applied to the same computer: its home and what sudo installed stay.
    expect(await service.ensure(a, { ...spec, memoryGb: 1.5 })).toBe('started');
    expect((await api.exec(computerName(a), ['cat', '/home/yana/kept.txt'])).output.trim()).toBe('kept');
    expect((await api.exec(computerName(a), ['test', '-e', '/usr/local/bin/installed-with-sudo'])).code).toBe(0);
    const memory = await api.exec(computerName(a), ['cat', '/sys/fs/cgroup/memory.max']);
    expect(memory.output.trim()).toBe(String(1.5 * 1024 ** 3));
  });

  it('keeps two computers apart and shares the space folder', async () => {
    await service.ensure(b, spec);
    const ip = (await api.exec(computerName(a), ['hostname', '-i'])).output.trim();
    await api.exec(
      computerName(a),
      [
        'sh',
        '-c',
        'cd /tmp && echo ok > index.html && (busybox httpd -p 8000 2>/dev/null || python3 -m http.server 8000 >/dev/null 2>&1 &)',
      ],
      { user: 'yana' },
    );
    await new Promise((resolve) => setTimeout(resolve, 1000));
    const self = await api.exec(computerName(a), ['curl', '-s', '-m', '3', `http://${ip}:8000/index.html`]);
    expect(self.output.trim()).toBe('ok');
    const other = await api.exec(computerName(b), ['curl', '-s', '-m', '3', `http://${ip}:8000/index.html`]);
    expect(other.code).not.toBe(0);
    const out = await api.exec(computerName(b), [
      'curl',
      '-s',
      '-o',
      '/dev/null',
      '-w',
      '%{http_code}',
      '-m',
      '10',
      'https://example.com/',
    ]);
    expect(out.output).toBe('200');

    await api.exec(computerName(a), ['sudo', 'sh', '-c', 'echo from-a > /shared/note.txt'], { user: 'yana' });
    const edit = await api.exec(
      computerName(b),
      ['sh', '-c', 'echo from-b >> /shared/note.txt && cat /shared/note.txt'],
      { user: 'yana' },
    );
    expect(edit.output.trim()).toBe('from-a\nfrom-b');
  });

  it('removes everything of an assistant, then the space folder', async () => {
    await service.remove(a);
    await service.remove(b);
    expect(await service.one(a)).toEqual({ exists: false, running: false });
    for (const [kind, name] of [
      ['networks', networkName(a)],
      ['volumes', homeVolume(a)],
    ] as const)
      await expect(api.call('GET', `/${kind}/${name}`)).rejects.toMatchObject({ status: 404 });
    await service.removeSpace(space);
    await expect(api.call('GET', `/volumes/${sharedVolume(space)}`)).rejects.toMatchObject({ status: 404 });
  });

  it('never touches what another installation made', async () => {
    const other = computers(api, installationOf(`other-${randomUUID()}`));
    const id = randomUUID();
    const place = randomUUID();
    await service.ensure(id, { ...spec, spaceId: place });
    await expect(other.remove(id)).rejects.toMatchObject({ code: 'not-ours' });
    await expect(other.removeSpace(place)).rejects.toMatchObject({ code: 'not-ours' });
    await service.remove(id);
    await service.removeSpace(place);
  });
});
