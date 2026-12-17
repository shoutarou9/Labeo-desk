# Agent brand marks

Official logo marks for the agents Labeo runs. They are bundled with the app and never loaded from the network at
runtime. The files are byte-for-byte copies of the vendors' published SVGs: not redrawn, recoloured, cropped or
optimised. Rendered at their own aspect ratio inside a square box (see `.brand-mark` in `../base.css`).
The Blossom files keep the vendor viewBox, which pads the knot to about half the canvas; `.brand-codex` draws that file at 202% so the ink matches the other marks.
Grok is the exception to the byte-for-byte rule: lobe-icons publishes one `currentColor` file, so the two bundled files are that SVG with `fill` set to `#FFFFFF` and `#000000`, and the icon-font sizing attributes (`width`/`height` of `1em`, flex style, title) dropped. The path is unchanged. The slash already touches the viewBox edge, so `.brand-grok` uses the same contain sizing as Claude and Cursor.

| File | Agent | What it is | Source |
| --- | --- | --- | --- |
| `claude-spark-clay.svg` | Claude Code | Claude logo mark ("Claude Spark – Clay"), from `Anthropic logos/Claude logos/3 Claude Spark/SVG/` in Anthropic's press kit | Press kit: <https://www.anthropic.com/press-kit> (serves the archive <https://assets.claude.com/ae59ca4ca194dac9c9dc3bc78c5829468cb0e8af.zip>) |
| `cursor-cube-2d-dark.svg` | Cursor | Cursor cube mark, 2D, for dark backgrounds (`CUBE_2D_DARK.svg`, light fill) | Brand page: <https://cursor.com/brand> (archive <https://ptht05hbb1ssoooe.public.blob.vercel-storage.com/assets/brand/cursor-brand-assets.zip>, `General Logos/Cube/SVG/`) |
| `cursor-cube-2d-light.svg` | Cursor | Cursor cube mark, 2D, for light backgrounds (`CUBE_2D_LIGHT.svg`, dark fill) | Same as above |
| `OAI_OpenAI-Blossom_White.svg` | Codex | OpenAI Blossom, white, for dark backgrounds (`SVGs/OAI_OpenAI-Blossom_White.svg`) | Brand page: <https://openai.com/brand/> (archive <https://assets.ctfassets.net/kftzwdyauwt9/1HZOG40P2AQ264b9J2jklX/c16adce3ceff2f2c98669a1c5e100dd9/OpenAI-logos.zip>, `OpenAI-logos/SVGs/`) |
| `OAI_OpenAI-Blossom_Black.svg` | Codex | OpenAI Blossom, black, for light backgrounds (`SVGs/OAI_OpenAI-Blossom_Black.svg`) | Same as above |
| `grok-white.svg` | Grok | Grok logo mark (ring with a diagonal slash), white, for dark backgrounds | <https://raw.githubusercontent.com/lobehub/lobe-icons/master/packages/static-svg/icons/grok.svg> |
| `grok-black.svg` | Grok | Grok logo mark (ring with a diagonal slash), black, for light backgrounds | Same as above |

Downloaded 2026-11-22 (Cursor and Claude). OpenAI Blossom files downloaded 2026-12-17. Grok files downloaded 2026-12-17.
The Cursor, OpenAI and Grok variants follow the app theme (dark/light), mirroring the selectors in `../tokens.css`. None of the archives shipped a written
usage-guidelines document; before a public release, check each vendor's current brand terms. The marks are trademarks
of Anthropic PBC, Anysphere, Inc., OpenAI, and xAI respectively.
