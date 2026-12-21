import type { TesseractObject } from '@tesseract/shared';

import {
  desktopImagePlaceholder,
  loadHistoryAfterPush,
  type HistoryAfterPushDeps,
  type HistoryOutcome,
  HISTORY_OFFLINE_MESSAGE,
  historyGate,
  isPhoneRenderableImageSrc,
  hasVersionHistory,
  historyFailureCopy,
  historyFailureForStatus,
  historyScreenState,
  loadHistory,
  parseVersion,
  parseVersionList,
  relativeTime,
  sourceBadge,
  versionBody,
  versionTitle,
} from './note-history';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

function row(id: string, createdAt: number, extra: Record<string, unknown> = {}) {
  return { id, objectId: 'n1', title: 'T', createdAt, source: 'desktop', byteLen: 10, ...extra };
}

describe('v0_35 historyFailureForStatus', () => {
  it('reads no answer at all as offline — the phone cannot reach a desktop', () => {
    expect(historyFailureForStatus(null)).toBe('offline');
  });

  it('reads a 401 as offline: the pairing is already gone, so reaching a desktop is the fix', () => {
    expect(historyFailureForStatus(401)).toBe('offline');
  });

  it('reads 404 as not-found (unknown Note, or a desktop older than v0.35)', () => {
    expect(historyFailureForStatus(404)).toBe('not-found');
  });

  it('reads any other status as a failed request', () => {
    expect(historyFailureForStatus(500)).toBe('failed');
    expect(historyFailureForStatus(503)).toBe('failed');
    expect(historyFailureForStatus(403)).toBe('failed');
  });
});

describe('v0_35 historyFailureCopy', () => {
  it("says the plan's exact sentence when offline", () => {
    expect(HISTORY_OFFLINE_MESSAGE).toBe("Connect to your desktop to see this note's history");
    expect(historyFailureCopy('offline').message).toBe(HISTORY_OFFLINE_MESSAGE);
  });

  it('offers a retry when one can help, and not for a 404', () => {
    expect(historyFailureCopy('offline').retry).toBe(true);
    expect(historyFailureCopy('failed').retry).toBe(true);
    expect(historyFailureCopy('not-found').retry).toBe(false);
  });

  it('never shows the offline sentence for a desktop that answered', () => {
    expect(historyFailureCopy('failed').message).not.toBe(HISTORY_OFFLINE_MESSAGE);
    expect(historyFailureCopy('not-found').message).not.toBe(HISTORY_OFFLINE_MESSAGE);
  });
});

describe('v0_35 loadHistory', () => {
  const statusOf = (e: unknown) =>
    historyFailureForStatus(
      e && typeof e === 'object' && 'status' in e ? (e as { status: number }).status : null,
      e && typeof e === 'object' && 'body' in e ? (e as { body: unknown }).body : undefined,
    );

  it('returns the parsed body on success', async () => {
    const out = await loadHistory(() => Promise.resolve({ versions: [row('a', 1)] }), parseVersionList, statusOf);
    expect(out).toEqual({ ok: true, value: [expect.objectContaining({ id: 'a' })] });
  });

  it('never throws: a network failure becomes offline', async () => {
    const out = await loadHistory(
      () => Promise.reject(new TypeError('Network request failed')),
      parseVersionList,
      statusOf,
    );
    expect(out).toEqual({ ok: false, reason: 'offline' });
  });

  it('never throws: "not paired" (no status) becomes offline', async () => {
    const out = await loadHistory(
      () => Promise.reject(new Error('not paired')),
      parseVersionList,
      statusOf,
    );
    expect(out).toEqual({ ok: false, reason: 'offline' });
  });

  it('classifies an HTTP error by its status', async () => {
    const fail = (status: number) => () =>
      Promise.reject(Object.assign(new Error(`API error ${status}`), { status }));
    expect(await loadHistory(fail(404), parseVersionList, statusOf)).toEqual({ ok: false, reason: 'not-found' });
    expect(await loadHistory(fail(500), parseVersionList, statusOf)).toEqual({ ok: false, reason: 'failed' });
    expect(await loadHistory(fail(401), parseVersionList, statusOf)).toEqual({ ok: false, reason: 'offline' });
  });

  it('reads an answer that is not a version as failed, not as an empty history', async () => {
    const out = await loadHistory(() => Promise.resolve(new ArrayBuffer(4)), parseVersionList, statusOf);
    expect(out).toEqual({ ok: false, reason: 'failed' });
    const one = await loadHistory(() => Promise.resolve({ id: 'v', createdAt: 1 }), parseVersion, statusOf);
    expect(one).toEqual({ ok: false, reason: 'failed' });
  });
});

