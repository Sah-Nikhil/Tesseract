import {
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import type {
  ApproveInsightOptions,
  FilterSpec,
  InboxTie,
  Insight,
  NewObject,
  ObjectPatch,
  RelationshipType,
  RelationshipOrigin,
} from "@tesseract/shared";
import * as api from "./api";
import {
  NOTE_VERSIONS_POLL_MS,
  afterNoteWrite,
  failNoteWrite,
  isNewestNoteWrite,
  issueNoteWrite,
  noteVersionsKey,
  seedObjectFields,
} from "./noteHistory";
import { canvasFitFloor } from "./canvasView";
import { saidOr } from "./ties";

// Every surface that renders Objects (Notes list, note editor, Inbox board, box
// membership, v0.8 Folder/Tag views) must refetch after any object-touching
// mutation, no matter which screen fired it. Broad invalidation is fine at this
// scale — no normalized cache. `["collections", "withCounts"]` / `["tags",
// "withCounts"]` are covered for free by the plain `["collections"]`/`["tags"]`
// invalidations below (TanStack Query prefix-matches query keys).
export const invalidateObjectViews = (qc: QueryClient) => {
  void qc.invalidateQueries({ queryKey: ["objects"] });
  void qc.invalidateQueries({ queryKey: ["object"] });
  void qc.invalidateQueries({ queryKey: ["canvasObjects"] });
  void qc.invalidateQueries({ queryKey: ["collections"] });
  void qc.invalidateQueries({ queryKey: ["tags"] });
  void qc.invalidateQueries({ queryKey: ["collectionMembers"] });
  void qc.invalidateQueries({ queryKey: ["tagMembers"] });
  // v0.18 stress test: `["attachments"]` was invalidated by nothing, anywhere. A
  // desktop-side write that adds one (NoteEditor's paste-an-image, a file import)
  // left every mounted `useAttachments` holding the pre-write list.
  void qc.invalidateQueries({ queryKey: ["attachments"] });
  void qc.invalidateQueries({ queryKey: ["trash"] }); // v0.8.5: delete/restore/merge all touch it
  // v0.17: a Custom Canvas's chrome (title/breadcrumb) and every Inbox canvas-card
  // preview are derived from the same Objects everything else here renders — a
  // child created or trashed on a canvas must change its card's "n items" count.
  void qc.invalidateQueries({ queryKey: ["customCanvas"] });
  void qc.invalidateQueries({ queryKey: ["canvasPreviews"] });
  // v0.42: the Vault graph lives under this root, and trashing or restoring an Object
  // changes the Relationships its peers show.
  void qc.invalidateQueries({ queryKey: ["relationships"] });
  // v0.48: what a loose note is offered follows from what is in the boxes now.
  void qc.invalidateQueries({ queryKey: ["boxChoices"] });
  void qc.invalidateQueries({ queryKey: ["groupCards"] });
};

/** v0.48 (ADR-0067). Also asked every so often: a new note is ready once it has been read, and
 *  nothing tells the screen when. */
export const useBoxChoicesQuery = () => useQuery({ queryKey: ["boxChoices"], queryFn: api.boxChoices, refetchInterval: 30_000 });
/** v0.49: the same, for whole groups. */
export const useGroupCardsQuery = () => useQuery({ queryKey: ["groupCards"], queryFn: api.groupCards, refetchInterval: 30_000 });

export const useVaultStatus = () =>
  useQuery({ queryKey: ["vault"], queryFn: api.vaultStatus });

// --- Inbox board (v0.3) ---
// refetchInterval: mobile pushes land server-side with no client event, so the
// board polls to pick them up while the window sits unfocused-but-visible
// (window refocus already refetches via React-Query's default). Same pattern as
// the Insights badge below, just faster — this is the primary landing surface.
export const useInbox = () =>
  useQuery({ queryKey: ["inbox"], queryFn: api.getInbox, refetchInterval: 15_000 });

export const useCanvasObjects = (canvasId: string | undefined) =>
  useQuery({
    queryKey: ["canvasObjects", canvasId ?? null],
    queryFn: () => api.listCanvasObjects(canvasId as string),
    enabled: !!canvasId,
    refetchInterval: 15_000,
  });

export const useCollections = () =>
  useQuery({ queryKey: ["collections"], queryFn: api.listCollections });

// --- Custom Canvas (v0.17, ADR-0020) ---

// The screen's own chrome: the canvas row, its host Object, and the server-computed
// breadcrumb chain. Polls like the Inbox does — a mobile push can land here too.
export const useCustomCanvas = (objectId: string | null) =>
  useQuery({
    queryKey: ["customCanvas", objectId],
    queryFn: () => api.getCustomCanvas(objectId as string),
    enabled: objectId != null,
    refetchInterval: 15_000,
  });

// D5: live-derived card previews for every Custom Canvas on the current board.
// One batched call keyed on the sorted id list, so it re-fetches when the set of
// canvas cards changes but not on every unrelated render.
export const useCanvasPreviews = (objectIds: string[]) => {
  const key = [...objectIds].sort();
  return useQuery({
    queryKey: ["canvasPreviews", key],
    queryFn: () => api.canvasPreviews(key),
    enabled: key.length > 0,
  });
};

export const useCanvasTrashChildren = (objectId: string | null) =>
  useQuery({
    queryKey: ["trash", "canvasChildren", objectId],
    queryFn: () => api.listCanvasTrashChildren(objectId as string),
    enabled: objectId != null,
  });

export const useObjects = (objectType?: string) =>
  useQuery({
    queryKey: ["objects", objectType ?? null],
    queryFn: () => api.listObjects(objectType),
  });

// v0.35 (ADR-0055): a Note's history, newest first, and one version's body. Keyed under
// `["noteVersions", id]` so a restore or a checkpoint can refresh just that Note's list.
export const useNoteVersions = (id: string | null) =>
  useQuery({
    queryKey: id ? noteVersionsKey(id) : ["noteVersions", null],
    queryFn: () => api.listNoteVersions(id as string),
    enabled: id != null,
    // v0.35 review: a phone push records versions with no desktop event, so an open
    // panel looks again on the same 15 s cadence as `useAttachments`.
    refetchInterval: NOTE_VERSIONS_POLL_MS,
  });

export const useNoteVersion = (id: string | null, versionId: string | null) =>
  useQuery({
    queryKey: ["noteVersions", id, versionId],
    queryFn: () => api.getNoteVersion(id as string, versionId as string),
    enabled: id != null && versionId != null,
    // A version never changes once written.
    staleTime: Infinity,
  });

export const useObject = (id: string | null) =>
  useQuery({
    queryKey: ["object", id],
    queryFn: () => api.getObject(id as string),
    enabled: id != null,
  });

// v0.13 D12: a note's attachments, for the markdown codec's `resolveAttachment`
// map (NoteEditor.tsx builds `{id: convertFileSrc(filePath)}` from this).
//
// v0.18 stress test: an attachment's *arrival* is usually a mobile push landing
// server-side with no client event — the memo you are looking at gets its audio
// after you opened it. `invalidateObjectViews` can't cover that (no local mutation
// fires), so this polls on the same 15s cadence and for the same reason as
// `useInbox`/`useCanvasObjects`. Without it, "No audio synced for this memo yet"
// stayed on screen indefinitely while the window kept focus.
export const useAttachments = (objectId: string | null) =>
  useQuery({
    queryKey: ["attachments", objectId],
    queryFn: () => api.listAttachments(objectId as string),
    enabled: objectId != null,
    refetchInterval: 15_000,
  });

// --- AI storage location (v0.14.5) ---

// Settings' "Change…"/"Reset to default" — invalidates modelStatus + slots since
// both surface the (now-moved) AI folder's install state.
export const useSetAiDataDir = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (path: string | null) => api.setAiDataDir(path),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["settings"] });
      void qc.invalidateQueries({ queryKey: ["modelStatus"] });
      void qc.invalidateQueries({ queryKey: ["slots"] });
      void qc.invalidateQueries({ queryKey: ["speechModels"] });
    },
  });
};

