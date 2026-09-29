// v0.31.1: what "waiting to upload" counts. Pure strings, so `scripts/lib/` can run
// them against a real SQLite engine (op-sqlite can't load in jest).
//
// A photo or voice memo captured offline is two things waiting: its Object row and
// its file. Counted as both, two notes and a photo read "4 items · 3 notes · 1 file"
// on the sync sheet, and the desktop's "N waiting" (which sums the two numbers the
// phone reports) was off the same way. An Object whose file is still waiting now
// counts once, as the file; `objects` is everything else (notes, edits, an Object
// whose file already went up).

/** Objects waiting to upload that have no file of their own still waiting. */
export const PENDING_OBJECTS_SQL =
  'SELECT COUNT(*) FROM objects o WHERE o.needs_push = 1 AND NOT EXISTS ' +
  '(SELECT 1 FROM attachments a WHERE a.object_id = o.id AND a.needs_push = 1)';

/** Files (attachment binaries) waiting to upload. */
export const PENDING_ATTACHMENTS_SQL = 'SELECT COUNT(*) FROM attachments WHERE needs_push = 1';

export const PENDING_BREAKDOWN_SQL =
  `SELECT (${PENDING_OBJECTS_SQL}) AS objects, (${PENDING_ATTACHMENTS_SQL}) AS attachments`;
