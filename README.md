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
  <a href="#supported-agents"><img src="https://img.shields.io/badge/agents-Claude%20Code%20%7C%20Cursor%20%7C%20Codex-111111?style=flat-square&color=111111" alt="Claude Code, Cursor, Codex"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-111111?style=flat-square&color=111111" alt="MIT License"></a>
</p>

<p align="center">
  <a href="https://github.com/shoutarou9/Labeo-desk/releases/latest"><strong>Download the Windows installer</strong></a>
</p>

---

## Overview

Labeo Desk is a Windows desktop app. It runs the AI coding agents already on your machine — Claude Code, Cursor, and Codex — in parallel, like a team.

Give each teammate a role in your own words. Several can work at once. In the Labeo chat, say what you need. Labeo hands the request to the teammate whose role fits. If an agent is unavailable or hits a limit, the work can move to another agent you have set up.

Labeo does not see your account passwords. It drives the sign-ins those tools already have. Chats, runs, and logs stay on your computer.

## Screenshots

_Coming soon._

<!-- Add images to docs/screenshots/ and reference them here, e.g. ![Main window](docs/screenshots/main.png) -->

## Install

**Windows.** Grab the NSIS `.exe` from [GitHub Releases](https://github.com/shoutarou9/Labeo-desk/releases). It installs for the current user. You need Windows 10 or 11, and at least one supported agent installed and signed in.

**Updates.** The installed app checks GitHub 10 seconds after startup, then about once a day. You can also open **Settings → About & Updates → Check for Updates**. **Update and Restart** downloads the latest release, checks its signature, installs with no installer window, and starts the app again. `npm run dev` cannot install an update.

**From source.** Node.js 24 or later, and a Rust toolchain ([rustup](https://rustup.rs/)) for the app and the bundled process supervisor.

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

## Supported Agents

| Agent | What you bring |
| --- | --- |
| [Claude Code](https://docs.anthropic.com/en/docs/claude-code) | The `claude` CLI you already signed in to. Or your own Anthropic API key. |
| [Cursor](https://cursor.com/) | Your Cursor API key: paste it, or use **Sign in with Cursor**. Saved keys go to Windows Credential Manager. |
| Codex | The `codex` CLI you already signed in to (`codex login`). Or your own OpenAI API key. |

## FAQ

**Are my credentials safe?**

Labeo does not read Claude.ai or ChatGPT credential files, and it does not start its own login for those accounts. It uses the `claude` and `codex` logins you already have. A key you paste, or a Cursor key from **Sign in with Cursor**, is stored in Windows Credential Manager on this PC.

**Where is my data?**

Chats, runs, logs, and settings live in `%LOCALAPPDATA%\Labeo-Tauri`, outside the repository. `npm run dev` uses the same folder.

**How do automatic updates work?**

Only the installed app updates itself. It asks GitHub for a newer release 10 seconds after launch, and again about once a day. **Update and Restart** checks the signature, installs quietly, and relaunches. Your data folder is separate from the installer. A development build tells you it cannot install an update.

**What do I need before the first run?**

Windows 10 or 11, and at least one of Claude Code, Cursor, or Codex, installed and signed in.

## Contributing & Security

Bug reports, ideas, and pull requests: [CONTRIBUTING.md](CONTRIBUTING.md).

Report a vulnerability in private. Follow [SECURITY.md](SECURITY.md). Do not open a public issue.

## License

[MIT](LICENSE) © 2026 [Shou (@shouchan099)](https://x.com/shouchan099).

Third-party licenses: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## Star History

[![Star History Chart](https://api.star-history.com/svg?repos=shoutarou9/Labeo-desk&type=Date)](https://www.star-history.com/#shoutarou9/Labeo-desk&Date)