describe('v0_35 cleartext gate (ADR-0055 amendment)', () => {
  it('refuses before asking while the route is the cleartext LAN fallback', () => {
    expect(historyGate({ lanFallbackEnabled: true })).toBe('cleartext');
  });

  it('lets an encrypted route through, and reads no route as offline', () => {
    expect(historyGate({ lanFallbackEnabled: false })).toBeNull();
    expect(historyGate(null)).toBe('offline');
  });

  it('never calls the desktop when the gate refuses', async () => {
    let called = false;
    const out = await loadHistory(
      () => {
        called = true;
        return Promise.resolve({ versions: [] });
      },
      parseVersionList,
      () => 'failed',
      () => Promise.resolve(historyGate({ lanFallbackEnabled: true })),
    );
    expect(out).toEqual({ ok: false, reason: 'cleartext' });
    expect(called).toBe(false);
  });

  it('reads a gate that throws as offline, without calling the desktop', async () => {
    let called = false;
    const out = await loadHistory(
      () => {
        called = true;
        return Promise.resolve({ versions: [] });
      },
      parseVersionList,
      () => 'failed',
      () => Promise.reject(new Error('not paired')),
    );
    expect(out).toEqual({ ok: false, reason: 'offline' });
    expect(called).toBe(false);
  });

  it("reads the desktop's 403 lan-fallback-is-cleartext as cleartext", () => {
    expect(historyFailureForStatus(403, '{"error":"lan-fallback-is-cleartext"}')).toBe('cleartext');
    expect(historyFailureForStatus(403, 'lan-fallback-is-cleartext')).toBe('cleartext');
    // Another 403 is not this gate.
    expect(historyFailureForStatus(403, '{"error":"forbidden"}')).toBe('failed');
  });

  it('says history needs Tailscale, worded like the search refusal', () => {
    const copy = historyFailureCopy('cleartext');
    expect(copy.message).toBe('History needs Tailscale');
    expect(copy.hint).toMatch(/local-network connections/);
    expect(copy.hint).toMatch(/isn’t encrypted yet/);
  });
});

describe('v0_35 410: note in the desktop Trash', () => {
  it('reads 410 as trashed, never as offline or a generic failure', () => {
    expect(historyFailureForStatus(410)).toBe('trashed');
    expect(historyFailureForStatus(410, 'this note is in the Trash')).toBe('trashed');
  });

  it('carries a 410 thrown by the request through loadHistory as trashed', async () => {
    const out = await loadHistory(
      () => Promise.reject(Object.assign(new Error('API error 410'), { status: 410, body: 'this note is in the Trash' })),
      parseVersionList,
      (e) => historyFailureForStatus((e as { status: number }).status, (e as { body: unknown }).body),
    );
    expect(out).toEqual({ ok: false, reason: 'trashed' });
  });

  it("names the desktop's Trash on a history screen", () => {
    expect(historyFailureCopy('trashed').message).toBe("This note is in the desktop's Trash");
    expect(historyFailureCopy('trashed').message).not.toBe(HISTORY_OFFLINE_MESSAGE);
  });
});

describe('v0_35 parseVersionList', () => {
  it('orders newest first even if the desktop does not', () => {
    const list = parseVersionList({ versions: [row('old', 1 * DAY), row('new', 3 * DAY), row('mid', 2 * DAY)] });
    expect(list?.map((v) => v.id)).toEqual(['new', 'mid', 'old']);
  });

  it('breaks a time tie by id, so the order is stable', () => {
    const list = parseVersionList({ versions: [row('b', 5), row('a', 5)] });
    expect(list?.map((v) => v.id)).toEqual(['a', 'b']);
  });

  it('drops rows that are not versions and keeps the rest', () => {
    const list = parseVersionList({
      versions: [row('ok', 1), null, { id: 'no-time' }, { createdAt: 2 }, 'x', row('ok2', 2)],
    });
    expect(list?.map((v) => v.id)).toEqual(['ok2', 'ok']);
  });

  it('shows an unknown source as a desktop edit rather than dropping the row', () => {
    const list = parseVersionList({ versions: [row('a', 1, { source: 'tablet' })] });
    expect(list?.[0].source).toBe('desktop');
  });

  it('keeps an empty list empty (a real "no versions yet")', () => {
    expect(parseVersionList({ versions: [] })).toEqual([]);
  });

  it('returns null for a body that is not a version list', () => {
    expect(parseVersionList(null)).toBeNull();
    expect(parseVersionList({})).toBeNull();
    expect(parseVersionList({ versions: 'nope' })).toBeNull();
  });
});

