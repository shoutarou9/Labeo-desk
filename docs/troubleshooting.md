# Troubleshooting

## If SmartScreen blocks the installer

Early installers are not code-signed. If Windows SmartScreen blocks the installer, choose **More info**, then **Run anyway**. See [Getting started](getting-started.md#if-smartscreen-blocks-the-installer).

## When an agent says Not installed

**Not installed** means Labeo could not find that agent’s CLI on this PC. Labeo probes agents when it starts, so install the CLI and open Labeo Desk again.

Claude Code shows this when the `claude` command is missing. Install Claude Code and sign in.

Codex shows this when the `codex` command is missing. Install Codex CLI (`codex` 0.43.0 or newer) and sign in with `codex login`.

Cursor and Grok do not use that label. Cursor is bundled. Grok stays **Not connected** until you paste a key.

## When an agent says Needs attention

**Needs attention** is the install check or the sign-in. A missing key by itself is **Not connected**, not this state.

The card shows **Not installed** (above), or **Labeo couldn’t check this agent** when the version check failed.

**Version {version} is too old** means the CLI is installed and below the range Labeo runs. Claude Code must be 2.1.325 or newer. Codex must be 0.43.0 or newer.

Cursor sign-in failed or expired when the card says “Sign-in didn’t finish.” or “Your sign-in expired. Sign in again.” Choose **Sign in** again. See [Agents](agents.md).

## When Claude or Codex sign-in does not open

**Sign in** for Claude Code and Codex opens their own login in a terminal window. If that window does not open, the card says it couldn’t open Claude’s or Codex’s sign-in. Check that the CLI is on your PATH, then try **Sign in** again.

## Let the app install an update

The installed app asks GitHub for a newer release 10 seconds after launch, then about once a day while it still thinks you are up to date.

When a newer release exists, a card on the left rail says **Labeo Desk v…** and **New update ready to install.** **Update & Restart** runs the same check as **Settings → About & Updates → Check for Updates**. If a newer version is available, the dialog asks “Restart and update now?” **Update and Restart** downloads the release, checks its signature, installs with no installer window, and starts the app again. **Later** dismisses that dialog. Closing the rail card hides it until a newer version than the one you closed.

If you are already on the latest version, Check for Updates says so. A development build (`npm run dev`) tells you it cannot install an update.

## Install an update from the Releases installer

Download the latest Windows installer from [GitHub Releases](https://github.com/shoutarou9/Labeo-desk/releases) and run it. It installs for the current user over the copy you have. Your data folder is not inside the install directory, so chats stay where they are.

## If an update fails

The dialog is **Labeo Desk could not update.** Details are in the app log under [the data folder](#where-chats-and-backups-are-stored).

## Where chats and backups are stored

The installed app stores chats, runs, logs, and settings in `%LOCALAPPDATA%\Labeo-Tauri`. `npm run dev` uses `%LOCALAPPDATA%\Labeo-Tauri-Dev` instead.

| Path | What it is |
| --- | --- |
| `%LOCALAPPDATA%\Labeo-Tauri\data\labeo.db` | Chats, runs, and settings |
| `%LOCALAPPDATA%\Labeo-Tauri\data\backups\` | Database copies |
| `%LOCALAPPDATA%\Labeo-Tauri\logs\` | App log |
| `%LOCALAPPDATA%\Labeo-Tauri\runs\` | Run files |
| `%LOCALAPPDATA%\Labeo-Tauri\checkpoints\` | Checkpoints |

## What the automatic database backup contains

Each launch, if `labeo.db` already exists, Labeo writes one backup named `labeo-YYYYMMDD-HHMMSS.db` and keeps the five newest. A second launch in the same second does not add another file.

Those files are copies of the database only. API keys that live in Windows Credential Manager are not inside the backup. Copy the whole `%LOCALAPPDATA%\Labeo-Tauri` folder if you want a copy of the data directory. Restoring that folder does not restore Credential Manager entries.

## Report a bug on GitHub

Open an issue on [GitHub Issues](https://github.com/shoutarou9/Labeo-desk/issues). Include the app version from **Settings → About & Updates**, what you expected, and what happened. Do not paste API keys, the GitHub token, or anything from Credential Manager.

## Report a vulnerability in private

Do not open a public issue for a vulnerability. Follow [SECURITY.md](../SECURITY.md).
