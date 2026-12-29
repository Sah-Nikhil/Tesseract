// Sync API contract — implemented v0.10, consumed v0.11. Plain REST/JSON over
// Tailscale-or-LAN (ADR-0009); mirrors `apps/desktop/src-tauri/src/server/handlers.rs`
// 1:1. See IMPLEMENTATION_PLAN.md §"Sync API contract" for the endpoint list and D7/D8's
// pull-cursor / LWW semantics.
import type { TesseractObject, TranscriptionMode, TranscriptOriginal, TranscriptSegment } from './schema';

// Every route requires `Authorization: Bearer <token>` (D1/D2) — `/health` included.
export const AUTH_HEADER = 'Authorization';

// --- GET /objects?since=&sinceId=&limit= (D7) ---

export interface ObjectsPage {
  objects: TesseractObject[];
  // The client's next `since` once it has paged through everything below — avoids
  // client-clock skew corrupting the cursor.
  serverTime: number;
  // Set while more rows exist beyond `limit`; re-pull with `since = nextCursor`
  // (not `serverTime`) until this comes back `null`.
  //
  // v0.20.2 (ADR-0028): the server filters on a *sync watermark*, `MAX(modified_at,
  // synced_at)`, not on `modified_at` alone — filing an Object changes what the phone
  // must render without changing its content. This value is that watermark.
  nextCursor: number | null;
  // v0.20.2: the tiebreaker half of the cursor. Send it back as `sinceId` alongside
  // `nextCursor`, so a page ending inside a group of rows that share one watermark
  // resumes within the group instead of stepping over the rest of it. Pagination
  // state only — never persist it; the durable cursor is `serverTime`, which is
  // above every watermark the run just read. Optional so an older desktop that
  // doesn't send it still parses.
  nextCursorId?: string | null;
}

// --- POST /objects (D8) ---

// The phone pushes a fully-formed, client-generated-UUIDv7 Object (e.g. a Capture
// Stream entry). Upserted by id — a retried identical POST is a no-op.
export type IncomingObject = Pick<
  TesseractObject,
  'id' | 'type' | 'title' | 'content' | 'source' | 'createdAt' | 'modifiedAt'