describe('v0_35 parseVersion', () => {
  it('keeps the body and its format', () => {
    const v = parseVersion({ ...row('v', 1), content: '# Hi', contentFormat: 'markdown' });
    expect(v).toMatchObject({ id: 'v', content: '# Hi', contentFormat: 'markdown' });
  });

  it('treats an unknown format as tiptap, the default for objects.content', () => {
    expect(parseVersion({ ...row('v', 1), content: '{}', contentFormat: 'weird' })?.contentFormat).toBe('tiptap');
  });

  it('accepts an empty body (an emptied note is a real version)', () => {
    expect(parseVersion({ ...row('v', 1), content: '', contentFormat: 'tiptap' })?.content).toBe('');
  });
});

describe('v0_35 relativeTime', () => {
  const now = new Date(2026, 10, 17, 12, 0).getTime();

  it('steps through minutes, hours, yesterday and days', () => {
    expect(relativeTime(now - 10_000, now)).toBe('just now');
    expect(relativeTime(now - 12 * MIN, now)).toBe('12 min ago');
    expect(relativeTime(now - 3 * HOUR, now)).toBe('3 h ago');
    expect(relativeTime(now - 30 * HOUR, now)).toBe('yesterday');
    expect(relativeTime(now - 4 * DAY, now)).toBe('4 days ago');
  });

  it('switches to a date after a week, with the year only when it differs', () => {
    expect(relativeTime(now - 10 * DAY, now)).not.toMatch(/ago|yesterday/);
    expect(relativeTime(new Date(2025, 0, 5).getTime(), now)).toMatch(/2025/);
    expect(relativeTime(new Date(2026, 0, 5).getTime(), now)).not.toMatch(/2026/);
  });

  it('never says "in the future" for a clock a little ahead of this phone', () => {
    expect(relativeTime(now + 5 * MIN, now)).toBe('just now');
  });
});

describe('v0_35 sourceBadge / versionTitle', () => {
  it('labels each source', () => {
    expect(sourceBadge('desktop').label).toBe('Desktop');
    expect(sourceBadge('phone').label).toBe('Phone');
    expect(sourceBadge('restore').label).toBe('Before restore');
  });

  it('names an untitled version', () => {
    expect(versionTitle(null)).toBe('Untitled');
    expect(versionTitle('   ')).toBe('Untitled');
    expect(versionTitle(' Plan ')).toBe('Plan');
  });
});

