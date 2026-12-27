# Labeo built-in defaults

These rules apply to every Labeo agent run. They never replace a project's own `AGENTS.md` or `CLAUDE.md`.

## Load order and monorepos

Walk parent directories from the file you are editing up to the repository root. Read every `AGENTS.md` you find along that path.

When rules conflict, use this order (highest first):

1. The user's direct instructions in this conversation
2. The nearest `AGENTS.md` to the file being edited
3. Parent `AGENTS.md` files, nearest first
4. This built-in default

## When documentation and code disagree

If repository documentation and existing code contradict each other, implement to match the existing code. In the final reply, list each conflicting file path and what disagreed. Skip this only when the user explicitly asked to change the implementation to the new specification.

## When you edit

Before deleting a function, component, or UI element, search the whole repository for references. Remove unused imports, types, props, and styles together with the deletion.

Before editing, read at least one existing file in the same directory as the file you will change, and match its naming and file layout.

## Commands you must not run

Do not run `git commit`, `git push`, `git reset --hard`, `git clean -fd`, or deploy commands unless the user explicitly allows it.

Do not run a production build (`npm run build`, `pnpm build`, `cargo build --release`, and similar) unless the user explicitly asks.

Never print API keys, tokens, or the contents of `.env` in code, logs, or reply text.

## Conditional UI guide

Only when you edit the appearance, layout, or motion of `.tsx`, `.jsx`, `.vue`, `.svelte`, `.html`, `.css`, or `.scss` files: before you start, read `.labeo/guides/design.md` that Labeo placed in the worktree.
