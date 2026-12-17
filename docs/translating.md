# Interface text and translations

Yana's interface is in English, and it is built so that more languages can be added by translating one file. The
rules for writing a screen are in "Interface text" in [design/clarity.md](design/clarity.md).

## Where things are

| File | What it holds |
| --- | --- |
| `apps/web/src/locales/en.json` | Every English text of the web interface, by key |
| `apps/web/src/i18n/index.ts` | Starts i18next before the app renders, and sets the page's `lang` and `dir` |
| `apps/web/src/i18n/languages.ts` | `LANGUAGES`, the languages that are turned on, and how one is picked |
| `apps/web/src/i18n/format.ts` | Dates, times and numbers |
| `apps/web/src/i18n/links.tsx` | `OutLink`, a link that leaves the app inside a sentence shown with `Trans` |
| `apps/web/src/i18n/resources.d.ts` | The keys and their English, for the type check. Generated: never edit it |
| `apps/web/i18next.config.ts` | Settings of `i18next-cli` |
| `apps/web/scripts/check-text.ts` | Finds text written in a screen where `i18next-cli lint` does not look |

## Writing a text

```tsx
const { t } = useTranslation();
<h2>{t('memory.facts', { count: facts.length })}</h2>
```

```json
"facts_one": "{{count}} fact",
"facts_other": "{{count}} facts"
```

Outside a component (an error message in `api.ts`), use `i18n.t()` from `apps/web/src/i18n`.

After changing `en.json`, run `pnpm --filter @app/web run text:types`, which writes `resources.d.ts`.

## The checks

- `pnpm check`: a key that does not exist, or a text that needs a value and gets none, fails the type check.
- `pnpm lint`: text written in a screen fails `i18next-cli lint` or `scripts/check-text.ts` (which also reads the
  props of our own components whose names end in `Label`, `Text`, `Title` or `Message`), and a stale
  `resources.d.ts` fails `i18next-cli types --ci`.

Every file of the web app is checked; there is no list of exceptions. A name or a command that the checks take
for text gets `{/* i18next-instrument-ignore: a name, not text */}` on the line before it.

## Adding a language

1. Copy `apps/web/src/locales/en.json` to the language's code (`es.json`, `ar.json`) and translate the values. Keep
   the keys and the `{{values}}`. Add the plural forms that the language has: Arabic uses `_zero`, `_one`, `_two`,
   `_few`, `_many` and `_other`.
2. Add the code to `LANGUAGES` in `apps/web/src/i18n/languages.ts`.
3. Look through the screens in that language.

People whose browser asks for the language then get it; everyone else gets English. A text that the file lacks
shows in English. A right-to-left language mirrors the layout by itself.

This was tried on 17 December 2026 with a partial Arabic file: the app came up in Arabic and mirrored on a computer
and a phone, an English browser on the same server still got English, and the texts left out showed in English.

## What the first added language still needs

The file is most of the work, not all of it:

- **A language setting.** Today the app follows the browser's languages. A setting on the profile lets someone choose.
- **Dates and numbers.** They follow the browser's language; switch them to the chosen one in
  `apps/web/src/i18n/format.ts`.
- **Text that the server writes** stays English: errors, validation messages, the "Searched the web: …" lines of a
  reply and why a reply failed. Making it translatable is a step of its own.
- **Right-to-left languages:** the icons that point (ArrowLeft, Send, SendHorizontal, Reply, Undo, LogOut) and the
  loading line do not mirror yet.
- **Fonts:** Rethink Sans and Gabarito hold Latin letters. Arabic, Hebrew and Cyrillic show in the system's font
  until a font for them is chosen.
- **The first word on screen:** "Loading" in `apps/web/index.html` shows before the app starts and stays English.
