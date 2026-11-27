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
- A Rust toolchain ([rustup](https://rustup.rs/)) to build the bundled process supervisor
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

`npm run dev` starts the app with hot reload. Other useful scripts:

| Command | What it does |
| --- | --- |
| `npm run typecheck` | TypeScript type check |
| `npm test` | Unit and integration tests (Vitest) |
| `npm run ci` | Type check, boundary lint, contrast check, native and unit tests |
| `npm run dist` | Builds an unsigned Windows installer into `release/` |

Local builds are not code-signed, so Windows SmartScreen may warn on first run of an installer you built
(**More info → Run anyway**).

## Data location

App data (chats, runs, logs, settings) lives under `%LOCALAPPDATA%\Labeo` for development builds and
`%LOCALAPPDATA%\Labeo-App` for the installed app, outside the repository and the install folder. API keys you choose
to save are stored in Windows Credential Manager.

## Contributing and security

See [CONTRIBUTING.md](CONTRIBUTING.md). To report a vulnerability, follow [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE) © 2026 Shoutarou Fujiyoshi. Third-party licenses are listed in
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