> & {
  canvasId?: string | null;
  canvasX?: number | null;
  canvasY?: number | null;
  // v0.12 D4-D6: the phone's on-device draft, carried on the same POST /objects
  // upsert rather than a separate endpoint. `draftTags` is additive-only server-side
  // (find-or-create by normalized name) and never pins the object — molding is
  // capture-time initialization, not a Sync re-categorization (D6) — so it deliberately
  // bypasses the pinning `POST /objects/:id/tags` endpoint below. The server ignores
  // all four fields if the row is already `aiEnrichedBy: 'desktop'` (a stale/retried
  // push must never downgrade a desktop-refined Object).
  aiTitle?: string | null;
  aiSummary?: string | null;
  aiEnrichedBy?: 'mobile_draft' | null;
  draftTags?: string[];
  // v0.16.1: the memo's recorded length. Only a voice_memo push sets it; the server
  // COALESCEs, so omitting it (an older client, or any non-memo capture) never
  // clears a stored value.
  durationMs?: number | null;
  // v0.18.2: the user's remark about a link, sent on a Bookmark push. Same
  // COALESCE-don't-clobber rule as durationMs — omitting it never clears a comment
  // written on the desktop; clearing is an explicit empty `set_bookmark_comment`.
  comment?: string | null;
  // v0.31.10 (ADR-0049): sent only for a voice memo whose transcript is the phone's
  // short-window draft. The desktop then re-transcribes it, and never lets a draft
  // push overwrite a 'desktop' or 'user' transcript. Omitted means final.
  // v0.31.11 (ADR-0050): also 'desktop_pending', for a memo the phone captured in
  // `desktop` mode and did not transcribe. Guarded on the desktop like a draft.
  // v0.31.31: also 'user', for a transcript the user edited on the phone. It replaces a
  // 'desktop' one, and a stored 'user' one under last-write-wins.
  transcriptBy?: 'mobile_draft' | 'desktop_pending' | 'user' | 'mobile_partial' | null;
  // v0.31.31 (ADR-0054): the transcript's Whisper segments, sent with the transcript they
  // belong to (the phone's own, or the desktop's it pulled). Omitted keeps what the desktop
  // has; a 'user' push clears them on the desktop whatever this says.
  transcriptSegments?: TranscriptSegment[] | null;
  // v0.37 (ADR-0060): the languages the user had chosen when this voice memo was captured,
  // as language codes (`SPEECH_LANGUAGES`). Fixed at capture and sent only on a voice memo
  // that has them. The desktop decodes the memo in them (one language forced, several →
  // 'auto'); omitted (an older phone, or a memo from before the column) means English. The
  // desktop COALESCEs, so omitting it never clears a stored value.
  speechLanguages?: string[];
  // v0.37 (review of 2026-12-09, N-a): when the words of a 'user' transcript were last edited
  // (epoch ms: this phone's edit, or the desktop's version it pulled). Sent only with
  // transcriptBy 'user'. The desktop keeps its own later edit of the words against a push
  // whose version is not newer, even when the push wins last-write-wins for a rename or a
  // pin. Omitted (an older phone) keeps the old whole-row rule; an older desktop ignores it.
  transcriptVersion?: number;
  // v0.37.1 (ADR-0060, 2026-12-10): the recognizer's own text and lines, sent with a voice
  // memo whose transcript held Devanagari. The desktop stores it wherever it stores the pushed
  // transcript and shows the memo in its own copy of the Hindi script setting. Omitted (an
  // English memo, an older phone) never clears it there (round 8): only another original
  // replaces it.
  transcriptOriginal?: TranscriptOriginal | null;
  // v0.37.1 round 8: the stored original no longer matches the words (a peer that knows nothing of
  // originals, or of this memo's, sent other words). The original is kept, never deleted, but
  // nothing is derived from it: the memo shows its words as they came. Sent and served as `true`
  // with a `null` original; absent = false. A later explicit original clears it.
  transcriptOriginalStale?: boolean;
  // v0.37.1 round 4: the user's kept edit and the memo's view, on every voice memo push. A
  // string edit is stored; null/absent keep the stored edit on the same words. The view follows
  // the row's last-write-wins.
  transcriptUserEdit?: string | null;
  transcriptView?: 'original' | null;
  // v0.35 round 13: sent only for a markdown row, such as a phone copy kept as a note of
  // its own (`apps/mobile/src/lib/phone-copy-rescue.ts`). The desktop reads it only when the
  // push creates the row (absent ⇒ 'tiptap'); its upsert never changes a stored format.
  contentFormat?: 'tiptap' | 'markdown';
};

// --- PATCH /objects/:id (D8) ---

// A missing field is left unchanged. `pinned`/`deleted` ride the same field-update
// sync mechanism as every other edit (ADR-0002/ADR-0014); `deleted` is a bool, not a
// raw timestamp — the server always stamps its own clock on delete/restore.
export interface PatchRequest {
  title?: string | null;
  content?: string | null;
  listPinned?: boolean;
  pinned?: boolean;
  deleted?: boolean;
  // The `modifiedAt` the client last saw — the LWW staleness check. A stale value
  // (server row is newer) gets a 409 back with the current row, not applied.
  modifiedAt: number;
}

// A 409 response body (PATCH /objects/:id and the version restore, one builder on the
// desktop: `server::handlers::conflict_response`): the current row, so the client can
// take it and retry, with `error` saying why the write was refused.
export type ConflictResponse = TesseractObject & { error: string };

// GET /tombstones?since= (D7, ADR-0014) uses `Tombstone` from `./schema` — same
// shape, already declared there since v0.10, no separate one needed here.

// --- GET /health (D6a) ---

/**
 * v0.30.2: every 401 from the desktop carries the refusing Vault's id in this
 * header. A 401 from a *different* Vault than the one this phone paired with is not
 * a revocation — it is another Vault on the same address — and must not delete the
 * stored credential. Mirrors `server::VAULT_ID_HEADER` in the Rust core.
 */
