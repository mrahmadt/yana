<!-- The design part is adapted for Yana from the skill frontend-design of github.com/anthropics/skills (Apache License 2.0, see LICENSE.txt in this folder). -->
# HTML: pages, small tools, charts, prototypes

The person gets one `.html` file that they open in Files or in a browser.

- **One file, nothing from the internet**: CSS and JavaScript inside, pictures as data URIs, icons as inline SVG (the Lucide icons are in `/usr/local/lib/node_modules/lucide-static/icons/`). A page that loads a library, a font or a picture from another site stays broken in the preview. Draw charts with inline SVG or `<canvas>` in your own code.
- `<!doctype html>`, `<html lang>` (and `dir="rtl"` for Arabic and the like), `<meta charset="utf-8">`, `<meta name="viewport" content="width=device-width, initial-scale=1">`, a real `<title>`.
- In the preview, what a page saves (`localStorage`) lasts only while it is open, and there are no cookies. Show messages in the page rather than with `alert`.
- Make pictures small before you put them in (JPEG or WebP, 1600 px at most): a file above 2 MB opens as its source.
- A calculator or filter shows its result while the person types, without a button, and never an old result beside new input. Large numbers have thousands separators, in the fields too.
- It works at 360 px wide and at 1280 px, with the keyboard, and with large numbers and empty or wrong input. Form fields have labels.

## Design

Work as a designer with a point of view about this very subject, not from a template.

- Before you write code, settle in a few lines: 4 to 6 colors by hex, one or two type families and their sizes, the layout, and the one thing people will remember. If the plan would fit any other page as well, change it.
- What generated pages look like, so avoid it unless asked: cream background with a serif title and a terracotta accent; near black with one neon accent; a kit of identical rounded cards with soft grey shadows; purple or blue gradients; a small label in capitals over every heading; numbered markers where there is no order; emoji as icons; fade-in on every section.
- Boldness in one place, everything around it quiet. Structure (lines, boxes, labels) only where it tells something.
- Lines under 80 characters, a clear scale of sizes, enough contrast, visible keyboard focus, `prefers-reduced-motion` respected.
- Words: plain, active, sentence case. A button says what it does ("Download the table", not "Submit"). Errors say what is wrong and how to fix it. Real content, no lorem ipsum.

## Verify (always)

Look at it with `computer_look`, at the normal width and with `width: 390`. For anything that people use, also try it: `browser_open` opens no files, so serve the folder for ten minutes with `(setsid timeout 600 python3 -m http.server 8765 --directory ~/folder >/dev/null 2>&1 &)`, open `http://localhost:8765/page.html`, fill in and press things, and check the numbers against your own calculation. Do not write a test program for it. Fix what is wrong and look again before you give it to the person.
