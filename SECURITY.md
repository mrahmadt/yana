# Security

## Report a security problem

Please do not open a public issue. Everyone can read it, also before there is a fix.

Use [GitHub's private form](https://github.com/mrahmadt/yana/security/advisories/new) instead. You need a GitHub account.
Only the maintainers of Yana and you can read the report.

Please write:

- what someone could do with the problem, and what they need for it (an account, the same network, a web page that an
  assistant opens);
- the steps that show it;
- the version of Yana. An admin finds it in **Settings → This server → About Yana**.

Leave out real passwords, keys and private chats. Test only on a server of your own, or with the permission of its owner.

This is also the place for a problem in Yana Cloud, the phone apps or the desktop app.

## Versions that get fixes

Security fixes come in a new release. Older releases do not get them, so keep Yana up to date in
**Settings → This server → Updates**.

## Not a security problem

- Yana's web page uses HTTP until you put HTTPS in front of it or turn on remote access.
- The service for the assistants' computers controls Docker. Yana also works without it.

[The install guide](docs/install.md) explains how to run both safely.