export const VAULT_ID_HEADER = 'x-tesseract-vault-id';

/**
 * v0.31.24: set by the desktop on a 503 that refuses a request on a connection left over
 * from before phone sync restarted (the local-Wi-Fi switch, a port change). The request
 * itself was fine; sent again it opens a fresh connection to the new server. Mirrors
 * `server::RESTARTED_HEADER` in the Rust core.
 */
export const RESTARTED_HEADER = 'x-tesseract-restarted';

export interface HealthResponse {
  ok: boolean;
  vaultId: string;
  version: string;
  /** v0.37.1 round 10 (ADR-0059): the sync protocol the desktop speaks (`SYNC_PROTOCOL`). A phone
   *  syncs only when it equals its own; absent (every desktop before it) pauses sync and asks for
   *  the desktop to be updated. `version` is the release number, for display only. */
  syncProtocol?: number;
  serverTime: number;
  pendingJobs: number;
  // v0.25 (ADR-0037/ADR-0032): is the desktop still listening on the cleartext
  // local-network fallback? The phone needs this BEFORE it composes a remote search,
  // not after — a refusal that arrives in the response has already let the query
  // cross the wire, which is the exact thing D6 exists to prevent.
  //
  // Optional so an older desktop still parses, and a **missing value must be read as
  // `true`** (see `REMOTE_SEARCH_BLOCKED_BY_LAN_FALLBACK`). A privacy gate fails
  // closed; treating "I don't know" as "encrypted" would open it silently on exactly
  // the builds that can't answer.
  lanFallbackEnabled?: boolean;
  /** v0.30.3: the desktop's machine name. A phone paired before v0.30.3 learns it
   *  here on its next probe. Absent from older desktops. */
  desktopName?: string | null;
  /** v0.31.11 (ADR-0050): who transcribes a phone memo. The phone adopts it unless it
   *  holds a change of its own still to send. Absent from older desktops.
   *  v0.37.2 (ADR-0061): a desktop older than v0.37.2 may still serve the retired `"both"`
   *  (here and in its `PUT /settings/transcription-mode` answer), which this type no longer
   *  names: always read it through `parseTranscriptionMode`, which makes it `phone`. */
  transcriptionMode?: TranscriptionMode;
  /** v0.31.22: when that mode was chosen, epoch ms, by whichever device chose it. The
   *  phone compares it with the time of its own pending change and the newer one wins.
   *  Absent from a desktop older than v0.31.22, which reads as 0. */
  transcriptionModeChangedAt?: number;
  /** v0.37 (ADR-0058, 2026-12-08): when an incomplete transcript is kept as it is
   *  (`PartialAcceptAfter`), and when that was chosen. Absent from older desktops. */
  partialAcceptAfter?: string;
  partialAcceptAfterChangedAt?: number;
  /** v0.37.1 (ADR-0060, 2026-12-10): the script a Hindi transcript is shown in
   *  (`HindiScript`), and when that was chosen. Absent from older desktops. */
  hindiScript?: string;
  hindiScriptChangedAt?: number;
}

// --- GET / PUT /romanize-overrides (v0.37.1 round 3, ADR-0060 2026-12-12) ---

/** One personal romanization: a normalised Devanagari word, the user's Latin spelling, and when
 *  it was learned (epoch ms; per word the newer wins). */
export interface RomanizeOverride {
  word: string;
  latin: string;
  updatedAt: number;
  /** v0.37.1 round 6: the spelling was deleted (a tombstone; newest wins per word like a
   *  spelling). Absent means false (an older peer). */
  deleted?: boolean;
}

export interface RomanizeOverridesBody {
  overrides: RomanizeOverride[];
}

// --- PUT /settings/transcription-mode (v0.31.11, ADR-0050) ---

export const TRANSCRIPTION_MODE_PATH = '/settings/transcription-mode';