describe('v0_35 versionBody', () => {
  const doc = (nodes: unknown[]) => JSON.stringify({ type: 'doc', content: nodes });
  const para = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });

  it('draws supported tiptap with the rich renderer', () => {
    const content = doc([para('hello')]);
    expect(versionBody({ content, contentFormat: 'tiptap' })).toEqual({ kind: 'rich', content, banner: null });
  });

  it('falls back to flattened text for nodes the phone editor lacks', () => {
    const content = doc([para('before'), { type: 'wikilink', attrs: { id: 'x' } }, para('after')]);
    const body = versionBody({ content, contentFormat: 'tiptap' });
    expect(body.kind).toBe('text');
    if (body.kind === 'text') {
      // A wikilink with no label still leaves a mark of where it was.
      expect(body.text).toBe('before [[link]] after');
      expect(body.banner).toMatch(/wikilinks/);
    }
  });

  // Round 23 device run: the wikilink's words vanished ("see   end").
  it('v0_36 keeps a wikilink label in the plain-text version', () => {
    const content = doc([
      {
        type: 'paragraph',
        content: [
          { type: 'text', text: 'see ' },
          { type: 'wikilink', attrs: { objectId: 'a', label: 'Device Link A' } },
          { type: 'text', text: ' end' },
        ],
      },
    ]);
    const body = versionBody({ content, contentFormat: 'tiptap' });
    expect(body.kind).toBe('text');
    if (body.kind === 'text') expect(body.text).toContain('[[Device Link A]]');
  });

  it('shows markdown raw, never through the tiptap renderer', () => {
    const body = versionBody({ content: '# Title\n\n- item', contentFormat: 'markdown' });
    expect(body).toEqual({ kind: 'text', text: '# Title\n\n- item', banner: expect.stringMatching(/Markdown/) });
  });

  it('shows a tiptap-format body that is not JSON as plain text', () => {
    expect(versionBody({ content: 'just words', contentFormat: 'tiptap' })).toEqual({
      kind: 'text',
      text: 'just words',
      banner: null,
    });
  });

  it('says an empty version is empty', () => {
    expect(versionBody({ content: '  ', contentFormat: 'tiptap' })).toEqual({
      kind: 'text',
      text: '',
      banner: 'This version is empty.',
    });
  });

  // ADR-0055 Amendment 8 (review r23 P3): a title-only version is not "empty".
  it('v0_36 says a titled version with no text has a title', () => {
    expect(versionBody({ content: '', contentFormat: 'tiptap', title: 'Groceries' })).toEqual({
      kind: 'text',
      text: '',
      banner: 'This version has a title but no text.',
    });
    expect(versionBody({ content: '', contentFormat: 'tiptap', title: '  ' }).banner).toBe('This version is empty.');
  });

  // Review r24 (P3): a cleared rich note is an empty Tiptap document, not "".
  it('v0_36 treats an empty Tiptap document like an empty body', () => {
    const empty = JSON.stringify({ type: 'doc', content: [{ type: 'paragraph' }] });
    expect(versionBody({ content: empty, contentFormat: 'tiptap', title: 'Groceries' })).toEqual({
      kind: 'text',
      text: '',
      banner: 'This version has a title but no text.',
    });
    expect(versionBody({ content: empty, contentFormat: 'tiptap', title: null }).banner).toBe('This version is empty.');
    // An image or a wikilink alone is not empty.
    const imageOnly = JSON.stringify({ type: 'doc', content: [{ type: 'image', attrs: { src: 'https://x/y.png' } }] });
    expect(versionBody({ content: imageOnly, contentFormat: 'tiptap', title: 'G' }).banner ?? '').not.toMatch(/no text|empty/);
    const linkOnly = JSON.stringify({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'wikilink', attrs: { label: 'A' } }] }] });
    expect(versionBody({ content: linkOnly, contentFormat: 'tiptap', title: 'G' }).banner ?? '').not.toMatch(/no text|empty/);
  });
});

describe('v0_35 historyScreenState', () => {
  it('is loading until the first answer arrives', () => {
    expect(historyScreenState(undefined)).toEqual({ kind: 'loading' });
  });

  it('shows the failure reason, or the value', () => {
    expect(historyScreenState({ ok: false, reason: 'offline' })).toEqual({ kind: 'error', reason: 'offline' });
    expect(historyScreenState({ ok: true, value: [] })).toEqual({ kind: 'ready', value: [] });
  });
});

describe('v0_35 hasVersionHistory', () => {
  it('offers History only for Notes (ADR-0055)', () => {
    expect(hasVersionHistory('note')).toBe(true);
    for (const t of ['bookmark', 'website', 'custom_canvas', 'voice_memo', 'image', 'pdf']) {
      expect(hasVersionHistory(t)).toBe(false);
    }
  });
});