export const useCreateObject = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: NewObject) => api.createObject(input),
    onSuccess: () => invalidateObjectViews(qc),
  });
};

export const useUpdateObject = () => {
  const qc = useQueryClient();
  return useMutation({
    // v0.36 review (P2-1): `base` is the hash of the stored body the note editor's text
    // derives from; Rust refuses the save (`note-changed-elsewhere`) if the phone changed it.
    mutationFn: ({ id, patch, base }: { id: string; patch: ObjectPatch; base?: string }) =>
      api.updateObject(id, patch, base),
    // Fix round 20: numbered as it is sent, so an older answer can't seed over a newer write.
    onMutate: ({ id, patch }) => (patch.content !== undefined ? issueNoteWrite(id) : null),
    // v0.35 review: the saved body goes straight into the caches, and a Note's open
    // History list refetches (this save may have recorded a version).
    onSuccess: (saved, { id }, seq) => {
      if (seq !== null && seq !== undefined) {
        if (isNewestNoteWrite(id, seq)) afterNoteWrite(qc, saved);
      } else {
        // Fix round 21 (review r20, P3-1): a title/pin patch's answer carries the stored body too,
        // which may be older than a body write still running (seeded already). Seed only what the
        // patch changed; the body comes from the body writes' own answers or the refetch.
        // Fix round 22 (review r21, P3-1): and only into entries that exist.
        const { content: _body, contentFormat: _format, ...rest } = saved;
        seedObjectFields(qc, id, rest);
      }
      invalidateObjectViews(qc);
    },
    // Fix round 22 (review r21, P3-2): a failed write doesn't count as newer than an older success.
    onError: (_e, { id }, seq) => {
      if (seq !== null && seq !== undefined) failNoteWrite(id, seq);
    },
  });
};

