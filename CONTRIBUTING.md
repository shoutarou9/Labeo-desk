# Contributing to Labeo Desk

Thanks for your interest! Bug reports, ideas and pull requests are welcome.

## Before you start

- For anything larger than a small fix, open an issue first so we can agree on the approach.
- Security issues: do **not** open a public issue. See [SECURITY.md](SECURITY.md).

## Development

1. Install Node.js 24+ and a Rust toolchain, then run `npm install`.
2. Start the app with `npm run dev`.
3. Before opening a pull request, run `npm run ci` (or at least `npm run typecheck` and `npm test`).

## Guidelines

- Keep changes focused; one topic per pull request.
- User-facing text goes through `src/shared/copy/catalogue.ts`, not hard-coded strings.
- Do not weaken Electron security settings (context isolation, sandbox, no Node integration in the renderer,
  no raw `ipcRenderer` exposure).
- Never commit secrets, credentials, personal data or machine-specific paths, including in test fixtures.
- Add or update tests for behavior you change.

By contributing, you agree that your contributions are licensed under the [MIT License](LICENSE).
