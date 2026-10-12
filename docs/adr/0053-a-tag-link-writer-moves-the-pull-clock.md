# 0053 — A tag-link writer moves the pull clock, and tagged Objects are re-pulled once

**Status:** accepted (2026-10-11). Applies [ADR-0028](0028-the-pull-cursor-is-not-the-edit-clock.md)
to tag links and amends its no-backfill stance (D2) for them. Phase v0.31.30.

## Context

The phone learns an Object's tags only from the pull: `GET /objects?since=` carries each row's
current `object_tags` (v0.15 Part A2), and the phone replaces that Object's links. The phone
shows those links: the memo bubble since v0.30.6, Browse's Tags since v0.31.30.

No writer of `object_tags` moved either pull clock: Sync's AI tag pass, the re-tag jobs, a tag
added or removed by hand, a tag merge, an Object merge, the Obsidian import, the tags a phone
draft brings with it. So the phone kept each Object's tags as they were when the row was last
pulled. Sync re-stamps `synced_at` on every Object it files, on every run, before its tag pass,
so those caught up one Sync run late. A pinned Object, or one filed by hand, never caught up
until its text changed. After a tag merge the phone dropped the loser and never learned the
survivor's new links. ADR-0028 already said "anything else the phone renders → `synced_at`";
these writers were written before the phone rendered tags, or forgot.

## Decision

1. **Every function that inserts or deletes `object_tags` rows moves `synced_at` for the Objects
   whose links changed**, via `next_watermark`: `commands::objects::touch_tag_links` (one value
   per Object) or `touch_tag_members` (every Object carrying a tag, one value, for a merge or a
   vocabulary-wide delete, called while the links still exist). Never `modified_at`: a tag is
   not a content edit. A write that changes nothing (a tag already there, a removal of one that
   isn't) moves nothing. A phone draft whose flag flips to `'desktop'` moves it too, since the
   bubble swaps its tags on that flag. A test scans the crate and fails on a writer without the
   call.
2. **Migration 0022 re-pulls every live tagged Object once**: those with a tag, or with an
   opt-out (a tag removed by hand), get `synced_at` above every watermark in the table and at
   or above now, one distinct value each. It runs on the desktop, so every paired phone repairs
   itself on its next sync, whatever build it runs; no phone change, no cursor reset.

Rejected: leaving the gap documented (the Tag view would be wrong in silence, for good, on pinned
and hand-filed Objects); a phone-side cursor reset (re-pulls the whole Vault, and only on phones
with the new build); a new full-membership endpoint pulled every sync (a second sync channel for
data the pull already carries).

## Consequences

- A tag change on the desktop reaches the phone on its next sync. A bulk change (a Rebuild of
  every AI tag, a merge of a big tag) makes the phone re-pull those rows once: ADR-0028 D3's
  "re-pulling a row costs nothing; skipping one is the bug".
- The upgrade re-pulls every tagged Object once. ADR-0028 D2 avoided a re-pull on purpose; here
  the rows really are stale, and a few hundred rows is a page or two.
- Not repaired by 0022: a live Object whose last tag was removed by something other than a hand
  removal (a re-tag or a phone draft that ended with no tag at all) before the upgrade. (A tag
  deleted from the vocabulary needs no repair: it leaves `GET /tags`, and the phone drops its
  links.) It has no
  link or opt-out left to find it by, and stays stale on the phone until it changes again.
- `synced_at` can run further ahead of the clock (one value per tagged Object). Never shown.
