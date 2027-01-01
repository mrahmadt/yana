# The Kite: Yana's brand kit

Everything Yana needs to look like itself: the logo, app icons, assistant kites, motion, social images, colour and
type tokens, and the brand book that explains how they fit together.

Screens do not take their colours, type or spacing from this kit. They follow Clarity, the design standard in
[`packages/design`](../packages/design) and [`docs/design/clarity.md`](../docs/design/clarity.md). This kit's colours
are for the logo, the kites and brand materials such as the website, social images and talks.

Start with `brand-book.html`, which opens in any browser and needs nothing else. `brand-book.pdf` is the same book on
A4 landscape, for sharing.

**You hold the string.** In long form: **It flies on its own. You hold the string.**

## Which file do I use?

| For | Use |
| --- | --- |
| The logo: a sign-in page, a header, a menu, a footer, a document | `logo/svg/yana-horizontal-color-light.svg`, or `…-color-dark.svg` on deep sky |
| A square space | `logo/svg/yana-stacked-color-light.svg`, or `social/avatar.png` (400 × 400) for a profile picture |
| One product | `logo/svg/yana-server-horizontal-color-light.svg`, and the Assistants, Desktop and Cloud (planned) versions |
| One colour: print, stamps, engraving | the `…-mono-deepsky.svg`, `…-mono-black.svg` and `…-mono-white.svg` versions of the horizontal, stacked and kite lockups |
| The kite on its own | `logo/svg/yana-kite-color-light.svg`, and `logo/svg/yana-kite-micro-color-light.svg` at 16 px and below |
| A favicon | `app-icons/web/favicon.svg`, with `app-icons/web/favicon.ico` for older browsers |
| An app icon | `app-icons/macos/yana.icns`, `app-icons/windows/yana.ico`, `app-icons/android/`, `app-icons/ios/AppIcon-1024.png` |
| The small icon of an Android notification | `app-icons/android/ic_notification.png` |
| Yana Desktop's menu bar or tray icon | `app-icons/desktop/trayTemplate.png` (with `@2x`) in the macOS menu bar; `app-icons/desktop/tray.png` in the Windows and Linux tray |
| An assistant's avatar | `assistants/svg/<shape>-<colour>.svg`, and `assistants/svg-small/` below 48 px (as PNG for phones: `assistants/png-small/`) |
| What an assistant is doing | `motion/<state>.svg`, and `motion/<state>-still.svg` when someone asked for less motion; both show one sample kite, the saffron rokkaku |
| The line around an assistant while it works | `motion/working-outline.svg`, and `motion/working-outline-still.svg` for less motion: drawn 1.24 times the avatar's size, centred on its kite tile or photo |
| The picture of an idea on the Ideas page | `ideas/<name>.png` (256 × 256, transparent), by the names in `packages/contracts/src/ideas.ts` |
| A link preview | `social/og-image.png` (1200 × 630), and `social/social-preview.png` (1280 × 640) for GitHub |
| A README | `social/readme-banner-light.png` and `social/readme-banner-dark.png` (1280 × 320), and its buttons `social/readme-button-*.png`, shown at half size |
| The background of an assistant's computer | `../apps/computers/image/background.png` (1280 × 800), drawn by `src/computer-background.mjs` |
| Docs and talks | `social/docs-header.png` (1600 × 400) and `social/slide-title.png` (1920 × 1080) |
| Brand colours and type in brand materials | `tokens/tokens.css` or `tokens/tokens.json`; screens use `packages/design` |

The brand book has the rules for each: clear space, minimum sizes, what never to do, and which colours may meet.

## What the kit holds

- `brand-book.html` and `brand-book.pdf`: the brand book.
- `logo/`: every lockup in `svg/` and `png/`. The horizontal and stacked lockups, the kite and the micro kite without
  spars come in colour for light and dark backgrounds and in one colour: deep sky, white or black. The wordmark comes in
  colour and in white or black, and the four product lockups in colour. The logo's kite has no tail; only the
  assistants' kites do.
- `app-icons/`: macOS, Windows, web, Android, iOS and Yana Desktop's tray, and `inspect/small-sizes.png`, which checks the icon at 16, 24
  and 32 px.
