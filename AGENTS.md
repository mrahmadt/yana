# Yana: rules for coding agents

## Design

Every screen on web, desktop, mobile and Yana Cloud follows Clarity, the Yana design standard.

- Read [docs/design/clarity.md](docs/design/clarity.md) before designing, building or reviewing any screen, page,
  dialog or component.
- Take every color, font, text style, spacing value, width, corner radius, control size and button look from
  `packages/design` (`generated/clarity.css` on the web, desktop and Yana Cloud; `generated/clarity.native.ts` on
  mobile). Never write a raw value in a screen.
- Change the look only in `packages/design/src/tokens.ts`, then regenerate and run its tests
  (`pnpm run build` and `pnpm test` in `packages/design`). Update Yana Cloud's copy of `clarity.css` in the same change.
- Take the logo, assistant kites, motion and app icons from `brand/` (see its `README.md`). Change them only through
  `brand/src/` and its build; never edit a generated file there by hand.

## Interface text

- Every text that people read in the interface comes from `apps/web/src/locales/en.json` through `t()` or `Trans`.
  Follow "Interface text" in [docs/design/clarity.md](docs/design/clarity.md) and
  [docs/translating.md](docs/translating.md). After changing `en.json`, run `pnpm --filter @app/web run text:types`.
- Yana's languages are English, Arabic and Spanish. Every change that adds, changes or removes an interface text
  updates `en.json` and the file of every other language (`ar.json`, `es.json`) in the same change, with the words of
  [docs/translation-words.md](docs/translation-words.md).
- An error or a validation message of the server has a key in `packages/text/src/locales` in the same three languages
  ("Texts that the server writes" in [docs/translating.md](docs/translating.md)). Never throw a sentence.
- When the meaning of an English text changes, change its translations too. `pnpm lint` finds a missing key, value or
  plural form, but it cannot see a changed meaning.
- Check every new or changed screen in Arabic (right to left) as well.
- The few common lines of the server also have a key there: the usual failures of an AI provider, a computer, a plugin
  and a search, the usual tool lines of a chat, and why a reply failed. Rare technical ones stay English on purpose: add no
  key for them ("What stays in English" in [docs/translating.md](docs/translating.md)).
- These rules hold for the web, desktop and mobile.

## Dependencies

- After a change of dependencies, run `node scripts/third-party-notices.mjs` on Linux (x64) and commit
  `THIRD_PARTY_NOTICES.txt` in the same change.