/** The phone's change of the setting. `204` on success, `400` for any other value. */
export interface TranscriptionModeRequest {
  mode: TranscriptionMode;
  /** v0.31.22: when the user chose it on this phone, epoch ms. A desktop older than
   *  v0.31.22 ignores it; a phone older than v0.31.22 sends none, and the desktop then
   *  stamps the arrival time, which keeps that phone's behaviour as it was. */
  changedAt: number;
}

/** v0.31.22: what the desktop answers — the mode as stored once the write was judged.
 *  A phone whose change lost adopts this instead of re-sending it on every probe. */
export interface TranscriptionModeResponse {
  mode: TranscriptionMode;
  changedAt: number;
}

// --- GET /search?q=&limit= (v0.25, ADR-0037) ---

// The route path, declared once so the two apps cannot disagree about it.
export const SEARCH_PATH = '/search';

// What actually ran on the desktop — **not** what the phone asked for. A request that
// reached a desktop with no embedding slot installed comes back `keyword`, because
// `run_search` degrades rather than erroring (its `vectorUsed: false`). The phone must
// render the mode it is told, never the mode it requested.
export type RemoteSearchMode = 'hybrid' | 'keyword';

// Ranked Object ids and nothing else (ADR-0037): no titles, no snippets, no content.
// The phone already holds every Object — it resolves these against its own SQLite, and
// an id it has not pulled yet is skipped silently (ADR-0028's cursor lags by design).
export interface RemoteSearchResponse {
  ids: string[];
  mode: RemoteSearchMode;
}

// v0.25 D6: the 403 body when the desktop is still reachable over the unencrypted LAN
// fallback. The desktop refuses server-side as well as the phone refusing client-side,
// so the gate is not enforced only by the client that would benefit from skipping it.
// Both halves go away when v0.22 lands ADR-0033.
export const REMOTE_SEARCH_BLOCKED_BY_LAN_FALLBACK = 'lan-fallback-is-cleartext';

// --- POST /pair (v0.21, ADR-0032) ---

// The ONLY unauthenticated endpoint in the contract. Everything else requires a
// `Authorization: Bearer <token>` header naming a live `devices` row.
//
// The QR no longer carries a token — it carries a `code`, which is short-lived
// (2 min), single-use, and worth nothing on its own: claiming it raises an
// Approve/Deny prompt on the desktop, and the request BLOCKS until a human answers
// (up to 90s). Read a slow response as "waiting for a person", not as a hang.
export interface PairRequest {
  // The Pairing Code from the QR. Never call this a token — see CONTEXT.md.
  code: string;
  // Shown verbatim in the desktop's approval dialog, so it has to be something the
  // user recognises: `Device.deviceName ?? Device.modelName` on the phone.
  deviceName: string;
  platform: "ios" | "android";
}

// Returned exactly once, on approval. `token` is never retrievable again — the
// desktop stores only its sha256 — so a phone that loses it must re-pair.
export interface PairResponse {
  token: string;
  deviceId: string;
  vaultId: string;
  /** v0.30.3: the desktop's machine name, shown on the phone instead of its IP.
   *  Absent from desktops older than v0.30.3, or when the OS won't say. */
  desktopName?: string | null;
}

// What each failure means, because the pairing screen must say which happened:
//   401  no code is active on the desktop, or the code is wrong
//   403  the desktop declined (or cancelled) the request
//   408  nobody answered within 90s
//   409  the code was already used | another pairing is mid-flight | device cap full
//   410  the code expired, or died after too many wrong attempts
// A 401 on ANY OTHER endpoint means this device's token is no longer live (revoked,
// or predates v0.21) and the client must clear its stored pairing rather than retry.

// --- GET /tags, POST/DELETE /objects/:id/tags, GET /objects/:id/relationships
// (v0.11 D11 amendment — these were NOT in v0.10's original contract; added while
// building the mobile client once it became clear the object detail sheet needs
// tag read+write and read-only backlinks. See docs/records/KNOWN_ISSUES.md §v0.10/§v0.11.) ---

/** v0.45.1 (ADR-0066): the answer to `POST /objects/:id/trash`. False: the desktop has no such Object. */
export interface TrashObjectResponse {
  trashed: boolean;
}

