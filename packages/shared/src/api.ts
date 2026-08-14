// Sync API contract — implemented v0.10, consumed v0.11. Plain REST/JSON over
// Tailscale-or-LAN (ADR-0009); mirrors `apps/desktop/src-tauri/src/server/handlers.rs`
// 1:1. See IMPLEMENTATION_PLAN.md §"Sync API contract" for the endpoint list and D7/D8's
// pull-cursor / LWW semantics.
import type { TesseractObject } from './schema';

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

// A 409 response body: the current row, so the client can re-pull and retry.
export interface ConflictResponse {
  error: string;
}

// GET /tombstones?since= (D7, ADR-0014) uses `Tombstone` from `./schema` — same
// shape, already declared there since v0.10, no separate one needed here.

// --- GET /health (D6a) ---

export interface HealthResponse {
  ok: boolean;
  vaultId: string;
  version: string;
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
// tag read+write and read-only backlinks. See KNOWN_ISSUES.md §v0.10/§v0.11.) ---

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
//   GET  /search?q=&limit=                 -> RemoteSearchResponse { ids, mode }      (v0.25)
//                                             403 while the cleartext LAN fallback is on (D6)
//   GET  /tags                             -> Tag[]                          (v0.11)
//   POST /objects/:id/tags                 <- AddTagRequest    -> Tag         (v0.11, pins the object — ADR-0002)
//   DELETE /objects/:id/tags/:tagId        -> 200                             (v0.11, pins the object — ADR-0002)
//   GET  /objects/:id/relationships        -> RelationshipList (read-only)    (v0.11)
//   POST /pair                             <- PairRequest      -> PairResponse (v0.21, UNAUTHENTICATED)
