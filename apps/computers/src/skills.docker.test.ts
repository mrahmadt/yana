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

  it('fills in a PDF form and keeps its values, in Arabic too', () => {
    sh(`python3 - <<'E'
from reportlab.pdfgen import canvas
c = canvas.Canvas("f.pdf"); c.drawString(50, 750, "Form"); f = c.acroForm
f.textfield(name="name", x=50, y=700, width=200, height=20); f.checkbox(name="ok", x=50, y=650)
f.choice(name="blood", x=50, y=600, width=80, height=20, options=["A+", "O+"], value="A+"); c.save()
E
echo '{"name": "ليلى 12", "ok": true, "blood": "O+"}' > v.json; yana-form fill f.pdf v.json g.pdf`);
    expect(JSON.parse(sh('yana-form list g.pdf'))).toMatchObject([
      { name: 'name', kind: 'text', page: 1, value: 'ليلى 12' },
      { name: 'ok', value: true },
      { name: 'blood', options: ['A+', 'O+'], value: ['O+'] },
    ]);
  });

  it('shows Office files, PDFs, pages, pictures and video as pictures', () => {
    sh(`python3 - <<'E'
import docx, openpyxl
d = docx.Document(); d.add_paragraph("one"); d.add_page_break(); d.add_paragraph("اثنان"); d.save("a b.docx")
w = openpyxl.Workbook(); w.active.append([1, 2]); w.create_sheet("Two").append([3]); w.save("w.xlsx")
w = openpyxl.Workbook(); [w.active.append([i, "Riyadh", i * 3]) for i in range(400)]; w.save("long.xlsx")
from PIL import Image; Image.new("RGB", (15000, 13000)).save("big.jpg")
import pptx; p = pptx.Presentation(); p.slides.add_slide(p.slide_layouts[0]).shapes.title.text = "Hi"; p.save("s.pptx")
E
echo '<h1>Hello</h1>' > p.html; echo '<div style="height:100vh">a</div><div style="height:2000px">b</div>' > tall.html; yana-pdf p.html p.pdf; yana-page-picture p.html p.png 800 600
ffmpeg -v error -f lavfi -i testsrc=duration=3:size=320x240 v.mp4; echo text > t.txt; echo broken > x.docx`);
    expect(look('a b.docx')).toMatchObject({
      ok: true,
      totalPages: 2,
      pictures: [{ label: 'page 1' }, { label: 'page 2' }],
    });
    expect(look('a b.docx', { pages: '2' }).pictures).toHaveLength(1);
    expect(look('w.xlsx')).toMatchObject({ totalPages: 2 });
    // A long sheet is shown at a size that can be read; a page from top to bottom; a photo of 195 megapixels.
    expect(look('long.xlsx').pictures?.[0]).toMatchObject({ label: expect.stringContaining('top left') });
    expect(look('long.xlsx').pictures?.[0]?.width).toBeGreaterThan(200);
    expect(look('tall.html', { width: 390 })).toMatchObject({ totalPages: 3, pictures: [{ width: 390 }, {}, {}] });
    expect(look('big.jpg').pictures?.[0]).toMatchObject({ width: 1280 });
    expect(look('s.pptx')).toMatchObject({ totalPages: 1 });
    expect(look('p.pdf')).toMatchObject({ totalPages: 1 });
    expect(look('p.html', { width: 390 }).pictures?.[0]?.label).toBe('at 390 pixels wide');
    // See-through where the page draws nothing, for words over a video.
    sh('yana-page-picture p.html clear.png 800 600 clear');
    expect(
      sh("convert clear.png -format '%[fx:p{700,500}.a]' info:; convert p.png -format '%[fx:p{700,500}.a]' info:"),
    ).toBe('01');
    expect(look('p.png').pictures?.[0]).toMatchObject({ width: 800 });
    expect(look('v.mp4').pictures).toHaveLength(6);
    expect(look('t.txt')).toMatchObject({ ok: false, error: 'not-seen' });
    expect(look('none.pdf')).toMatchObject({ ok: false });
  });
});
