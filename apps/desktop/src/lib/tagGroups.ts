/**
 * v0.31.1: the Tags tab folds rarely used tags into a "Less used" section, the way
 * t3code folds older chats under "Recents". A Vault collects many tags used once or twice (the AI's
 * suggestions, one-off hand tags), and they buried the ones in real use.
 *
 * A tag used by `SMALL_TAG_MAX` Objects or fewer is "small". Nothing is tucked while
 * searching (a search is for finding a tag), when every tag is small (a new Vault would
 * show an empty list), or when only one or two would go (a toggle for two rows is noise).
 */
export const SMALL_TAG_MAX = 3;
const MIN_TUCKED = 3;

export function splitTags<T extends { count: number }>(
  tags: T[],
  opts: { searching?: boolean } = {},
): { shown: T[]; tucked: T[] } {
  if (opts.searching) return { shown: tags, tucked: [] };
  const shown = tags.filter((t) => t.count > SMALL_TAG_MAX);
  const tucked = tags.filter((t) => t.count <= SMALL_TAG_MAX);
  if (shown.length === 0 || tucked.length < MIN_TUCKED) return { shown: tags, tucked: [] };
  return { shown, tucked };
}
