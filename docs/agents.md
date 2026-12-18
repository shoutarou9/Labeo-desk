# Connect Claude Code, Cursor, Codex, and Grok

Labeo Desk runs these four agents on your PC. Connect the ones you want in **Settings → Agents**. Each card shows **Connected**, **Not connected**, or **Needs attention**.

Open that screen when a chat cannot run because the agent is missing, signed out, or waiting on a key. The footnote there is: “Labeo never sees your account credentials.” Labeo does not read Claude.ai or ChatGPT password files, and it does not start its own login for those accounts.

## Where a pasted key is stored

A key is saved only on this PC. Labeo does not upload it to a Labeo server.

A Cursor key you paste, and a key from **Sign in**, is stored in Windows Credential Manager (the entry’s service name is `Labeo`).

A key you paste for Claude Code, Codex, or Grok is encrypted with AES-256-GCM and stored in the local database. The key that encrypts it is kept in Windows Credential Manager (service `Labeo-Tauri`, account `data-key`). Debug builds use the service `Labeo-Tauri-Dev`.

## Paste a key on an agent card

The paste field accepts a key of 8 to 500 characters with no spaces. **Save** stores it. **Remove key** deletes a pasted key.

If Windows Credential Manager cannot store a Cursor key, the card says it could not save the key.

## Connect Claude Code

Install the `claude` CLI and sign in with it, or paste your own Anthropic API key.

**Sign in**, when the CLI is signed out, opens `claude auth login` in a terminal window. Finish that window yourself. The card says “Finish signing in in the terminal window.” When it succeeds, the row shows **CLI login**. **Sign out** runs Claude Code’s own logout.

**Use an API key** is under **More actions** (the `…` on the card). Paste the key and **Save**. The row shows **API key**. **Use my CLI login** in that menu switches back to the CLI login.

Labeo needs `claude` 2.1.325 or newer. An older CLI is **Needs attention**, with the version and the range it needs.

## Connect Cursor

Cursor runs inside Labeo. This screen has no separate Cursor CLI login. You paste a Cursor API key, or you use **Sign in**.

**Sign in** starts Cursor’s own browser sign-in. The card says to finish on the Cursor page. **Open sign-in page** opens that page again. **Cancel** stops it. A successful sign-in is shown as **API key from sign-in**.

**Use an API key** and **Change API key** are under **More actions**. A pasted key is what runs if both a pasted key and a sign-in key exist.

A sign-in that fails or expires is **Needs attention**. The expired line is “Your sign-in expired. Sign in again.”

## Connect Codex

Install the `codex` CLI and sign in with `codex login`, or paste your own OpenAI API key.

**Sign in** opens `codex login` in a terminal window. Finish it there. The row then shows **CLI login**. **Sign out** runs Codex’s own logout.

**Use an API key** is under **More actions**. **Use my CLI login** switches back.

Labeo needs `codex` 0.43.0 or newer. An older CLI is **Needs attention**.

## Connect Grok

Grok has no CLI in Labeo. It calls the xAI API with a key you paste.

On the Grok card, **Sign in** opens the API key field. **Use an API key** under **More actions** opens the same field. Paste the key and **Save**. The row shows **API key**. Until a key is saved, the card stays **Not connected**. Grok does not show **Not installed**.

## Choose the agent Auto uses

**Implementation agent**, under the cards on **Settings → Agents**, is the agent **Auto** sends a new message to. The row says new chats start with this agent.

Only **Connected** agents are listed. If none are connected, the row says **No agent connected**. If one is connected, that name is shown and there is nothing to switch. If two or more are connected, pick one. The choice is remembered.

If the saved agent is no longer connected, Auto uses the first connected agent, in this order: Claude Code, Cursor, Codex, Grok.

A model you pick in the composer applies when you select that agent yourself. An Auto turn does not reuse that pick. It runs on the Implementation agent with that agent’s own default routing.