- `assistants/`: the 34 assistant kites, six shapes in six colours with the saffron and red diamonds left to the logo:
  `svg/` with tails, `svg-small/` without, `png/` at 24, 32, 48, 64, 128 and 256 px,
  `png-small/` without tails at 256 px, `expressions/` and `overview.png`.
- `ideas/`: the 61 pictures of the Ideas page, one for each name that the AI may choose, and `idea.png` (the light
  bulb) for an idea that none fits. They are not drawn by this kit: see "The idea pictures" below.
- `motion/`: the six states (ready, working, needs you, done, couldn't finish, paused) as animated SVG, each with a
  still, drawn on one sample kite: the saffron rokkaku. `src/motion.mjs` draws them for any assistant's kite. The
  working outline, a saffron line that runs around the kite tile or the assistant's photo while it works, with its
  still.
- `social/`: the images above, each with the HTML it is drawn from, except the README's buttons (`src/social.mjs`).
- `tokens/`: brand colour, type and kite tokens as CSS custom properties and as JSON.
- `fonts/`: Gabarito and Rethink Sans, as variable fonts, with their licences.
- `src/`: the source of everything above: the palette, the kite's geometry, the wordmark's outlines, the lockups,
  the assistant kites, motion, the social layouts and the book's template.
- `scripts/`: the build (`build.mjs`), its steps and their helpers.
- `test/`: the checks that keep the kit consistent with itself and with this README.

## Using the tokens

Every name in `tokens.css` starts with `--yana-`: `--yana-core-*` for the brand colours, `--yana-kite-*` for the
assistant kites, `--yana-saffron-strong` for saffron text on light backgrounds, and `--yana-font-*`. They do not change
with light or dark mode. Screen colours, which do, are Clarity's.

## Rebuilding

Everything in `logo/`, `app-icons/`, `assistants/`, `motion/`, `social/` and `tokens/`, and the brand book, is
generated. Change the source in `src/`, never an output, then rebuild and check:

```bash
node brand/scripts/build.mjs              # everything, in order
node brand/scripts/build.mjs logo icons   # some steps only
pnpm --filter @app/brand test             # check the result
```

The steps run in this order: `tokens`, `logo`, `icons`, `assistants`, `motion`, `social`, `computer` and `book`. A colour
lives only in `src/palette.mjs` (screen colours come from `packages/design`), and a test refuses one written anywhere
else.

The build needs Node 24 and the repository's dependencies (`pnpm install`): it renders with the Chromium of
Playwright, which `pnpm --filter @app/brand exec playwright install chromium` fetches once per machine. The `icons`
step needs macOS, for `iconutil`, to rebuild the `.icns` file; elsewhere it keeps the existing one.

The wordmark is drawn from Gabarito's outlines, kept in `src/outlines.json`. When the font or the wordmark's letters
change, run `node brand/scripts/build.mjs outlines` first; it needs Swift on macOS.

## The idea pictures

The pictures in `ideas/` were made with an AI image model, all in one style (soft, glossy 3D objects), and cut out to a
transparent background at 256 × 256 pixels. They are not generated by the build and use no colour of the palette. A
test checks that every name in `IDEA_PICTURES` (`packages/contracts/src/ideas.ts`) has its picture, that no picture is
without a name, and that each is 256 × 256 with transparency.

To add one: add the name to `IDEA_PICTURES`, make the picture in the same style, cut it out so that the whole object
shows with a small margin, check it on a light and on a dark background, and save it here under its name.

## Licences

The name, the logo, the kites and everything drawn from them are not under the repository's Apache License: `LICENSE` in
this folder says what is allowed.

Gabarito and Rethink Sans are free under the SIL Open Font License 1.1. Their licence texts are in `fonts/` and
travel with the font files.

The Android robot on a button of the README is Google's, under the Creative Commons 3.0 Attribution License.

The idea pictures in `ideas/` are ordinary illustrations, not part of the brand: the repository's Apache License covers
them.

## Not in this kit

- Applying it to the product: the apps' icons, favicons and assistant picker follow with the apps.
- Trademark clearance for the name and the logo.
- Assets for Arabic and other scripts. The product keeps its own font fallbacks for them.