describe('v0_35 desktop images in a version', () => {
  // Real shapes from the desktop: `NoteEditor.tsx`'s `insertImage` stores
  // `src: convertFileSrc(att.filePath)` plus `data-attachment-id`. On Windows Tauri
  // 2 serves `http://asset.localhost/<encoded path>`; macOS/Linux use `asset://localhost/`.
  const WIN_SRC =
    'http://asset.localhost/C%3A%5CUsers%5Cme%5CAppData%5CRoaming%5Ccom.v3sper.tesseract%5Cattachments%5C0f9c2e1a-7b3d-4c55-9a1e-2d6f8b4e7c10.png';
  const MAC_SRC =
    'asset://localhost/%2FUsers%2Fme%2FLibrary%2FApplication%20Support%2Fcom.v3sper.tesseract%2Fattachments%2F0f9c2e1a.png';
  const ATT_ID = '0f9c2e1a-7b3d-4c55-9a1e-2d6f8b4e7c10';

  const img = (src: string, attachmentId: string | null, alt: string | null = null) => ({
    type: 'image',
    attrs: { src, alt, title: null, 'data-attachment-id': attachmentId },
  });
  const para = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });
  const doc = (nodes: unknown[]) => JSON.stringify({ type: 'doc', content: nodes });
  const allText = (json: string): string => JSON.stringify(JSON.parse(json));

  it('never trusts a desktop asset URL or an attachment id to load on the phone', () => {
    expect(isPhoneRenderableImageSrc(WIN_SRC, ATT_ID)).toBe(false);
    expect(isPhoneRenderableImageSrc(MAC_SRC, ATT_ID)).toBe(false);
    expect(isPhoneRenderableImageSrc(WIN_SRC, null)).toBe(false);
    expect(isPhoneRenderableImageSrc(MAC_SRC, null)).toBe(false);
    expect(isPhoneRenderableImageSrc('C:\\Users\\me\\pic.png', null)).toBe(false);
    expect(isPhoneRenderableImageSrc('tsr-att://' + ATT_ID, null)).toBe(false);
    // An attachment id wins even over an https src: it is a desktop file.
    expect(isPhoneRenderableImageSrc('https://example.com/a.png', ATT_ID)).toBe(false);
  });

  it('lets a web image and an inline data image through', () => {
    expect(isPhoneRenderableImageSrc('https://example.com/a.png', null)).toBe(true);
    expect(isPhoneRenderableImageSrc('data:image/png;base64,iVBORw0KGgo=', null)).toBe(true);
  });

  it('replaces a desktop-pasted image with placeholder words before the rich renderer mounts', () => {
    const content = doc([para('before'), img(WIN_SRC, ATT_ID, 'whiteboard'), para('after')]);
    const body = versionBody({ content, contentFormat: 'tiptap' });
    expect(body.kind).toBe('rich');
    if (body.kind !== 'rich') return;
    // The desktop URL must not reach the WebView at all.
    expect(body.content).not.toContain('asset.localhost');
    expect(body.content).not.toContain('"image"');
    const nodes = (JSON.parse(body.content) as { content: { type: string; content?: { text?: string }[] }[] }).content;
    expect(nodes.map((n) => n.type)).toEqual(['paragraph', 'paragraph', 'paragraph']);
    expect(nodes[1].content?.[0].text).toBe(desktopImagePlaceholder('whiteboard'));
    expect(body.banner).toMatch(/An image in this version is on the desktop/);
  });

  it('handles the macOS asset URL and images nested in lists the same way', () => {
    const content = doc([
      {
        type: 'bulletList',
        content: [{ type: 'listItem', content: [para('item'), img(MAC_SRC, ATT_ID)] }],
      },
      img(WIN_SRC, ATT_ID),
    ]);
    const body = versionBody({ content, contentFormat: 'tiptap' });
    expect(body.kind).toBe('rich');
    if (body.kind !== 'rich') return;
    expect(allText(body.content)).not.toMatch(/asset:\/\/|asset\.localhost/);
    expect(body.banner).toMatch(/^2 images in this version are on the desktop/);
  });

  it('keeps a web image as an image and adds no banner', () => {
    const content = doc([img('https://example.com/a.png', null)]);
    expect(versionBody({ content, contentFormat: 'tiptap' })).toEqual({ kind: 'rich', content, banner: null });
  });

  it('a version that falls back to text still names its images instead of dropping them', () => {
    const content = doc([para('x'), img(WIN_SRC, ATT_ID), { type: 'table', content: [] }]);
    const body = versionBody({ content, contentFormat: 'tiptap' });
    expect(body.kind).toBe('text');
    if (body.kind !== 'text') return;
    expect(body.text).toContain('[Image on your desktop]');
    expect(body.banner).toMatch(/tables/);
    expect(body.banner).toMatch(/An image in this version is on the desktop/);
  });

  it('replaces markdown tsr-att:// references, keeps https images as written', () => {
    const md = `Intro\n\n![diagram](tsr-att://${ATT_ID})\n\n![](tsr-att://abc)\n\n![web](https://example.com/w.png "t")`;
    const body = versionBody({ content: md, contentFormat: 'markdown' });
    expect(body.kind).toBe('text');
    if (body.kind !== 'text') return;
    expect(body.text).not.toContain('tsr-att://');
    expect(body.text).toContain('[Image on your desktop: diagram]');
    expect(body.text).toContain('[Image on your desktop]');
    expect(body.text).toContain('![web](https://example.com/w.png "t")');
    expect(body.banner).toBe(
      "Markdown note, shown as plain text. 2 images in this version are on the desktop; the phone can't show them here.",
    );
  });
});