/** v0.31.31: a memo's transcript as the user edited it — its own save path, never
 *  `useUpdateObject` (whose caller, the note editor, would re-derive the title). */
export const useSetMemoTranscript = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, text }: { id: string; text: string }) => api.setMemoTranscript(id, text),
    onSuccess: () => invalidateObjectViews(qc),
  });
};

/** v0.37.1 round 4: "Show the original Devanagari" / "Back to my edit". */
export const useSetTranscriptView = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, view }: { id: string; view: "edit" | "original" }) => api.setTranscriptView(id, view),
    onSuccess: () => invalidateObjectViews(qc),
  });
};

/** v0.37: the desktop's "Transcribe again" on an incomplete memo. v0.37.1: also on a memo whose
 *  transcription stayed in the wrong script; the queued job replaces the failed one, so the
 *  memo's failed jobs are read again. */
export const useTranscribeMemoAgain = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.transcribeMemoAgain(id),
    onSuccess: () => {
      invalidateObjectViews(qc);
      void qc.invalidateQueries({ queryKey: ["failedJobsForObject"] });
      void qc.invalidateQueries({ queryKey: ["failedJobs"] });
    },
  });
};

export const useDeleteObject = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.deleteObject(id),
    onSuccess: () => invalidateObjectViews(qc),
  });
};

// --- Relationships & tags (v0.6) ---

// v0.42: the whole root, not one Object's list. A Relationship shows in both ends'
// Inspectors and in the Vault graph, and only mounted queries refetch.
const invalidateRelationships = (qc: QueryClient) => {
  void qc.invalidateQueries({ queryKey: ["relationships"] });
};

/**
 * v0.42: the whole Vault as a graph.
 *
 * Keyed under `["relationships"]` so everything that already refreshes that root (a phone
 * change, an applied wikilink reconcile, an accepted Insight) refreshes the graph too. An
 * Object id is a UUID, so "vaultGraph" can't be one. The poll picks up background work that
 * sends no event, such as a fetched link title. Unchanged rows keep their identity between
 * refetches, and a failed refetch keeps the last `data` beside `error`.
 */
