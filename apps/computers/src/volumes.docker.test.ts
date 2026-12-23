import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { Readable, Transform } from 'node:stream';
import { buffer } from 'node:stream/consumers';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { computers } from './computers';
import { docker } from './docker';
import { handler } from './main';
import { computerName, IMAGE, installationOf, LABEL } from './names';
import { volumes } from './volumes';

// Against the real Docker, as docker.test.ts.
const on = process.env.COMPUTERS_DOCKER_TEST === '1';
const socket = (process.env.DOCKER_HOST ?? 'unix:///var/run/docker.sock').replace('unix://', '');

// How often a home is copied while programs write in it.
const ROUNDS = Number(process.env.COMPUTERS_COPY_ROUNDS ?? 4);

describe.runIf(on)('the files of computers on the real Docker', { timeout: 600_000 }, () => {
  const api = docker(socket);
  const installation = installationOf(`test-${randomUUID()}`);
  const service = computers(api, installation);
  const folders = volumes(api, installation);
  const secret = 's'.repeat(32);
  const space = randomUUID();
  const a = randomUUID();
  const spec = { spaceId: space, cpus: 1, memoryGb: 1, timeZone: 'UTC' };
  const server = http.createServer(handler(service, secret, folders));
  let url: string;
  const inA = async (script: string) => {
    const { code, output } = await api.exec(computerName(a), ['bash', '-c', script]);
    expect(code, output).toBe(0);
    return output;
  };
  // What the tests made: kind, rights, owner, links, size, target and name; the sums; and the shared folder's rights.
  // The rest of a home changes with each start.
  const picture = () =>
    inA(`cd /home/yana && ls -d later 2>/dev/null; all=(.mine ./-dash empty تقرير* $'new\\nline' private hard abs dangling run of-root) &&
      find "\${all[@]}" -printf '%y %m %U:%G %n %s %l %p\\n' && find "\${all[@]}" -type f -print0 | xargs -0 sha256sum;
      getfacl -Rn /shared 2>/dev/null; stat -c '%a %u %g' /home/yana /shared`);
  const call = (method: string, path: string, body?: Readable) =>
    new Promise<http.IncomingMessage>((resolve, reject) => {
      const req = http.request(`${url}${path}`, { method, headers: { authorization: `Bearer ${secret}` } }, resolve);
      req.on('error', reject);
      if (body) body.on('error', (error) => req.destroy(error)).pipe(req);
      else req.end();
    });
  const status = async (method: string, path: string, body?: Readable) => {
    const answer = await call(method, path, body);
    answer.resume();
    return answer.statusCode;
  };
  const helpers = () =>
    api.call<unknown[]>(
      'GET',
      `/containers/json?all=1&filters=${encodeURIComponent(JSON.stringify({ label: [`${LABEL.installation}=${installation}`, LABEL.helper] }))}`,
    );
  const home = `/volumes/home/${a}`;
  const shared = `/volumes/shared/${space}`;

  beforeAll(async () => {
    server.requestTimeout = 0;
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await service.ensure(a, spec);
  }, 120_000);
  afterAll(async () => {
    server.close();
    await service.remove(a).catch(() => {});
    await service.removeSpace(space).catch(() => {});
  }, 120_000);

  it('come out and go back equal, with rights, owners, links and any name', async () => {
    await inA(`cd /home/yana && mkdir -p .mine/deep empty && echo dot > .mine/deep/x && echo a > ./-dash &&
      echo b > 'تقرير نهائي.txt' && echo c > $'new\\nline' && printf p > private && chmod 600 private &&
      ln private hard && ln -s /etc/hosts abs && ln -s ../nowhere dangling && printf '#!/bin/sh' > run && chmod 755 run &&
      chown -h 1000:1000 .mine -R && echo root > of-root && mkdir /shared/sub && echo s > /shared/sub/s`);
    const was = await picture();
    expect(await folders.list()).toEqual(
      expect.arrayContaining([
        { kind: 'home', id: a },
        { kind: 'shared', id: space },
      ]),
    );
    const [first, second] = [
      await buffer(await call('GET', `${home}/content`)),
      await buffer(await call('GET', `${shared}/content`)),
    ];
    await inA('rm -rf /home/yana/.mine /home/yana/run; echo new > /home/yana/later; rm -rf /shared/sub');
    // Not under a computer that runs.
    expect(await status('PUT', `${home}/loaded`, Readable.from([first]))).toBe(409);
    await service.stop(a);
    expect(await status('PUT', `${home}/loaded`, Readable.from([first]))).toBe(204);
    expect(await status('PUT', `${shared}/loaded`, Readable.from([second]))).toBe(204);
    expect(await status('POST', `${home}/swap`)).toBe(204);
    expect(await status('POST', `${shared}/swap`)).toBe(204);
    // Nothing loaded: nothing happens.
    expect(await status('POST', `${home}/swap`)).toBe(204);
    await service.ensure(a, spec);
    expect(await picture()).toBe(was);
    expect(await helpers()).toEqual([]);
    // A change of places that broke off half-way goes on.
    await inA(`cd /home/yana && mkdir .yana-restore-moving && chmod --reference=. .yana-restore-moving &&
      mv .mine private ./-dash .yana-restore-moving/`);
    await service.stop(a);
    expect(await status('POST', `${home}/swap`)).toBe(204);
    await service.ensure(a, spec);
    expect(await picture()).toBe(was);
  });

  it('stay as they are when what comes in breaks off or is no archive', async () => {
    const was = await picture();
    const whole = await buffer(await call('GET', `${home}/content`));
    await service.stop(a);
    expect(await status('PUT', `${home}/loaded`, Readable.from([whole.subarray(0, whole.length / 2)]))).toBe(502);
    const broken = Readable.from(
      (async function* () {
        yield whole.subarray(0, 1000);
        throw new Error('gone');
      })(),
    );
    await expect(status('PUT', `${home}/loaded`, broken)).rejects.toThrow('gone');
    await expect.poll(helpers, { timeout: 20_000 }).toEqual([]);
    expect(await status('POST', `${home}/swap`)).toBe(204);
    // A caller that is silent for ever: the next call ends its copy instead of waiting for it.
    const silent = new Readable({ read() {} });
    silent.push(whole.subarray(0, 1000));
    const waiting = status('PUT', `${home}/loaded`, silent).catch(() => 'cut');
    await expect.poll(helpers, { timeout: 20_000 }).toHaveLength(1);
    await new Promise((resolve) => setTimeout(resolve, 3_000));
    expect(await status('POST', `${home}/discard`)).toBe(204);
    expect(await waiting).not.toBe(204);
    expect(await status('PUT', `${home}/loaded`, Readable.from([whole]))).toBe(204);
    expect(await status('POST', `${home}/discard`)).toBe(204);
    expect(await status('GET', `/volumes/home/${randomUUID()}/content`)).toBe(404);
    await service.ensure(a, spec);
    expect(await picture()).toBe(was);
  });

  it('come out whole while programs write, and a caller that leaves ends the copy', async () => {
    const writing = api.exec(
      computerName(a),
      [
        'bash',
        '-c',
        `mkdir -p /home/yana/busy && cd /home/yana/busy && end=$((SECONDS + ${ROUNDS * 60})) && while [ ! -e /tmp/enough ] && [ $SECONDS -lt $end ]; do sleep 0.05;
          for i in $(seq 40); do f=f$((RANDOM % 40)); head -c $((RANDOM * 4)) /dev/urandom >> $f; [ $((RANDOM % 2)) = 0 ] && truncate -s $((RANDOM * 2)) $f; [ $((RANDOM % 5)) = 0 ] && rm -f $f; done; done`,
      ],
      { timeoutMs: 1_800_000 },
    );
    writing.catch(() => undefined);
    for (let round = 0; round < ROUNDS; round += 1) {
      const started = Date.now();
      let bytes = 0;
      const answer = await call('GET', `${home}/content`);
      answer.on('data', (part) => {
        bytes += part.length;
      });
      const list = spawn('tar', ['-tzf', '-'], { stdio: ['pipe', 'ignore', 'pipe'] });
      answer.pipe(list.stdin);
      let said = '';
      list.stderr.on('data', (part) => {
        said += part;
      });
      const code = await new Promise((resolve) => list.on('close', resolve));
      expect([code, answer.complete, said]).toEqual([0, true, '']);
      console.log(`copy ${round + 1}: ${Math.round(bytes / 1e6)} MB in ${Math.round((Date.now() - started) / 1000)} s`);
    }
    await api.exec(computerName(a), ['touch', '/tmp/enough']);
    await writing;
    await inA('head -c 300000000 /dev/urandom > /home/yana/large');
    const leaves = await call('GET', `${home}/content`);
    await new Promise((resolve) => leaves.once('data', resolve));
    leaves.destroy();
    await expect.poll(helpers, { timeout: 20_000 }).toEqual([]);
  }, 1_800_000);

  it('take 2 GB out and in, slowly too, without holding it in memory', async () => {
    await inA('cd /home/yana && rm -rf busy && head -c 1700000000 /dev/urandom > larger');
    const other = randomUUID();
    let most = 0;
    const watch = setInterval(() => {
      most = Math.max(most, process.memoryUsage().rss);
    }, 200);
    const before = process.memoryUsage().rss;
    const started = Date.now();
    let bytes = 0;
    // From the one volume into a new one; a pause longer than the usual limits of a request in the middle.
    const paused = process.env.COMPUTERS_LONG_TEST === '1' ? 320_000 : 0;
    const slow = new Transform({
      transform(chunk, _encoding, done) {
        const half = bytes < 1e9 && bytes + chunk.length >= 1e9;
        bytes += chunk.length;
        if (half && paused) setTimeout(() => done(null, chunk), paused);
        else done(null, chunk);
      },
    });
    const answer = await call('GET', `${home}/content`);
    expect(await status('PUT', `/volumes/home/${other}/loaded`, answer.pipe(slow))).toBe(204);
    clearInterval(watch);
    console.log(
      `${Math.round(bytes / 1e6)} MB out and in at once: ${Math.round((Date.now() - started) / 1000)} s, memory +${Math.round((most - before) / 1e6)} MB`,
    );
    expect(most - before).toBeLessThan(400e6);
    await service.remove(other);
  }, 900_000);

  it('removes helpers that were left, not those of another installation', async () => {
    const make = async (mark: string) =>
      (
        await api.call<{ Id: string }>('POST', '/containers/create', {
          Image: IMAGE,
          Labels: { [LABEL.installation]: mark, [LABEL.helper]: 'home' },
        })
      ).Id;
    const mine = await make(installation);
    const other = await make('another');
    await folders.tidy();
    await expect(api.call('GET', `/containers/${mine}/json`)).rejects.toThrow();
    await api.call('GET', `/containers/${other}/json`);
    await api.call('DELETE', `/containers/${other}`);
  });
});
