// v0.31.30: Browse's Tag view, the same two reads as the desktop's Tags tab
// (`commands/tags.rs`: `list_tags_with_counts`, `list_tag_members_core`). The tag links
// have reached the phone since v0.15 Part A2 (the pull carries each Object's tags into
// `object_tags`); only these reads were missing. They run against the phone's real schema
// in `scripts/lib/tag-members-sql.test.ts`. No native imports here, so that test can load
// this file.

/** Every Tag with how many live Objects carry it, by name. The count skips trashed
 *  Objects, and a Tag no live Object carries is still listed (count 0), as on the
 *  desktop. */
export const TAGS_WITH_COUNTS_SQL =
  'SELECT t.id, t.name, COUNT(o.id) AS count FROM tags t ' +
  'LEFT JOIN object_tags ot ON ot.tag_id = t.id ' +
  'LEFT JOIN objects o ON o.id = ot.object_id AND o.deleted_at IS NULL ' +
  'GROUP BY t.id, t.name ORDER BY t.name';

/** One Tag's live Objects, newest edit first (`?` tag id). `cols` is the caller's
 *  column list. An `EXISTS`, like the desktop's, so the list can never repeat a row. */
export function tagMembersSql(cols: string): string {
  return (
    `SELECT ${cols} FROM objects o WHERE o.deleted_at IS NULL ` +
    'AND EXISTS (SELECT 1 FROM object_tags ot WHERE ot.object_id = o.id AND ot.tag_id = ?) ' +
    'ORDER BY o.modified_at DESC'
  );
}
