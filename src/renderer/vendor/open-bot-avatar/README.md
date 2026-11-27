Vendored from https://github.com/DominikScholz/open-bot-avatar (open-bot-avatar 0.4.0, commit 323ce6ab8bc6b0bc9603a418ee3d91442e4996fc).

dist/ is the unmodified output of `tsc -p packages/core/tsconfig.build.json` (source maps removed).
The compiled build is vendored rather than src/ because the source does not pass this repo's stricter
compiler flags (exactOptionalPropertyTypes, noUncheckedIndexedAccess), and vendored code is not edited.

License: MIT, see LICENSE. Used by src/renderer/features/avatar/LabeoAvatar.tsx.
To update: rebuild upstream packages/core and replace dist/.
