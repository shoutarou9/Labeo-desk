# Labeo Desk

Labeo Desk is a desktop app for working with AI coding agents as a team. You create teammate chats, give each
one a role in your own words (for example "implementation", "review", "docs"), and they run in parallel on your
machine.

- **Your own setups.** Labeo Desk drives the Claude Code and Cursor installations you already use, with their
  existing sign-ins, settings and rules. It never sees your account credentials.
- **Role-based teammates.** Each teammate chat has a role and its own history; several can work at the same time.
- **Auto routing.** In the Labeo chat you just say what you need, and it hands each request to the teammate whose
  role fits best.
- **Failover.** If an agent is unavailable or hits a limit, the work can move to another configured agent.
- **Local first.** Chats, runs and logs stay on your computer.

## Screenshots

_Coming soon._

<!-- Add images to docs/screenshots/ and reference them here, e.g. ![Main window](docs/screenshots/main.png) -->

## Requirements

- Windows 10 or 11
- [Node.js](https://nodejs.org/) 24 or later
- A Rust toolchain ([rustup](https://rustup.rs/)) to build the app and the bundled process supervisor
- At least one agent, installed and signed in:
  - [Claude Code](https://docs.anthropic.com/en/docs/claude-code) (the `claude` CLI), and/or
  - [Cursor](https://cursor.com/)

## Install and run from source

```sh
git clone <repository-url>
cd labeo
npm install
npm run build
npm run dev
```

`npm run dev` starts the Tauri app. The window reloads from the Vite dev server. Other useful scripts:

| Command | What it does |
| --- | --- |
| `npm run typecheck` | TypeScript type check |
| `npm test` | Unit and integration tests (Vitest) |
| `npm run ci` | Type check, boundary lint, contrast check, native and unit tests |
| `npm run build` | Builds the supervisor, the Node sidecar, and the window |

## Installed app

Releases are published to [shoutarou9/labeo-desk](https://github.com/shoutarou9/labeo-desk/releases). Install the NSIS `.exe` from a release once. It installs for the current user, beside the older Electron app (`%LOCALAPPDATA%\Programs\labeo`). Chats stay in `%LOCALAPPDATA%\Labeo-Tauri`, the same folder `npm run dev` uses.

Later updates are downloaded inside the installed app. It checks GitHub 10 seconds after startup, and from **Settings → About & Updates → Check for Updates**. **Update and Restart** downloads the latest release, checks its signature, installs with no installer window, and starts the app again. `npm run dev` cannot install an update.

To publish, set the same version in `package.json`, `src-tauri/tauri.conf.json`, and `src-tauri/Cargo.toml`, then push a tag such as `v0.1.9`. The release workflow builds the NSIS installer and publishes it, the signature, and `latest.json`. The updater public key is pasted into `src-tauri/tauri.conf.json` at `plugins.updater.pubkey` (it is empty until then). The matching private key is the `TAURI_SIGNING_PRIVATE_KEY` GitHub secret, with `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` if the key has one.

## Data location

App data (chats, runs, logs, settings) lives under `%LOCALAPPDATA%\Labeo-Tauri`, outside the repository.
API keys you choose to save are stored in Windows Credential Manager.

## Contributing and security

See [CONTRIBUTING.md](CONTRIBUTING.md). To report a vulnerability, follow [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE) © 2026 Shoutarou Fujiyoshi. Third-party licenses are listed in
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