export const useVaultGraph = () =>
  useQuery({
    queryKey: ["relationships", "vaultGraph"],
    queryFn: async ({ signal }) => {
      // Several invalidations in one tick cancel and restart this query. Waiting a microtask
      // means only the last one reads the Vault.
      await Promise.resolve();
      signal.throwIfAborted();
      return api.vaultGraph();
    },
    refetchOnMount: "always",
    refetchOnWindowFocus: "always",
    refetchInterval: 30_000,
  });

/**
 * v0.44: the ties the Inbox draws. Under `["relationships"]`, so whatever refreshes that root (an
 * Object trashed, a phone change, an Insight answered) refreshes them. The poll picks up what a
 * background job found.
 */
export const useInboxTies = (enabled: boolean) =>
  useQuery({ queryKey: ["relationships", "inboxTies"], queryFn: async () => (await api.inboxTies()).map(saidOr), enabled, refetchInterval: 30_000 });

/** Show an answer at once, before Rust has stored it. */
export const setInboxTies = async (qc: QueryClient, change: (ties: InboxTie[]) => InboxTie[]) => {
  await qc.cancelQueries({ queryKey: ["relationships", "inboxTies"] });
  qc.setQueryData<InboxTie[]>(["relationships", "inboxTies"], (old) => old && change(old));
};

/** A tie is a Relationship or an Insight, so both screens refresh with the board. */
export const invalidateTies = (qc: QueryClient) => {
  invalidateRelationships(qc);
  void qc.invalidateQueries({ queryKey: ["insights"] });
  void qc.invalidateQueries({ queryKey: ["insightsCount"] });
};

export const useRelationships = (objectId: string | null) =>
  useQuery({
    queryKey: ["relationships", objectId],
    queryFn: () => api.listRelationships(objectId as string),
    enabled: objectId != null,
  });

/** `_objectId` is unused since v0.42: every Relationship view refreshes. */
export const useCreateRelationship = (_objectId?: string) => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      from,
      to,
      type,
      origin,
    }: {
      from: string;
      to: string;
      type: RelationshipType;
      origin: RelationshipOrigin;
    }) => api.createRelationship(from, to, type, origin),
    // On a refusal too: an end was trashed since this screen read it.
    onSettled: () => invalidateRelationships(qc),
  });
};

export const useDeleteRelationship = (_objectId?: string) => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.deleteRelationship(id),
    onSuccess: () => invalidateRelationships(qc),
  });
};

export const useUpdateRelationshipType = (_objectId?: string) => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, type }: { id: string; type: RelationshipType }) =>
      api.updateRelationshipType(id, type),
    onSuccess: () => invalidateRelationships(qc),
  });
};

export const useObjectTags = (objectId: string | null) =>
  useQuery({
    queryKey: ["objectTags", objectId],
    queryFn: () => api.listObjectTags(objectId as string),
    enabled: objectId != null,
  });

export const useAllTags = () =>
  useQuery({ queryKey: ["tags"], queryFn: api.listTags });

export const useAddTag = (objectId: string) => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (name: string) => api.addTag(objectId, name),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["objectTags", objectId] });
      void qc.invalidateQueries({ queryKey: ["tags"] });
      invalidateObjectViews(qc); // pinned flips (D6)
    },
  });
};

export const useRemoveTag = (objectId: string) => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (tagId: string) => api.removeTag(objectId, tagId),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["objectTags", objectId] });
      invalidateObjectViews(qc); // pinned flips (D6)
    },
  });
};

// --- Insights (v0.7) ---

// Approving/dismissing can touch objects/relationships/tags depending on the
// insight's kind, so invalidate broadly alongside the insights list itself.
const invalidateAfterInsightAction = (qc: QueryClient) => {
  void qc.invalidateQueries({ queryKey: ["insights"] });
  void qc.invalidateQueries({ queryKey: ["objectTags"] });
  void qc.invalidateQueries({ queryKey: ["tags"] });
  invalidateObjectViews(qc);
};

export const useInsights = () =>
  useQuery({ queryKey: ["insights"], queryFn: api.listInsights });

