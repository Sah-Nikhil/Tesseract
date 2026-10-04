// v0.18.1: "is this captured text a link, and did the user say anything about it?"
//
// Lives here rather than in either app's lib/ for the same reason `duration.ts` and
// `tokens.ts` do: the phone's Capture Stream and the desktop's paste handler must
// agree on what counts as a link, or the same message becomes a Bookmark on one
// device and a Note on the other.
//
// Before this, mobile had no detection at all — every pasted URL became a `note`
// whose body was a URL string — and desktop's rule was `/^https?:\/\/\S+$/`, which
// means "look at this https://x.com" fell through to a Note there too.

/** A captured message that is really a link, plus whatever the user said about it. */
export interface LinkCapture {
  /** The URL, trailing sentence punctuation stripped. Goes in `objects.content`. */
  url: string;
  /**
   * The rest of the message — the user's own words about the link. Null when the
   * message was nothing but the URL.
   *
   * Stored in `objects.title`, which is the **user-owned** display field: a card
   * then shows what *you* said about the link, falling back to the fetched
   * `ai_title` (v0.17.2/ADR-0022) and finally the raw URL. Your words beating the
   * site's own headline is the right precedence — and it composes with the link
   * preview rather than fighting it.
   */
  comment: string | null;
}

// A scheme is required. Bare `example.com` is not worth the false positives —
// "Node.js", "v1.2", and any sentence with a filename in it would all qualify under
// a TLD-guessing rule, and turning a thought into a Bookmark by accident is a worse
// failure than leaving a schemeless link as a Note.
const URL_RE = /https?:\/\/[^\s<>"'`]+/g;

// Sentence punctuation that a URL at the end of a phrase collects, and closing
// brackets from "(see https://x.test/a)". Kept off the URL itself — `openUrl` on a
// URL with a trailing `.` fails in a way that looks like a broken link, not a typo.
const TRAILING = /[.,;:!?)\]}>'"]+$/;

function trimUrl(raw: string): string {
  let url = raw.replace(TRAILING, '');
  // ...but don't strip a `)` that the URL legitimately owns — Wikipedia's
  // `..._(disambiguation)` is the canonical case. Restore one if the remaining
  // string has an unmatched `(`.
  const opens = (url.match(/\(/g) ?? []).length;
  const closes = (url.match(/\)/g) ?? []).length;
  if (opens > closes && raw.slice(url.length).startsWith(')')) url += ')';
  return url;
}

/**
 * Parse a captured text message into a link + comment, or `null` when it isn't a
 * link capture and should stay a Note.
 *
 * Returns `null` for **two or more** URLs on purpose: a message listing several
 * links is a note *about* those links, and there is no single `content` URL a
 * Bookmark Object could carry. Forcing the first one and discarding the rest would
 * silently lose data.
 */
export function parseLinkCapture(text: string): LinkCapture | null {
  const trimmed = text.trim();
  if (!trimmed) return null;

  const matches: string[] = [];
  for (const m of trimmed.matchAll(URL_RE)) matches.push(m[0]);
  if (matches.length !== 1) return null;

  const raw = matches[0];
  const url = trimUrl(raw);
  if (!url) return null;

  // Whatever surrounds the URL, rejoined — "see this https://x.test now" keeps
  // "see this now" rather than only the leading half.
  const comment = trimmed
    .replace(raw, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    // A message that was only a URL plus stray punctuation has no comment in it.
    .replace(/^[-–—:,.]+|[-–—:,]+$/g, '')
    .trim();

  return { url, comment: comment.length > 0 ? comment : null };
}

/**
 * v0.31.1: the URL a Bookmark typed into "Add bookmark" stores, or `null` when the
 * text can't be a web page.
 *
 * Unlike a paste (see `URL_RE` above), typing into that box already says "this is a
 * link", so a bare `nytimes.com` gets `https://` put in front. Stored as typed, it
 * failed its preview for good with "that is not a URL this can preview". Another
 * scheme (`mailto:`, `ftp://`, `javascript:`) or text with spaces is refused rather
 * than saved as a Bookmark that can never open. Plain string work, no `URL`: this
 * file also runs on the phone, where React Native's `URL` has no `hostname`.
 */
export function bookmarkUrl(typed: string): string | null {
  const t = typed.trim();
  if (!t || /\s/.test(t)) return null;
  // A scheme is letters then `:`, and not a port (`localhost:3000`).
  const scheme = /^([a-z][a-z0-9+.-]*):(?!\d)/i.exec(t);
  if (scheme && !/^https?$/i.test(scheme[1])) return null;
  const url = scheme ? t : `https://${t}`;
  const rest = url.replace(/^https?:\/\//i, '');
  if (rest === url) return null; // "http:example.com"
  const host = rest
    .split(/[/?#]/)[0]
    .replace(/^[^@]*@/, '')
    .replace(/:\d+$/, '')
    .toLowerCase();
  const named = /^[\p{L}\p{N}-]+(\.[\p{L}\p{N}-]+)+$/u.test(host);
  const ok = named || host === 'localhost' || /^\[[0-9a-f:.]+\]$/.test(host);
  return ok ? url : null;
}

/**
 * v0.18.3: the comparison key for "have I already got this link?".
 *
 * Lives beside `parseLinkCapture` for the same reason that does: the desktop's
 * paste handler is the first caller, but the phone's Capture Stream will want the
 * identical answer the day it dedupes too — two devices disagreeing about whether
 * two URLs are the same link is the v0.18.1 bug class again.
 *
 * Folded together, because they are the same page in practice:
 *   - scheme — `http` and `https` both key as `web`
 *   - a `www.` prefix, letter case in the host, and a default port
 *   - a trailing `/` on the path, and a `#fragment`
 *
 * Deliberately NOT folded: the query string. `?utm_source=` is noise, but
 * `?v=abc123` *is* the identity of a YouTube video and `?page=2` is a different
 * page — there is no rule that strips one without eating the other, and wrongly
 * merging two links is a silent data loss, while wrongly keeping two is visible
 * and one drag away from fixed.
 *
 * A string this can't parse as an http(s) URL keys as its own lowercased self, so
 * it only ever equals an identical string.
 */
export function linkKey(raw: string): string {
  const noFragment = raw.trim().split('#')[0];
  const m = /^https?:\/\/(.*)$/i.exec(noFragment);
  if (!m) return noFragment.toLowerCase();

  const rest = m[1];
  const cut = rest.search(/[/?]/);
  const host = (cut === -1 ? rest : rest.slice(0, cut))
    .toLowerCase()
    .replace(/^www\./, '')
    .replace(/:(80|443)$/, '');
  const tail = cut === -1 ? '' : rest.slice(cut);

  const q = tail.indexOf('?');
  const path = (q === -1 ? tail : tail.slice(0, q)).replace(/\/+$/, '');
  const query = q === -1 ? '' : tail.slice(q);

  return `web://${host}${path}${query === '?' ? '' : query}`;
}

/** True when two URLs are the same link by `linkKey`'s rules. */
export function sameLink(a: string, b: string): boolean {
  return linkKey(a) === linkKey(b);
}