describe('v0_35 History sends the phone\'s changes first (ADR-0055 amendment 3)', () => {
  const VERSIONS = [row('v1', 1)];
  function deps(over: Partial<HistoryAfterPushDeps<unknown[]>> & { states?: ({ needsPush: boolean } | null)[] } = {}) {
    const log: string[] = [];
    const states = [...(over.states ?? [{ needsPush: false }])];
    const d: HistoryAfterPushDeps<unknown[]> = {
      isCurrent: () => true,
      flush: () => {
        log.push('flush');
        return Promise.resolve(true);
      },
      gate: () => {
        log.push('gate');
        return Promise.resolve(null);
      },
      localState: () => {
        log.push('state');
        return Promise.resolve(states.length > 1 ? (states.shift() ?? null) : (states[0] ?? null));
      },
      push: () => {
        log.push('push');
        return Promise.resolve({ kind: 'pushed' as const });
      },
      fetch: (): Promise<HistoryOutcome<unknown[]>> => {
        log.push('fetch');
        return Promise.resolve({ ok: true, value: VERSIONS });
      },
      ...over,
    };
    return { d, log };
  }
  const NOT_SYNCED = "This note hasn't reached your desktop yet. History starts once it syncs.";

  it('pushes a note with unsent changes before loading its history', async () => {
    const { d, log } = deps({ states: [{ needsPush: true }, { needsPush: false }] });
    expect(await loadHistoryAfterPush(d)).toEqual({ ok: true, value: VERSIONS });
    expect(log).toEqual(['flush', 'gate', 'state', 'push', 'fetch']);
  });

  it('loads at once when nothing is pending', async () => {
    const { d, log } = deps();
    await loadHistoryAfterPush(d);
    expect(log).toEqual(['flush', 'gate', 'state', 'fetch']);
  });

  it('says the note has not reached the desktop when the push fails, and asks nothing more', async () => {
    const { d, log } = deps({
      states: [{ needsPush: true }],
      push: () => Promise.reject(new Error('desktop unreachable')),
    });
    expect(await loadHistoryAfterPush(d)).toEqual({ ok: false, reason: 'not-synced' });
    expect(log).not.toContain('fetch');
    expect(historyFailureCopy('not-synced')).toEqual({
      message: NOT_SYNCED,
      hint: expect.any(String),
      retry: true,
    });
  });

  it('says the same when the push reports no desktop, or no desktop answers at all', async () => {
    const unreachable = deps({
      states: [{ needsPush: true }],
      push: () => Promise.resolve({ kind: 'unreachable' as const }),
    });
    expect(await loadHistoryAfterPush(unreachable.d)).toEqual({ ok: false, reason: 'not-synced' });
    expect(unreachable.log).not.toContain('fetch');
    const offline = deps({ states: [{ needsPush: true }], gate: () => Promise.resolve('offline') });
    expect(await loadHistoryAfterPush(offline.d)).toEqual({ ok: false, reason: 'not-synced' });
    expect(offline.log).not.toContain('push');
  });

  it('a 404 right after sending the note is "not reached yet", not "update your desktop"', async () => {
    const { d } = deps({
      states: [{ needsPush: true }, { needsPush: false }],
      fetch: () => Promise.resolve({ ok: false, reason: 'not-found' }),
    });
    expect(await loadHistoryAfterPush(d)).toEqual({ ok: false, reason: 'not-synced' });
  });

  it('keeps the old-desktop 404 for a note the desktop already had', async () => {
    const { d } = deps({ fetch: () => Promise.resolve({ ok: false, reason: 'not-found' }) });
    expect(await loadHistoryAfterPush(d)).toEqual({ ok: false, reason: 'not-found' });
    expect(historyFailureCopy('not-found').message).toBe('The desktop has no history for this note');
  });

  it('the cleartext refusal comes before anything is sent', async () => {
    const { d, log } = deps({ states: [{ needsPush: true }], gate: () => Promise.resolve('cleartext') });
    expect(await loadHistoryAfterPush(d)).toEqual({ ok: false, reason: 'cleartext' });
    // Only the local save of the open note ran; nothing was sent.
    expect(log).toEqual(['flush']);
  });

  it('an already-synced note offline still says "connect to your desktop"', async () => {
    const { d } = deps({ gate: () => Promise.resolve('offline') });
    expect(await loadHistoryAfterPush(d)).toEqual({ ok: false, reason: 'offline' });
  });
});

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

