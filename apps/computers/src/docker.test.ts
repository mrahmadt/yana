import { randomUUID } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { computers } from './computers';
import { docker } from './docker';
import { streamUpgrade } from './main';
import { computerName, homeVolume, installationOf, networkName, sharedVolume } from './names';
import { proveRestricted } from './restricted';
import type { CardDetail, DateFormat } from './secret';

// Against the real Docker of this machine, with the yana-computer:local image built. Run with
//   COMPUTERS_DOCKER_TEST=1 DOCKER_HOST=unix:///run/user/1000/docker.sock pnpm vitest run --project computers
const on = process.env.COMPUTERS_DOCKER_TEST === '1';
const socket = (process.env.DOCKER_HOST ?? 'unix:///var/run/docker.sock').replace('unix://', '');

describe.runIf(on)('computers on the real Docker', { timeout: 180_000 }, () => {
  const api = docker(socket);
  const installation = installationOf(`test-${randomUUID()}`);
  const service = computers(api, installation, undefined, { httpSecrets: true });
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

  // On a server with rootful Docker: COMPUTERS_NETWORK_TEST=restricted with the rules of scripts/restrict-computers.sh,
  // reached without them.
  const expected = process.env.COMPUTERS_NETWORK_TEST;
  it.runIf(expected)(
    'proves whether the server keeps computers off its network, and leaves nothing behind',
    async () => {
      const started = Date.now();
      expect(await proveRestricted(api, installation)).toBe(expected);
      console.log(`proof in ${Date.now() - started} ms`);
      const filters = encodeURIComponent(JSON.stringify({ name: ['yana-proof-'] }));
      expect(await api.call('GET', `/containers/json?all=1&filters=${filters}`)).toEqual([]);
      expect(await api.call('GET', `/networks?filters=${filters}`)).toEqual([]);
    },
  );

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

  it('goes on with a command as a background job: its end, its output, Stop, and what a restart loses', async () => {
    await service.ensure(a, spec);
    const run = (command: string, timeoutSeconds = 1) => {
      const runId = randomUUID();
      return service
        .run(a, {
          runId,
          command,
          cwd: '/home/yana',
          timeoutSeconds,
          timeZone: 'UTC',
          job: true,
          env: { WORD: 'kept' },
        })
        .then((result) => ({ ...result, runId }));
    };
    const jobs = async (op: 'state' | 'read' | 'stop' | 'remove', ...ids: string[]) => service.jobs(a, { op, ids });
    const until = async (id: string, state: string) => {
      for (let i = 0; i < 160; i++) {
        const [one] = (await jobs('state', id)).jobs;
        if (one?.state === state) return one;
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
      throw new Error(`It is not ${state}`);
    };
    // Done in its time: a command as any other, with nothing kept.
    const quick = await run('echo hi; exit 3', 20);
    expect(quick).toMatchObject({ code: 3, ended: 'done', output: 'hi\n' });
    expect((await jobs('state', quick.runId)).jobs[0]?.state).toBe('lost');

    const slow = await run('echo start; sleep 20; echo "end $WORD"; exit 5');
    expect(slow).toMatchObject({ ended: 'running', output: 'start\n' });
    const stopped = await run('echo one; sudo sleep 401 & sleep 402');
    expect(stopped.ended).toBe('running');
    // The service that started them is gone: another one reads them.
    const other = computers(docker(socket), installation);
    expect(
      (await other.jobs(a, { op: 'state', ids: [slow.runId, stopped.runId] })).jobs.map((one) => one.state),
    ).toEqual(['running', 'running']);
    expect(await until(slow.runId, 'done')).toMatchObject({ code: 5 });
    expect(await jobs('read', slow.runId)).toMatchObject({
      jobs: [{ state: 'done', code: 5 }],
      output: 'start\nend kept\n',
    });
    await jobs('stop', stopped.runId);
    await until(stopped.runId, 'stopped');
    // The job is stopped when its shell has ended; what sudo started goes a moment later.
    const left = async () => (await run('pgrep -c -f "sleep 40[1-2]" || true', 20)).output.trim();
    await expect.poll(left, { timeout: 5_000, interval: 300 }).toBe('0');
    // Stop after its end changes nothing.
    await jobs('stop', slow.runId);
    expect((await jobs('state', slow.runId)).jobs[0]?.state).toBe('done');
    await jobs('remove', slow.runId, stopped.runId);
    expect((await jobs('state', slow.runId)).jobs[0]?.state).toBe('lost');

    const lost = await run('sleep 403');
    await service.stop(a);
    await expect(jobs('state', lost.runId)).rejects.toMatchObject({ code: 'asleep' });
    await service.ensure(a, spec);
    expect((await jobs('state', lost.runId)).jobs[0]?.state).toBe('lost');
  }, 120_000);

  it('runs commands: exit code, folder, time zone, sudo, time limit, Stop and long output', async () => {
    const run = (command: string, more: { cwd?: string; timeoutSeconds?: number } = {}, signal?: AbortSignal) =>
      service.run(
        a,
        { runId: randomUUID(), command, cwd: '/home/yana', timeoutSeconds: 30, timeZone: 'Asia/Riyadh', ...more },
        signal,
      );
    const first = await run('mkdir -p /tmp/w && cd /tmp/w && date +%Z && sudo id -un && echo oops >&2; exit 0');
    expect(first).toMatchObject({ code: 0, output: '+03\nroot\noops\n', ended: 'done' });
    expect(await run('cd /tmp/w; pwd; false')).toMatchObject({ code: 1, cwd: '/tmp/w' });
    // A program left running in the background does not hold the command open.
    const started = Date.now();
    expect((await run('sleep 120 >/dev/null 2>&1 & echo left')).output).toBe('left\n');
    expect(Date.now() - started).toBeLessThan(5000);
    await run('pkill -u yana -x sleep || true');

    const limited = await run('echo before; sudo sleep 301 & sleep 302', { timeoutSeconds: 2 });
    expect(limited).toMatchObject({ ended: 'timedout', output: 'before\n' });
    const stop = new AbortController();
    const stopping = run('echo go; sudo sleep 303; sleep 304', {}, stop.signal);
    await new Promise((resolve) => setTimeout(resolve, 1500));
    stop.abort();
    expect(await stopping).toMatchObject({ ended: 'stopped', output: 'go\n' });
    // Stop before the command began: it ends as it starts.
    const early = new AbortController();
    early.abort();
    expect(await run('sleep 305', {}, early.signal)).toMatchObject({ ended: 'stopped' });
    // Programs installed for yana are found; a shell killed outright still gives a result.
    const mine =
      'mkdir -p ~/.local/bin && printf "#!/bin/sh\\necho mine" > ~/.local/bin/mine && chmod +x ~/.local/bin/mine && mine';
    expect((await run(mine)).output).toBe('mine\n');
    expect(await run('kill -9 $$')).toMatchObject({ code: 137 });
    const flood = await run('head -c 60000000 /dev/zero | tr "\\0" x; sleep 30', { timeoutSeconds: 20 });
    expect(flood).toMatchObject({ ended: 'toolarge' });
    expect((await run('pgrep -c -f "sleep 30[1-4]" || true')).output.trim()).toBe('0');

    // The vault's variables: in this command's environment only, a value of several lines too.
    const env = { DEPLOY_TOKEN: 'tok_valueForThisCommand', MANY_LINES: 'one\ntwo "three"', HOME: '/root' };
    const withEnv = (command: string) =>
      service.run(a, { runId: randomUUID(), command, cwd: '/home/yana', timeoutSeconds: 30, timeZone: 'UTC', env });
    expect(
      (await withEnv('echo "$DEPLOY_TOKEN|$MANY_LINES|$HOME"; sudo sh -c \'echo "sudo:$DEPLOY_TOKEN"\'')).output,
    ).toBe('tok_valueForThisCommand|one\ntwo "three"|/home/yana\nsudo:\n');
    expect((await withEnv('sudo -E sh -c \'echo "$DEPLOY_TOKEN"\'')).output).toBe('tok_valueForThisCommand\n');
    expect((await run('echo "[$DEPLOY_TOKEN]"')).output).toBe('[]\n');
    // While it runs, the value is on no command line and in no file of the computer.
    const running = withEnv('sleep 4');
    await new Promise((resolve) => setTimeout(resolve, 1500));
    const looked = await run(
      'ps -eo args | grep -c "tok_valueFor[T]his"; sudo grep -rl "tok_valueFor[T]his" /tmp /home/yana /run 2>/dev/null | wc -l',
    );
    expect(looked.output).toBe('0\n0\n');
    await running;

    const long = await run('seq 1 300000');
    expect(long.outputBytes).toBe(1_988_895);
    expect(long.output).toMatch(/^1\n2\n[\s\S]*bytes left out[\s\S]*\n300000\n$/);
  });

  it('reads, writes, edits, lists and searches files, and shares /shared within the space', async () => {
    const file = (id: string, request: { op: string } & Record<string, unknown>) =>
      service.file(id, { cwd: '/home/yana', timeZone: 'UTC', ...request });
    const written = await file(a, { op: 'write', path: 'notes/plan.md', content: 'one\ntwo invoice\n' });
    expect(written).toMatchObject({ ok: true, created: true, path: '/home/yana/notes/plan.md' });
    expect(await file(a, { op: 'write', path: 'notes/plan.md', content: 'x' })).toMatchObject({ error: 'not-read' });
    const read = await file(a, { op: 'read', path: '~/notes/plan.md' });
    expect(read).toMatchObject({ kind: 'text', lines: '1\tone\n2\ttwo invoice', totalLines: 2 });
    const edited = await file(a, { op: 'edit', path: 'notes/plan.md', old: 'two', new: 'three', expect: read.version });
    expect(edited).toMatchObject({ ok: true, replaced: 1, line: 2 });
    expect(
      await file(a, { op: 'edit', path: 'notes/plan.md', old: 'one', new: '1', expect: read.version }),
    ).toMatchObject({
      error: 'changed',
    });
    expect((await file(a, { op: 'list', path: '~' })).entries).toContainEqual(
      expect.objectContaining({ name: 'notes', kind: 'folder' }),
    );
    expect((await file(a, { op: 'search', pattern: 'INVOICE' })).matches).toEqual([
      '/home/yana/notes/plan.md:2:three invoice',
    ]);
    // Windows line endings stay; one line longer than all the room gives its start; unreadable files beside matches.
    await api.exec(
      computerName(a),
      ['sh', '-c', "printf 'a\\r\\nb\\r\\n' > crlf.txt; head -c 300000 /dev/zero | tr '\\0' x > long.txt"],
      {
        user: 'yana',
      },
    );
    const crlf = await file(a, { op: 'read', path: 'crlf.txt' });
    await file(a, { op: 'edit', path: 'crlf.txt', old: 'a\nb', new: 'A\nB', expect: crlf.version });
    expect((await api.exec(computerName(a), ['od', '-c', '/home/yana/crlf.txt'])).output).toContain(
      'A  \\r  \\n   B  \\r  \\n',
    );
    const long = await file(a, { op: 'read', path: 'long.txt' });
    expect(long).toMatchObject({ to: 1, totalLines: 1, note: expect.stringContaining('300000 characters') });
    expect((await file(a, { op: 'search', pattern: '^root:', path: '/etc' })).matches).toContainEqual(
      expect.stringMatching(/^\/etc\/passwd:1:root:/),
    );
    expect(await file(a, { op: 'search', pattern: 'zzzz-none', path: '/etc' })).toMatchObject({
      ok: true,
      matches: [],
    });
    expect(await file(a, { op: 'search', pattern: '(' })).toMatchObject({ error: 'bad-pattern' });
    // A two-level listing shows the whole first level; dates carry the computer's offset.
    await api.exec(computerName(a), ['sh', '-c', 'mkdir -p big && cd big && seq 1 600 | xargs touch'], {
      user: 'yana',
    });
    const listed = await file(a, { op: 'list', path: '~', depth: 2 });
    expect(listed.entries).toContainEqual(expect.objectContaining({ name: 'notes', kind: 'folder' }));
    expect(listed.entries).toContainEqual(expect.objectContaining({ name: 'long.txt' }));
    expect(listed).toMatchObject({ more: true });
    expect((listed.entries as { modified: string }[])[0]?.modified).toMatch(/\+00:00$/);

    // The space's shared folder: written by one computer, read and changed by the other.
    await file(a, { op: 'write', path: '/shared/plan.md', content: 'from a\n' });
    const seen = await file(b, { op: 'read', path: '/shared/plan.md' });
    expect(seen).toMatchObject({ lines: '1\tfrom a' });
    expect(
      await file(b, { op: 'edit', path: '/shared/plan.md', old: 'a', new: 'b', expect: seen.version }),
    ).toMatchObject({
      ok: true,
    });
  });

  it('gives the screen passwords and a byte stream to the screen, through the screen route', async () => {
    await service.ensure(a, spec);
    // Chrome is not started with the computer: the person's view of the screen starts it.
    const chromes = async () =>
      Number((await api.exec(computerName(a), ['pgrep', '-c', '-x', 'chrome|chromium'])).output.trim());
    expect(await chromes()).toBe(0);
    const passwords = await service.screenPasswords(a);
    expect(passwords.control).toMatch(/^[A-Za-z0-9]{8}$/);
    expect(passwords.watch).not.toBe(passwords.control);
    const server = http.createServer((_req, res) => res.writeHead(404).end());
    server.on('upgrade', streamUpgrade(service, 's'.repeat(32)));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const greeting = await new Promise<string>((resolve, reject) => {
        const req = http.request({
          port: (server.address() as AddressInfo).port,
          host: '127.0.0.1',
          path: `/computers/${a}/screen`,
          headers: { authorization: `Bearer ${'s'.repeat(32)}`, connection: 'Upgrade', upgrade: 'yana-screen' },
        });
        req.on('upgrade', (_res, socket, head) => {
          let text = head.toString();
          if (text.length >= 12) return resolve(text);
          socket.on('data', (part: Buffer) => {
            text += part.toString();
            if (text.length >= 12) {
              socket.destroy();
              resolve(text);
            }
          });
        });
        req.on('response', (res) => reject(new Error(`answered ${res.statusCode}`)));
        req.on('error', reject);
        req.end();
      });
      // The VNC server's first words.
      expect(greeting.slice(0, 12)).toBe('RFB 003.008\n');
      await vi.waitFor(async () => expect(await chromes()).toBeGreaterThan(0), { timeout: 15_000, interval: 300 });
    } finally {
      server.close();
    }
  });

  it('runs a plugin’s program over the link, with its key, and ends it with the link', async () => {
    await service.ensure(a, spec);
    const server = http.createServer((_req, res) => res.writeHead(404).end());
    server.on('upgrade', streamUpgrade(service, 's'.repeat(32)));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const open = (program: object) =>
      new Promise<import('node:net').Socket>((resolve, reject) => {
        const req = http.request({
          port: (server.address() as AddressInfo).port,
          host: '127.0.0.1',
          path: `/computers/${a}/program`,
          headers: {
            authorization: `Bearer ${'s'.repeat(32)}`,
            connection: 'Upgrade',
            upgrade: 'yana-program',
            'x-yana-program': Buffer.from(JSON.stringify({ args: [], env: {}, timeZone: 'UTC', ...program })).toString(
              'base64',
            ),
          },
        });
        req.on('upgrade', (_res, socket, head) => {
          if (head.length) socket.unshift(head);
          resolve(socket);
        });
        req.on('response', (res) => reject(new Error(`answered ${res.statusCode}`)));
        req.on('error', reject);
        req.end();
      });
    // What it sends until `done` finds what it waits for.
    const until = (socket: import('node:net').Socket, done: string) =>
      new Promise<string>((resolve) => {
        let text = '';
        socket.on('data', (part) => {
          text += part;
          if (text.includes(done)) resolve(text);
        });
        socket.on('close', () => resolve(text));
      });
    const shown = async () => (await api.exec(computerName(a), ['ps', '-eo', 'args'])).output;
    try {
      const everything = await open({
        runner: 'npx',
        package: '@modelcontextprotocol/server-everything@2.5.0',
        env: { NOTES_KEY: 'key-12345' },
      });
      const ask = (id: number, method: string, params: object) =>
        everything.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
      ask(1, 'initialize', {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'x', version: '1' },
      });
      expect(await until(everything, '"id":1')).toContain('serverInfo');
      ask(2, 'tools/call', { name: 'get-env', arguments: {} });
      expect(await until(everything, '"id":2')).toContain('NOTES_KEY');
      expect(await shown()).toContain('server-everything');
      expect(await shown()).not.toContain('key-12345');
      everything.destroy();

      // One that does not end when its input closes is ended too, with all it started.
      const lasting = await open({ runner: 'npx', package: 'serve@14.2.5', args: ['-l', '4555'] });
      await expect.poll(shown, { timeout: 60_000, interval: 500 }).toContain('-l 4555');
      lasting.destroy();
      await expect.poll(shown, { timeout: 15_000, interval: 500 }).not.toContain('-l 4555');
      expect(await shown()).not.toContain('server-everything');

      const time = await open({ runner: 'uvx', package: 'mcp-server-time@2026.12.18' });
      time.write(
        `${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'x', version: '1' } } })}\n`,
      );
      expect(await until(time, '"id":1')).toContain('serverInfo');
      time.destroy();

      // One that cannot start says why.
      const missing = await until(await open({ runner: 'uvx', package: 'yana-has-no-such-package@1.0.0' }), 'ended');
      expect(JSON.parse(missing.trim())).toMatchObject({ yana: 'ended', said: expect.stringContaining('no-such') });
      await expect(open({ runner: 'npx', package: 'serve@latest' })).rejects.toThrow('answered 400');
    } finally {
      server.close();
    }
  });

  it('opens an app for the person, and brings back one that is minimized', async () => {
    await service.ensure(a, spec);
    const shown = async (...command: string[]) =>
      (await api.exec(computerName(a), ['xdotool', ...command], { user: 'yana', env: ['DISPLAY=:1'] })).output.trim();
    const front = async (name: string) =>
      (await shown('search', '--class', name)).split('\n').includes(await shown('getactivewindow'));
    const browser = '^(google-chrome|chromium)';
    for (const [app, name] of [
      ['terminal', '^xterm$'],
      ['files', '^pcmanfm$'],
      ['editor', '^mousepad$'],
      ['browser', browser],
    ] as const) {
      await service.openApp(a, app);
      expect([app, await front(name)]).toEqual([app, true]);
    }
    await shown('search', '--onlyvisible', '--class', '^mousepad$', 'windowminimize');
    await service.openApp(a, 'editor');
    expect(await front('^mousepad$')).toBe(true);
    expect((await api.exec(computerName(a), ['pgrep', '-c', '-x', 'mousepad'])).output.trim()).toBe('1');
    // The browser that the person closed opens again, also at once.
    await service.openApp(a, 'browser');
    await shown('key', 'alt+F4');
    await service.openApp(a, 'browser');
    expect(await front(browser)).toBe(true);
  });

  // Before the next test, which opens a window on this computer.
  it('shows its background while no app is open', async () => {
    await service.ensure(b, spec);
    const corner = 'DISPLAY=:1 scrot -o /tmp/s.png && convert /tmp/s.png -format "%[hex:p{2,2}]" info:';
    await expect
      .poll(async () => (await api.exec(computerName(b), ['sh', '-c', corner], { user: 'yana' })).output, {
        timeout: 15_000,
      })
      .toMatch(/^0F2E4D/);
  });

  it('pictures the screen, and types on it, Arabic too', async () => {
    await service.ensure(a, spec);
    const look = await service.screenAct(a, { actions: [] });
    expect(look).toMatchObject({ ok: true, width: 1280, height: 800 });
    expect(Buffer.from(String(look.picture), 'base64').subarray(1, 4).toString()).toBe('PNG');
    // A terminal opened by a command shows on the screen; what is typed in it runs.
    const run = (command: string) =>
      service.run(a, { runId: randomUUID(), command, cwd: '/home/yana', timeoutSeconds: 30, timeZone: 'UTC' });
    await run('(setsid xterm -geometry 80x10+0+0 >/dev/null 2>&1 &); sleep 2');
    const typed = await service.screenAct(a, {
      actions: [
        { action: 'click', x: 100, y: 60 },
        { action: 'type', text: 'echo مرحبا hello > ~/typed.txt' },
        { action: 'key', key: 'Return' },
      ],
    });
    expect(typed).toMatchObject({ ok: true });
    expect((await run('sleep 1; cat ~/typed.txt')).output).toBe('مرحبا hello\n');
    expect(await service.screenAct(a, { actions: [{ action: 'shout' }] })).toMatchObject({
      ok: false,
      message: 'Unknown action: shout',
    });
    // A program the assistant opened before it first looked stays in front: Chrome is not started over it.
    await service.ensure(b, spec);
    await service.run(b, {
      runId: randomUUID(),
      command: '(setsid xterm >/dev/null 2>&1 &); sleep 2',
      cwd: '/home/yana',
      timeoutSeconds: 30,
      timeZone: 'UTC',
    });
    const own = await service.screenAct(b, { actions: [] });
    expect(own).toMatchObject({ ok: true, title: expect.stringContaining('yana@') });
    expect((await api.exec(computerName(b), ['pgrep', '-c', '-x', 'chrome|chromium'])).output.trim()).toBe('0');
  });

  it('opens, reads and acts on a page in the computer’s Chrome, and starts Chrome again when it was closed', async () => {
    await service.ensure(a, spec);
    const run = (command: string) =>
      service.run(a, { runId: randomUUID(), command, cwd: '/home/yana', timeoutSeconds: 30, timeZone: 'UTC' });
    const form = `<meta charset="utf-8"><title>Order</title><h1>Pizza</h1><p>Choose your pizza.</p><form action="/done.html">
      <label>Name <input name=name></label><label>Password <input type=password name=pw></label>
      <select name=size><option>Small<option selected>Medium</select><label><input type=checkbox name=bacon> Bacon</label>
      <button>Send</button></form>`;
    await run(
      `mkdir -p ~/site && cat > ~/site/index.html <<'EOF'\n${form}\nEOF\necho '<title>Done</title>Thanks' > ~/site/done.html; (setsid python3 -m http.server 8765 -d ~/site >/dev/null 2>&1 &); sleep 1`,
    );
    const opened = await service.browser(a, { tool: 'open', url: 'http://127.0.0.1:8765/' });
    expect(opened).toMatchObject({ ok: true, url: 'http://127.0.0.1:8765/', title: 'Order' });
    expect(opened.page).toContain('Choose your pizza.');
    const ref = (name: string) => new RegExp(`"${name}"[^\\n]*ref=(e\\d+)`).exec(opened.page ?? '')?.[1] ?? 'e0';
    const size = /combobox[^\n]*ref=(e\d+)/.exec(opened.page ?? '')?.[1] ?? 'e0';
    const filled = await service.browser(a, {
      tool: 'act',
      steps: [
        { kind: 'fill', ref: ref('Name'), text: 'علي Ali' },
        { kind: 'fill', ref: ref('Password'), text: 'hunter2' },
        { kind: 'fill', ref: size, text: 'Small' },
        { kind: 'click', ref: ref('Bacon') },
      ],
    });
    expect(filled).toMatchObject({ ok: true, completed: 4 });
    expect(filled.targets?.[1]).toEqual({ role: 'textbox', name: 'Password', secret: true });
    expect(filled.page).toContain('علي Ali');
    expect(filled.page).not.toContain('hunter2');
    expect(filled.page).toContain('(selected)');
    const sent = await service.browser(a, { tool: 'act', steps: [{ kind: 'click', ref: ref('Send') }] });
    expect(sent).toMatchObject({ ok: true, title: 'Done' });
    expect(sent.url).toContain('name=%D8%B9%D9%84%D9%8A+Ali');
    expect(sent.url).toContain('size=Small');
    expect(sent.url).toContain('bacon=on');
    // The old page's numbers are refused, with nothing done.
    expect(await service.browser(a, { tool: 'act', steps: [{ kind: 'click', ref: ref('Send') }] })).toMatchObject({
      ok: false,
      completed: 0,
      uncertain: false,
    });
    expect(await service.browser(a, { tool: 'open', url: 'file:///etc/passwd' })).toMatchObject({ ok: false });
    // Closed for certain before the next call, however long it takes to end.
    const closed = await run(
      'pkill -x chrome || pkill -x chromium; for i in $(seq 100); do pgrep -x "chrome|chromium" >/dev/null || break; sleep 0.2; done; pgrep -cx "chrome|chromium"',
    );
    expect(closed.output.trim()).toBe('0');
    expect(await service.browser(a, { tool: 'open', url: 'http://127.0.0.1:8765/done.html' })).toMatchObject({
      ok: true,
      started: true,
      title: 'Done',
    }); // A Chrome that nothing has used for a while is closed, as its own Quit does: not while it downloads, and its
    // tabs open again at its next start.
    const chromes = async () =>
      (await api.exec(computerName(a), ['pgrep', '-c', '-r', 'R,S,D,T,I', '-x', 'chrome|chromium'])).output.trim();
    await run('mkdir -p ~/Downloads && touch ~/Downloads/big.zip.crdownload');
    expect(await service.closeBrowser(a)).toEqual({ closed: false, downloading: true });
    expect(await chromes()).not.toBe('0');
    // A part left by a download that was cut off does not keep Chrome open.
    await run('touch -d "10 minutes ago" ~/Downloads/big.zip.crdownload');
    expect(await service.closeBrowser(a)).toEqual({ closed: true, downloading: false });
    expect(await chromes()).toBe('0');
    expect(await service.closeBrowser(a)).toEqual({ closed: false, downloading: false });
    expect(await service.browser(a, { tool: 'read' })).toMatchObject({ ok: true, started: true, title: 'Done' });
  });

  it('answers page questions, uploads, downloads, saves a PDF, follows a new tab, and restarts a Chrome that froze', async () => {
    const run = (command: string) =>
      service.run(a, { runId: randomUUID(), command, cwd: '/home/yana', timeoutSeconds: 30, timeZone: 'UTC' });
    const page = `<meta charset="utf-8"><title>T5</title>
      <button onclick="alert('Saved.')">Alert</button>
      <button onclick="document.title = confirm('Delete this item?') ? 'yes' : 'no'">Delete</button>
      <input type=file aria-label="Attach a file" onchange="document.title = this.files[0].name">
      <a href=data.csv download>CSV</a> <a href=paper.pdf>PDF</a> <a href="/index.html?tab" target=_blank>New tab</a>`;
    await run(
      `mkdir -p ~/site5 && cd ~/site5 && cat > index.html <<'EOF'\n${page}\nEOF\nprintf 'a,b\\n1,2\\n' > data.csv; echo hi > ~/up.txt; printf '%%PDF-1.4\\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[]/Count 0>>endobj\\ntrailer<</Root 1 0 R>>\\n%%%%EOF\\n' > paper.pdf; (setsid python3 -m http.server 8766 -d ~/site5 >/dev/null 2>&1 &); sleep 1`,
    );
    let now = await service.browser(a, { tool: 'open', url: 'http://127.0.0.1:8766/' });
    const ref = (name: string) => new RegExp(`"${name}"[^\\n]*ref=(e\\d+)`).exec(now.page ?? '')?.[1] ?? 'e0';
    expect(await service.browser(a, { tool: 'act', steps: [{ kind: 'click', ref: ref('Alert') }] })).toMatchObject({
      ok: true,
      notes: ['The page showed an alert, now closed: "Saved."'],
    });
    const asked = await service.browser(a, {
      tool: 'act',
      steps: [
        { kind: 'click', ref: ref('Delete') },
        { kind: 'press', key: 'Tab' },
      ],
    });
    expect(asked).toMatchObject({
      ok: false,
      completed: 1,
      question: { type: 'confirm', message: 'Delete this item?' },
    });
    expect(await service.browser(a, { tool: 'read' })).toMatchObject({ ok: false, question: { type: 'confirm' } });
    expect(await service.browser(a, { tool: 'act', steps: [{ kind: 'answer', choice: 'cancel' }] })).toMatchObject({
      ok: true,
      title: 'no',
    });
    now = await service.browser(a, { tool: 'read' });
    expect(
      await service.browser(a, {
        tool: 'act',
        steps: [{ kind: 'upload', ref: ref('Attach a file'), paths: ['~/up.txt'] }],
      }),
    ).toMatchObject({ ok: true, title: 'up.txt' });
    expect(await service.browser(a, { tool: 'act', steps: [{ kind: 'click', ref: ref('CSV') }] })).toMatchObject({
      ok: true,
      downloads: [{ name: 'data.csv', path: '~/Downloads/data.csv', done: true }],
    });
    const tabbed = await service.browser(a, { tool: 'act', steps: [{ kind: 'click', ref: ref('New tab') }] });
    expect(tabbed).toMatchObject({ ok: true, url: 'http://127.0.0.1:8766/index.html?tab' });
    expect(tabbed.notes?.[0]).toContain('The page opened a new tab, now in front');
    const tabs = await service.browser(a, { tool: 'tabs', action: 'list' });
    const back = tabs.tabs?.find((tab) => !tab.front && tab.url === 'http://127.0.0.1:8766/');
    expect(await service.browser(a, { tool: 'tabs', action: 'switch', tab: back?.id ?? '' })).toMatchObject({
      ok: true,
      url: 'http://127.0.0.1:8766/',
    });
    now = await service.browser(a, { tool: 'read' });
    const pdf = await service.browser(a, { tool: 'act', steps: [{ kind: 'click', ref: ref('PDF') }] });
    expect(pdf).toMatchObject({ ok: true, saved: { name: 'paper.pdf', path: '~/Downloads/paper.pdf' } });
    expect((await run('ls ~/Downloads')).output).toContain('paper.pdf');
    // A Chrome that does not answer is restarted, its tabs opened again.
    await run('pkill -STOP -o -x chrome || pkill -STOP -o -x chromium');
    expect(await service.browser(a, { tool: 'read' })).toMatchObject({ ok: true, restarted: true });
  });

  it('opens a device with a certificate of its own only once its key is allowed, and no other', async () => {
    await service.ensure(a, spec);
    const run = (command: string) =>
      service.run(a, { runId: randomUUID(), command, cwd: '/home/yana', timeoutSeconds: 60, timeZone: 'UTC' });
    const device = `import http.server, ssl, sys
class Page(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(200); self.send_header('content-type', 'text/html'); self.end_headers()
        self.wfile.write(b'<title>Device</title><h1>Router page</h1>')
server = http.server.HTTPServer(('0.0.0.0', int(sys.argv[2])), Page)
context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER); context.load_cert_chain(sys.argv[1])
server.socket = context.wrap_socket(server.socket, server_side=True); server.serve_forever()`;
    const serve = (name: string, port: number) =>
      `openssl req -x509 -newkey rsa:2048 -nodes -keyout ${name}.k -out ${name}.c -days 2 -subj /CN=${name} 2>/dev/null; cat ${name}.k ${name}.c > ${name}.pem; (setsid python3 device.py ${name}.pem ${port} >/dev/null 2>&1 &)`;
    await run(
      `mkdir -p ~/device && cd ~/device && cat > device.py <<'EOF'\n${device}\nEOF\n${serve('one', 8443)}; ${serve('two', 8444)}; sleep 1`,
    );
    const host = (await run('hostname -I')).output.trim().split(' ')[0];
    const one = `https://${host}:8443/`;
    const refused = await service.browser(a, { tool: 'open', url: one });
    expect(refused).toMatchObject({ ok: false, certificate: { url: one } });
    // The warning is no page: its way round is not offered.
    expect((await service.browser(a, { tool: 'read' })).page).not.toContain('Advanced');
    const typed = Array.from('thisisunsafe', (key) => ({ kind: 'press' as const, key }));
    expect(await service.browser(a, { tool: 'act', steps: typed })).toMatchObject({ ok: false, completed: 0 });
    // Nor by the screen's keys: Chrome itself lets no one past the warning (chrome-policy.json).
    await run(`DISPLAY=:1 xdotool mousemove 640 700 click 1 type --delay 60 thisisunsafe; sleep 2`);
    expect(await service.browser(a, { tool: 'read' })).toMatchObject({ ok: false, untrusted: true });
    const warning = await run(
      `echo '[["eval","document.getElementById(\\"details-button\\")?.click(); document.body.innerText"]]' | yana-page batch`,
    );
    expect(warning.output).toContain('not private');
    expect(warning.output).not.toContain('Proceed');
    const opened = await service.browser(a, { tool: 'open', url: one, trust: refused.certificate?.key });
    expect(opened).toMatchObject({ ok: true, title: 'Device' });
    const other = await service.browser(a, { tool: 'open', url: `https://${host}:8444/` });
    expect(other).toMatchObject({ ok: false, certificate: { url: `https://${host}:8444/` } });
    expect(other.certificate?.key).not.toBe(refused.certificate?.key);

    // Kept after a stop. Another certificate on the same address is refused again, and named as changed.
    await service.stop(a);
    await service.ensure(a, spec);
    await run(`cd ~/device && (setsid python3 device.py one.pem 8443 >/dev/null 2>&1 &); sleep 1`);
    const again = `https://${(await run('hostname -I')).output.trim().split(' ')[0]}:8443/`;
    if (again === one) {
      expect(await service.browser(a, { tool: 'open', url: again })).toMatchObject({ ok: true, title: 'Device' });
      await run(
        `cd ~/device && pkill -f '[d]evice.py one.pem'; (setsid python3 device.py two.pem 8443 >/dev/null 2>&1 &); sleep 1`,
      );
      expect(await service.browser(a, { tool: 'open', url: again })).toMatchObject({
        ok: false,
        certificate: { changed: true },
      });
    }
  });

  it('types a value of the vault into the focused field, from outside the computer, with the site checked', async () => {
    await service.ensure(a, spec);
    const run = (command: string) =>
      service.run(a, { runId: randomUUID(), command, cwd: '/home/yana', timeoutSeconds: 30, timeZone: 'UTC' });
    const PASSWORD = 'S3cret!vault-pass';
    const form = `<meta charset="utf-8"><title>Sign in</title><form onsubmit="return false">
      <label>User <input id=user type=email></label><label>Password <input id=pw type=password></label>
      <label>Region <select id=region><option>Jeddah<option>Riyadh</select></label>
      <label>Locked <input id=locked type=password readonly></label>
      <label>Code <input id=code oninput="this.value = this.value.toUpperCase()"></label>
      <label>Short <input id=short type=password oninput="this.value = this.value.slice(0, 4)"></label>
      <pin-box></pin-box><button id=check>Check</button><label>Seen <input id=out size=90></label></form>
      <script>
        const seen = [];
        for (const name of ['input', 'change']) pw.addEventListener(name, () => seen.push(name));
        customElements.define('pin-box', class extends HTMLElement { connectedCallback() {
          this.attachShadow({ mode: 'open' }).innerHTML = '<label>PIN <input id=pin type=password></label>'; } });
        check.onclick = () => { out.value =
          'user ' + user.value + ' pw ' + pw.value.length + ' region ' + region.value + ' pin ' +
          document.querySelector('pin-box').shadowRoot.getElementById('pin').value.length + ' events ' + seen.join(','); };
      </script>`;
    const write = (name: string, html: string) => `cat > ~/login/${name} <<'EOF'\n${html}\nEOF\n`;
    await run(
      `mkdir -p ~/login && ${write('form.html', form)}${write('mid.html', '<title>Mid</title><iframe src="form.html" width=900 height=300></iframe>')}${write('index.html', '<title>Top</title><h1>Welcome</h1><iframe src="mid.html" width=950 height=350></iframe>')}${write('outer.html', '<title>Outer</title><iframe src="http://127.0.0.1:8771/form.html" width=900 height=300></iframe>')}(setsid python3 -m http.server 8771 -d ~/login >/dev/null 2>&1 &); (setsid python3 -m http.server 8772 -d ~/login >/dev/null 2>&1 &); sleep 1`,
    );
    const sites = ['http://127.0.0.1:8771'];
    const refs = (page: string | undefined) => (name: string) =>
      new RegExp(`"${name}"[^\\n]*ref=(e\\d+)`).exec(page ?? '')?.[1] ?? `no ${name}`;
    const secret = (ref: string, value: string, hidden: boolean) => ({
      kind: 'secret' as const,
      ref,
      value,
      sites,
      hidden,
    });

    // Two frames down, and through an open shadow root.
    const opened = await service.browser(a, { tool: 'open', url: 'http://127.0.0.1:8771/' });
    let ref = refs(opened.page);
    const filled = await service.browser(a, {
      tool: 'act',
      steps: [
        secret(ref('User'), 'omar@example.com', false),
        secret(ref('Password'), PASSWORD, true),
        secret(ref('Region'), 'riyadh', false),
        secret(ref('PIN'), '4711', true),
        { kind: 'click', ref: ref('Check') },
      ],
    });
    expect(filled).toMatchObject({ ok: true, completed: 5 });
    expect(filled.targets?.[1]).toMatchObject({ name: 'Password', secret: true });
    expect(filled.page).toContain('user omar@example.com pw 17 region Riyadh pin 4 events input,change');
    expect(filled.page).not.toContain(PASSWORD);

    // The wrong kind of box, and a box that cannot be typed into: nothing is typed.
    ref = refs(filled.page);
    for (const [step, said] of [
      [secret(ref('User'), PASSWORD, true), 'only into a password box'],
      [secret(ref('Password'), 'omar@example.com', false), 'text, email or phone box'],
      [secret(ref('Region'), 'Dammam', false), 'no option'],
      [secret(ref('Locked'), PASSWORD, true), 'read-only'],
      [secret(ref('Short'), PASSWORD, true), 'did not keep the value'],
    ] as const) {
      const refused = await service.browser(a, { tool: 'act', steps: [step] });
      expect(refused).toMatchObject({ ok: false, completed: 0, uncertain: false });
      expect(refused.error).toContain(said);
    }

    // A visible field that formats its text keeps it; a password box that cut the value was cleared.
    const formatted = await service.browser(a, { tool: 'act', steps: [secret(ref('Code'), 'ab-12 cd', false)] });
    expect(formatted).toMatchObject({ ok: true, completed: 1 });
    expect(formatted.page).toContain('AB-12 CD');

    // The same form on another address: refused, with the address named.
    const other = await service.browser(a, { tool: 'open', url: 'http://127.0.0.1:8772/form.html' });
    const wrong = await service.browser(a, {
      tool: 'act',
      steps: [secret(refs(other.page)('Password'), PASSWORD, true), { kind: 'click', ref: refs(other.page)('Check') }],
    });
    expect(wrong).toMatchObject({ ok: false, completed: 0, uncertain: false });
    expect(wrong.error).toContain('This page is on 127.0.0.1:8772, and the login is for http://127.0.0.1:8771');
    const still = await service.browser(a, { tool: 'act', steps: [{ kind: 'click', ref: refs(wrong.page)('Check') }] });
    expect(still.page).toContain(' pw 0 ');

    // A frame of the login's site inside a page of another site (a process of its own in Chrome).
    const outer = await service.browser(a, { tool: 'open', url: 'http://localhost:8771/outer.html' });
    const inFrame = await service.browser(a, {
      tool: 'act',
      steps: [secret(refs(outer.page)('Password'), PASSWORD, true), { kind: 'click', ref: refs(outer.page)('Check') }],
    });
    expect(inFrame).toMatchObject({ ok: true, completed: 2 });
    expect(inFrame.page).toContain(' pw 17 ');

    // A device without HTTPS on the network: only with a login saved for exactly that address, never by a code for a page.
    const device = `http://${(await run('hostname -I')).output.trim().split(' ')[0]}:8771`;
    const local = await service.browser(a, { tool: 'open', url: `${device}/form.html` });
    const box = { ...secret(refs(local.page)('Password'), PASSWORD, true), sites: [device] };
    for (const [step, said] of [
      [box, 'not on HTTPS'],
      [{ ...box, http: true, inFrames: true, code: true }, 'not on HTTPS'],
      [{ ...box, http: true, sites }, 'the login is for http://127.0.0.1:8771'],
    ] as const) {
      const refused = await service.browser(a, { tool: 'act', steps: [step] });
      expect(refused).toMatchObject({ ok: false, completed: 0 });
      expect(refused.error).toContain(said);
    }
    const onDevice = await service.browser(a, {
      tool: 'act',
      steps: [
        { ...box, http: true },
        { kind: 'click', ref: refs(local.page)('Check') },
      ],
    });
    expect(onDevice).toMatchObject({ ok: true, completed: 2 });
    expect(onDevice.page).toContain(' pw 17 ');

    // The value is on no command line and in no file of the computer.
    const looked = await run(
      'ps -eo args | grep -c "S3cret[!]vault"; sudo grep -rl "S3cret[!]vault" /tmp /home/yana /run 2>/dev/null | wc -l',
    );
    expect(looked.output).toBe('0\n0\n');
  });

  it('stops a press that pays, until that very press is allowed', async () => {
    await service.ensure(a, spec);
    const run = (command: string) =>
      service.run(a, { runId: randomUUID(), command, cwd: '/home/yana', timeoutSeconds: 30, timeZone: 'UTC' });
    const write = (name: string, html: string) => `cat > ~/pay/${name} <<'EOF'\n<meta charset="utf-8">${html}\nEOF\n`;
    const done = `<p id=out>Nothing yet</p>`;
    const shop = `<title>Shop</title><p>Subtotal $10.00</p><p id=total>Total: $12.00</p>
      <form onsubmit="out.textContent = 'sent'; return false"><label>Card <input autocomplete=cc-number></label><button>Go</button></form>
      <button onclick="out.textContent = 'helped'">Help me</button><button onclick="total.textContent = 'Total: $99.00'">Raise</button>
      <div role=button onclick="out.textContent = 'ordered'">Place order</div>${done}
      <script>String.prototype.includes = () => false; Array.prototype.some = () => false; RegExp.prototype.test = () => false;</script>`;
    await run(
      `mkdir -p ~/pay && ${write('index.html', shop)}${write('frame.html', `<button onclick="out.textContent = 'paid'">ادفع</button>${done}`)}${write('outer.html', '<title>Outer</title><p>الإجمالي</p><p>٦٥٫٠٠ ر.س</p><iframe src="http://127.0.0.1:8775/frame.html" width=600 height=200></iframe>')}(setsid python3 -m http.server 8775 -d ~/pay >/dev/null 2>&1 &); sleep 1`,
    );
    const refs = (page: string | undefined) => (name: string) =>
      new RegExp(`"${name}"[^\\n]*ref=(e\\d+)`).exec(page ?? '')?.[1] ?? `no ${name}`;
    const opened = await service.browser(a, { tool: 'open', url: 'http://127.0.0.1:8775/' });
    let ref = refs(opened.page);

    // An ordinary button goes on; the card form's button and Enter in it are stopped.
    const helped = await service.browser(a, { tool: 'act', steps: [{ kind: 'click', ref: ref('Help me') }] });
    expect(helped.page).toContain('helped');
    const go = await service.browser(a, {
      tool: 'act',
      steps: [
        { kind: 'fill', ref: ref('Card'), text: '4242' },
        { kind: 'press', key: 'Enter' },
      ],
    });
    expect(go).toMatchObject({ ok: false, completed: 1, payment: { button: 'Go', total: { shown: '$12.00' } } });
    expect(go.page).not.toContain('sent');

    // A button that takes no focus is judged by its words; allowed, a new total stops it again.
    const order = await service.browser(a, { tool: 'act', steps: [{ kind: 'click', ref: ref('Place order') }] });
    expect(order).toMatchObject({ payment: { button: 'Place order', total: { thousandths: 12_000 } } });
    const allowed = order.payment;
    const raised = await service.browser(a, {
      tool: 'act',
      steps: [
        { kind: 'click', ref: ref('Raise') },
        { kind: 'click', ref: ref('Place order'), pay: allowed },
      ],
    });
    expect(raised).toMatchObject({ completed: 1, payment: { total: { thousandths: 99_000 } } });
    expect(raised.page).not.toContain('ordered');
    const paid = await service.browser(a, {
      tool: 'act',
      steps: [{ kind: 'click', ref: ref('Place order'), pay: raised.payment }],
    });
    expect(paid).toMatchObject({ ok: true });
    expect(paid.page).toContain('ordered');

    // In a frame of another site, with the total on the page around it.
    const outer = await service.browser(a, { tool: 'open', url: 'http://localhost:8775/outer.html' });
    ref = refs(outer.page);
    const inFrame = await service.browser(a, { tool: 'act', steps: [{ kind: 'click', ref: ref('ادفع') }] });
    expect(inFrame.payment).toMatchObject({
      url: 'http://localhost:8775/outer.html',
      button: 'ادفع',
      total: { thousandths: 65_000, currency: 'SAR' },
    });
  });

  it('types a one-time code into one box, or one character into each box of a group', async () => {
    await service.ensure(a, spec);
    const run = (command: string) =>
      service.run(a, { runId: randomUUID(), command, cwd: '/home/yana', timeoutSeconds: 30, timeZone: 'UTC' });
    const boxes = (label: string) =>
      Array.from(
        { length: 6 },
        (_, at) => `<input maxlength=1 inputmode=numeric aria-label="${label} ${at + 1}">`,
      ).join('');
    // Moves: a plain group that moves the focus. State: keeps its digits in a state read when drawn, and writes it back
    // to the boxes a moment later, as React does. Slots: one box under drawn slots.
    const form = `<meta charset="utf-8"><title>Code</title>
      <div id=moves>${boxes('Move')}</div><div id=state>${boxes('State')}</div>
      <div id=slots><input id=one maxlength=6 autocomplete=one-time-code aria-label=Slots></div>
      <div id=near><input maxlength=4 size=4 aria-label=Pin><input size=2 aria-label=Day><input size=2 aria-label=Month><input size=2 aria-label=Year></div>
      <input id=tiny maxlength=4 aria-label=Tiny><input id=dash maxlength=8 aria-label=Dash>
      <button id=check>Check</button><input id=out size=90 aria-label=Seen>
      <script>
        const moves = [...document.querySelectorAll('#moves input')], state = [...document.querySelectorAll('#state input')];
        moves.forEach((box, at) => box.addEventListener('input', () => { if (box.value) moves[at + 1]?.focus(); }));
        let kept = Array(6).fill('');
        const draw = () => { const drawn = kept; state.forEach((box, at) => { box.value = drawn[at];
          box.oninput = () => { const next = [...drawn]; next[at] = box.value; Promise.resolve().then(() => { kept = next; draw(); }); }; }); };
        draw();
        const sum = (list) => list.map((one) => (one * 7) % 10).join('');
        check.onclick = () => { out.value = 'moves ' + sum(moves.map((b) => b.value)) + ' state ' + sum(kept) +
          ' slots ' + sum([...one.value]) + ' dash ' + dash.value.length + ' tiny ' + tiny.value.length +
          ' near ' + [...document.querySelectorAll('#near input')].map((b) => b.value.length).join('') +
          ' dots ' + getComputedStyle(one).webkitTextSecurity + ' ' + getComputedStyle(moves[3]).webkitTextSecurity; };
      </script>`;
    await run(
      `mkdir -p ~/code && cat > ~/code/index.html <<'EOF'\n${form}\nEOF\n(setsid python3 -m http.server 8773 -d ~/code >/dev/null 2>&1 &); sleep 1`,
    );
    const opened = await service.browser(a, { tool: 'open', url: 'http://127.0.0.1:8773/' });
    const ref = (name: string) =>
      new RegExp(`"${name}"[^\\n]*ref=(e\\d+)`).exec(opened.page ?? '')?.[1] ?? `no ${name}`;
    const code = (name: string, value: string, site = 'http://127.0.0.1:8773') => ({
      kind: 'secret' as const,
      ref: ref(name),
      value,
      sites: [site],
      hidden: true,
      code: true,
    });
    const filled = await service.browser(a, {
      tool: 'act',
      steps: [
        code('Move 1', '418295'),
        code('State 1', '418-295'),
        code('Slots', '418295'),
        code('Dash', 'abcd-1234'),
        code('Pin', '7391'),
        { kind: 'click', ref: ref('Check') },
      ],
    });
    expect(filled).toMatchObject({ ok: true, completed: 6 });
    // Each digit times 7, its last digit: 4 1 8 2 9 5 gives 8 7 6 4 3 5.
    expect(filled.page).toContain('moves 876435 state 876435 slots 876435 dash 8 tiny 0 near 4000 dots disc disc');
    for (const [step, said] of [
      [code('Tiny', '418295'), 'shorter than the code'],
      [code('Slots', '418295', 'http://127.0.0.1:8774'), 'nothing was typed'],
    ] as const) {
      const refused = await service.browser(a, { tool: 'act', steps: [step] });
      expect(refused).toMatchObject({ ok: false, completed: 0, uncertain: false });
      expect(refused.error).toContain(said);
    }

    // A bank's check in a frame of another site: only a code that the person typed for this page goes there.
    await run(
      `echo '<label>Bank code <input></label><button onclick="out.textContent = String(document.querySelector(\`input\`).value.length)">Confirm</button><p id=out></p>' > ~/code/bank.html
echo '<title>Shop</title><iframe src="http://localhost:8773/bank.html" title=Bank></iframe>' > ~/code/shop.html`,
    );
    const shop = await service.browser(a, { tool: 'open', url: 'http://127.0.0.1:8773/shop.html' });
    const bank = {
      ...code('Slots', '604218'),
      ref: /"Bank code"[^\n]*ref=(e\d+)/.exec(shop.page ?? '')?.[1] ?? 'no box',
    };
    expect((await service.browser(a, { tool: 'act', steps: [bank] })).error).toContain('nothing was typed');
    const other = { ...bank, inFrames: true, sites: ['http://127.0.0.1:8774'] };
    expect((await service.browser(a, { tool: 'act', steps: [other] })).error).toContain('nothing was typed');
    expect(await service.browser(a, { tool: 'act', steps: [{ ...bank, inFrames: true }] })).toMatchObject({
      ok: true,
      completed: 1,
    });
  });

  it('types a card into boxes, dropdowns and a payment frame, as each asks for it, and shows none of it', async () => {
    await service.ensure(a, spec);
    const run = (command: string) =>
      service.run(a, { runId: randomUUID(), command, cwd: '/home/yana', timeoutSeconds: 30, timeZone: 'UTC' });
    const options = (list: string[]) => list.map((one) => `<option>${one}</option>`).join('');
    const shop = `<meta charset="utf-8"><title>Shop</title>
      <input id=number maxlength=19 aria-label="Number"><input id=short placeholder="MM / YY" aria-label="Short">
      <input id=long placeholder="MM/YYYY" aria-label="Long"><input id=yy maxlength=2 aria-label="Two">
      <input id=plain aria-label="Plain">
      <select id=month aria-label="Month">${options(['Month', 'January (01)', 'August (08)'])}</select>
      <select id=year aria-label="Year">${options(['Year', '2033', '2034'])}</select>
      <input id=cvc aria-label="Code"><iframe src="http://localhost:8778/frame.html" title="Other"></iframe>
      <button id=check>Check</button><input id=out size=90 aria-label=Seen>
      <script>
        number.addEventListener('input', () => { number.value = number.value.replace(/\\D/g, '').replace(/(.{4})(?=.)/g, '$1 '); });
        plain.addEventListener('input', () => { plain.value = plain.value.slice(0, 2); });
        check.onclick = () => { out.value = [plain.value, number.value.length, short.value, long.value, yy.value, month.value, year.value,
          cvc.value.length].join(' | '); };
      </script>`;
    await run(
      `mkdir -p ~/shop && cat > ~/shop/index.html <<'EOF'\n${shop}\nEOF\necho '<input aria-label="Framed">' > ~/shop/frame.html
(setsid python3 -m http.server 8774 -d ~/shop >/dev/null 2>&1 &); (setsid python3 -m http.server 8778 -d ~/shop >/dev/null 2>&1 &); sleep 1`,
    );
    const opened = await service.browser(a, { tool: 'open', url: 'http://127.0.0.1:8774/' });
    const ref = (name: string) =>
      new RegExp(`"${name}"[^\\n]*ref=(e\\d+)`).exec(opened.page ?? '')?.[1] ?? `no ${name}`;
    const card = (name: string, detail: CardDetail, value: string, site = 'http://127.0.0.1:8774') => ({
      kind: 'secret' as const,
      ref: ref(name),
      value,
      sites: [site],
      hidden: detail === 'number' || detail === 'cvc',
      card: detail,
    });
    const filled = await service.browser(a, {
      tool: 'act',
      steps: [
        card('Number', 'number', '4242424242424242'),
        card('Short', 'expiry', '08/34'),
        card('Long', 'expiry', '08/34'),
        card('Two', 'year', '2034'),
        card('Plain', 'year', '2034'),
        card('Month', 'month', '08'),
        card('Year', 'year', '2034'),
        card('Code', 'cvc', '917'),
        { kind: 'click', ref: ref('Check') },
      ],
    });
    expect(filled.error).toBeUndefined();
    expect(filled.page).toContain('34 | 19 | 08/34 | 08/2034 | 34 | August (08) | 2034 | 3');
    expect(filled.page).not.toContain('4242 4242');
    expect(filled.page).not.toContain('917');
    for (const [step, said] of [
      [card('Framed', 'number', '4242424242424242'), 'nor a payment company Yana knows'],
      [card('Number', 'number', '4242424242424242', 'https://other.example'), 'The page is on 127.0.0.1:8774 now'],
      [card('Month', 'cvc', '917'), 'does not take that detail'],
    ] as const) {
      const refused = await service.browser(a, { tool: 'act', steps: [step] });
      expect(refused).toMatchObject({ ok: false, completed: 0, uncertain: false });
      expect(refused.error).toContain(said);
    }
  });

  it('types a document into boxes, date boxes and dropdowns, and no read shows any of it', async () => {
    await service.ensure(a, spec);
    const run = (command: string) =>
      service.run(a, { runId: randomUUID(), command, cwd: '/home/yana', timeoutSeconds: 30, timeZone: 'UTC' });
    const options = (list: string[]) => list.map((one) => `<option>${one}</option>`).join('');
    const days = Array.from({ length: 31 }, (_, n) => String(n + 1));
    const form = `<meta charset="utf-8"><title>Visa</title><p>Your trip</p>
      <input id=number aria-label="Number"><input id=slash aria-label="Slash"><input id=native type=date aria-label="Native">
      <select id=day aria-label="Day">${options(['Day', ...days])}</select>
      <select id=month aria-label="Month">${options(['Month', 'February', 'March', 'April'])}</select>
      <input id=year maxlength=4 aria-label="Year"><textarea id=office aria-label="Office"></textarea>
      <input id=tight maxlength=8 aria-label="Tight"><input id=tiny maxlength=3 aria-label="Tiny">
      <iframe src="http://localhost:8777/frame.html" title="Other"></iframe>
      <button id=check>Check</button><p id=out></p>
      <script>check.onclick = () => { out.textContent = [number, slash, native, day, month, year, office, tight].map((one) => btoa(one.value)).join(' '); };</script>`;
    await run(
      `mkdir -p ~/visa && cat > ~/visa/index.html <<'EOF'\n${form}\nEOF\necho '<input aria-label="Framed">' > ~/visa/frame.html
(setsid python3 -m http.server 8776 -d ~/visa >/dev/null 2>&1 &); (setsid python3 -m http.server 8777 -d ~/visa >/dev/null 2>&1 &); sleep 1`,
    );
    const opened = await service.browser(a, { tool: 'open', url: 'http://127.0.0.1:8776/' });
    const ref = (name: string) =>
      new RegExp(`"${name}"[^\\n]*ref=(e\\d+)`).exec(opened.page ?? '')?.[1] ?? `no ${name}`;
    const fill = (name: string, value: string, date?: DateFormat, site = 'http://127.0.0.1:8776') => ({
      kind: 'secret' as const,
      ref: ref(name),
      value,
      sites: [site],
      hidden: true,
      document: { ...(date && { date }) },
    });
    // An ordinary fill sets a whole date box too, by any of its parts, and says so.
    const trip = { kind: 'fill' as const, ref: ref('Month Month'), text: '2027-03-10' };
    expect(await service.browser(a, { tool: 'act', steps: [trip] })).toMatchObject({ ok: true, completed: 1 });
    const birth = '1990-03-17';
    const filled = await service.browser(a, {
      tool: 'act',
      steps: [
        fill('Number', 'K7741952'),
        fill('Slash', birth, 'DD/MM/YYYY'),
        // A page's own date box is listed by its parts, and each sets the whole day.
        fill('Day Day', birth, 'DD'),
        fill('Year Year', birth, 'YYYY'),
        fill('Day', birth, 'DD'),
        fill('Month', birth, 'MM'),
        fill('Year', birth, 'YYYY'),
        fill('Office', 'Jeddah Passports'),
        fill('Tight', birth, 'DD/MM/YYYY'),
        { kind: 'click', ref: ref('Check') },
      ],
    });
    expect(filled.error).toBeUndefined();
    const kept = ['K7741952', '17/03/1990', birth, '17', 'March', '1990', 'Jeddah Passports', '17031990'];
    expect(filled.page).toContain(kept.map((one) => Buffer.from(one).toString('base64')).join(' '));
    const page = String((await service.browser(a, { tool: 'read' })).page);
    for (const text of ['K7741952', '17/03', birth, '1990', 'Jeddah', '17031990', '(selected)'])
      expect(page).not.toContain(text);
    expect(page).not.toMatch(/spinbutton[^\n]*\]: /);
    for (const [step, said] of [
      [fill('Framed', 'K7741952'), 'not to the page’s site'],
      [fill('Number', 'K7741952', undefined, 'https://other.example'), 'the person allowed this for other.example'],
      [fill('Day Day', 'K7741952'), 'does not take that detail'],
      [fill('Month', '1990-11-17', 'MM'), 'no option with the saved value'],
      [fill('Tiny', 'K7741952'), 'too short'],
    ] as const) {
      const refused = await service.browser(a, { tool: 'act', steps: [step] });
      expect(refused).toMatchObject({ ok: false, completed: 0, uncertain: false });
      expect(refused.error).toContain(said);
      expect(refused.error).not.toContain('K7741952');
    }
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