export const usePendingInsightsCount = () =>
  useQuery({
    queryKey: ["insightsCount"],
    queryFn: api.pendingInsightsCount,
    refetchInterval: 30_000, // badge (D9) — cheap poll, no toast/push infra this phase
  });

/**
 * v0.20.5: the rail's failed-job badge. Deliberately NOT gated on the
 * `notifyJobFailures` setting — switching notifications off means "stop
 * interrupting me", not "stop telling me", and this is the passive half.
 *
 * Same 30s cadence as the Insights badge; the query is a partial-index count over
 * the rare `failed` state, so it costs nothing on a healthy Vault.
 */
export const useFailedJobsCount = () =>
  useQuery({
    queryKey: ["failedJobsCount"],
    queryFn: async () => (await api.failedJobs()).length,
    refetchInterval: 30_000,
  });

/**
 * v0.30: the queue's two readouts, as hooks.
 *
 * Both were inline `useQuery` calls inside Settings' Job queue page. That page is gone
 * (D3) and two surfaces now read them — the Background work panel on Insights and the
 * Inbox pill — so the key, the fetcher and the cadence live in one place instead of
 * being retyped at each call site.
 *
 * No new command (D8): `queue_summary` and `failed_jobs` are what the Settings page
 * already called. The 5s cadence is the one it used, and it is the *drain* cadence,
 * deliberately distinct from the 30s badge polls above — those need a number to be
 * roughly right, a panel you are watching while jobs move has to keep up with them.
 */
export const useQueueSummary = () =>
  useQuery({ queryKey: ["queueSummary"], queryFn: api.queueSummary, refetchInterval: 5000 });

export const useFailedJobs = () =>
  useQuery({ queryKey: ["failedJobs"], queryFn: api.failedJobs, refetchInterval: 5000 });

/**
 * v0.30: every queue readout, invalidated together — the pill, the panel and the rail
 * badge, which are three views of two queries.
 *
 * **Call this wherever Sync finishes.** `run_sync` is the app's single biggest producer
 * *and* consumer of `sync_jobs`: step 1 drains every pending job inside the call, and
 * step 10 enqueues an `insight_scan` that outlives it. Neither `invalidateObjectViews`
 * nor the `tray-sync-finished` handler touched the queue keys, so the surface reporting
 * queue state was deaf to the one action that changes it most — the Sync toast could
 * say "3 still waiting to be embedded" while the pill beside it showed nothing, for up
 * to a full poll interval.
 *
 * Deliberately **not** folded into `invalidateObjectViews`: that runs on every pin
 * toggle, rename and drag, none of which touch `sync_jobs`, and a queue readout is one
 * of the few things in this app that is genuinely allowed to lag a local edit.
 */
export const invalidateQueueViews = (qc: QueryClient) => {
  void qc.invalidateQueries({ queryKey: ["queueSummary"] });
  void qc.invalidateQueries({ queryKey: ["failedJobs"] });
  void qc.invalidateQueries({ queryKey: ["failedJobsCount"] });
};

/**
 * v0.20.5: the failed jobs belonging to one Object — the Inspector's warning row.
 *
 * Its own query rather than a filter over `useFailedJobsCount`, because the Inspector
 * needs the reason text and the badge needs only a number; making the badge fetch
 * every error string on a 30s poll to serve a panel that is usually closed is the
 * wrong trade. No polling here: the panel is opened deliberately, and the
 * `JOBS_FAILED_EVENT` listener invalidates it when anything changes.
 */
/** `refetchInterval` (v0.37.1): the Memo View polls, so a transcription that fails while it is
 *  open shows its message without a reopen. */
export const useObjectFailedJobs = (objectId: string | null, refetchInterval?: number) =>
  useQuery({
    queryKey: ["failedJobsForObject", objectId],
    queryFn: () => api.failedJobsForObject(objectId as string),
    enabled: !!objectId,
    ...(refetchInterval ? { refetchInterval } : {}),
  });

