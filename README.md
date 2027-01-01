<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="brand/social/readme-banner-dark.png">
    <img src="brand/social/readme-banner-light.png" alt="Yana: assistants that do real work, and ask before anything big." width="100%">
  </picture>
</p>

<p align="center">
  <a href="https://yana-assistants.com"><strong>yana-assistants.com</strong></a>
</p>

Yana gives you a team of AI assistants on your own server. Each one can have a computer of its own, remembers what
matters and keeps working while you are away. You use them in a browser, on your phone, or in an app for Mac and Windows.

[Install](#install) · [Install guide](docs/install.md) ·
[Report a problem](https://github.com/mrahmadt/yana/issues/new/choose) · [Security](SECURITY.md)

<p align="center">
  <img src="docs/pictures/chat.png" alt="A chat with the assistant Felix, who plans a party and sets a reminder." width="23%">
  &nbsp;
  <img src="docs/pictures/computer.png" alt="Felix’s computer on a phone. The person has control and types a message for a cake with the phone’s keyboard." width="23%">
  &nbsp;
  <img src="docs/pictures/approval.png" alt="The assistant Theo shows an email and asks before it sends it. The buttons are Allow once and Deny." width="23%">
  &nbsp;
  <img src="docs/pictures/routines.png" alt="The routines of an assistant, each with its time and a switch." width="23%">
</p>

<div align="center">
<details>
<summary><picture><source media="(prefers-color-scheme: dark)" srcset="brand/social/readme-button-server-dark.png"><img src="brand/social/readme-button-server-light.png" alt="Install the server: show the command" width="300"></picture></summary>
<div align="left">

You need Docker; on Ubuntu and Debian the installer can add it. On a rented cloud server, read
[the steps that keep the setup private](docs/install.md#guided-setup-on-a-rented-cloud-server) first.

On the computer or server that will run Yana, on a network you trust, run this in the folder where Yana should live. Then
open the link it prints. [More about installing](#install)

```sh
curl -fsSL https://github.com/mrahmadt/yana/releases/download/server-latest/install.sh | bash
```

</div>
</details>

<a href="https://github.com/mrahmadt/yana/releases/latest"><picture><source media="(prefers-color-scheme: dark)" srcset="brand/social/readme-button-desktop-dark.png"><img src="brand/social/readme-button-desktop-light.png" alt="Yana Desktop, for Mac and Windows" width="240"></picture></a>
<picture><source media="(prefers-color-scheme: dark)" srcset="brand/social/readme-button-ios-dark.png"><img src="brand/social/readme-button-ios-light.png" alt="Yana for iOS, coming soon" width="240"></picture>
<picture><source media="(prefers-color-scheme: dark)" srcset="brand/social/readme-button-android-dark.png"><img src="brand/social/readme-button-android-light.png" alt="Yana for Android, coming soon" width="240"></picture>

The apps need a running Yana server. Install it first.

</div>

## What an assistant can do

- **Use a computer.** It opens websites, runs programs and makes Word, Excel, PowerPoint and PDF files, on a desktop of
  its own. You can watch the screen and take control at any time, also from your phone.
- **Work on its own.** Routines start at a set time, when a web page changes, when a plugin has something new, when
  another service calls, or when you arrive at a place or leave it.
- **Use your tools.** Connect mail, calendars and other services with plugins and MCP servers. Teach your own way of
  working with skills.
- **Remember.** It keeps facts and preferences, and a list of the work it promised. You can read, change or delete all
  of it.
- **Work in a group.** Put several assistants in one chat. Each answers as itself.

## What stays in your hands

- **Approvals.** You choose when assistants ask before they act: always, only when it is not clear that you wanted it, or
  never. Payments need your approval, unless you choose never and set a spending limit.
- **Your server.** Chats, files and memory are kept on the machine you run Yana on. What an assistant needs for its work
  goes to the AI provider you choose, and to the services it uses, such as web search and plugins.
- **Your secrets.** Assistants use the logins in your Vault without seeing the passwords.
- **Your AI.** Use an API key (OpenAI, Anthropic, Google, Mistral, DeepSeek and others), a ChatGPT or GitHub Copilot plan,
  or a model server of your own.
- **Your people.** Add family or colleagues. Everyone has their own assistants and private chats.

Yana speaks English, Arabic and Spanish.

## Install

You need a computer or server that runs Linux containers with Docker. On Ubuntu and Debian the installer can add Docker
for you. The assistants' computers need about 3 GB more disk space.

On a rented cloud server, read [the steps that keep the setup private](docs/install.md#guided-setup-on-a-rented-cloud-server)
first.

On the computer or server that will run Yana, on a network you trust, open a terminal in the folder where Yana should live
and run:

```sh
curl -fsSL https://github.com/mrahmadt/yana/releases/download/server-latest/install.sh | bash
```

Open the private setup link the installer prints, and finish the setup in your browser. Keep the link and the generated
`.env` file private.

If Docker is missing on Ubuntu or Debian, the installer asks before it installs Docker and gives your account access to it.
If the installer stops, it says what to do next.

For Mac and Windows there is also an app, [Yana Desktop](https://github.com/mrahmadt/yana/releases/latest). It needs a
running Yana server. All versions are on the [releases page](https://github.com/mrahmadt/yana/releases).

To install from source instead:

```sh
git clone https://github.com/mrahmadt/yana.git
cd yana
./install.sh
```

**Good to know first:** the installer turns on the assistants' computers when it can. The service that runs them controls
Docker, which can give it full access to the machine. To run Yana without them,
[install by hand](docs/install.md#4-decide-whether-to-enable-assistant-computers).

## Yana Cloud

Yana Cloud is an optional service for reaching your server from anywhere and for notifications on your phone. Yana works
without it.

## Work on the code

You need Node.js 24 or later, pnpm and Docker.

```sh
pnpm install
pnpm check   # types
pnpm lint
pnpm test    # the server's tests start PostgreSQL in Docker
```

See [Contributing](CONTRIBUTING.md) for focused tests and pull request guidelines.

| Folder | What it holds |
| --- | --- |
| `apps/server` | The server |
| `apps/web` | The web app, which the desktop and phone apps show too |
| `apps/desktop`, `apps/mobile` | The apps for Mac, Windows, iPhone, iPad and Android |
| `apps/computers` | The service that runs the assistants' computers |
| `packages` | Code that the apps share |
| `docs` | The install guide, the design standard and the translation guide |

Want to help with a language? Start with [the translation guide](docs/translating.md).

## Security

Please do not report a security problem in a public issue. [SECURITY.md](SECURITY.md) says how to tell us privately.

## License

Yana is open source under the [Apache License 2.0](LICENSE). The name Yana, its logo and its assistant kites are not part of that
license: see [brand/LICENSE](brand/LICENSE).

Android is a trademark of Google LLC. The Android robot is reproduced or modified from work created and shared by Google
and used according to terms described in the [Creative Commons 3.0 Attribution
License](https://creativecommons.org/licenses/by/3.0/).