export interface AddTagRequest {
  name: string;
}

// The types in this file plus `./schema`'s (Attachment, Collection, Insight, Tag,
// Relationship, RelationshipList, ApproveInsightOptions, ObjectType, ...) are both
// re-exported from `./index` — import everything from `@tesseract/shared` directly
// rather than this file, no separate subpath needed.
//
// Full endpoint list:
//   GET  /objects?since=&limit=            -> ObjectsPage
//   POST /objects                          <- IncomingObject  -> TesseractObject
//   PATCH /objects/:id                     <- PatchRequest     -> TesseractObject | 409 ConflictResponse
//   GET  /collections                      -> Collection[]
//   GET  /insights?status=pending          -> Insight[]
//   POST /insights/:id/approve             <- ApproveInsightOptions
//   POST /insights/:id/dismiss
//   GET  /tombstones?since=                -> Tombstone[]
//   GET  /objects/:id/attachments          -> Attachment[]
//   GET  /attachments/:id                  -> binary stream
//   PUT  /attachments/:id?objectId=        <- binary body       -> Attachment
//   POST /sync/run                         -> SyncSummary (see apps/desktop's lib/api.ts)
//   GET  /health                           -> HealthResponse
//
// v0.37.1 round 10 (ADR-0059): every request carries `x-tesseract-sync-protocol`. A phone on
// another protocol than the desktop's gets 426 `SyncProtocolRefusal` from every route but
// GET /health, POST /devices/me/sync-report, GET /devices/me/commands and DELETE /devices/me
// (`./sync-protocol.ts`). Authentication still comes first: a bad token is 401 whatever it claims.
//   GET  /search?q=&limit=                 -> RemoteSearchResponse { ids, mode }      (v0.25)
//                                             403 while the cleartext LAN fallback is on (D6)
//   GET  /tags                             -> Tag[]                          (v0.11)
//   POST /objects/:id/trash                                    -> TrashObjectResponse (v0.45.1, ADR-0066)
//   POST /objects/:id/tags                 <- AddTagRequest    -> Tag         (v0.11, pins the object — ADR-0002)
//   DELETE /objects/:id/tags/:tagId        -> 200                             (v0.11, pins the object — ADR-0002)
//   GET  /objects/:id/relationships        -> RelationshipList (read-only)    (v0.11)
//   POST /pair                             <- PairRequest      -> PairResponse (v0.21, UNAUTHENTICATED)
//   POST /devices/me/sync-report           <- SyncReportRequest -> 200         (v0.27, ADR-0042)
//   GET  /devices/me/commands              -> DeviceCommandsResponse           (v0.27, ADR-0042 — blocks up to 25s)
//   PUT  /settings/transcription-mode      <- TranscriptionModeRequest -> TranscriptionModeResponse  (v0.31.11, ADR-0050; 204 before v0.31.22)

// --- v0.27 (ADR-0042): the phone reports itself, and parks a channel ---

/**
 * What the phone tells the desktop at the end of every sync run.
 *
 * D1: the desktop stores this rather than inferring it. `devices.last_seen_at` is
 * written by the auth middleware and throttled to a minute, so it cannot tell a pull
 * from a health probe and cannot see the phone's push queue at all — and the push
 * queue is the thing the user means when they ask whether the phone is synced.
 *
 * It is sent on **both** the success and the failure path: a run that threw is
 * exactly the run the desktop most needs to know about.
 */
export interface SyncReportRequest {
  /** `objects.needs_push` on the phone, after the run being reported. */
  pendingObjects: number;
  /** `attachments.needs_push` on the phone. */
  pendingAttachments: number;
  /**
   * `'ok'`, or the run's own error string. Stored and rendered verbatim by the
   * desktop — it is the only diagnostic that device has — but the route clamps it to
   * 500 characters, because it is remote text on its way into the desktop's UI.
   */
  status: string;
}