// §5.3: approving/dismissing removes the card optimistically; errors restore it.
const optimisticallyRemove = async (qc: QueryClient, id: string) => {
  await qc.cancelQueries({ queryKey: ["insights"] });
  const prev = qc.getQueryData<Insight[]>(["insights"]);
  qc.setQueryData<Insight[]>(["insights"], (old) => old?.filter((i) => i.id !== id));
  return { prev };
};

const restoreOnError = (qc: QueryClient, ctx: { prev?: Insight[] } | undefined) => {
  if (ctx?.prev) qc.setQueryData(["insights"], ctx.prev);
};

export const useApproveInsight = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, options }: { id: string; options: ApproveInsightOptions }) =>
      api.approveInsight(id, options),
    onMutate: ({ id }) => optimisticallyRemove(qc, id),
    onError: (_err, _vars, ctx) => restoreOnError(qc, ctx),
    onSuccess: () => {
      invalidateAfterInsightAction(qc);
      void qc.invalidateQueries({ queryKey: ["insightsCount"] });
    },
  });
};

// v0.7 §5.4 cross-surface touchpoint: does this Object appear in any pending
// insight? Client-side filter over the (small-Vault-scale) pending list, same
// philosophy as `lib/search.ts`'s client-side title search.
export const useObjectHasPendingInsight = (objectId: string | null): boolean => {
  const insightsQ = useInsights();
  if (!objectId) return false;
  return (insightsQ.data ?? []).some((i) => {
    if (i.kind === "duplicate") {
      return (i.payload as { objectIds: string[] }).objectIds.includes(objectId);
    }
    if (i.kind === "relationship_suggestion") {
      const p = i.payload as { from: string; to: string };
      return p.from === objectId || p.to === objectId;
    }
    if (i.kind === "import_placement") {
      return (i.payload as { objectIds: string[] }).objectIds.includes(objectId);
    }
    return false;
  });
};

export const useDismissInsight = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.dismissInsight(id),
    onMutate: (id) => optimisticallyRemove(qc, id),
    onError: (_err, _vars, ctx) => restoreOnError(qc, ctx),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["insights"] });
      void qc.invalidateQueries({ queryKey: ["insightsCount"] });
      invalidateRelationships(qc); // v0.44: a denied suggestion leaves the Inbox too
    },
  });
};

// Manual "Refresh" on the Insights screen — runs the detectors on demand instead
// of waiting for the next Sync. Suggest-only, so it's safe to re-run any time.
export const useRescanInsights = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: api.rescanInsights,
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["insights"] });
      void qc.invalidateQueries({ queryKey: ["insightsCount"] });
    },
  });
};

// --- Filing System (v0.8) ---

export const useFolderOverview = () =>
  useQuery({ queryKey: ["collections", "withCounts"], queryFn: api.listCollectionsWithCounts });

export const useCollectionMembers = (
  collectionId: string | null,
  tagId: string | null,
  enabled = true,
) =>
  useQuery({
    queryKey: ["collectionMembers", collectionId, tagId],
    queryFn: () => api.listCollectionMembers(collectionId, tagId),
    enabled,
  });

export const useTagsWithCounts = () =>
  useQuery({ queryKey: ["tags", "withCounts"], queryFn: api.listTagsWithCounts });

export const useTagMembers = (tagId: string | null) =>
  useQuery({
    queryKey: ["tagMembers", tagId],
    queryFn: () => api.listTagMembers(tagId as string),
    enabled: tagId != null,
  });

// D2: Folder-view "Move to…" is the same write path as a Canvas drag
// (assign_to_collection) plus a position nicety (place_object_in_box) — there's no
// drag gesture here to derive a canvas position from.
export const useMoveToCollection = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({
      objectId,
      collectionId,
    }: {
      objectId: string;
      collectionId: string | null;
    }) => {
      await api.assignToCollection(objectId, collectionId);
      await api.placeObjectInBox(objectId, collectionId);
    },
    onSuccess: () => invalidateObjectViews(qc),
  });
};

export const useMergeCollections = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ loserId, survivorId }: { loserId: string; survivorId: string }) =>
      api.mergeCollections(loserId, survivorId),
    onSuccess: () => invalidateObjectViews(qc),
  });
};

