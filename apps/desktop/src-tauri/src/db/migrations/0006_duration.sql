-- v0.16.1: recorded length of a Voice Memo, in milliseconds, as captured by the
-- phone's recorder (`useMemoRecorder`'s `durationMs`). NULL for every other Object
-- Type and for memos recorded before this migration — the audio-studio recording
-- that produced them is gone, and re-deriving it would mean decoding the stored
-- AAC, which is not worth a backfill for a display-only field.
--
-- Lives on `objects`, not `attachments`: it describes the Voice Memo Object (the
-- Timeline/card/Inspector all render it next to the title), and the attachment row
-- is a generic file record shared with images/PDFs. Plain ADD COLUMN, no rebuild.
ALTER TABLE objects ADD COLUMN duration_ms INTEGER;
