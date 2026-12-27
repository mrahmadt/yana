# Interface text and translations

Yana's interface has three languages: English, Arabic and Spanish. English is the source; each other language is one
file. The rules for writing a screen are in "Interface text" in [design/clarity.md](design/clarity.md), and the words
that the translations use in [translation-words.md](translation-words.md).

## The rule for every change

A change that adds, changes or removes an interface text updates `en.json` **and** the file of every other language in
the same change.

- Use the words of [translation-words.md](translation-words.md), and add a word there when a feature brings a new one.
- When the meaning of an English text changes, change its translations too. The check compares keys, values and plural
  forms; it cannot see that a translation still says the old thing.
- Look at a new or changed screen in Arabic (right to left) as well as in English.
- The rule holds for the web, desktop and mobile, and for the texts that the server writes in `packages/text`: see
  "Texts that the server writes" for which ones have a key, and "What stays in English" for the rest.
- In `ar.json`, a command or path that starts or ends with a sign (`/help`, `./install.sh`) has the invisible mark
  U+200E before or after it. Keep it: without it the sign shows on the wrong side. So has a fixed amount with a Latin
  unit (`64 KB`), before the number. A value that comes in with `{{…}}` needs none when it is made in
  `apps/web/src/i18n/format.ts`; put any other in `<bdi>`, or in `isolate()` from there. Where such a
  value leaves the screen (a file's name, the clipboard), take the marks off with `withoutMarks()`.

## Where things are

| File | What it holds |
| --- | --- |
| `apps/web/src/locales/en.json` | Every English text of the web interface, by key |
| `apps/web/src/locales/ar.json`, `es.json` | The same keys in Arabic and in Spanish |
| `packages/text/src/locales/en.json`, `ar.json`, `es.json` | The texts that the server writes, by key |
| `packages/text/src/index.ts` | How the server writes them (`text`, `say`, `problem`, `untranslated`) |
| `apps/server/src/errors.ts` | The errors of the API, which take a key |
| `apps/web/src/i18n/said.ts` | Shows a sentence of the server in the person's language |
| `apps/web/src/i18n/index.ts` | Starts i18next before the app renders, switches the language, and sets the page's `lang` and `dir` |
| `apps/web/src/i18n/languages.ts` | The languages' own names |
| `apps/web/src/app/account-language.ts` | The account's language: the first use, and signing in and out |
| `packages/contracts/src/languages.ts` | The languages an account can be set to; `LANGUAGES`, the ones that are turned on; and how one is picked. For the server and every app |
| `apps/web/index.html` | "Loading", which shows before the app starts, in each language (a test compares it with `app.starting`) |
| `apps/desktop/src/text.ts` | The texts of Yana Desktop's menus, tray and questions |
| `apps/mobile/src/language.ts` | The texts of the phone app's own screens and notifications |
| `apps/mobile/app.config.ts` | The texts that iOS shows by itself, for each language |
| `apps/web/src/i18n/format.ts` | Dates, times, numbers and lists |
| `apps/web/src/i18n/links.tsx` | `OutLink`, a link that leaves the app inside a sentence shown with `Trans` |
| `apps/web/src/i18n/resources.d.ts` | The keys and their English, for the type check. Generated: never edit it |
| `packages/text/src/resources.d.ts` | The same for the texts that the server writes. Generated: never edit it |
| `apps/web/i18next.config.ts`, `i18next.server.config.ts` | Settings of `i18next-cli`, for the web's and the server's texts |
| `apps/web/scripts/check-text.ts` | Finds text written in a screen where `i18next-cli lint` does not look |
| `apps/web/scripts/check-server-text.ts` | Finds a sentence without a key in the server's errors |
| `apps/web/scripts/check-translations.ts` | Compares every language's file with `en.json`, also in `packages/text` |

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

After changing `en.json`, run `pnpm --filter @app/web run text:types`, which writes `resources.d.ts`, and change the
other languages' files.

A translation keeps the `{{values}}` and the tags of the English text, in the order that its sentence needs. It has the
plural forms of its own language: Arabic `_zero`, `_one`, `_two`, `_few`, `_many` and `_other`; Spanish `_one`, `_many`
(whole millions) and `_other`. A form that stands for one number only may say it in words and leave out `{{count}}` or
`{{amount}}`: Arabic's `_zero`, `_one` and `_two`, and Spanish's `_one`.

## Texts that the server writes

These texts of the server have a key: the errors of its API and its validation messages, all of them, and the few lines
that many people meet: the common failures of an AI provider, a computer, a plugin and a search, the usual lines of tools
in a chat ("Read example.com"), and the usual reasons why a reply failed. Rare technical ones stay English on purpose: add
no key for them.

The server writes such a text in English and sends its key and values beside it. It never needs to know a person's
language; the page shows the key's text in that language. An older page or app, and a key that a page does not know,
show the English.

```ts
throw new NotFoundException('spaces.gone');
throw new ConflictException('places.full', { count: PLACES_MAX });
```

```json
{ "statusCode": 404, "message": "This space no longer exists", "error": "Not Found", "textKey": "spaces.gone" }
```

- The texts are in `packages/text/src/locales`, one level deep under an area (`spaces.gone`), with the same rules as the
  web's. After changing `en.json` there, run the same `pnpm --filter @app/web run text:types`.
- Import the exceptions from `apps/server/src/errors.ts`, not from `@nestjs/common`: they take a key, not a sentence.
- A schema's message is `problem('validation.enterName')`. `parseBody` names the field before the English ("name: Enter
  a name") and finds the key again; the other languages show the text without the field. Zod's own words for a text or a
  number that is too long, too short, too big or too small, and for a web address, have keys too.
- `sayOf('title', 'vaultProblems.titleMissing')` (`apps/server/src/http.ts`) is a text about one field outside a schema.
- `say(key, values)` gives the English, the key and the values together, to pass on or to save; `text(key, values)` gives
  the English only.
- An error that a page and an AI model can both get (`AiError`, `SearchError`, `ServerProblem`, `ComputerServiceError`) has
  the English in `message`, for the model, and the same with its key in `said`, for the page.
- `toolLine('toolLines.read', { name })` (`apps/server/src/chat/tools.ts`) is the line of a tool call, saved with its key as
  `summaryKey` and `summaryValues`. Why a reply failed is saved in `error`, `error_key` and `error_values` of its message.
- A value can be a sentence itself: `say('settings.embeddingFailed', { reason: error.said })`. `saidText` shows it in the
  same language without its full stop, which the outer text writes.
- Words that no screen shows, for a program that calls the API wrongly or for an AI model, are
  `untranslated('No such ask')`. What a model reads stays English.
- Better Auth's errors have their code as the key, under `auth`. A test compares their English with Better Auth's.
- `formatNumber` and `isolate` are applied to the values by `saidText`: send numbers as numbers.

## The checks

- `pnpm check`: a key that does not exist, or a text that needs a value and gets none, fails the type check.
- `pnpm lint`: text written in a screen fails `i18next-cli lint` or `scripts/check-text.ts` (which also reads the
  props of our own components whose names end in `Label`, `Text`, `Title` or `Message`), and a stale
  `resources.d.ts` fails `i18next-cli types --ci`.
- `pnpm lint` also runs `scripts/check-server-text.ts`: a sentence without a key in an error, in a schema or as the
  `message` of an answer fails. `ENGLISH_ALLOWED` in it names the files of providers, search, plugins, computers and videos,
  where a rare sentence may stay English.
- `pnpm lint` also runs `scripts/check-translations.ts`. It fails when a file in `src/locales` or in `packages/text`
  lacks a key or a plural form, has a key that `en.json` lacks, or has other `{{values}}` or tags than the English
  text, and it names the language and the key. It reads every file there, also of a language that is not turned on.

Every file of the web app is checked for text in a screen; there is no list of exceptions. The code of the desktop and
phone apps is not: look there yourself that no text is written in a screen. A name or a command that the checks take
for text gets `{/* i18next-instrument-ignore: a name, not text */}` on the line before it.

## Adding a language

1. Add the language to [translation-words.md](translation-words.md): its style and its words.
2. Copy `apps/web/src/locales/en.json` to the language's code (`fr.json`) and translate the values. Keep the keys, the
   `{{values}}` and the tags, and give each plural the forms of the language.
   Do the same with `packages/text/src/locales/en.json`. `node apps/web/scripts/check-translations.ts` lists what is
   missing.
3. Add the code to `LANGUAGE_CODES` in `packages/contracts/src/languages.ts`, and the language's own name to
   `LANGUAGE_NAMES` in `apps/web/src/i18n/languages.ts`.
4. If its letters are not in Rethink Sans, which holds Latin letters only, choose a font for them. Add it as the Arabic
   one is: the files and their license in `packages/design/fonts`, its name in `fonts` in
   `packages/design/src/tokens.ts`, and an `@font-face` rule with a `unicode-range` in `apps/web/src/styles.css`.
5. For the desktop and phone apps, import the language's file in `apps/mobile/src/language.ts` and
   `apps/mobile/app.config.ts`; the type check asks for it. Add its "Loading" to `apps/web/index.html`. A right-to-left
   language also goes where `'ar'` stands there and in `apps/mobile/src/App.tsx`, and its letters where the Arabic ones
   stand in `news-words.ts` and `NotificationService.swift`; a font of step 4 goes in `Words` (`apps/mobile/src/ui.tsx`)
   and `app.config.ts`.
6. Add the code to `LANGUAGES` in `packages/contracts/src/languages.ts`, which offers the language to people.
7. Look through the screens in that language, on a computer and on a phone.
8. Name the language where the rule for every change is written: here, in `AGENTS.md` and in `design/clarity.md`.

A right-to-left language mirrors the layout by itself. Icons that point flip with the `flip-rtl` class, and code, keys
and addresses stay left to right ("Visual identity" in [design/clarity.md](design/clarity.md)).

## Which language a person gets

- Before sign-in, the screens follow the device: the first of the browser's languages that is turned on, else English.
- The first time a person uses Yana signed in, that language is saved on the account. From then on the account's
  language counts on every device, and only the person changes it, under Language on their Profile page.
- Dates, numbers and lists follow the chosen language, in the browser's regional form of it if it has one (`es-MX`).
  Arabic always has the digits 1 2 3 and the Gregorian calendar.

## The desktop and phone apps

Yana Desktop and the phone app show the web screens of the person's server, and a few texts of their own: menus, the
connection screens, notifications, approving a sign-in.

- They show these in the language that the server's page was last in. The page writes it in `data-language` on its first
  element, the app reads it there (`preload.cjs`, `page-script.ts`) and remembers it. Before the first one, it is the
  device's language if Yana has it, else English. The page of an older server says nothing.
- What the system shows by itself follows the device's language, whatever the account's is: the reason beside a permission
  question on an iPhone or a Mac, and an iPhone notification that the app did not get to write. The buttons of the system's own
  questions are the system's.
- Yana Desktop's standard menu items (File, Edit, Copy, Quit…) have the words of Electron, which are English in every
  language.
- The phone app's screens set their own `direction`, so that Arabic needs no restart and an Arabic phone does not turn an
  English screen around. An address keeps `direction: 'ltr'`.
- `fill()` in `apps/mobile/src/news-words.ts` puts the `{{values}}` into a text of the phone app.

## What stays in English

- **Rare technical texts of the server, on purpose:** what providers, search engines, plugins and computers say when
  something unusual happens, the checks of the system, and the rare lines of tools. "Texts that the server writes" says
  which ones have a key. A new language needs only those.
- **Rare validation messages:** Zod's own words for a request that no form of Yana sends ("Invalid input: expected
  string…").
- **What is not for a screen:** the log, `./install.sh` and what an AI model reads.
