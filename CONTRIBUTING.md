# Contributing to Yana

Please follow the [community code of conduct](CODE_OF_CONDUCT.md) in discussions, issues and pull requests.

For a bug, include the Yana version, platform, steps to reproduce, and what you expected and saw.
Use a small example with fictional data. For a security issue, follow [Security](SECURITY.md).

## Set up a checkout

Fork the repository, clone your fork and create a branch for one change. Use Node.js 24 or newer and
the pnpm version pinned in [package.json](package.json). From the repository root, run:

```sh
pnpm install --frozen-lockfile
pnpm vitest run packages/contracts/src/vault.test.ts
```

The second command is a quick example. Run the tests for the files you change and their callers.
Server integration tests need Docker for a disposable PostgreSQL database. Use a development machine
and test accounts. Keep `.env`, access tokens, personal files and real conversation data out of commits.

## Prepare a pull request

1. Add a test that reproduces the issue or demonstrates the new behavior.
2. For interface changes, follow [Clarity](docs/design/clarity.md) and the
   [translation guide](docs/translating.md). Check English, Spanish and right-to-left Arabic.
3. Run `pnpm check` and `pnpm lint` locally. Keep dependency versions exact. If dependencies change,
   update the lockfile and regenerate third-party notices with `node scripts/third-party-notices.mjs`
   on Linux x64.
4. Describe the problem, the change, the checks you ran and anything you could not verify.
   Redact screenshots and logs before attaching them.
