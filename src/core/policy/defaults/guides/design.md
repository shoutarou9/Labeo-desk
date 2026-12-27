# UI design guide

If the project has its own `AGENTS.md` or design guide, follow that instead of this file.

## Refining existing UI

Unless the user asked to change structure, keep the existing layout, grid column count, and element order. Adjust only spacing, type size, color, borders, and shadows.

## Use existing tokens and parts

Before writing a raw `#hex` or `rgb()` value, or a new style, check existing CSS variables, Tailwind config, theme files, and shared UI components, and reuse those.

## Required states

When you create or edit a button, input, or link, always include hover, focus-visible, and disabled styles, and wrapping or truncation (`truncate`) for long text.

## Overflow and copy

Keep elements from overflowing horizontally on narrow screens. Do not drop text copy or existing behavior just to tidy the look.
