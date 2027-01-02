# Clarity: the Yana design standard

Clarity is the look and behavior of every Yana screen: web, desktop, mobile and Yana Cloud. Build every new screen
to it from the start.

## Where the standard lives

| What | Where |
| --- | --- |
| Values: colors, fonts, text styles, spacing, gutters, widths, corners, control sizes, shadows, focus ring, button looks | [`packages/design/src/tokens.ts`](../../packages/design/src/tokens.ts), the only source |
| Web, desktop and Yana Cloud | [`packages/design/generated/clarity.css`](../../packages/design/generated/clarity.css): CSS variables, light and dark |
| Mobile (React Native) | [`packages/design/generated/clarity.native.ts`](../../packages/design/generated/clarity.native.ts): the same values, resolved per theme |
| Fonts | [`packages/design/fonts`](../../packages/design/fonts): Rethink Sans, Gabarito and IBM Plex Sans Arabic, with their licenses |
| Rules for using them | This document |

Rules for every screen:

1. Use the shared names only. Never write a raw color, font size, spacing value, corner radius or width in a screen.
   On the web that means `var(--color-ink)`, `var(--space-16)`, `var(--radius-control)` and so on; on mobile,
   `clarity.colors[theme].ink`, `clarity.space`, `clarity.radius.control`.
2. If a screen needs a value the standard does not have, add a named role to `tokens.ts` with a clear use, regenerate,
   and describe it here. Do not add a local palette or a one-off value.
3. To change the look, change `tokens.ts`, run `pnpm run build` in `packages/design`, and commit the source with the
   regenerated files. `pnpm test` there fails if the generated files are stale or a text color loses contrast.
4. Yana Cloud keeps a copy of `clarity.css` and checks that it matches this one. Update the copy in the same change.

Native operating-system menus, dialogs, pickers, notifications, permission prompts and title bars keep the system's
own look and button order. Clarity applies to what the app draws.

## Brand assets

The logo, the assistant kites, their motion, the app icons and the brand story live in [`brand/`](../../brand), with
the [brand book](../../brand/brand-book.html) and a [guide to which file to use where](../../brand/README.md).

- The logo: `brand/logo/svg/yana-horizontal-color-light.svg`, or `…-color-dark.svg` on a dark canvas (`<Logo />`). The
  kite alone: `yana-kite-…`, and `yana-kite-micro-…` at 16 px and below. The logo's kite has no tail.
- Favicon and app icons: `brand/app-icons/`.
- An assistant's avatar: `brand/assistants/svg/<shape>-<colour>.svg`, and `brand/assistants/svg-small/` below 48 px.
  Each assistant gets a default kite from its id, as the brand book's Default kite rule sets.
- What an assistant is doing: `brand/motion/<state>.svg`, with `<state>-still.svg` when reduced motion is on.
- Do not recolour, stretch, outline or redraw the logo or the kites. Their colours are the brand's own and are not
  screen colours; everything else on a screen uses the Clarity names. In a header an assistant's picture may have a
  thin ring (`header-ring`) around its tile, which is navy; the kite itself stays as it is.

## Visual identity

- Navy is Yana's own look, and a person can choose another ("Looks" below). Light mode: a navy header with fine lines like
  kite strings, the page under it as a pale gray sheet with a gold edge, white surfaces (`panel`) with a line around them,
  and navy reading text. Dark mode: navy surfaces with a line around them on a darker page.
- Golden yellow `action` for the primary action, with dark navy words on it. Keep most surfaces neutral.
- User messages sit in a rounded navy bubble. Assistant replies are unboxed readable text; rich results and
  approvals have their own bounded surfaces.
- The Yana kite artwork, wordmark and fonts are brand assets. Clarity does not recolor them.
- English first, for a global audience, with Arabic and Spanish. Keep right-to-left support: use logical layout
  properties (start/end, not left/right) and keep the direction of names, chat text, code and mixed-language content.
- In right-to-left, an icon that points along the text flips, with the `flip-rtl` class: back and forward arrows, Send,
  Reply, sign in and out. Clocks, checks, media controls, and turning arrows do not.
- Code, commands, keys, web addresses, emails, phone and card numbers read left to right in every language. `styles.css`
  does this for `code` and for the email, address, phone, password and one-time code inputs; elsewhere set `dir="ltr"`.
- A name, title or value in another direction than the page keeps its own order but starts on the side where the page's
  text starts: put it in `<bdi>`, or set `dir="auto"` on its `.label` or `.supporting` text. `styles.css` aligns it.
- Calm, concrete language. No canned enthusiasm, decorative sparkles, fake activity, generic prompt grids or slogans
  on task screens.

## Looks

A look is a set of values on one design, in `looks` in `tokens.ts`. It changes color, font and background, never the
layout. A screen uses only the names below and the color roles; it never asks which look is on, and `styles.css` never
names one (a test holds this).

