import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { computers } from './computers';
import { docker } from './docker';
import { computerName, installationOf } from './names';

// Yana's copies on a computer, against the real Docker, as docker.test.ts.
const on = process.env.COMPUTERS_DOCKER_TEST === '1';
const socket = (process.env.DOCKER_HOST ?? 'unix:///var/run/docker.sock').replace('unix://', '');

describe.runIf(on)('putting a copy on a computer', { timeout: 180_000 }, () => {
  const api = docker(socket);
  const service = computers(api, installationOf(`test-${randomUUID()}-${randomUUID()}`));
  const [id, space] = [randomUUID(), randomUUID()];
  const sh = async (command: string) =>
    (await api.exec(computerName(id), ['sh', '-c', command], { user: 'yana' })).output.trim();
  const give = (name: string, content: Buffer, old = '') =>
    service.give(id, { name, old, size: content.length }, Readable.from([content]));

  beforeAll(async () => {
    await service.ensure(id, { spaceId: space, cpus: 1, memoryGb: 1, timeZone: 'Asia/Riyadh' });
  }, 180_000);
  afterAll(async () => {
    await service.remove(id).catch(() => {});
    await service.removeSpace(space).catch(() => {});
  }, 60_000);

  it('puts the same bytes there, read-only, also of 100 MB', async () => {
    const big = Buffer.alloc(100 * 1024 * 1024, 'yana');
    const parts = Readable.from(
      (function* () {
        for (let at = 0; at < big.length; at += 65_536) yield big.subarray(at, at + 65_536);
      })(),
    );
    expect(await service.give(id, { name: 'عقد 1.bin', old: '', size: big.length }, parts)).toEqual({
      name: 'عقد 1.bin',
    });
    const { createHash } = await import('node:crypto');
    expect(await sh('sha256sum < "$HOME/Files/عقد 1.bin"')).toContain(createHash('sha256').update(big).digest('hex'));
    expect(await sh('stat -c "%a %U" "$HOME/Files/عقد 1.bin"')).toBe('444 yana');
    expect(await give('empty.txt', Buffer.alloc(0))).toEqual({ name: 'empty.txt' });
  });

  it('takes the place of its own copy only, never of the assistant’s work', async () => {
    await give('a.txt', Buffer.from('one'));
    expect(await give('b.txt', Buffer.from('two'), 'a.txt')).toEqual({ name: 'b.txt' });
    await sh('echo mine > ~/Files/c.txt');
    expect(await give('c.txt', Buffer.from('three'))).toEqual({ name: 'c (2).txt' });
    expect((await give(`${'ملف'.repeat(80)}.txt`, Buffer.from('long'))).name).toMatch(/\.txt$/);
    await service.drop(id, ['b.txt', 'c.txt', 'nothing.txt', '../.profile']);
    expect(await sh('cat ~/Files/c.txt; ls ~/Files/a.txt ~/Files/b.txt 2>/dev/null; ls ~/.profile')).toBe(
      'mine\n/home/yana/.profile',
    );
  });

  it('leaves nothing of a file that broke off', async () => {
    await sh('touch -d "1 hour ago" ~/Files/.yana-1');
    await give('after.txt', Buffer.from('x'));
    expect(await sh('ls -A ~/Files | grep -c "^.yana"')).toBe('0');
    const broken = Readable.from(
      (async function* () {
        yield Buffer.from('half');
        throw new Error('gone');
      })(),
    );
    await expect(service.give(id, { name: 'half.txt', old: '', size: 100 }, broken)).rejects.toThrow();
    await new Promise((resolve) => setTimeout(resolve, 1500));
    expect(await sh('ls -A ~/Files | grep -c "half\\|^.yana"')).toBe('0');
  });
});
