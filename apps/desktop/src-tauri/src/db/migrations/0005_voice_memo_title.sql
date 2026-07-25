-- v0.16.1: drop the legacy "Voice memo (M:SS)" placeholder that pre-v0.16.1 mobile
-- captures wrote into the user-owned `title` and then pushed here. `title` beats
-- `ai_title` in every display fallback chain (objectLabel / each screen's titleFor),
-- so those rows permanently masked both the phone's mold draft and this app's own
-- title_summary result. Clearing it lets the AI title surface; a user rename still
-- writes `title` and still wins (D11: background jobs never touch `title`).
--
-- The GLOB is deliberately narrow — it matches only the exact shape mobile's
-- `createCapture` used to emit, so a memo the user genuinely renamed
-- "Voice memo (something)" is left alone. Mirrors mobile's MIGRATION_5.
UPDATE objects SET title = NULL
  WHERE type = 'voice_memo' AND title GLOB 'Voice memo ([0-9]*:[0-9][0-9])';
