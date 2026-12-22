-- Migration 0034 adds the speech languages of a phone memo (v0.37, ADR-0060).
-- user_version 33 -> 34. Speech test Vaults already have this column.
--
-- `objects.speech_languages`: nullable TEXT holding a JSON array of language codes,
-- `["en"]` or `["en","hi"]`, sent by the phone with a voice memo (`IncomingObject.
-- speechLanguages`) and fixed when the memo was captured. The transcribe job decodes the memo
-- in them (`ai::transcribe::decode_language`): one language forced, several 'auto'. NULL —
-- every existing row, a memo from an older phone, and every memo recorded on the desktop,
-- which has no language picker — means English, exactly what the desktop did before.
--
-- A plain ADD COLUMN, no rebuild, no backfill.

ALTER TABLE objects ADD COLUMN speech_languages TEXT;
