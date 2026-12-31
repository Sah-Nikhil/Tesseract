# ADR-0036: One warm light — the mobile surface system

- **Status:** Accepted. Amended 2026-11-06 (v0.35), see the end.
- **Date:** 2026-08-13
- **Working-tree version:** v0.24
- **Supersedes:** nothing. **Amends:** ADR-0017's "mobile uses platform system fonts" note (see Consequences).

> **Number note.** 0033 is reserved (v0.22 encrypted transport), 0034 is reserved
> (v0.23 — a mobile draft is a title), and **0035 is reserved for v0.21.4's tag
> ownership rule**, which `ROADMAP.md` records as wanted but unwritten. This ADR
> deliberately takes 0036 and leaves 0035 free. Do not renumber it: a stale
> renumbering stash from an earlier session had to be discarded on 2026-08-13
> precisely because that kind of shuffle does not survive a branch.

> **Amended 2026-12-29 by [ADR-0065](0065-three-sections-on-the-phone.md) (v0.45.1):** § 5, the tab bar at the bottom, is replaced by three sections with a floating bar at the top.

## Context

`apps/mobile` worked but had never been designed. It carried the visual residue of
the Diktafone fork it grew from:

- **Three list-row idioms that disagreed** — `ObjectRow` (Browse, Search),
  `TimelineRow`, and a private `NoteRow` — plus a fourth for folders and a fifth
  for tags. The same Object looked like a different thing on three screens.
- **Five empty states written four different ways**, four of them inline
  `<View><Text>…</Text></View>` with no icon and no next step.
- **Four hand-rolled `paddingTop: insets.top + 12` headers** that disagreed about
  title size and back affordance (one spelled out the word "Back"; three used a
  bare `arrow-back` glyph).
- **No type scale.** ~120 ad-hoc Tailwind class strings across 21 files spanning
  nine sizes, with no rule about which meant what.
- **A third, unrelated hardcoded palette** in `constants/theme.ts` plus
  `AVATAR_TINTS`, both dead — logged in `docs/records/KNOWN_ISSUES.md` and awaiting a call.
- **Almost no motion**: one list-entrance animation, one pulsing dot, and an
  explicitly suppressed Android ripple.

The palette was never the problem. ADR-0017's warm taupe/cream scheme is correct
and shared with desktop. What was missing was **composition**: every surface was a
flat fill with a uniform 1px border on a near-black ground.

Three references were pinned by the user: a finance app (near-black, soft bloom,
glassy card stacks, pill controls), a fitness tracker (floating tab bar, grouped
stat cards, section overlines), and a brain-health app (pure black, glowing
emblem, huge display type, ~20px card radii).

## Decision

### 1. Keep the palette. Take the structure, not the hue.

The obvious move was to adopt the references' electric blue or pink. We did not.

The dark theme's ground is already `#111111` with `#191919` cards — literally the
substrate those references use. The only real difference was the accent, and
Tesseract's accent is warm cream (`#ffe0c2`). **Cream light on near-black reads as
candlelight; blue on near-black reads as chrome.** The former is a better fit for
what this app is (a thing you capture into at night, one-handed) and, incidentally,
avoids the single most saturated pattern in generated dark UI — "near-black plus
one neon accent with glowing edges."

ADR-0017 is untouched. Six tokens were **added** to `packages/shared/src/tokens.ts`
(`surface-raised`, `surface-floating`, `hairline-top`, `hairline-bottom`, `bloom`,
`glow-primary`). Desktop regenerates them as unused CSS variables, which is
harmless and expected.

### 2. Every screen has exactly ONE light source.

`components/ui/bloom.tsx` — an SVG radial gradient, top-anchored, cream at 9% peak
in dark and 5% in light, falling to zero. One per screen.

This is not decoration; it is the premise the rest of the system depends on. Two
blooms would mean two light sources, at which point the lit surface edges
everywhere else become a lie and the whole thing collapses into "gradients on a
dark background."

SVG rather than stacked translucent Views, because at these alphas a View stack
bands visibly on an OLED panel — precisely where a cheap fake is most obvious.

### 3. A raised surface is lit on top and dark on the bottom.

`components/ui/surface.tsx`. On a `#111111` ground, a card drawn as one fill plus a
uniform border reads as a *hole*, not an object. Real objects are lit from
somewhere, and here everything is lit from above.

RN has no `border-image`, and per-side `borderTopColor`/`borderBottomColor` renders
unpredictably against a `borderRadius` corner on Android. So the edge is a **1px
LinearGradient behind the fill** — a padded gradient container with the surface
inset inside it — which follows the corner radius exactly.

Radii: 20px cards, 28px pills and sheets. Deliberately larger than the shared
`--radius` (8px) that desktop uses; a phone is held, and its own corners are round.

### 4. THE ACCENT RULE: cream is a light, not a fill.

**This is the load-bearing decision.** `--primary` in dark is warm cream. A
full-width cream rectangle on `#111111` is a flashlight in the face — it outweighs
every piece of content and makes the app look like a landing page.

So:

- **Cream fills only on small targets** — the send button (38px), the sync dot
  (10px), the active tab indicator. At that surface area the brightness reads as a
  lit element.
