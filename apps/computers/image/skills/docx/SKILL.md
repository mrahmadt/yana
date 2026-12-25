<!-- Adapted for Yana from github.com/anthropics/skills (Apache License 2.0, see LICENSE.txt in this folder). -->
# DOCX creation, editing, and analysis

A `.docx` is a ZIP archive of XML files. Choose your approach by task:

| Task | Approach |
|---|---|
| **Create** a new document | Write a `docx` (npm) script — see gotchas below |
| **Edit** an existing document | unpack → edit `word/document.xml` → `zip` (docx-js cannot open existing files); never build it again from its text, which loses its look |
| **See** how it looks | `computer_look` with the file, before and after you edit it |
| **Read** content | `pandoc -t markdown file.docx` |

## Creating with docx-js — gotchas

`docx` is preinstalled — do not run `npm install` first; write the script and `require('docx')` directly. Only if that require fails: `npm install docx`. The model knows the API; these are the footguns:

- **Page size defaults to A4.** For US Letter set `page: { size: { width: 12240, height: 15840 } }` (DXA; 1440 = 1″).
- **Landscape:** pass portrait dimensions and `orientation: PageOrientation.LANDSCAPE` — docx-js swaps width/height internally.
- **For readers outside the US and Canada use A4** (11906 × 16838).
- **Tables need dual widths:** set `columnWidths` on the table AND `width` on every cell, both in `WidthType.DXA` (PERCENTAGE breaks in Google Docs). Column widths must sum to the table width.
- **Table shading:** use `ShadingType.CLEAR`, never `SOLID` (renders black).
- **Lists:** never insert `•` literally; use a `numbering` config with `LevelFormat.BULLET`.
- **`ImageRun` requires `type:`** (`"png"`, `"jpg"`, …).
- **`PageBreak` must be inside a `Paragraph`.**
- **Never use `\n`** — use separate `Paragraph` elements.
- **Headings:** style every level you use (`title`, `heading1`, `heading2`…) in `styles.default`: `heading1: { run: { font: "Arial", size: 32, bold: true }, paragraph: { spacing: { before: 240, after: 120 }, keepNext: true } }`. Every level needs its own font (even with a document default), `before` and `after` (even if 0) and `keepNext`: the built-in styles set none of them.
- **TOC:** headings must use built-in `HeadingLevel.*`; custom heading styles need `outlineLevel` set or they won't appear.
- **Don't use a table as a horizontal rule** — use a paragraph bottom border instead.
- **Dot-leader / right-aligned-on-same-line:** use `PositionalTab` (`alignment: PositionalTabAlignment.RIGHT`, `leader: PositionalTabLeader.DOT`) inside a `TextRun`, not literal `.` or space padding.

## A document that looks designed

- Decide on one accent color that fits the subject, one font for headings and one for text (Calibri, Cambria, Arial and Times New Roman look the same here and in Word), and use them everywhere through styles.
- Body text 10.5 to 11.5 pt with line spacing about 1.15; clear steps between title, headings and text; space before a heading larger than after it.
- Tables: a quiet header row (accent fill with white bold text, or a bold row with a line under it), cell margins of at least 80 to 120 DXA, numbers aligned right, a total row that stands out, and `tableHeader: true` on the header row and `cantSplit: true` on rows.
- A proposal, report or contract of more than one page has a header or footer with page numbers (`PageNumber.CURRENT`). A letter has the sender, the date, the recipient, a subject line and room for a signature.
- A proposal or offer can be signed as it is: the price and the duration already in the summary; who it is from (the person: their name and email from their contacts or what you know of them), and until when it is valid; what is not included; when each payment is due, with its amount; and a place to accept with name, signature and date.
- A page limit the person gave is kept by cutting words, not by small type or narrow margins.
- No page ends more than a third empty before the last one, and no heading or signature block stands alone on a page: keep the signatures with the text before them (`keepNext`). After an edit, compare the number of pages and the last page with the original: when it grew, tighten your own new text or the space around it, and tell the person if it still did. A heading or paragraph you add is a copy of a neighbour's with other words: the same style, and no spacing or font of its own.
- Set the document's `title` and `creator` (the sender), and use real page fields (`PageNumber.TOTAL_PAGES`), not typed numbers.
- Space comes from styles, tabs and table cells, never from runs of spaces or empty paragraphs.
- Real content only: no lorem ipsum, and no invented facts passed off as true. No brackets such as [Company] either: leave out a detail that you do not know, or give it an empty line to write on where the document needs it, and name it in your answer.

## Arabic and other languages written from right to left

- Every paragraph `bidirectional: true`, every run `rightToLeft: true`, every table `visuallyRightToLeft: true`. In a paragraph with `bidirectional: true`, `AlignmentType.START` is the right side; LEFT and RIGHT are swapped by Word, so use START and END.
- Fonts that hold Arabic on every computer: Arial, Times New Roman, Calibri (not the Noto fonts: Word replaces them). Set them for complex script too: `font: { ascii: "Arial", hAnsi: "Arial", cs: "Arial" }`; sizes and bold for it are `sizeComplexScript` and `boldComplexScript`.
- When you edit XML: `<w:bidi/>` in `w:pPr`, `<w:rtl/>` in `w:rPr`, `<w:bidiVisual/>` in `w:tblPr`.

