# Objects have one Primary Collection for canvas placement, and manual edits are pinned

An Object can belong to unlimited Collections via Tags (visible in Folders and search), but has exactly one Primary Collection, used to place it in a single Canvas box. Any Object a user manually places on the Canvas, or manually re-tags, becomes pinned — permanently excluded from future Sync re-categorization until explicitly un-pinned.

## Considered Options

- Ghost/duplicate cards appearing in every qualifying box — rejected: clutters an infinite canvas fast, and it's unclear which copy the user "owns" when rearranging.
- Query-driven canvas with no fixed placement — rejected: breaks the bulletin-board requirement that a manually-arranged card stays where it was put.
- Venn-style overlapping boxes — rejected: unreadable past two or three overlapping Collections, which is the common case.

## Consequences

Sync only ever acts on unpinned Objects. This is what makes repeated Sync runs trustworthy rather than a black box that silently reshuffles the user's manual organization.
