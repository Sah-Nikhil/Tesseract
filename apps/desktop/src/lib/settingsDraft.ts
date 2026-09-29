/**
 * v0.31.1: whether a Settings field typed into has something for its Apply button to save.
 *
 * `null` means the field was never touched. A value equal to the saved one has nothing to
 * apply, and neither has an empty one, unless an empty value is a real setting (the import
 * tag keys, where empty means "none"). Apply is hidden while this is false: a disabled
 * Apply beside every untouched field read as a greyed-out, broken setting.
 */
export function draftChanged(draft: string | null, saved: string, opts: { allowEmpty?: boolean } = {}): boolean {
  if (draft === null) return false;
  const value = draft.trim();
  if (value === "" && !opts.allowEmpty) return false;
  return value !== saved.trim();
}