export const useDeleteCollection = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, unpinMembers }: { id: string; unpinMembers: boolean }) =>
      api.deleteCollection(id, unpinMembers),
    onSuccess: () => invalidateObjectViews(qc),
  });
};

// v0.20: Quick Open touches only `collections.quick_open_rank` — no Object's
// membership, tags or position change — so these invalidate the folder overview
// alone rather than going through `invalidateObjectViews`.
const invalidateFolders = (qc: ReturnType<typeof useQueryClient>) =>
  qc.invalidateQueries({ queryKey: ["collections", "withCounts"] });

export const useSetQuickOpen = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, on }: { id: string; on: boolean }) => api.setCollectionQuickOpen(id, on),
    onSuccess: () => invalidateFolders(qc),
  });
};

export const useReorderQuickOpen = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (orderedIds: string[]) => api.reorderQuickOpen(orderedIds),
    onSuccess: () => invalidateFolders(qc),
  });
};

export const useRenameTag = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, name }: { id: string; name: string }) => api.renameTag(id, name),
    onSuccess: () => invalidateObjectViews(qc),
  });
};

export const useMergeTagsManual = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ loserId, survivorId }: { loserId: string; survivorId: string }) =>
      api.mergeTags(loserId, survivorId),
    onSuccess: () => invalidateObjectViews(qc),
  });
};

export const useDeleteTag = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.deleteTag(id),
    onSuccess: () => invalidateObjectViews(qc),
  });
};

// --- Trash (v0.8.5) ---

export const useTrash = () => useQuery({ queryKey: ["trash"], queryFn: api.listTrash });

export const useRestoreObject = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.restoreObject(id),
    onSuccess: () => invalidateObjectViews(qc),
  });
};

export const usePurgeObjectNow = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.purgeObjectNow(id),
    onSuccess: () => invalidateObjectViews(qc),
  });
};

// --- Search & Timeline (v0.9) ---

// D10: caller is expected to debounce the query text before it lands here.
export const useQuickSearch = (query: string, limit = 6) =>
  useQuery({
    queryKey: ["quickSearch", query, limit],
    queryFn: () => api.quickSearch(query, limit),
    enabled: query.trim().length > 0,
  });

// Explicitly triggered (Enter), not tied to render — a mutation, not a live query.
export const useRunSearch = () =>
  useMutation({
    mutationFn: ({ query, filter, limit }: { query: string; filter: FilterSpec; limit: number }) =>
      api.runSearch(query, filter, limit),
  });

export const useTimeline = (filter: FilterSpec, before: number | null, limit: number) =>
  useQuery({
    queryKey: ["timeline", filter, before, limit],
    queryFn: () => api.listTimeline(filter, before, limit),
    // v0.40.4: "Load more", a new filter or a jump to a month is a new key. Without the rows
    // it had, the list went blank for a moment and the page lost its place.
    placeholderData: keepPreviousData,
  });

/** v0.40.4: what the Timeline counts its days and months from. Under the `timeline` root, so
 *  whatever refreshes the rows refreshes the counts. */
export const useTimelineEntries = (filter: FilterSpec) =>
  useQuery({
    queryKey: ["timeline", "entries", filter],
    queryFn: () => api.timelineEntries(filter),
    placeholderData: keepPreviousData,
  });

export const useSearchHistory = () =>
  useQuery({ queryKey: ["searchHistory"], queryFn: api.listSearchHistory });

export const useAddSearchHistory = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (query: string) => api.addSearchHistory(query),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["searchHistory"] }),
  });
};

// D8 "File as Collection": create the Collection, then place every result via the
// exact same two calls v0.8's Folder-view "Move to…" already makes (assign +
// grid-pack) — no new backend command, just looping existing ones.
export const useFileAsCollection = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({
      name,
      objectIds,
      x,
      y,
      w,
      h,
    }: {
      name: string;
      objectIds: string[];
      x: number;
      y: number;
      w: number;
      h: number;
    }) => {
      const collection = await api.createCollection(name, x, y, w, h);
      for (const objectId of objectIds) {
        await api.assignToCollection(objectId, collection.id);
        await api.placeObjectInBox(objectId, collection.id);
      }
      return collection;
    },
    onSuccess: () => invalidateObjectViews(qc),
  });
};