| Look | What it is |
| --- | --- |
| Navy | The default. Navy and gold: a navy header with fine lines like kite strings, and the page under it as a sheet with a gold edge |
| Sky | The page is a sky, from blue at the top to nearly white, and the header lies on it. White surfaces have a soft shadow |
| Saffron | A saffron header, titles in Gabarito, and navy for the open tab, the person's message and the main button. In dark mode saffron and navy change places there |

A person chooses it in Your account, Profile. It belongs to the account, on every device; the browser keeps a copy for the
first paint (`apps/web/src/look.ts`), and `<html>` has `data-look` for a look that is not the default. In the generated CSS each such
look is a whole set, so that no value of another look is left.

| Name | What a look gives |
| --- | --- |
| Color roles | Its own page, header, tabs, message, selection, tonal and status colors. The others are shared |
| `--page-fill` | The page: a color, or a gradient that ends in `canvas`. What stays at the bottom of a page is painted in `canvas` |
| `--header-fill` | The header: a color, a pattern over a color, or transparent |
| `--strip-fill` | Behind the phone's clock, before the app shows the clock in light letters |
| `--scroll-fade` | What the text that scrolls under a header fades into: the page's fill, or `none` |
| `--menu-fill` | The side menu: the page's fill, or the header's |
| `--menu-art` | What is drawn in the free space of the side menu, such as Sky's lines of wind, or `none`. It shows only where it fits whole, and never moves |
| `--menu-logo-light`, `--menu-logo-dark` | Which logo the side menu shows, as its `display` |
| `--shadow-card`, `--shadow-bubble`, `--shadow-composer`, `--shadow-tab-open`, `--shadow-menu` | Shadows, or `none`. The Android app has none in any look: its web view draws them slowly |
| `--sheet-radius`, `--sheet-edge-width` | The page under a header as a sheet: its round top corners and the line on its edge, or 0 |
| `--radius-composer` | The corners of the message box |
| `--font-title`, `--text-page-title-weight`, `--text-section-title-weight` | Titles |
| `--button-primary-…` | Its own main button, where it has one |
| `--pattern-strings` | Shared: the fine lines on Navy's header |
| `--pattern-wind`, `--pattern-wind-faint` | Shared: the lines of wind in Sky's side menu, in light and in dark mode |
| `--look-…-swatch`, `--look-…-swatch-mark` | Shared: the two colors that show each look in the settings |
| `--light-clock` | `1` where the header and the side menu are dark in light mode: the page asks the phone app for light clock letters (`LightClock` in `apps/web/src/phone/bridge.ts`) |

- What stands on the page itself, such as supporting text, an error, a line or a field, is read on the darkest part of
  the sky too. The package test checks the text and the borders of controls on every color of the page's fill.
- The apps' own screens and their first picture have the default look on a plain `canvas`. The widgets are white, like a
  card.

## Colors

Each role has a light and a dark value in `tokens.ts`. Use a role for its meaning, never for its look: an action color
is never a link, status or focus color.

| Role | Use |
| --- | --- |
| `canvas` | Main app background, where `--page-fill` cannot be |
| `panel` | Dialog, editor or distinct content surface |
| `subtle` | Quiet secondary surface |
| `ink` | Main text and meaningful icons |
| `ink-muted` | Readable supporting text |
| `separator` | Decorative dividers, on a card and on the page; never the only boundary of an input. It may be see-through: only for lines |
| `control-border` | Boundary of an input or control |
| `card-border` | Edge of a card on the canvas: a line. Sky has none in light mode, where the shadow is the edge |
| `composer-border` | Edge of the chat's message box and of a card that asks, in the same way |
| `header`, `on-header`, `on-header-muted` | The bar at the top of a page with its tabs: its fill, its words and icons, and its quieter words |
| `header-mark` | The unread dot and the dot of a computer in use in the header, and the line on the edge of the sheet under it |
| `tab-open`, `on-tab-open` | The open tab of an assistant: its pill and its word |
| `on-menu`, `on-menu-muted`, `menu-edge` | The side menu: its words and icons, its quieter words, and the line beside the page |
| `menu-open`, `on-menu-open`, `on-menu-open-muted` | The row of the open chat in the side menu: its fill, its words, and its quieter words |
| `menu-mark`, `menu-alert` | On a chat's row in the side menu: the unread dot, and the sign of a problem |
| `header-ring` | The ring around an assistant's picture in the header |
| `action`, `action-hover`, `action-pressed` | Primary action fill at rest, under the pointer, pressed |
| `on-action` | Words and icons on `action` |
| `focus` | The focus ring |
| `link` | Text links, always with an underline |
| `selection` | Selected row or tab, with `ink` |
| `tonal`, `tonal-pressed` | Tonal button fill at rest; under the pointer and pressed |
| `user-bubble`, `on-user-bubble` | User messages only: the bubble and its words |
| `danger`, `danger-soft`, `on-danger` | Errors and losses; words on a solid danger button. Never a success message |
| `success`, `success-soft` | Confirmed success |
| `warning`, `warning-soft` | Caution that needs attention |
| `information`, `information-soft` | Context that is not an error |
| `github`, `on-github` | GitHub's button look: its fill, and the words and mark on it |
| `linkedin`, `facebook`, `reddit`, `whatsapp` | The mark of that site on a link to it, and nothing else. Changed a little where the site's own color is hard to see, for 3:1. The X mark is `ink` |
| `logo-tile` | Behind a plugin's logo, a payment card's or a website's icon, white in every look and theme, as most logos are drawn for white. A plugin's logo with a background of its own fills the tile; any other keeps a margin of 4 px |

