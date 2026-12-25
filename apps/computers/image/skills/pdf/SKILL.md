<!-- Adapted for Yana; the form scripts and FORMS.md are from github.com/anthropics/skills (Apache License 2.0, see LICENSE.txt in this folder). -->
# PDF: make, change, read, fill in

| Task | Approach |
|---|---|
| **Make** a PDF (invoice, letter, report, flyer, certificate) | Write one HTML file with print CSS, then `yana-pdf page.html out.pdf` — see below |
| A PDF of a Word, Excel or PowerPoint file | `yana-pdf file.docx out.pdf` keeps its look. Never set the text again yourself |
| **Fill in** a form | `yana-form list form.pdf` gives its fields and their choices. Write `{"name": "Layla", "agree": true, "blood": "O+"}` to a JSON file, then `yana-form fill form.pdf values.json out.pdf`: it keeps how the form looks. A form without fields: read `/opt/yana/skills/pdf/FORMS.md`, its part for non-fillable fields |
| **Read** text | `pdftotext -layout in.pdf -`; tables: `pdfplumber` (`page.extract_tables()`) |
| **Read a scan** or a page whose text is missing or in disorder | `computer_look` with the file and its pages; for many pages also `pytesseract` with `lang="eng+ara"` on pictures from `pdftoppm -r 300` |
| Merge, split, rotate, remove or add a password | `qpdf` (`qpdf --empty --pages a.pdf b.pdf -- out.pdf`; `qpdf in.pdf --pages . 1-5 -- out.pdf`; `--rotate=+90:1`) |
| Stamp or watermark, change the document's details | `pypdf` (`page.merge_page(stamp)`) |
| Take the pictures out | `pdfimages -all in.pdf prefix` |
| Charts and drawings by coordinates | `reportlab` or `matplotlib`, or SVG inside the HTML |

Installed: `pypdf`, `pdfplumber`, `reportlab`, `pypdfium2`, `pdf2image`, `pytesseract` (Python), `qpdf`, Poppler, Chrome, LibreOffice.

## Making a PDF from HTML

HTML gives real typography, tables that flow over pages, SVG, and right-to-left languages. Put everything in the one file (CSS inside, pictures as data URIs or local files).

```css
@page { size: A4; margin: 18mm 16mm 20mm; @bottom-right { content: counter(page) " / " counter(pages); font: 9pt Arial; color: #666; } }
html { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
body { font: 10.5pt/1.5 "Carlito", Arial, sans-serif; margin: 0; }
thead { display: table-header-group; }            /* the header row again on each page */
tr, figure, .keep { break-inside: avoid; }
h1, h2, h3 { break-after: avoid; }
.page { break-after: page; }
td.num { text-align: right; font-variant-numeric: tabular-nums; }
```

- Fonts here: Carlito (as Calibri), Caladea (as Cambria), Liberation Sans, Serif and Mono (as Arial, Times New Roman, Courier New), and Noto Sans, Noto Serif, Noto Sans Arabic, Noto Naskh Arabic and Noto CJK. Use one or two.
- One accent color that fits the subject; a clear order of sizes (title 22 to 28 pt, headings 13 to 16 pt, text 10 to 11 pt, notes 8.5 to 9 pt); generous space; thin quiet lines rather than boxes around everything.
- A cover or a page with a background to its edges: `@page { margin: 0 }` and margins as padding inside.
- One page means one page: when it runs over by a few lines, cut words or space, not the text size below 9.5 pt.
- Arabic and other languages written from right to left: `<html lang="ar" dir="rtl">`, font "Noto Naskh Arabic" or "Noto Sans Arabic", line height 1.7, no letter spacing; numbers, codes and Latin names inside in `<bdi>`.
- Give the page a real `<title>`: it becomes the PDF's title.
- An invoice: the seller and the buyer, number, date and due date, lines with quantity, price and amount, subtotal, tax with its rate, and a total that stands out. Work out the sums with code. Names stand exactly as the person wrote them in this request. All amounts, also the subtotal, tax and total, end on the same right edge as the Amount column. Leave out what you do not know (tax number, IBAN) or mark it, and tell the person.

## Verify (always)

Look at every page with `computer_look`. Check: text cut off or running over, a last page with two lines, tables that break badly, wrong or missing content, contrast, leftover placeholders. Compare a filled-in form with the empty one: its boxes, colors and size stay the same. Check that each value is in its own box and that nothing is missing. Fix what is wrong and look again. Never give the person a file you have not looked at.
