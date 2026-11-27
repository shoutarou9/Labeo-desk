# Phase 0 spike (throwaway)

Small scripts that ran Claude Code (Agent SDK `query()`) and Cursor (`@cursor/sdk`, plus `agent acp`) on native Windows. Results and the decisions they raise are in [docs/11-phase0-results.md](../docs/11-phase0-results.md). Nothing here is product code, and `src/` never imports it.

| File | What it does |
|---|---|
| `claude-spike.mjs` | `--probes`: zero-token auth and shell probes (invalid key). Without the flag: one real run through the spawn hook and Job Object runner, with approvals, `AskUserQuestion`, Labeo MCP and an MCP timeout |
| `claude-grants-spike.mjs` | Rev 7: folder grants through `canUseTool` (task folder, read-write and read-only grants, "Allow once" / "Always allow this folder for this project", a protected location). `--offline`: policy checks only |
| `claude-cancel.mjs` | `interrupt()` during a foreground command, then cleanup of a background grandchild |
| `cursor-spike.mjs` | SDK auth probes. `--login`: sign in the way Labeo will (`Cursor.auth.login`, `store: null`, key in memory only, email dropped), then four SDK runs: default + cancel, sandbox, shell removed, `.cursor/cli.json` permissions. Run it under `jobrun.exe` (see docs/11) |
| `cursor-fs-spike.mjs` | Rev 6: Cursor SDK with `local.fs` (task folder + one read-write and one read-only grant), checks ungranted folders, `%TEMP%`, `..`, a junction and the shell. `--offline` runs only the tree self-tests |
| `lib/host-dir-fs.mjs` | Labeo-style host-disk `FileSystem` for `local.fs` (path checks, read-only mode, call log) |
| `cursor-local-probe.mjs` | SDK process model and `sandboxOptions` without a valid key |
| `cursor-acp-spike.mjs`, `cursor-acp-rules.mjs` | `agent acp` on the CLI login: approvals, Labeo MCP, cancel, project rules, edits outside the workspace |
| `lib/labeo-mcp-host.mjs`, `lib/mcp-relay.mjs` | Stand-in Labeo MCP: per-run named pipe + env token, stdio relay |
| `jobrun/jobrun.cs` | Stand-in for `labeo-supervisor.exe`: Job Object with kill-on-close. Build with `csc.exe` (see docs/11) |

Rules the scripts follow: no credential file is opened, no token or account detail is printed or stored (probes whitelist fields), API keys are used only when already in the environment, and child processes get a sanitized environment.