- **Wide CTAs take `secondary`** (`#393028`, warm dark) with cream *text* and a
  cream hairline. On a dark ground, a lit edge plus warm text IS emphasis.

The rule lives in `components/ui/button.tsx`'s header, next to the `accent` variant
it constrains, because that is where someone will be standing when they break it.

### 5. The tab bar is a plate carrying a pill.

`components/ui/tab-plate.tsx`. Full-width **opaque** plate, inset rounded pill,
reanimated spring indicator.

The plate is not a style preference. Android runs `adjustResize`, so the bar rides
up onto the keyboard. A genuinely floating pill has page ground at its sides and
below, and those gaps against the keyboard read as a seam. The usual fix is
`tabBarHideOnKeyboard`, but that changes the bar's height *out of the layout*,
forcing a re-derivation of the Stream's `keyboardVerticalOffset={0}` algebra — a
value derived from RN's source rather than measured, on an app where nothing above
v0.20.6 has run on hardware.

**`TAB_BAR_HEIGHT` stays 58.** No screen's bottom padding and no keyboard algebra
moves.

**Recorded fallback:** if the pill does not feel right on the device, the downgrade
to "docked, rebuilt" is entirely inside `tab-plate.tsx` — drop the pill's
horizontal margin and radius so the indicator spans the plate. Nothing outside
changes. That containment is the whole reason the plate exists.

### 6. Bundle a typeface.

Switzer (Fontshare, FFL, in `assets/fonts/` with its licence), four static weights,
250KB. Roboto is the most generic surface on Android and was the hard ceiling on
how far composition could carry the app.

**Static weights, not the variable file:** RN's variable-font support on Android is
uneven across API levels, and a `font-weight` that silently snaps to the nearest
instance is worse than not having the axis. The type scale uses only 400/500/600/700.

**`global.css` overrides `.font-medium` / `.font-semibold` / `.font-bold` to switch
the font FAMILY.** RN resolves a weight by family name and does not synthesise one:
`fontWeight: 600` against a family with only a Regular file renders Regular,
silently. Without those three rules every heading in the app would render at 400.

### 7. Dark is canonical; light is correct, not equal.

The bloom becomes a faint warm wash on `#f9f9f9`; the two hairlines invert (in
light there is no lit top edge to render, so both are soft shadows and the bottom
one is simply stronger). This is why they are **two tokens rather than one border
with an opacity** — the relationship between them flips between themes, it does not
merely scale.

Light will not look like the reference shots. It should not.

## Consequences

- **`CLAUDE.md`'s "mobile uses platform system fonts" is now false** and has been
  amended. Fonts remain deliberately *unshared* — desktop bundles Geist, mobile
  bundles Switzer, and `tokens.ts` still refuses to carry a font stack. What
  changed is only that mobile's stack is now bundled rather than the platform's.
- **The Timeline's serif is gone.** `font-serif` was used in exactly two places and
  was the app's only serif. Against a bundled family it reads as an accident.
- **~8 dead components deleted**, closing `docs/records/KNOWN_ISSUES.md`'s "Dead Diktafone
  leftovers still hold a third palette".
- **Four new native dependencies** — `expo-linear-gradient`, `react-native-svg`,
  `@gorhom/bottom-sheet`, `expo-blur` — so the next device build is also the first
  prebuild test of all four.
- **Blur ships behind `BLUR_ENABLED` in `surface.tsx`.** Android's `RenderEffect`
  backing is genuinely expensive under a scrolling list and this app has never been
  profiled on the target device. One constant flips every floating surface to
  opaque.
- **None of this has rendered on a device.** The Android bundle compiles and the
  suite is green, which proves it builds, not that it looks right. See
  `docs/records/mobile_test.md` § v0.24.

## Rejected alternatives

- **Re-palette both apps to the references' blue.** Truest to the inspiration, but
  it changes the desktop app entirely and needs an ADR superseding 0017 — far
  beyond "overhaul the mobile UI", and it discards a warm palette that is already
  the more distinctive choice.
- **A second, mobile-only accent hue.** Two accents to keep coherent across two
  themes, for a gain that the accent rule above delivers without the cost.
- **Dark-only, dropping light mode.** Fastest route to a striking result, but light
  mode is a shipped feature with a three-way preference the user actually uses.
- **A truly floating tab bar.** Better depth cue; costs the keyboard algebra
  re-derivation described in §5. Recorded as the fallback direction, not the
  default.
- **Restyling the dead Diktafone components instead of deleting them.** They held a
  third palette and had no callers; restyling would have made them look
  intentional.

## Amendment, 2026-11-06 (v0.35): warmth by role

v0.34 made the shared `secondary` neutral, which took the warmth off the phone's captures, folders and
active tab. The owner chose to keep one palette and assign warmth by role. Cream is still a light, not a
fill. Wide CTAs still take `secondary`, now with `accent-text` and an `accent-border` edge. Content and
selected states take `accent-subtle`. A screen's one main action takes `accent-soft`. The reasoning is in
`docs/plans/v0.35-mobile-ui-polish.md`.

The bloom is now drawn only in dark. Light's ground is already warm, and a wash faint enough to suit it spans
only a few 8-bit levels, so all it showed was the steps between them, as faint rings on every light screen.