Surfaces:

- A card, a list in a card or a tile on the page: `panel`, a `card-border` line and `--shadow-card`.
- The same inside a dialog, which is white already: a `separator` line and no shadow.
- An input, or a card that is chosen by pressing it, keeps its line: the line says that it can be used. The
  chat's message box is the exception (`composer-border`).
- `subtle` is for a quiet part inside a white surface. Avoid it for a box on the canvas, where it hardly shows.
- The header has `--header-fill`, with no line and no shadow. What opens from it, such as a menu, has the usual colors.
  In the phone app the header goes on behind the clock.
- The side menu has `--menu-fill`. What stands on it takes the `menu` colors (`--ground-ink` and `--ground-muted` in
  `styles.css`); its white cards and bar, and the menus that open from it, have the usual ones.
- An iPhone Duo keeps its clock in a strip on the right (folded, and unfolded on its long side). There the header goes on
  down the strip, with the chat's buttons under the clock as icons: the menu button, the assistant's tabs, and at the
  bottom its other buttons. The open tab is `header-mark` with a `header` icon. The strip stays on the right in Arabic.

Accessibility:

- Gold on white is about 1.8:1. Gold never carries small text, links, white words, or the only focus or input
  boundary on a light surface.
- Focus: a 2px gap in the surrounding surface color, then a 2px `focus` ring (`--focus-ring-gap`,
  `--focus-ring-width`). Keep it visible in forced-colors mode. Never remove an outline without a working replacement.
  A title that gets the focus when its view opens, for screen readers, is no control and has no ring.
- Text needs at least 4.5:1 against its actual surface; control boundaries, meaningful icons and the focus ring need
  3:1. The package test checks the reference pairs; check blends, overlays and images on the real screen.
- Never show state, selection or status by color alone. Disabled controls stay identifiable and are really disabled.

## Fonts and text

Use Rethink Sans (`--font-sans`) for reading and controls, and `--font-title` for titles: Rethink Sans too, unless the
look has another. Gabarito (`--font-display`) is only for brand and display uses set by the brand kit, for such
titles, and for the name of the space in the side menu. IBM Plex Sans Arabic is the Arabic font: it follows both in their variables, so Arabic
letters use it while Latin letters and digits stay as they are, and it loads only when a page shows Arabic letters. Keep
its files unmodified: a changed file may not carry its name. On mobile, `Words` in `apps/mobile/src/ui.tsx` does the same. Serve the font files from `packages/design/fonts` with the app; sign-in and other
sensitive pages make no third-party font, image or analytics requests.

| Text style | Use |
| --- | --- |
| `page-title` | One per page |
| `section-title` | Sections within a page |
| `reply-title` | The top heading inside a chat reply (`#`); its `##` uses `section-title`, smaller levels step down from there |
| `menu-title` | The name of the space in the side menu, in `--font-display` |
| `body` | Reading text and editable inputs |
| `label` | Field labels, button words, dense list row labels |
| `supporting` | Hints and secondary text |
| `metadata` | Timestamps and similar small details, and the words of a small button |
| `status-code` | The large status number on an error page (404, 500), in `--font-display`, once per page |

Honor browser zoom and native text scaling; these are defaults, not fixed heights. Never shrink essential content to
`metadata` to make it fit. Use tabular numerals for aligned numbers.

## Spacing, widths and corners

- Spacing steps: `--space-4` to `--space-48`. Use 24 between sections, 16 between field groups, 8 between related
  controls and 4 to 8 between a label and its supporting text.
- Gutters: `compact` below 360 wide, `narrow` from 360, `wide` on large screens.
- Content widths: `auth` for sign-in and sign-up, `form` for editors on their own, `reading` for pages, settings,
  reading and chat,
  `wide` for wide lists and workspaces, `corner-card` for the corner card. Use a named width; do not invent a max-width
  per page. Widths exclude the gutters, and controls fill the available width. Native screens use matching adaptive widths.
- Corners: `control` for controls, `card` for file and data cards, `dialog` for dialogs and approval shells, `bubble`
  for user messages with `bubble-tail` on the trailing lower corner.
- Pictures from the web in a reply: whole, within the chat's width and at most `--picture-height` high, with `card`
  corners.

## Controls