// --- Timings for older memos (v0.31.31, ADR-0054) ---

/** The current (or last) memo-timing run, polled like the re-tag run. */
export const useMemoTimingsProgress = () =>
  useQuery({
    queryKey: ["memoTimingsProgress"],
    queryFn: api.memoTimingsProgress,
    refetchInterval: (q) => (q.state.data?.active ? 1500 : 5000),
  });

export const useStartMemoTimings = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.startMemoTimings(),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["memoTimingsProgress"] });
      void qc.invalidateQueries({ queryKey: ["memoTimingsPreview"] });
      void qc.invalidateQueries({ queryKey: ["queueSummary"] });
    },
  });
};

// --- Re-tag what you choose (v0.31.23) ---

/**
 * The current (or last) re-tag run, counted from its jobs. Polled fast while a run is
 * going so the bar fills, slowly otherwise so a run started from another screen is
 * noticed. `lib/retagRun.ts` turns it into the bar, the label and the end-of-run toast.
 */
export const useRetagProgress = () =>
  useQuery({
    queryKey: ["retagProgress"],
    queryFn: api.retagProgress,
    refetchInterval: (q) => (q.state.data?.active ? 1500 : 5000),
  });

/**
 * Start a run, then refresh the bar and the queue readouts at once rather than at the
 * next poll. A tag a job writes reaches the tag views when the run ends
 * (`useRetagRunWatcher`).
 */
export const useStartRetag = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (scope: api.RetagScope) => api.startRetag(scope),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["retagProgress"] });
      void qc.invalidateQueries({ queryKey: ["queueSummary"] });
    },
  });
};

/**
 * v0.27 (ADR-0042): the paired phones, for the Inbox pill and the Settings list.
 *
 * The 30s interval is a **fallback under the events, not the primary path** — the
 * desktop emits `device-presence` when a phone arrives or leaves and `device-report`
 * when one reports, and `DeviceSyncPill` invalidates this key on both. The poll is
 * what covers the cases an event cannot: the app was closed when the phone left, an
 * emit was dropped, or the query mounted mid-flight. Same cadence as the Insights and
 * failed-job badges, and the same reasoning — a count over one small indexed table.
 *
 * `["devices"]` is the key `Settings.tsx` has always used, deliberately: one cache
 * entry means the pill and the device list cannot disagree about what is paired.
 */
export const useDevices = (enabled = true) =>
  useQuery({
    queryKey: ["devices"],
    queryFn: api.listDevices,
    enabled,
    refetchInterval: 30_000,
  });

/** The `serverEnabled` / `maxDevices` half of the pill's question. */
export const useSettings = () =>
  useQuery({ queryKey: ["settings"], queryFn: api.getSettings });

/**
 * v0.30.7: how a canvas frames itself on opening, for `CanvasSurface`'s `autoFit`
 * and `fitMinZoom`. `ready` is false until the settings have loaded, so the arrival
 * fit waits for them rather than fitting once plain and never again (it fits once
 * per visit). A failed load is ready too, with no floor: without that, a settings
 * error would leave the canvas at the world origin forever, which is worse than the
 * plain fit it had before v0.30.7.
 */
export function useCanvasOpenZoom(): { ready: boolean; minZoom: number | undefined } {
  const s = useSettings();
  return {
    ready: !!s.data || s.isError,
    minZoom: canvasFitFloor(s.data?.canvasOpenMode, s.data?.canvasReadableZoom),
  };
}

/** v0.30.2: is the listener actually up? Kept fresh by `SERVER_STATUS_EVENT` (App.tsx);
 *  the slow poll is only a backstop for an event missed while the webview loaded. */
export const useServerStatus = (enabled: boolean) =>
  useQuery({
    queryKey: ["server-status"],
    queryFn: api.getServerStatus,
    enabled,
    refetchInterval: 30_000,
  });
