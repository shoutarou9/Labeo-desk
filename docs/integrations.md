# Connect GitHub from Settings

**Settings → Integrations** is where Labeo Desk signs in to a service your agents can use. The only integration is **GitHub**. The row says it can push and pull, and create repositories, pull requests, and issues.

Use it when an agent should work with your GitHub account through Labeo, not through a token copied out of the `gh` CLI. GitHub’s device flow uses a public client ID baked into the build. Labeo does not use a client secret.

## Sign in with GitHub’s device code

1. Open **Settings → Integrations**.
2. On the GitHub row, choose **Connect**.
3. Labeo asks GitHub for a device code, copies that code to the clipboard, and opens GitHub’s verification page in your browser (`https://github.com/login/device`, or the `https://github.com/` page GitHub returns).
4. The row shows **Approve in your browser** and the code. Click the code to copy it again. Approve it on GitHub.
5. The row refreshes until GitHub accepts the code. It then shows **Connected**, your `@login`, and your avatar.

**Cancel** stops a sign-in that is still waiting. **Try again** starts over after an error.

If this build has no GitHub client ID, Connect fails with: “This build has no GitHub Client ID. Set LABEO_GITHUB_CLIENT_ID and rebuild.”

## Permissions the GitHub row asks for

**Details** lists the scopes:

- `repo`: read and write your public and private repositories, pull requests and issues.
- `read:user`: read your profile name and avatar.

## Where the GitHub token is stored

The token stays on this PC. It is encrypted (AES-256-GCM) in `%LOCALAPPDATA%\Labeo-Tauri\integrations\github.token`. The encryption key is the same Windows Credential Manager key used for other local secrets (`Labeo-Tauri` / `data-key`). If that store is unavailable, Labeo does not save the sign-in, and the row says secure storage isn’t available.

## What “GitHub CLI detected” means

If `gh auth status --hostname github.com` exits 0, a row that is not connected says **GitHub CLI detected**. Labeo only checks that exit code. It discards `gh`’s output and does not use `gh`’s token. You still press **Connect** to sign GitHub in inside Labeo. The check is cached for about a minute.

## Disconnect GitHub on this PC

**Disconnect** deletes the saved token and the cached login on this PC.

## Revoke Labeo on GitHub’s site

**Revoke access on GitHub** (under **Details**, while connected) opens GitHub’s page for this app: `https://github.com/settings/connections/applications/<client id>`. That page does not, by itself, remove the token stored on this PC. Use **Disconnect** for the local token.