- Web and desktop controls are at least `--control-height` high for a mouse and give at least `--control-touch-target`
  on touch screens. Native controls are at least `clarity.control['native-height']` high. Icons may be smaller than
  their tap area. Tap areas never overlap.
- Button looks per variant and state are in `tokens.ts` (`--button-<variant>-<state>-fill|ink|border` in CSS,
  `clarity.buttons[theme]` on mobile). Touch screens have no hover and use `pressed`.
- An optional action under a line of the chat, such as Undo or Snooze, is a small button: `.button.small`,
  `--control-small-height` high, its words in the `metadata` size, with the full `--control-touch-target` as its tap area on touch screens. An answer the
  chat waits for, and every button outside the chat, keeps the full size.
- Disabled buttons use `--button-disabled-*`, real disabled semantics and no hover or press response.
- A busy control keeps its variant, words and width and shows a busy indicator that assistive technology announces.

### Clear controls

Every tappable control looks tappable at rest.

1. Every button has a shape: primary (gold), secondary (outlined) or tonal (soft gray fill). Icon buttons are the
   exception: the icon is the shape, with a specific accessible name and, on the web, a tooltip with the same words.
   `github`, dark in light mode and light in dark mode, is only for "Star on GitHub".
2. A borderless quiet button is only a way out (Cancel, Not now) beside a shaped button. Never alone, never in a list
   row. The one exception is the Text toggle below.
3. Text links appear only inside sentences or as a single "go to" line, always underlined. A link
   or a button that leaves the app has no arrow or other mark for it.
   A link never performs an action; actions are buttons.
4. A list row has one obvious tap target, an optional status, and a ⋯ menu for the rest, named "More actions for
   *name*".
5. Losses look like losses: red and last in a menu, after a separator; `danger-outline` beside other buttons; solid
   `danger` only in the final confirmation, which names what is lost. `danger-quiet` for a risky action that stands
   alone or among text-weight actions.
6. Show/hide controls carry ▾/▴ and expose their expanded state.
7. Phone header actions are icons with names (⋯ Options), never a word in the title's color beside the title.
8. One primary button per task: the one that commits it.

Icons come from one family, Lucide, on every platform. The one exception is the picture of an idea on the Ideas page: a soft 3D
object from `brand/ideas`, chosen by the AI among the names in `packages/contracts/src/ideas.ts`. It is decoration (an
empty `alt`), `--space-48` wide, and no other screen uses these pictures.

## Components

