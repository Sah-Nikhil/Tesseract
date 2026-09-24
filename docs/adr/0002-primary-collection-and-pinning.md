# 0002 — Objects have one Primary Collection for canvas placement, and manual edits are pinned

**Status:** accepted (2026-07-13). **Amended by [ADR-0023](0023-a-box-owns-its-layout-placement-is-separate-from-pinning.md) and [ADR-0024](0024-filing-is-not-pinning.md):** manual edits no longer pin. Since v0.19.4 only an explicit Pin pins; dragging a card into a box or moving it in the Folder view *files* it (Sync won't re-file it, and nothing else), removing a Tag writes a Tag opt-out instead of pinning, and a pin inside a box holds the card's position. *(Pointer added 2026-09-24; the body below is unchanged.)* Status line added 2026-09-15 by the plan/ADR audit; the date is this file's first commit. ADRs 0001–0017 predate the `Status` / `## Context` / `## Decision` / `## Consequences` shape the numbered ADRs from 0018 on all follow — their bodies are left as written.

An Object can belong to unlimited Collections via Tags (visible in Folders and search), but has exactly one Primary Collection, used to place it in a single Canvas box. Any Object a user manually places on the Canvas, or manually re-tags, becomes pinned — permanently excluded from future Sync re-categorization until explicitly un-pinned.

## Considered Options

- Ghost/duplicate cards appearing in every qualifying box — rejected: clutters an infinite canvas fast, and it's unclear which copy the user "owns" when rearranging.
- Query-driven canvas with no fixed placement — rejected: breaks the bulletin-board requirement that a manually-arranged card stays where it was put.
- Venn-style overlapping boxes — rejected: unreadable past two or three overlapping Collections, which is the common case.

## Consequences

Sync only ever acts on unpinned Objects. This is what makes repeated Sync runs trustworthy rather than a black box that silently reshuffles the user's manual organization.
