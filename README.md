<p align="center">
  <img src="src/renderer/assets/icon/labeo-icon.png" width="120" alt="Labeo Desk">
</p>

<h1 align="center">Labeo Desk</h1>

<p align="center">
  <em>Local coding agents, side by side, on your machine.</em>
</p>

<p align="center">
  <a href="https://github.com/shoutarou9/Labeo-desk/stargazers"><img src="https://img.shields.io/github/stars/shoutarou9/Labeo-desk?style=flat-square&color=111111" alt="GitHub Stars"></a>
  <a href="https://github.com/shoutarou9/Labeo-desk/releases/latest"><img src="https://img.shields.io/github/v/release/shoutarou9/Labeo-desk?style=flat-square&color=111111" alt="Latest Release"></a>
  <a href="https://github.com/shoutarou9/Labeo-desk/releases/latest"><img src="https://img.shields.io/badge/platform-Windows-111111?style=flat-square&color=111111" alt="Windows"></a>
  <a href="#supported-agents"><img src="https://img.shields.io/badge/agents-Claude%20Code%20%7C%20Cursor%20%7C%20Codex%20%7C%20Grok-111111?style=flat-square&color=111111" alt="Claude Code, Cursor, Codex, Grok"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-111111?style=flat-square&color=111111" alt="MIT License"></a>
</p>

<p align="center">
  <a href="https://github.com/shoutarou9/Labeo-desk/releases/latest"><strong>Download the Windows installer</strong></a>
</p>

---

## What Labeo Desk is

Labeo Desk is a Windows desktop app for Claude Code, Cursor, Codex, and Grok. You open a project folder, keep that folder’s chats in the left rail, and send each message to an agent.

Use it when you want those agents in one window, and when you want the chats to stay on this PC. Labeo Desk does not upload your chats or API keys to a Labeo server. It uses the Claude Code and Codex logins you already have, or a key you paste. It does not read your Claude.ai or ChatGPT password files.

## How a message picks an agent

Leave the composer on **Auto** and the message goes to the Implementation agent you set under **Settings → Agents**. Pick an agent in the composer, or start the message with `@claude`, `@cursor`, `@codex`, or `@grok`, and that agent gets it.

There is no role you write in your own words. If the agent you picked cannot run, the first other agent that can takes that turn, and the chat says so (`{from} unavailable — used {to}`). On an Auto turn, a usage limit or a missing sign-in can send the same message on to another agent as well.

## User guides

- [Getting started](docs/getting-started.md) — install the Windows app, first launch, shortcuts
- [Agents](docs/agents.md) — Claude Code, Cursor, Codex, and Grok
- [Integrations](docs/integrations.md) — GitHub in Settings
- [Troubleshooting](docs/troubleshooting.md) — SmartScreen, agent status, updates, and local data

## App screenshots

_Coming soon._

<!-- Add images to docs/screenshots/ and reference them here, e.g. ![Main window](docs/screenshots/main.png) -->

## Install the Windows release

Grab the NSIS `.exe` from [GitHub Releases](https://github.com/shoutarou9/Labeo-desk/releases). It installs for the current user. You need Windows 10 or 11, and at least one supported agent connected. Steps and shortcuts: [Getting started](docs/getting-started.md).

## Let the installed app update itself

The installed app checks GitHub 10 seconds after startup, then about once a day. You can also open **Settings → About & Updates → Check for Updates**. **Update and Restart** downloads the latest release, checks its signature, installs with no installer window, and starts the app again. `npm run dev` cannot install an update.

## Build and run from source

You need Node.js 24 or later, and a Rust toolchain ([rustup](https://rustup.rs/)) for the app and the bundled process supervisor.

```sh
git clone https://github.com/shoutarou9/Labeo-desk.git
cd Labeo-desk
npm install
npm run build
npm run dev
```

`npm run dev` starts the Tauri app. The window reloads from the Vite dev server.

| Command | What it does |
| --- | --- |
| `npm run dev` | Starts the Tauri app |
| `npm run build` | Builds tokens, the icon, the supervisor, the Node sidecar, and the window |
| `npm run typecheck` | TypeScript type check |
| `npm test` | Unit and integration tests (Vitest) |
| `npm run ci` | Type check, boundary lint, contrast check, native and unit tests |

## Agents you connect yourself

How to connect each one: [Agents](docs/agents.md).

| Agent | What you bring |
| --- | --- |
| [Claude Code](https://docs.anthropic.com/en/docs/claude-code) | The `claude` CLI you already signed in to. Or your own Anthropic API key. |
| [Cursor](https://cursor.com/) | Your Cursor API key: paste it, or use **Sign in with Cursor**. Saved keys go to Windows Credential Manager. |
| Codex | The `codex` CLI you already signed in to (`codex login`). Or your own OpenAI API key. |
| Grok | Your own xAI API key, pasted in **Settings → Agents**. |

## Common questions

### Where credentials stay

Labeo does not read Claude.ai or ChatGPT credential files, and it does not start its own login for those accounts. It uses the `claude` and `codex` logins you already have. Keys stay on this PC. Details: [Agents](docs/agents.md).

### Where chats are stored

Chats, runs, logs, and settings for the installed app live in `%LOCALAPPDATA%\Labeo-Tauri`, outside the repository. `npm run dev` uses `%LOCALAPPDATA%\Labeo-Tauri-Dev`. Backups and the log path: [Troubleshooting](docs/troubleshooting.md).

### How the installed app updates

Only the installed app updates itself. It asks GitHub for a newer release 10 seconds after launch, and again about once a day. **Update and Restart** checks the signature, installs quietly, and relaunches. Your data folder is separate from the installer. A development build tells you it cannot install an update.

### If the in-app update does not run

Install the latest `.exe` from Releases over the current app. See [Troubleshooting](docs/troubleshooting.md).

### What you need before the first run

Windows 10 or 11, and at least one of Claude Code, Cursor, Codex, or Grok, set up as in [Agents](docs/agents.md).

## Contribute a change

Bug reports, ideas, and pull requests: [CONTRIBUTING.md](CONTRIBUTING.md).

## Report a security issue

Report a vulnerability in private. Follow [SECURITY.md](SECURITY.md). Do not open a public issue.

## MIT license

[MIT](LICENSE) © 2026 [Shou (@shouchan099)](https://x.com/shouchan099).

Third-party licenses: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## Star history

[![Star History Chart](https://api.star-history.com/svg?repos=shoutarou9/Labeo-desk&type=Date)](https://www.star-history.com/#shoutarou9/Labeo-desk&Date)