| Pattern | Requirements |
| --- | --- |
| Button | Named action; rest, hover, pressed, focus, busy and disabled states; variants as in Clear controls. |
| Icon button | Same states and targets as Button, a specific accessible name and a tooltip on the web that never holds the only explanation. |
| Text toggle | `TextToggle` in `apps/web/src/components/overlay.tsx`. A show/hide control in words, with no box, for secondary detail inside a chat reply ("8 results ▾" after a search), for the rest of a plugin tool's long description, for help under the card of a page outside the app, and for what a finished step showed or a way to check inside one. `ink-muted` at `label` weight, the size of the text around it, ▾/▴, underlined under the pointer, with its expanded state exposed. Elsewhere use a shaped button or Disclosure. |
| Steps of a reply | `Steps` in `apps/web/src/chat/chat-view.tsx`. Two or more tool calls in a row are one line, closed at first, that opens to a line for each ("Used WhatsApp · 4 steps ▾"). While the assistant works, one line that never wraps says what it does now, also for a single call: the assistant's mark in its Working state with the outline, the step, its seconds and the count; the whole line opens it. In a group, the mark above the reply is still while this one moves. Until the reply ends, a background job folds too and keeps its Stop under the closed line; after that it has a line of its own. A long wait for another assistant shows Answer now there too. The line names what failed or was not done. Cards, reminders, answers of other assistants, pictures and plugin views never fold (`steps.ts`). |
| Link | Real links for navigation, buttons for actions. Visible focus and an underline. |
| Text field | Visible label, input, optional useful hint and a field error linked to it. Correct input type, autofill and keyboard. |
| Password and code | Allow password managers and paste. The password on sign-in and on setup's account step uses `PasswordInput` in `apps/web/src/components/ui.tsx`, with its Show password button. One-time codes support autofill and the number keyboard. |
| Save bar | `SaveBar` in `apps/web/src/components/save-bar.tsx`. The end of every settings form that is saved with a button, one per page: Save, then "Unsaved changes" or "Saved." beside it, and the error above. It stays in view while the form scrolls, and at the bottom of the screen on a phone. Save is off until something changes. Leaving with unsaved changes asks: Keep editing or Discard changes; reloading or closing the tab shows the browser's own warning. Not for dialogs or for settings that apply at once. |
| Text area | Visible label, readable size, grows or scrolls within bounds. |
| Switch | `Switch` in `apps/web/src/components/ui.tsx`. A setting that applies at once: its label, an optional line about it, and the switch at the row's end; the whole row is the target. A checkbox with `role="switch"` and its state exposed; off is an outlined track, on a filled `ink` track. Only for a setting that applies at once (Choice). |
| Choice | Checkbox for independent choices, radio for one of several, switch only for a setting that applies at once. Label and control share one target. |
| Choice shown as cards | One of a few options that need a line each (the levels of effort, the starts of a new assistant), or several people-like things (a group's assistants): a card with an icon or picture, a name and at most one short text. A radio group or checkboxes. The chosen card has an `ink` border, and its icon the `action` fill. In rows on a phone. |
| Assistant's look | `apps/web/src/components/assistant-look.tsx`. `LookChoice`: a few kites at once, the rest behind ⋯, and a photo. `PersonalityChoice`: one word each, with a sentence the assistant could say under them. The assistant shows large beside them as it will be. |
| Settings in rows | `.setting-rows`. A few settings with one control each, in a card: the words, and the control at the row's end; under the words on a phone. What most people never change is under More settings. |
| Segmented choice | `SegmentedChoice` in `apps/web/src/components/ui.tsx`. One of a few short options (up to about four) shown side by side as segments that share the row, for a setting saved with its form. A radio group with a visible label: arrow keys move the choice; the chosen segment has the `selection` fill and an `ink` border; segments wrap when they do not fit. A disabled option says why in the hint. A hint that changes with the choice is announced. For longer options with a description, use choice cards. |
| Tabs and navigation | Visible and announced selected state, clear focus, predictable back. `Tabs` in `apps/web/src/components/tabs.tsx` groups related views in equal segments. Tab enters on the selected view. Left and Right follow the visual order; Home and End select the first and last views. |
| Menu | Labeled trigger, risky actions grouped last, keyboard and touch support. An item that cannot be chosen now stays, with the reason under it. A long one has groups with a small heading (`.menu-label`), what most people need first. A small setting (the theme) can be one row of icon segments, each with an accessible name and a tooltip; choosing one keeps the menu open. |
| Page header | `PageHead` in `apps/web/src/components/page-head.tsx`. The start of every page but a chat: one `page-title`, at most one short line under it, and the main action at the end. Always in the page's own column, never in a bar above it. |
| Side menu | `apps/web/src/app/sidebar.tsx`. Chats first: each row has its picture, name and time, with the newest message, or what the assistant is doing, under them. + beside a heading makes a new one. The name of the space stands above them as a title, in Gabarito, and opens the list of spaces. The places, the person and Settings share one white bar at the bottom (`.menu-bar`). The other places are one row of small tiles (Ideas first, with the number of new ideas at its icon's corner, in `information` with `panel` words), with a second row only when the words of a language need it, and Settings is beside the person's name. On a wide screen the button beside the logo hides it, for the page to fill the screen, and the menu button at the start of the header shows it again; the device remembers it, and the settings menu always stays. On a phone it is a drawer. In the iPhone app a swipe from the edge opens it on an assistant's page, a group's chat, the places of the menu and the settings pages (there the settings menu), and goes back on every other page (`menu-swipe.ts`). |
| Assistant tabs | `apps/web/src/app/assistant-page.tsx`. An assistant's page has one head (picture, name, what it is doing) with tabs under it: Chat, Files, Open work, Routines, Memory, with a number on Open work and Routines. The open one is a pill (`tab-open`). How it is set up is in Settings, behind the gear. The Computer button beside the gear opens the Computer window over the tab that is open: an icon with its word on a wide screen, the icon alone on a phone, and a dot (`header-mark`) while a reply in this chat uses the computer, which its accessible name says too. On a phone the tabs, the Computer button, Saved replies and the gear are one menu at the end of the head (`MenuButton`), with the numbers beside the names; its button has the dot for a computer in use and for a new reply, and the line under the name says which page is open. An iPhone Duo keeps them in its strip. |
| Vault tabs | `VaultTabs` in `apps/web/src/app/vault-page.tsx`. Tabs with a line under the open one, under the page header: Items and Payments, with the number of each, on a phone too. |
| Page outside the app | `AuthFrame` in `apps/web/src/components/auth-frame.tsx`. Sign-in and every short page before or outside the app: the logo over one card in the middle, with a centered title and one line under it. On a phone the page itself is the card. Help that few people need, such as for a lost password, opens under the card with a Text toggle. |
| Find box | `.find-box` around an input. A search that runs when asked, such as for an address: the magnifier at the start and a quiet Find button inside the box at its end, the one quiet button that stands alone. Enter does the same. |
| Explained choice | `PickList` in `apps/web/src/components/pick-list.tsx`. One of a few options that each need a line of explanation, chosen where they are explained: rows that fill one card, with an icon tile at the start and the radio at the end. The chosen row has the `selection` fill. |
| Lines that open | `.row-card` with `.row-card-row` buttons. A saved thing shown as lines, such as a routine or the settings of Backups: the line's name is small, its value stands out, and the whole line is pressed to change that one thing. What most people change comes in the first card. |
| More options | `MoreOptions` in `apps/web/src/components/more-options.tsx`. In a form, only the fields that most people need are open; the others wait behind one row that names them. It is open from the start when one of them has a value, and opens when one has a problem. |
| Plugin tools | `ToolRules` and `ToolSummary` in `apps/web/src/plugins/parts.tsx`. A plugin's tools are always in groups: the ones that say they only read, the ones that can change things, and, when there are any, the ones that assistants are not offered. On the plugin's page each tool has Allow, Ask and Block beside it, under it on a phone, and more than ten tools get a search box. Before a plugin is added, each group is one row that opens. |
| Adding in two steps | The windows that add a plugin. The first step asks for one thing, such as an address; the second says what it brings ("Add Notion?"), with Back and a button that names it. |
| First chat | A chat with no messages: the assistant says hello, with the message box and four ideas in the middle. An idea puts the start of a message in the box and never sends it. In a main assistant's first chat, the four tiles are what to connect instead (`FirstPlugins` in `apps/web/src/chat/first-plugins.tsx`): each opens a sheet over the chat with up to five plugins that the catalog has for it, and gets a check mark once one is added. No plugin is named in the code. |
| End of the setup | `ReviewStep` in `apps/web/src/setup/step-review.tsx`. A page of its own, without the steps: the assistant that Yana made, large between two other kites, one line and one button, which opens its chat. What was left for later is one sentence that names Settings. |
| File versions | `FileVersionsLine` in `apps/web/src/files/versions.tsx`. Above a changed file's preview, and in File details: who changed it and when, which other version is kept, and View, Download and Restore for it. Restore asks nothing, because Restore again undoes it. A file card whose file changed since says so under the name. |
| File preview | `FilePreview` in `apps/web/src/files/files.tsx`. A dialog with the file, its name and Close. Its buttons are Share (the file itself, to another app), Use in chat, and ⋯ with Full screen and Download: above the file, and on a narrow screen under it, near the thumb. Where the browser cannot share the file, Download stands in place of Share (`useShare` in `share.tsx`). In full screen the file fills the screen under Exit full screen and Close. A video has the player's own full screen. |
| Made picture | `MadePicture` in `apps/web/src/files/files.tsx`. A picture the assistant made, under its answer: whole, at most `--picture-height` high, with `card` corners. The whole picture opens its preview, where Download is. |
| Sources | Under an answer: up to three sites as small chips, then "2 more", which lists every page by its title. |
| Settings menu | `apps/web/src/app/settings-nav.tsx`. Four groups, always all in view; one is open, the one of the page that is open. Each is a white card on the fill of the side menu. On a phone the settings button opens the menu as a page of its own, on the canvas, with every group closed. |
| File tile | `FileTile` in `apps/web/src/app/files-page.tsx`. A file as a picture (a thumbnail, or the icon and ending of its kind), its name, short details and the start of its description. The whole tile opens it; everything else is in its ⋯ menu, with Delete last. Two in a row on a phone. |
| Computer window | `ScreenPanel` in `apps/web/src/chat/screen-panel.tsx`. An assistant's computer with two tabs: Screen, live, and Files, its newest files (`ComputerFilesView`), each with Download and a ⋯ menu. The screen stays connected while Files is open, so that the person's control stays too. |
| Card logo | `CardTile` in `apps/web/src/app/vault-parts.tsx`. A payment card of the vault shows the logo of its type (Visa, Mastercard and so on) on a `logo-tile` tile, and in its form as the number is typed. A type that is not known keeps the card icon. The logos are in `apps/web/src/components/card-logos`. |
| One row for each fact | Basic memory in `apps/web/src/app/memory-page.tsx`. A box at the top adds one; each row is changed or deleted by itself and saved at once. |
| Agenda | Routines in `apps/web/src/app/routines-page.tsx`, in the order of `routine-agenda.ts`: what needs the person, what runs now, then day by day, and last what has no day. The time starts the row; the icon's color tells a task (`information`) from a reminder (`warning`). A row says how the last run went only when it failed. |
| Filter chips | `FilterChips` in `apps/web/src/components/filter-chips.tsx`. Choices over a list, one chosen and filled with `ink`, with counts where they are known. They wrap; on a phone they are one line that scrolls sideways. For Files, Vault and Activity. In Plugins, whose list has many categories, they stand beside the list on a wide page, one under the other, stay in view, and the chosen one is filled with `selection`. |
| Lines that open a page | `.plugin-line` in `apps/web/src/styles.css`. A long list in one card, with headings between its groups: a picture, the name and one sentence, a note on a wide page only, and at most one button or a menu at the end. The whole line opens the page. For Plugins. |
| Page of something to add | `PluginInfo` in `apps/web/src/plugins/catalog-page.tsx`. A large picture, the name, who made it and one sentence; what it can do, each with an icon; and one card with the main button, how it is added, whom to trust and the facts. The card stands at the side on a wide page, and follows the sentence on a narrow one. For a plugin that the person does not have. |
| Mention chip | `MentionChip` in `apps/web/src/chat/mention-chip.tsx`, and the same in the chat's message box (`message-box.tsx`). An assistant named with "@": its picture and its name in bold, in a `tonal` chip inside the line (`canvas` in the user's bubble). In a message it is a link to the assistant's page, which its shape says without an underline; in the box it is one piece that Backspace takes whole. The "@" is not seen, but is copied and read aloud. Everyone has some of the group's pictures and no page. |
| Card that asks | `AskShell`, `AskFacts` and `AskEnd` in `apps/web/src/chat/ask-shell.tsx`. Every card in the chat that waits for an answer: an icon, a question as its title and who asks, the facts as names and values, then the buttons, and the notes in one quiet place under them. A card about money has the `warning` icon. What the person must know before they answer (no total could be read) stays above the buttons. |
| Buttons under a reply | `ReplyActions` in `apps/web/src/chat/chat-view.tsx`. The newest reply shows them. An older one shows them when it is pointed at, tapped or reached with the keys, and while one of them is in use. A screen reader always finds them. |
| Dropped files | `useFileDrop` and `DropHint` in `apps/web/src/files/drop.tsx`. Files held over the chat or the Files page: the page fades inside a dashed line, and a small panel says what a drop does. Dropped elsewhere they do nothing. |
| Held paperclip | `useHoldPhotos` in `apps/web/src/phone/hold-photos.tsx`. In the iPhone app holding the paperclip shows the five newest photos above the message box; the finger slides to one and lifts to attach it. The photo under the finger is larger with an `ink` border. A shortcut only: a tap on the paperclip opens the phone's own choice, which has every photo. |
| Days | A list by day (Routines, Activity): a small heading for each day, "Today" and "Yesterday" in words, and one card of rows under it with the time in each row. |
| Assistant stack | `AssistantStack` in `apps/web/src/components/kite.tsx`. Who uses a thing, at the end of its row: up to three marks over one another. |
| Bars | Usage: a bar for each day in `ink`, the last one, today, in `action`. The number they add up to stands above them, and a screen reader hears the first day and the highest one. |
| Server status | `apps/web/src/app/status-page.tsx`. What is used now: the whole server as four totals in one card, then one table of computers and parts of Yana, the most used first. A bar shows the share of the row's own limit. From 90% on, and for a load above the number of CPUs, the bar and the words turn to `warning`. On a narrow page each row is a block with its three numbers named. Shows "Live" beside the title while it follows, and "Not updating" when an answer did not come. |
| List row | Identity, label, optional detail or status, one main tap target and a ⋯ menu. Long text wraps. |
| Steps | `Step` in `apps/web/src/app/vault-ssh.tsx`. A few things to do in order on one page: a number that becomes a check mark, and only the current step shows what to do. What a step showed can be opened again. |
| Names and values | `.vault-fields.lines`. Short names and values stand on one line, with the buttons for the value at the end. |
| Notice | Information, success, warning or error, each with its own role colors. Says what to do next. |
| Status and progress | Words plus a non-color sign. A percentage only with real progress data. |
| Empty, loading, denied | Tell apart no items, unavailable, denied and failed. No fake success or activity. |
| Page state | `PageState` in `apps/web/src/components/page-state.tsx`. In place of a page's content when there is none: an icon, what is so, one line about it and one button to go on. `LoadProblem` for content that could not be read, always with Try again; `Gone` for something that was deleted or an address that Yana does not have. Never a notice alone at the top of an empty page. |
| Idea card | `apps/web/src/app/ideas-page.tsx`. The Ideas page is one column of cards on the reading width, also on a wide screen. A card has four parts: the idea's picture with its title and the ⋯ menu (Not for me), two sentences in `ink-muted` with the words that name the source as a link, and one full-width secondary button that names the result. The button opens the assistant's chat with the idea's message in the box, not sent. No other card on the page, and no second button. |
| Loading | `Loading` in `apps/web/src/components/loading.tsx`. Nothing for 300 ms, then a skeleton of the content's shape (chat, rows or form) with a shimmer; on a whole page still waiting after 1 s, the Working kite (the assistant's own when known) and words for what it waits for. An action the person started shows `Waiting`: a small Working kite and specific words. |
| Refreshing | Content that stays on screen while it reloads keeps showing and gets a thin line moving under the page header instead of a skeleton. Build it with the first screen that refreshes this way. |
| Corner card | `CornerCards` in `apps/web/src/app/corner-card.tsx`. News that can wait, over the page: under the header at the end on a wide screen, above the message box or the save bar on a phone. One at a time, and the server says which. It blocks nothing, takes no focus and is announced politely; Close and every answer are kept on the server. |
| Security notice | `SecurityNotice` in `apps/web/src/app/security-notice.tsx`. For admins, above every page: an error Notice with a message from Yana Cloud, until the server has the version that solves the problem. Update now leads to Updates; Remind me tomorrow hides it for a day, for this admin. It has no Close. The message is plain text, never with links. |
| Share Yana | `ShareYana` in `apps/web/src/components/share-yana.tsx`. "Star on GitHub" and one icon for each site, as plain links: nothing of those sites is loaded. The marks are in `brand-icons.tsx` (Simple Icons, CC0). |
| Dialog and sheet | Title, content, actions, close or back, safe scrolling, focus kept inside and returned on close. In the phone app dialogs and row menus are sheets: from the bottom, with a grip, and pulled down to close beside their Close button. |
| Confirmation | `ConfirmDialog` names the action and its consequence, with a distinct Cancel. Use solid `danger` for a loss (the default) and `primary` for an action that keeps the person’s data. |
| Table | Stable headings, aligned values, a narrow-screen alternative or contained horizontal scroll. |

