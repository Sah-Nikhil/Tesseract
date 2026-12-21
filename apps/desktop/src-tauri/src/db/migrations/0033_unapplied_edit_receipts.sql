-- Migration 0033 — receipts for kept phone edits (v0.37.1 round 11, ADR-0059).
-- user_version 32 -> 33.
--
-- A hand edit a phone made before its migration 17 reaches this desktop with no
-- `transcriptVersion`. When the desktop holds other hand-edited words for that memo, the push
-- keeps the desktop's words and the phone's words become a new Note (`legacy_edit_conflict`,
-- `preserve_unapplied_phone_edit`). One row here records that the Note was made for this memo
-- and these refused words, in the same savepoint as the Note itself, so a retried push (the
-- phone did not get the answer) never makes a second Note — even after the user renamed,
-- edited or permanently deleted the first one — and two memos with the same title and words
-- each keep their own Note.
--
-- `edit_words`: the refused words, whitespace collapsed (the same squash the conflict check
-- uses). `note_id`: the Note made; no foreign key, because the receipt must outlive the Note
-- and the memo (a deleted Note is the user's choice, not a reason to make it again).
-- Desktop-only: never synced, served or pushed.

CREATE TABLE unapplied_edit_receipts (
  memo_id    TEXT NOT NULL,
  edit_words TEXT NOT NULL,
  note_id    TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (memo_id, edit_words)
);
