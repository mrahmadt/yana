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