## Screen layouts

**Sign-in, sign-up, recovery and verification.** One frame: brand, one task title, brief context, one form or result,
and secondary account or recovery actions, on the `auth` width. No card inside a card, hero images or marketing copy.
Each step (password, code, recovery code, result) has its own heading and instructions. Never reveal whether an
account exists.

**Signed-in pages.** The app frame with a page header and the right width role. Web pages have one main landmark, a
skip-to-content link, labeled navigation and ordered headings. Native screens keep platform back, focus and heading
semantics.

**Desktop.** The desktop app shows the web screens. Its own setup and connection screens use the same components; the
window chrome stays native.

## Words and motion

- Sentence case, concrete verbs and the real action or result: Create, Connect, Save, Pause, Stop. Avoid a generic
  Continue when the next action can be named.
- No unsupported praise, filler greetings, decorative gradients, fake numbers or unneeded uppercase.
- Errors say how to recover without invented certainty.
- Use motion only to explain a change of state. Avoid layout shifts and endless loops; the one exception is a real
  wait, where the loading shimmer and the Working kite run until the content arrives. Honor reduced motion, safe
  areas, the on-screen keyboard, zoom, large text, screen readers and long names. No action that only works on hover
  or with a gesture.

## Interface text

The interface is in English, Arabic and Spanish. Every text comes from `apps/web/src/locales/en.json` and has its
translation in `ar.json` and `es.json` beside it (details in [docs/translating.md](../translating.md)).