/**
 * The two `status` values that are not an error message.
 *
 * A report is sent at the **start** of a run as well as at the end, which is the only
 * way the desktop can ever show "syncing right now": the phone is the only party that
 * knows a run began, and a desktop that waited for the end could never distinguish
 * "in progress" from "finished a while ago". A run that starts and never reports its
 * end leaves `'syncing'` on the row forever, so the desktop treats that value as live
 * only while the phone is also holding its command channel open — otherwise it falls
 * back to what the report already told it.
 */
export const SYNC_STATUS_OK = 'ok';
export const SYNC_STATUS_RUNNING = 'syncing';

/** The one thing the desktop can ask a phone to do today (v0.27). */
export type DeviceCommand = 'sync';

/**
 * The answer to a parked `GET /devices/me/commands`.
 *
 * Empty is the normal case: the request blocks for ~25s and then returns nothing, and
 * the phone immediately parks another. A server-controlled timeout returns a clean
 * empty list where a dropped idle socket would return an error the phone would have
 * to classify.
 */
export interface DeviceCommandsResponse {
  commands: DeviceCommand[];
}

// --- GET /objects/:id/versions, GET /objects/:id/versions/:versionId (v0.35, ADR-0055) ---

// Note version history lives only in the desktop's database (ADR-0055). The phone reads
// it over these two routes while paired and online; it never stores versions itself.
// Path builders declared once so the two apps cannot disagree about them.
export const objectVersionsPath = (objectId: string) =>
  `/objects/${encodeURIComponent(objectId)}/versions`;
export const objectVersionPath = (objectId: string, versionId: string) =>
  `/objects/${encodeURIComponent(objectId)}/versions/${encodeURIComponent(versionId)}`;

/** Where the edit that produced a version came from. */
export type ObjectVersionSource = 'desktop' | 'phone' | 'restore';

/** One row of a Note's history, without its body (the list stays small). */
export interface ObjectVersionSummary {
  id: string;
  objectId: string;
  title: string | null;
  /** Unix ms when this version was recorded. */
  createdAt: number;
  source: ObjectVersionSource;
  /** Length of `content` in bytes, so a list can hint at size without the body. */
  byteLen: number;
  /** v0.36 (ADR-0055 Amendment 5): desktop typing a refused save couldn't write, kept so
   *  nothing is lost; never the note's stored body. The desktop labels it "Unsaved typing".
   *  Optional for older desktops; the phone doesn't show it yet. */
  isDraft?: boolean;
}

/** Newest first. */
export interface ObjectVersionsResponse {
  versions: ObjectVersionSummary[];
}

/** One version with its body, encoded exactly as `objects.content` is for that format. */
export interface ObjectVersionResponse extends ObjectVersionSummary {
  content: string;
  contentFormat: 'tiptap' | 'markdown';
}

// --- POST /objects/:id/versions/:versionId/restore (v0.35, ADR-0055 amendment 2026-11-17) ---

// The phone restores a version through the desktop; the desktop owns history, so the
// restore runs there (the replaced body is kept as a 'restore' version) and the answer
// is the restored row for the phone to write into its own database. A phone with
// unsynced local edits to the note pushes them first; a stale `modifiedAt` gets the
// usual 409 `ConflictResponse`, and the phone pulls and asks again. A note in the Trash
// gets 410 (restore it from the Trash first); an unknown note or version, 404.
export const objectVersionRestorePath = (objectId: string, versionId: string) =>
  `${objectVersionPath(objectId, versionId)}/restore`;

export interface ObjectVersionRestoreRequest {
  /** The note's `modifiedAt` as the phone last saw it — the same LWW check as PATCH. */
  modifiedAt: number;
}

/** The restored note, as `GET /objects` would return it. */
export type ObjectVersionRestoreResponse = TesseractObject;

// All three history routes are refused while the desktop's unencrypted local-Wi-Fi
// fallback is on, exactly like `/search` (the user's decision, 2026-11-17): 403 with
// this body token. Same string as `REMOTE_SEARCH_BLOCKED_BY_LAN_FALLBACK`, so one
// phone-side check covers both.
export const NOTE_HISTORY_BLOCKED_BY_LAN_FALLBACK = REMOTE_SEARCH_BLOCKED_BY_LAN_FALLBACK;