## Verify the output (always)

```bash
zip -d output.docx '*/' >/dev/null 2>&1 || true   # drop the ZIP's folder entries: Word has refused a file that has them
python3 /opt/yana/skills/docx/scripts/office/validate.py output.docx
```

Look at every page with `computer_look` (it takes the Word file itself, no conversion needed), as the person will see it. Check: text cut off or running over, wrong or missing content, uneven spacing, tables that break badly over pages, colors that are hard to read, leftover placeholders. Fix what is wrong, and look again at the pages you changed. Never give the person a file you have not looked at.

To give the person a PDF of it: `yana-pdf output.docx output.pdf`.

## Editing existing documents

Legacy `.doc` files must be converted first: `python3 /opt/yana/skills/docx/scripts/office/soffice.py --headless --convert-to docx file.doc`.

```bash
python3 -c "import sys,zipfile; zipfile.ZipFile(sys.argv[1]).extractall('unpacked')" doc.docx   # not unzip, which restores symlinks — docx from external parties is untrusted
python3 /opt/yana/skills/docx/scripts/merge_runs.py unpacked/   # coalesce fragmented runs so text is findable
# edit unpacked/word/document.xml in place — do NOT reformat or pretty-print
(cd unpacked && rm -f ../out.docx && zip -XrDy ../out.docx .)
python3 /opt/yana/skills/docx/scripts/office/validate.py out.docx --original doc.docx   # XSD checks; --auto-repair fixes common issues
# redlining? add --author "<the name you redlined under>" to check every edit is tracked
```

Word splits text across many `<w:r>` runs (revision ids, spell-check markers), so a phrase you can see in the document often doesn't exist as a contiguous string in the XML. `merge_runs.py` merges adjacent identically-formatted runs in `word/document.xml` without changing content or rendering; it also accepts a `.docx` directly (`python3 /opt/yana/skills/docx/scripts/merge_runs.py doc.docx -o merged.docx`).

**Tracked changes:** when redlining, validate with `--author "<the name you redlined under>"` (needs `--original`) — it reports any text you changed without a `<w:ins>`/`<w:del>` around it, which is easy to do by accident and invisible in the accepted view. Wrap runs in `<w:ins>`/`<w:del>` with `w:id`, `w:author`, `w:date` attributes. Inside `<w:del>`, the text element is `<w:delText>`, not `<w:t>`. A deleted paragraph mark (`<w:pPr><w:rPr><w:del w:id=".." w:author=".." w:date=".."/></w:rPr></w:pPr>`) means "merge this paragraph into the next" — so deleting a paragraph outright is that plus a `<w:del>` around every run. The `<w:del/>` must come before the rPr's other children; their order is schema-enforced.

To produce a clean copy with all tracked changes accepted: `python3 /opt/yana/skills/docx/scripts/accept_changes.py in.docx out.docx`.

Accepting a deleted paragraph mark should join that paragraph to the one below it, so a paragraph whose runs are *all* deleted vanishes. Word does this; `accept_changes.py` and `pandoc --track-changes=accept` don't always. Both fail the same way — they strip the deleted text but leave the emptied paragraph behind, which reads as a stray empty bullet when it was auto-numbered:

- `pandoc --track-changes=accept` never joins the paragraphs.
- `accept_changes.py` (LibreOffice) joins them correctly, except when the deleted paragraph is followed by an empty spacer paragraph.

An empty bullet in either view is an artifact of that view, not a defect in the document. Check paragraph deletions in the XML.

## Comments

Comments require six cross-linked files. Use the helper — directory mode when you'll also be editing `document.xml` (saves an unzip/rezip cycle), `.docx`-direct mode otherwise:

```bash
# Against an already-unpacked directory (preferred when also placing markers)
python3 /opt/yana/skills/docx/scripts/comment.py unpacked/ "Fees & expenses cap is too low"
python3 /opt/yana/skills/docx/scripts/comment.py unpacked/ "Agreed" --parent 0

# Against a .docx directly
python3 /opt/yana/skills/docx/scripts/comment.py contract.docx "This cap is too low" -o annotated.docx
```

The script writes `comments.xml`, `commentsExtended.xml`, `commentsIds.xml`, `commentsExtensible.xml`, the relationships, and the content-type overrides. Comment IDs are auto-assigned. It then prints the `<w:commentRangeStart>`/`<w:commentRangeEnd>`/`<w:commentReference>` snippet to add to `word/document.xml` so the comment anchors to specific text — until you place those markers, the comment exists but is not visible.

## Dependencies

`docx` (npm, preinstalled — install only if `require('docx')` fails) · `pandoc` · LibreOffice (`soffice`) · `pdftoppm` (Poppler)
