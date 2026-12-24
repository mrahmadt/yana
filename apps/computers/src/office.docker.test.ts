import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { json } from 'node:stream/consumers';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Computers } from './computers';
import { docker } from './docker';
import { handler } from './main';
import { IMAGE, installationOf, LABEL } from './names';
import { office } from './office';

// Against the real Docker, as docker.test.ts.
const on = process.env.COMPUTERS_DOCKER_TEST === '1';
const fixture = (name: string) => readFileSync(new URL(`../../server/test/fixtures/office/${name}`, import.meta.url));

describe.runIf(on)('the reader of Office files in the computer image', { timeout: 300_000 }, () => {
  const script = readFileSync(new URL('../reader/office.py', import.meta.url), 'utf8');
  const run = (input: Buffer) =>
    spawnSync(
      'docker',
      ['run', '--rm', '-i', '--network=none', '--user=yana', '--entrypoint=python3', IMAGE, '-I', '-c', script],
      { input, maxBuffer: 2 ** 26 },
    );
  const read = (name: string) => {
    const { stdout, stderr, status } = run(fixture(name));
    expect(status, stderr.toString()).toBe(0);
    return JSON.parse(stdout.toString()) as { kind: string; text: string };
  };

  it('reads a Word file: title, tables by row, footnotes and Arabic, without page headers', () => {
    expect(read('contract.docx')).toEqual({
      kind: 'word',
      text: [
        'Flat 12, Salmiya\n\nFor the family\n\nRental contract\n\nThe flat in Salmiya is rented for one year.[1]',
        'مدة العقد سنة واحدة\n\nItem | KWD\nRent | 450\nDeposit | 900\n\nFloor | Lift Stairs\n | Roof\n\n[1] The late fee is capped at 40 KWD.',
      ].join('\n\n'),
    });
  });

  it('reads an Excel file: dates, formulas without a value, hidden sheets, and says where a long sheet is cut', () => {
    const { kind, text } = read('budget.xlsx');
    expect(kind).toBe('excel');
    const [budget, hidden, log = ''] = text.split('\n\n');
    expect(budget).toBe(
      '[Sheet: Budget]\nDate\tItem\tKWD\n2026-03-01\tGroceries\t194\n2026-03-02 14:30:00\tFuel\t21.5\n\tTotal\t=SUM(C2:C3)\n\tHalf\t107.75\n\t\tend',
    );
    expect(hidden).toBe('[Sheet: ميزانية] (hidden)\nمدرسة\t1200');
    const lines = log.split('\n');
    expect(lines.slice(0, 3)).toEqual([
      '[Sheet: Log]',
      '[This sheet is cut: the text holds the first 5000 rows with content. The sheet goes on to row 5200.]',
      '1\treading 1',
    ]);
    expect(lines.at(-1)).toBe('5000\treading 5000');
  });

  it('reads a PowerPoint file in the order on screen, with notes, tables by row, SmartArt and hidden slides', () => {
    expect(read('trip.pptx')).toEqual({
      kind: 'powerpoint',
      text: [
        '[Slide 1]\nFlights\nNotes: Ask for aisle seats 2027',
        '[Slide 2]\nالميزانية\nBudget',
        '[Slide 3] (hidden)\nHotel |  | 50\nTaxi | 9 | 12\nPack, then fly',
      ].join('\n\n'),
    });
  });

  it('tells another kind of file from a broken one', () => {
    // A ZIP file with nothing in it.
    expect(run(Buffer.concat([Buffer.from('PK\x05\x06'), Buffer.alloc(18)])).status).toBe(3);
    const contract = fixture('contract.docx');
    expect(run(contract.subarray(0, Math.floor(contract.length * 0.6))).status).toBe(1);
    expect(run(fixture('locked.docx')).status).toBe(1);
  });
});

