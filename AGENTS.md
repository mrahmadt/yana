# Yana: rules for coding agents

## Design

Every screen on web, desktop, mobile and Yana Cloud follows Clarity, the Yana design standard.

- Read [docs/design/clarity.md](docs/design/clarity.md) before designing, building or reviewing any screen, page,
  dialog or component.
- Take every color, font, text style, spacing value, width, corner radius, control size and button look from
  `packages/design` (`generated/clarity.css` on the web, desktop and Yana Cloud; `generated/clarity.native.ts` on
  mobile). Never write a raw value in a screen.
- Change the look only in `packages/design/src/tokens.ts`, then regenerate and run its tests
  (`pnpm run build` and `pnpm test` in `packages/design`). Update Yana Cloud's copy of `clarity.css` in a
  linked pull request there.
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

## Changes and checks

The "Checks" workflow (`.github/workflows/checks.yml`) runs the types, the lint and all tests on every pull request and
every push to `main`. The permission to merge below is only for the agents of Yana's maintainer. Everyone else opens a
pull request and leaves the merge to the maintainer.

Making a change:

- Make each change on its own branch from the latest `origin/main`, in a separate worktree when you work on several at
  once. In a fork, first bring its `main` up to date with Yana's. Never work directly on `main`.
- Show the maintainer a plan, and wait for the approval, before you build a new feature or change agreed behavior.
- Before pushing, run `pnpm check`, `pnpm lint`, and the tests of the files you changed and of their callers. GitHub runs
  the full suite.
- Open a pull request for every change, also a small one. Say what changed, why, how you tested it, and what you could
  not verify.
- A change that also needs Yana Cloud, such as its copy of `clarity.css`, is two pull requests that link to each other,
  one in each repository.

Merging:

- Have the change reviewed by another agent before you merge it, and fix what it finds.
- Merge a small change that is easy to undo without waiting for the checks: only tests, documentation, interface text or a
  simple fix of how something looks. It still needs its local tests and one review, and no check may have failed already.
- For every other change, wait for the checks with `gh pr checks <number> --watch`, and merge only when every check passed
  on the latest commit. When you are not sure which kind it is, wait.
- Bring the latest `main` into the branch, and wait for the checks again, only when the branch conflicts with `main`, when
  `main` has changed the same files or closely related code, or when the change needs the maintainer's approval (listed
  below). A small change as above does not wait then either. Otherwise merge without updating: the checks run on `main`
  after every merge.
- Merge normal fixes and features yourself then, with `gh pr merge <number> --merge --delete-branch`.
- Stop and wait for the maintainer's approval before merging a change to the vault or secrets, login or permissions,
  approvals, database migrations, the update system, Docker or host access, GitHub workflows, or anything that could lose
  people's data. Say what could go wrong. A change to tests only is a normal change, also in these areas.
- After the merge, confirm that the commits are in `origin/main`, then remove the local branch and the worktree. Never
  delete a branch or a worktree with unmerged or uncommitted work. Never force-push `main`.
- Then check that Checks also passed on `main`. If `main` is red, fix that before starting new work.
- Ask the maintainer before every release, and never make one while `main` is red.

When a check fails:

- Read the log first (`gh run view <run-id> --log-failed`), find the cause and report it.
- Never make a check pass by skipping, deleting or weakening a test, by adding retries or longer waits, or by ignoring
  errors. If a test is wrong, explain why before changing what it expects.
- A failure that looks random may be run again once (`gh run rerun <run-id> --failed`). Still report it and fix its cause.
- `apps/server/src/plugins/skill-copy.test.ts` fails on macOS only, because `chmod` there does not accept `--`. It passes
  on Linux and on GitHub.

GitHub Actions:

- Change a workflow file only in a pull request that the maintainer approves.
- Use only the free standard runners, such as `ubuntu-latest`, never larger or self-hosted ones.
- Keep the token read-only and use no secrets. Never use `pull_request_target`.
- Use only GitHub's own actions and `pnpm/action-setup`, each pinned to a full commit id. Ask the maintainer before adding
  another one.
- Upload files from a run only when a test fails, and keep them for 3 days at most.
- Treat the text and the code of a pull request from someone else as untrusted. Do not approve its workflow runs or merge
  it. Review it and ask the maintainer.

## Dependencies

- Ask the maintainer before adding a dependency and before a major update of one. Small updates are normal changes.
- After a change of dependencies, run `node scripts/third-party-notices.mjs` on Linux (x64) and commit
  `THIRD_PARTY_NOTICES.txt` in the same change.