1. No interface text in a screen or a component. Every text comes from `t()` or `Trans`, including `aria-label`,
   `title`, `placeholder` and `alt`.
2. One key per whole sentence, named by its meaning (`memory.deleteTitle`, not `deleteThisFact`). What is known only
   while the app runs goes in as a value: `"{{name}} adds them as you chat."`. Never join pieces of a sentence.
3. A text with a number passes `count`, and the file holds the plural forms (`facts_one`, `facts_other`).
4. A sentence that holds a link or emphasis is one key, shown with `Trans` (`OutLink` for a link that leaves the app).
5. A constant holds keys, never text; the text is looked up when the screen draws.
6. Dates, times, numbers, sizes, money and lists go through `apps/web/src/i18n/format.ts`, which also keeps each one in
   its own order inside an Arabic sentence.
7. Names are not translated: Yana, products, providers, search engines, models. Code and commands are not text.
8. English lives only in `en.json`, never also in the screen as a default.
9. A change that adds, changes or removes a text updates `en.json` and the file of every other language in the same
   change, with the words of [docs/translation-words.md](../translation-words.md). When the English meaning changes,
   change the translations too: the check cannot see that.
10. These rules hold for the web, desktop and mobile, and for the server's errors and validation messages, whose texts
    are in `packages/text` ("Texts that the server writes" in [docs/translating.md](../translating.md)). The few
    common lines of providers, computers, plugins, search, tools and failed replies have a key there too; rare
    technical ones stay English on purpose ("What stays in English" in [docs/translating.md](../translating.md)). The
    desktop and phone apps' own texts are in the same files, under `desktop` and `mobile` ("The desktop and phone
    apps" there).

`pnpm lint` fails on new text written in a screen and on a translation that lacks a key, a value or a plural form;
`pnpm check` fails on a wrong key or a missing value.

## For every screen task

1. Read this document and use the shared names from `packages/design`.
2. Pick the screen's layout and width role, and reuse the components above. If a shared pattern is missing, add it as a
   shared component and describe it here; do not build a local button or theme family.
3. List the states that apply: ready, empty, loading, disabled or busy, invalid, failed or offline, denied, success,
   unsaved changes, expired and destructive.
4. Take its words from `en.json`, and add their translations in the same change (Interface text).
5. Check the screen in light and dark, at narrow and wide sizes, in English and in Arabic (right to left), with keyboard and screen reader where they apply,
   using test data only.