// A Word file of a few MB with one paragraph of 3 GB.
const BOMB = `
import sys, zipfile, io
out = io.BytesIO()
types = '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'
links = '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'
with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as file:
    file.writestr("[Content_Types].xml", types)
    file.writestr("_rels/.rels", links)
    with file.open("word/document.xml", "w", force_zip64=True) as part:
        part.write(b'<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>')
        for _ in range(3072): part.write(b"a" * 1048576)
        part.write(b"</w:t></w:r></w:p></w:body></w:document>")
sys.stdout.buffer.write(out.getvalue())
`;

describe.runIf(on)('the computer service reads Office files on the real Docker', { timeout: 300_000 }, () => {
  const api = docker((process.env.DOCKER_HOST ?? 'unix:///var/run/docker.sock').replace('unix://', ''));
  const installation = installationOf(`test-${randomUUID()}`);
  const secret = 's'.repeat(32);
  const server = http.createServer(handler({} as Computers, secret, undefined, office(api, installation)));
  const readers = () =>
    api.call<{ Id: string }[]>(
      'GET',
      `/containers/json?all=1&filters=${encodeURIComponent(JSON.stringify({ label: [`${LABEL.installation}=${installation}`] }))}`,
    );
  // Sooner than a reader ends by itself.
  const noReaders = () => vi.waitUntil(async () => (await readers()).length === 0, { timeout: 45_000, interval: 200 });
  // `missing`: how many bytes of the file do not come.
  const post = (body: Buffer, missing = 0) => {
    const { port } = server.address() as AddressInfo;
    const headers = { authorization: `Bearer ${secret}`, 'content-length': body.length };
    const req = http.request({ port, method: 'POST', path: '/office', headers });
    const answer = new Promise<{ status?: number; body: unknown }>((resolve, reject) => {
      req.on('response', (res) => json(res).then((value) => resolve({ status: res.statusCode, body: value }), reject));
      req.on('error', reject);
    });
    if (missing) req.write(body.subarray(0, -missing));
    else req.end(body);
    return { req, answer };
  };
  beforeAll(() => new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve)));
  afterAll(() => void server.close());

  it('reads the three kinds', async () => {
    for (const [name, kind] of [
      ['contract.docx', 'word'],
      ['budget.xlsx', 'excel'],
      ['trip.pptx', 'powerpoint'],
    ] as const)
      expect(await post(fixture(name)).answer).toMatchObject({ status: 200, body: { kind } });
  });

  it('refuses a small file that unpacks to gigabytes, within its limits, and reads the next one', async () => {
    const made = spawnSync('docker', ['run', '--rm', '-i', '--entrypoint=python3', IMAGE, '-c', BOMB], {
      maxBuffer: 2 ** 26,
    });
    expect(made.stdout.length).toBeGreaterThan(1_000_000);
    // Those of the test before are gone, which takes Docker some seconds.
    await noReaders();
    const bomb = post(made.stdout);
    bomb.answer.catch(() => {});
    // The limits, as the container itself sees them.
    const limits = await vi.waitUntil(
      async () => {
        const reader = (await readers())[0];
        if (!reader) return false;
        const of = '/sys/fs/cgroup';
        const cat = ['cat', ...['memory.max', 'memory.swap.max', 'cpu.max', 'pids.max'].map((each) => `${of}/${each}`)];
        return api.exec(reader.Id, cat, { user: 'yana' }).then(
          ({ code, output }) => code === 0 && output,
          () => false,
        );
      },
      { timeout: 120_000, interval: 200 },
    );
    expect(limits).toBe('1073741824\n0\n100000 100000\n64\n');
    expect(await bomb.answer).toMatchObject({ status: 422, body: { error: 'office-broken' } });
    expect(await post(fixture('trip.pptx')).answer).toMatchObject({ status: 200 });
  });

  it('ends the reader when its caller leaves, and leaves no container', async () => {
    // A file that never comes whole, so that nothing else ends its reader.
    const { req, answer } = post(fixture('budget.xlsx'), 1);
    answer.catch(() => {});
    await vi.waitUntil(async () => (await readers()).length > 0, { timeout: 120_000, interval: 50 });
    req.destroy();
    await noReaders();
  });
});