describe('v0_35 round 10: History saves the open note first and pushes only it', () => {
  const CURRENT = { ...row('n1', 1), content: 'desktop edit', modifiedAt: 900 } as unknown as TesseractObject;
  function deps10(over: Partial<HistoryAfterPushDeps<unknown[]>> = {}) {
    const log: string[] = [];
    const d: HistoryAfterPushDeps<unknown[]> = {
      isCurrent: () => true,
      flush: () => {
        log.push('flush');
        return Promise.resolve(true);
      },
      gate: () => Promise.resolve(null),
      localState: () => {
        log.push('state');
        return Promise.resolve({ needsPush: true });
      },
      push: () => {
        log.push('push');
        return Promise.resolve({ kind: 'pushed' as const });
      },
      fetch: () => {
        log.push('fetch');
        return Promise.resolve({ ok: true as const, value: [] });
      },
      ...over,
    };
    return { d, log };
  }

  it('waits for the open body and title to be saved before it looks at what to send (P2)', async () => {
    const saved = deferred<boolean>();
    const { d, log } = deps10({
      flush: () => {
        log.push('flush');
        return saved.promise;
      },
    });
    const loading = loadHistoryAfterPush(d);
    await Promise.resolve();
    expect(log).toEqual(['flush']);
    saved.resolve(true);
    await loading;
    expect(log).toEqual(['flush', 'state', 'push', 'fetch']);
  });

  it('does not open History over unsaved text when that save fails (P2)', async () => {
    const { d, log } = deps10({ flush: () => Promise.resolve(false) });
    expect(await loadHistoryAfterPush(d)).toEqual({ ok: false, reason: 'flush-failed' });
    expect(log).toEqual([]);
    expect(historyFailureCopy('flush-failed').retry).toBe(true);
  });

  it('does not push when the pairing changes during the local state read', async () => {
    const reading = deferred<void>();
    const state = deferred<{ needsPush: boolean }>();
    let current = true;
    const { d, log } = deps10({
      isCurrent: () => current,
      localState: () => {
        reading.resolve();
        return state.promise;
      },
    });
    const loading = loadHistoryAfterPush(d);
    await reading.promise;
    current = false;
    state.resolve({ needsPush: true });

    await expect(loading).resolves.toEqual({ ok: false, reason: 'offline' });
    expect(log).toEqual(['flush']);
  });

  it('does not fetch History when a pending push completes after re-pairing', async () => {
    const sending = deferred<void>();
    const result = deferred<{ kind: 'pushed' }>();
    let current = true;
    const { d, log } = deps10({
      isCurrent: () => current,
      push: () => {
        sending.resolve();
        return result.promise;
      },
    });
    const loading = loadHistoryAfterPush(d);
    await sending.promise;
    current = false;
    result.resolve({ kind: 'pushed' });

    await expect(loading).resolves.toEqual({ ok: false, reason: 'offline' });
    expect(log).not.toContain('fetch');
  });

  it('a 409 keeps the phone edit and comes back as a conflict with the desktop row (P1)', async () => {
    const { d, log } = deps10({ push: () => Promise.resolve({ kind: 'conflict' as const, current: CURRENT }) });
    expect(await loadHistoryAfterPush(d)).toEqual({ ok: false, reason: 'conflict', current: CURRENT });
    expect(log).not.toContain('fetch');
    expect(historyFailureCopy('conflict').message).toBe('This note changed on your desktop too');
  });

  it('never reads a cleared needs_push as delivery: only the push result counts (P1)', async () => {
    // The flag reads clear afterwards (as if something else touched it), but the push said 409.
    let reads = 0;
    const { d } = deps10({
      localState: () => Promise.resolve({ needsPush: reads++ === 0 }),
      push: () => Promise.resolve({ kind: 'conflict' as const, current: CURRENT }),
    });
    expect((await loadHistoryAfterPush(d)).ok).toBe(false);
  });
});
