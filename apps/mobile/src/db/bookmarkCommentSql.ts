// v0.31.17: a link's comment, cleared on the phone, must reach the desktop as a clear.
// The push omits `comment` when it says nothing about it (v0.18.2's COALESCE rule), so
// "the user emptied this" needs its own marker until it is sent: an `object_ext_bookmark`
// row whose comment is NULL. Reads see NULL either way. These run against the phone's
// real schema in `scripts/lib/bookmark-comment-sql.test.ts`.

/** Write a comment (`?` id, `?` text). */
export const SET_COMMENT_SQL =
  'INSERT INTO object_ext_bookmark (object_id, comment) VALUES (?, ?) ' +
  'ON CONFLICT(object_id) DO UPDATE SET comment = excluded.comment';

/** The user emptied the box: leave the "cleared, not yet sent" marker (`?` id). */
export const CLEAR_COMMENT_SQL =
  'INSERT INTO object_ext_bookmark (object_id, comment) VALUES (?, NULL) ' +
  'ON CONFLICT(object_id) DO UPDATE SET comment = NULL';

/** A column for the push query: 1 when this row carries the marker. */
export const COMMENT_CLEARED_COL =
  'EXISTS (SELECT 1 FROM object_ext_bookmark b WHERE b.object_id = objects.id AND b.comment IS NULL) ' +
  'AS comment_cleared';

/** Once pushed, the marker has done its job (`?` id). */
export const DROP_SENT_CLEAR_SQL =
  'DELETE FROM object_ext_bookmark WHERE object_id = ? AND comment IS NULL';
