# Getting started

Labeo Desk is the Windows app for Claude Code, Cursor, Codex, and Grok. You open a folder, talk to an agent in that folder’s chat, and the history stays on this PC.

## Install Labeo Desk on Windows

You need Windows 10 or 11.

1. Open [GitHub Releases](https://github.com/shoutarou9/Labeo-desk/releases) and download the Windows installer (the NSIS `.exe`).
2. Run that installer. It installs for the current Windows user.

Building from source is covered in the [README](../README.md#build-and-run-from-source).

## If SmartScreen blocks the installer

Early releases are not code-signed. Windows SmartScreen may say it protected your PC. Choose **More info**, then **Run anyway**.

## Open a folder and keep its chats together

Open a project folder when the agent should edit files in that project. **Open folder** in the left rail, or `Ctrl+O`, adds the folder. The rail lists each folder you have opened, and the chats for that folder sit under it.

## Ask Auto or pick an agent

Send the work from the composer. **Auto** uses the Implementation agent from **Settings → Agents**. You can also pick an agent in the composer, or start the message with `@claude`, `@cursor`, `@codex`, or `@grok`.

If that agent cannot run, another agent that can takes the turn, and the chat says which one (`{from} unavailable — used {to}`). `Enter` sends. `Shift+Enter` inserts a new line.

## Keep the chat history on this PC

Chats, runs, and logs for the installed app stay in `%LOCALAPPDATA%\Labeo-Tauri`. See [Troubleshooting](troubleshooting.md#where-chats-and-backups-are-stored).

## Start the first chat

The first window opens a new chat. With no folder open, that chat is labeled **No folder**, and you can type there.

Connect an agent before it can run. Open **Settings → Agents** and connect at least one of Claude Code, Cursor, Codex, or Grok. See [Agents](agents.md).

`Ctrl+N` starts another chat only after a folder is open. The **New chat** button in the rail uses the open folder, or the no-folder chat when no folder is open.

## Shortcuts the app actually handles

**Settings → Keyboard** lists these, plus `Ctrl+Shift+N`. That extra key is shown there and is not wired to an action.

| Shortcut | Action |
| --- | --- |
| `Ctrl+N` | New chat |
| `Ctrl+O` | Open folder |
| `Ctrl+W` | Close chat |
| `Ctrl+,` | Settings |
| `Ctrl+L` | Write to the agent (focus the composer) |
| `Ctrl+J` | Next chat that needs you |
| `Ctrl+K` | Search chats (a folder is open, and Settings is closed) |
| `Ctrl+B` | Hide or show the chat |
| `Ctrl+Shift+H` | Home (a new chat in the open folder, or with no folder) |
| `Alt+1` | Focus the chat list |
| `Alt+2` | Open the most recent chat that is waiting for you |
| `Alt+3` or `Alt+4` | Settings |
| `Esc` | Back from Settings. In a chat, focus the chat list. Does nothing while you are typing in a field. |
| `Enter` | Send (composer). Ignored while an IME is composing. |
| `F11` | Full screen |
| `Ctrl+M` | Minimize |
| `Ctrl+=` or `Ctrl++` | Zoom in |
| `Ctrl+-` | Zoom out |
| `Ctrl+0` | Actual size |

## When a shortcut does nothing

`Ctrl+N` needs a folder open. `Ctrl+W` needs a chat open. `Ctrl+K` needs a folder open and Settings closed.

The gear in the left rail is **Settings** (`Ctrl+,`). **Back** (`Esc`) returns to the chat.
