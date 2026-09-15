# 0017 — One generated color palette for both apps

**Status:** accepted (2026-07-17). Status line added 2026-09-15 by the plan/ADR audit; the date is this file's first commit. ADRs 0001–0017 predate the `Status` / `## Context` / `## Decision` / `## Consequences` shape the numbered ADRs from 0018 on all follow — their bodies are left as written.

Desktop and mobile each carried their own hand-written palette: `apps/desktop/src/styles/global.css` (indigo/violet on near-black, from the post-v0.12 UI overhaul) and `apps/mobile/src/global.css` (sage green `#7c9082` on warm off-white, inherited from the Diktafone fork). They were not drifted versions of one design — they were two different designs, sharing only shadcn's token *names*. Editing a color meant editing both, correctly, by hand.

**`packages/shared/src/tokens.ts` is now the only place a color is defined.** `bun run tokens` (`scripts/gen-tokens.ts`) generates every consumer from it; `bun run tokens:check` fails if a generated file is stale. The palette itself is the warm-taupe/cream scheme chosen in the v0.14 pass, replacing both prior palettes.

Generated consumers:

| Target | Form | Why it differs |
|---|---|---|
| `apps/desktop/src/styles/tokens.css` | oklch, `:root` + `.dark` | Desktop toggles a `.dark` class on `<html>` (`src/lib/theme.ts`; config.json is source of truth). Chromium renders oklch natively. |
| `apps/mobile/src/styles/tokens.css` | hex, `:root` + `@media (prefers-color-scheme: dark)` | Mobile has no `<html>` to put a class on; it forces the device scheme via `Appearance.setColorScheme` (`src/lib/theme-preference.tsx`) and the media query follows. |
| `apps/desktop/index.html` (marked block) | hex literals | The no-flash boot style runs *before* `global.css` parses, so it cannot reference a token. |
| `HEX` / `TYPE_TINTS_HEX` exports | hex, per theme | React Native's JS side takes raw color strings (Ionicons `color`, `shadowColor`, tentap's editor theme) and cannot read a CSS variable. |

## Considered Options

- **One shared `tokens.css`, `@import`ed by both apps** — rejected, and this is the crux: the two apps' dark mechanisms are different selectors (`.dark` class vs a media query), so a single literal file would have to state every dark value twice, which is the duplication the change exists to remove. It also can't reach the JS-side colors above, leaving mobile's icon/shadow/editor colors permanently outside the system. A cross-package `@import` would additionally push mobile's Metro/lightningcss pipeline, which already has a documented Windows-only failure (KNOWN_ISSUES §v0.1.0), for no gain.
- **Author the palette in hex and skip the conversion** — rejected: the chosen palette is authored in oklch (perceptually uniform, which is what makes "same lightness, different hue" adjustments predictable), and desktop can render it directly. Only mobile's JS half needs sRGB.
- **Take a color-conversion dependency (culori/colorjs.io)** — rejected: the transform is ~40 lines (`packages/shared/src/oklch.ts`), it runs at build time only, and hand-rolling it keeps `packages/shared` dependency-free. It is unit-tested against colorjs.io's output on 12 palette anchors — all matched exactly.
- **Generate at build time instead of committing the output** — rejected: committed output means `bun run dev`, `vite build` and Metro need no codegen step or ordering guarantee, and a palette change shows up as a reviewable diff. `tokens:check` is what keeps it honest.

## Consequences

- **Never hardcode a color in either app.** Desktop uses `var(--token)` or a Tailwind utility; mobile uses a Tailwind utility, or `useTokens()` (`apps/mobile/src/hooks/use-tokens.ts`) where a raw string is unavoidable. A hex literal in a component is a bug: it can't follow the theme and it silently drifts from the other app.
- Fonts are deliberately **not** shared. Desktop bundles Geist woff2 (`--font-ui`/`--font-mono`, no CDN — local-only rule); mobile uses platform system fonts. Each app's `global.css` owns its font tokens; a shared stack would be wrong on one of them. — **Amended by [ADR-0036](0036-one-warm-light-the-mobile-surface-system.md) (v0.24): mobile bundles Switzer now, four static weights via `expo-font`. The rule this bullet states is unchanged — fonts stay per-app and `tokens.ts` still refuses to carry a stack — only the mobile half of the example is out of date.**
- The palette keeps shadcn's core names plus Tesseract's extras (`--warn`, `--success`, `--accent-subtle`, `--accent-text`, `--accent-border`, `--danger-subtle`, `--code-bg`/`--code-text`, `--board-dot`, `--box-fill`, `--overlay`, `--shadow-*`), which `board.css`/`editor.css`/`folders.css`/`rail.css` depend on. One token was added that neither app had: `--tint-foreground`, the glyph color on a `TYPE_TINTS` circle — near-white in *both* themes on purpose, since those tints are mid-dark either way and both `foreground` and `primary-foreground` sink the icon into its own background in one of the two.
- `--sidebar-*` and `--chart-*` are carried in the palette but referenced by neither app today; they're part of the shadcn contract and cost nothing to keep defined.
- `packages/shared` now has bun tests (`oklch.test.ts`), so `bun run test` was widened from `apps/desktop` to `apps/desktop packages/shared` — a shared-package test would otherwise be silently outside the suite. (**The live scope is three directories now** — `scripts` joined at v0.27.1, having been outside the suite until a missing import there cost a full `release --all` run. See `CLAUDE.md` § Testing.)

## Revisions

- **v0.24 (ADR-0036)** — mobile stopped using platform system fonts and now bundles Switzer. The per-app font rule stands; only the example above changed. Noted here 2026-09-15 because a reader arriving at this ADR alone would not see ADR-0036's amendment.
- **v0.24.12 ([ADR-0040](0040-one-mark-one-generator.md))** — extends this ADR from colour to **shape**. `brand/geometry.ts` becomes the only place the mark's path data exists and `bun run brand` writes all 48 icon files, reading `DARK.background`, `DARK.primary`, `LIGHT.primary` and `MARK_GRADIENT` out of `tokens.ts`. That is why the generator runs under bun rather than node. `bun run brand:check` is the `tokens:check` of the icon set.
- **v0.24.1** — `--accent-subtle` resolves to the same value as `--secondary` in dark, so mobile routed around the collision rather than adding a token. Any future surface needing "tinted vs neutral" in dark hits the same wall; fixing it is a change to this ADR touching both apps.
