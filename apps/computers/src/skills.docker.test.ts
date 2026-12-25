import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { IMAGE } from './names';

// The programs, the skills and the look at a file in the computer image, against the real Docker, as docker.test.ts.
const on = process.env.COMPUTERS_DOCKER_TEST === '1';

describe.runIf(on)('making files on the computer', { timeout: 300_000 }, () => {
  const name = `yana-test-skills-${randomUUID()}`;
  const docker = (...args: string[]) => spawnSync('docker', args, { maxBuffer: 2 ** 27, encoding: 'utf8' });
  const sh = (command: string) => {
    const { status, stdout, stderr } = docker('exec', '-u', 'yana', '-w', '/home/yana', name, 'bash', '-c', command);
    expect(status, stderr).toBe(0);
    return stdout.trim();
  };
  type Looked = { ok: boolean; error?: string; totalPages?: number; pictures?: { label: string; width: number }[] };
  const look = (path: string, more = {}): Looked =>
    JSON.parse(sh(`yana-file '${JSON.stringify({ op: 'look', path, cwd: '/home/yana', ...more })}'`));

  beforeAll(() => {
    docker('run', '-d', '--name', name, '--network=none', '--entrypoint=sleep', IMAGE, '600');
  }, 60_000);
  afterAll(() => {
    docker('rm', '-f', name);
  }, 60_000);

  it('has each skill with its licence, and every script and program that the skills name', () => {
    for (const skill of ['docx', 'xlsx', 'pptx', 'pdf', 'html'])
      sh(`test -s /opt/yana/skills/${skill}/SKILL.md && test -s /opt/yana/skills/${skill}/LICENSE.txt`);
    expect(sh('grep -L Yana /opt/yana/skills/{docx,xlsx,pptx,pdf,html}/SKILL.md || true')).toBe('');
    const missing =
      'grep -rhoE "/opt/yana/skills/[a-z]+/[A-Za-z_/.]+\\.(py|md)" /opt/yana/skills/*/*.md | sort -u | while read -r f; do [ -e "$f" ] || echo "$f"; done';
    expect(sh(missing)).toBe('');
    sh(
      'python3 -c "import pandas, matplotlib, reportlab, pdfplumber, pypdfium2, pytesseract, pdf2image, docx, pptx, xlsxwriter, arabic_reshaper, bidi"',
    );
    sh("node -e \"for (const m of ['docx', 'pptxgenjs', 'sharp']) require(m)\"");
    sh(
      'ls /usr/local/lib/node_modules/lucide-static/icons/map-pin.svg && qpdf --version && ffmpeg -version && tesseract --list-langs | grep ara',
    );
  });

  it('shows Office files, PDFs, pages, pictures and video as pictures', () => {
    sh(`python3 - <<'E'
import docx, openpyxl
d = docx.Document(); d.add_paragraph("one"); d.add_page_break(); d.add_paragraph("اثنان"); d.save("a b.docx")
w = openpyxl.Workbook(); w.active.append([1, 2]); w.create_sheet("Two").append([3]); w.save("w.xlsx")
E
echo '<h1>Hello</h1>' > p.html; yana-pdf p.html p.pdf; yana-page-picture p.html p.png 800 600
ffmpeg -v error -f lavfi -i testsrc=duration=3:size=320x240 v.mp4; echo text > t.txt; echo broken > x.docx`);
    expect(look('a b.docx')).toMatchObject({
      ok: true,
      totalPages: 2,
      pictures: [{ label: 'page 1' }, { label: 'page 2' }],
    });
    expect(look('a b.docx', { pages: '2' }).pictures).toHaveLength(1);
    expect(look('w.xlsx')).toMatchObject({ totalPages: 2 });
    expect(look('p.pdf')).toMatchObject({ totalPages: 1 });
    expect(look('p.html', { width: 390 }).pictures?.[0]?.label).toBe('at 390 pixels wide');
    expect(look('p.png').pictures?.[0]).toMatchObject({ width: 800 });
    expect(look('v.mp4').pictures).toHaveLength(6);
    expect(look('t.txt')).toMatchObject({ ok: false, error: 'not-seen' });
    expect(look('none.pdf')).toMatchObject({ ok: false });
  });
});
