import { useRef, useState } from "react";
import { THREE_COLUMNS_MIN, useNarrow } from "../lib/useNarrow";
import { RefreshCw } from "lucide-react";
import { toast } from "sonner";
import type {
  CollectionTagPayload,
  DuplicatePayload,
  ImportPlacementPayload,
  Insight,
  RelationshipSuggestionPayload,
  RelationshipType,
  TagDuplicatePayload,
  TesseractObject,
} from "@tesseract/shared";
import {
  useAllTags,
  useApproveInsight,
  useDismissInsight,
  useFailedJobs,
  useInsights,
  useObject,
  useQueueSummary,
  useRescanInsights,
} from "../lib/queries";
import { BackgroundWorkPanel } from "../components/BackgroundWorkPanel";
import { RELATIONSHIP_TYPES, relationshipLabel } from "../lib/relationships";
import { objectLabel } from "../lib/search";
import { summarize } from "../lib/tiptap";
import { AnimatedInspector } from "../components/Inspector";
import { settingsCard } from "../components/settings-ui";
import { cn } from "../lib/utils";
import { Button } from "../components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../components/ui/select";
import { objectTypeLabel } from "../lib/objectTypeLabel";
import { shortDate } from "../lib/shortDate";

function fmtDate(ts: number): string {
  return new Date(ts).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

function snippetOf(o: TesseractObject): string {
  return o.aiSummary ?? summarize(o.content, o.contentFormat).snippet;
}

const kindLabel: Record<string, string> = {
  duplicate: "Possible duplicate",
  relationship_suggestion: "Related notes",
  tag_duplicate: "Duplicate tags",
  import_placement: "Imported placement",
  collection_tag: "Tag from Collection",
};

// Two of these sit side by side in a duplicate/relationship card, so each takes half
// the width and truncates rather than wrapping. No box of their own: a hairline between
// the two is enough, and a card inside a card read as two containers.
const previewBox = "min-w-0 flex-1 basis-0 border-l border-border pl-4 first:border-l-0 first:pl-0";

function ObjectPreview({ objectId, onNavigate }: { objectId: string; onNavigate: (id: string) => void }) {
  const q = useObject(objectId);
  const o = q.data;
  if (!o) return <div className={previewBox}>Loading…</div>;
  return (
    <div className={previewBox}>
      <div
        className="cursor-pointer truncate text-base font-medium underline-offset-2 hover:underline"
        onClick={() => onNavigate(o.id)}
      >
        {objectLabel(o)}
      </div>
      <div className="mt-1 truncate text-sm text-muted-foreground">
        {snippetOf(o) || "No preview"}
      </div>
      {/* One line in both cells, so sibling cards stay the same height. */}
      <div
        className="mt-1 truncate text-sm text-muted-foreground"
        title={`Created ${fmtDate(o.createdAt)} · Modified ${fmtDate(o.modifiedAt)}`}
      >
        {objectTypeLabel(o.type)} · Modified {shortDate(o.modifiedAt)}
      </div>
    </div>
  );
}

function CardShell({
  kind,
  children,
  onDismiss,
  error,
}: {
  kind: string;
  children: React.ReactNode;
  onDismiss: () => void;
  error: string | null;
}) {
  return (
    <div className={cn(settingsCard, "mb-4")}>
      <div className="mb-3 flex h-6 items-center justify-between">
        <span className="text-sm font-medium text-muted-foreground">{kindLabel[kind] ?? kind}</span>
        <Button variant="ghost" size="xs" className="-mr-2 font-normal text-muted-foreground" onClick={onDismiss}>
          Dismiss
        </Button>
      </div>
      {children}
      {error && <div className="mt-2 text-sm text-destructive">{error}</div>}
    </div>
  );
}

function DuplicateCard({ insight, onNavigate }: { insight: Insight; onNavigate: (id: string) => void }) {
  const payload = insight.payload as DuplicatePayload;
  const [a, b] = payload.objectIds;
  const approve = useApproveInsight();
  const dismiss = useDismissInsight();
  const [merging, setMerging] = useState(false);
  const [survivor, setSurvivor] = useState<string>(a);
  const objA = useObject(a);
  const objB = useObject(b);

  // Merge dialog default survivor = newer (D5.3), once both objects are loaded.
  const defaultSurvivor =
    objA.data && objB.data ? (objA.data.createdAt >= objB.data.createdAt ? a : b) : a;

  return (
    <CardShell
      kind="duplicate"
      onDismiss={() => dismiss.mutate(insight.id)}
      error={approve.isError ? "Couldn't apply — try again." : null}
    >
      <div className="flex gap-4">
        <ObjectPreview objectId={a} onNavigate={onNavigate} />
        <ObjectPreview objectId={b} onNavigate={onNavigate} />
      </div>
      <div className="mt-3 mb-4 text-sm text-muted-foreground" title={`Compared in ${payload.space} space`}>
        {Math.round(payload.similarity * 100)}% similar
      </div>
      {!merging ? (
        <div className="flex gap-2">
          <Button size="sm" onClick={() => approve.mutate({ id: insight.id, options: { action: "link" } })}>
            Link as duplicates
          </Button>
          <Button variant="outline" size="sm" onClick={() => { setSurvivor(defaultSurvivor); setMerging(true); }}>
            Merge…
          </Button>
        </div>
      ) : (
        <div className="rounded-[10px] border border-border p-3">
          <div className="mb-2 text-base">Keep which one?</div>
          <label className="mb-1 block text-base">
            <input type="radio" checked={survivor === a} onChange={() => setSurvivor(a)} /> <ObjectRadioLabel id={a} />
          </label>
          <label className="mb-1 block text-base">
            <input type="radio" checked={survivor === b} onChange={() => setSurvivor(b)} /> <ObjectRadioLabel id={b} />
          </label>
          <div className="mt-2 mb-3 text-sm text-warn">
            The other object moves to Trash (15 days to restore it if this was a mistake).
          </div>
          <div className="flex gap-2">
            <Button
              size="sm"
              onClick={() =>
                approve.mutate(
                  { id: insight.id, options: { action: "merge", survivorId: survivor } },
                  { onSuccess: () => setMerging(false) },
                )
              }
            >
              Confirm merge
            </Button>
            <Button variant="outline" size="sm" onClick={() => setMerging(false)}>
              Cancel
            </Button>
          </div>
        </div>
      )}
    </CardShell>
  );
}

function ObjectRadioLabel({ id }: { id: string }) {
  const q = useObject(id);
  return <>{q.data ? objectLabel(q.data) : "…"}</>;
}

function RelationshipCard({ insight, onNavigate }: { insight: Insight; onNavigate: (id: string) => void }) {
  const payload = insight.payload as RelationshipSuggestionPayload;
  const approve = useApproveInsight();
  const dismiss = useDismissInsight();
  const [type, setType] = useState<RelationshipType>(payload.suggestedType);

  return (
    <CardShell
      kind="relationship_suggestion"
      onDismiss={() => dismiss.mutate(insight.id)}
      error={approve.isError ? "Couldn't apply — try again." : null}
    >
      <div className="flex gap-4">
        <ObjectPreview objectId={payload.from} onNavigate={onNavigate} />
        <ObjectPreview objectId={payload.to} onNavigate={onNavigate} />
      </div>
      <div className="mt-3 mb-4 flex flex-wrap items-center gap-1.5">
        <span className="mr-1 text-sm text-muted-foreground">Based on</span>
        {payload.evidence.map((e) => (
          <span
            key={e}
            className="rounded-full bg-muted px-2 py-0.5 text-xs leading-4 text-muted-foreground"
          >
            {e}
          </span>
        ))}
      </div>
      <div className="flex items-center gap-2">
        <Select value={type} onValueChange={(v) => setType(v as RelationshipType)}>
          <SelectTrigger size="sm" aria-label="Relationship type">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {RELATIONSHIP_TYPES.map((t) => (
              <SelectItem key={t} value={t}>
                {relationshipLabel(t)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Button size="sm" onClick={() => approve.mutate({ id: insight.id, options: { type } })}>
          Link
        </Button>
      </div>
    </CardShell>
  );
}

function TagDuplicateCard({ insight }: { insight: Insight }) {
  const payload = insight.payload as TagDuplicatePayload;
  const [a, b] = payload.tagIds;
  const approve = useApproveInsight();
  const dismiss = useDismissInsight();
  const tagsQ = useAllTags();
  const [survivor, setSurvivor] = useState(payload.defaultSurvivorId);

  const nameOf = (id: string) => tagsQ.data?.find((t) => t.id === id)?.name ?? id;

  return (
    <CardShell
      kind="tag_duplicate"
      onDismiss={() => dismiss.mutate(insight.id)}
      error={approve.isError ? "Couldn't apply — try again." : null}
    >
      {[a, b].map((id) => (
        <label key={id} className="mb-2 flex items-center gap-2 text-base">
          <input type="radio" checked={survivor === id} onChange={() => setSurvivor(id)} />
          {nameOf(id)} <span className="text-sm text-muted-foreground">{payload.counts[id] ?? 0} uses</span>
        </label>
      ))}
      <Button size="sm" className="mt-2" onClick={() => approve.mutate({ id: insight.id, options: { survivorId: survivor } })}>
        Merge tags
      </Button>
    </CardShell>
  );
}

// v0.13 D8: one card per imported folder-Collection per import batch (not per
// note — a 1000-note vault mustn't create 1000 cards). Custom Approve/Dismiss
// labels for this kind only, so it's a standalone card rather than a CardShell
// variant (CardShell's Dismiss button text is fixed across every other kind).
function ImportPlacementCard({ insight, onNavigate }: { insight: Insight; onNavigate: (id: string) => void }) {
  const payload = insight.payload as ImportPlacementPayload;
  const approve = useApproveInsight();
  const dismiss = useDismissInsight();
  const previewIds = payload.objectIds.slice(0, 3);
  const remaining = payload.objectIds.length - previewIds.length;

  return (
    <div className={cn(settingsCard, "mb-4")}>
      <div className="mb-3 flex h-6 items-center justify-between">
        <span className="text-sm font-medium text-muted-foreground">{kindLabel.import_placement}</span>
      </div>
      <div className="mb-2 text-base">
        <strong className="font-medium">{payload.objectIds.length}</strong> note{payload.objectIds.length === 1 ? "" : "s"} imported into{" "}
        <strong className="font-medium">{payload.collectionName}</strong>
      </div>
      {previewIds.length > 0 && (
        <ul className="m-0 mb-4 list-none p-0 text-sm leading-[19px] text-muted-foreground">
          {previewIds.map((id) => (
            <li key={id} className="cursor-pointer truncate underline-offset-2 hover:text-foreground hover:underline" onClick={() => onNavigate(id)}>
              <ObjectRadioLabel id={id} />
            </li>
          ))}
          {remaining > 0 && <li>and {remaining} more…</li>}
        </ul>
      )}
      <div className="flex gap-2">
        <Button size="sm" onClick={() => approve.mutate({ id: insight.id, options: {} })}>
          Keep placement (pin)
        </Button>
        <Button variant="outline" size="sm" onClick={() => dismiss.mutate(insight.id)}>
          Let Sync decide
        </Button>
      </div>
      {approve.isError && (
        <div className="mt-2 text-sm text-destructive">Couldn't apply — try again.</div>
      )}
    </div>
  );
}

// v0.20.6 (ADR-0031): one card per Collection Sync filed into, offering its name as a
// Tag on the members. Standalone rather than a CardShell variant for the same reason
// ImportPlacementCard is — both need their own Approve/Dismiss wording, and CardShell's
// Dismiss label is fixed. The dismiss wording matters here: it is not "not now", it
// writes a Tag opt-out per Object, so the button has to say something that survives
// being taken literally.
function CollectionTagCard({ insight, onNavigate }: { insight: Insight; onNavigate: (id: string) => void }) {
  const payload = insight.payload as CollectionTagPayload;
  const approve = useApproveInsight();
  const dismiss = useDismissInsight();
  const previewIds = payload.objectIds.slice(0, 3);
  const remaining = payload.objectIds.length - previewIds.length;
  const count = payload.objectIds.length;

  return (
    <div className={cn(settingsCard, "mb-4")}>
      <div className="mb-3 flex h-6 items-center justify-between">
        <span className="text-sm font-medium text-muted-foreground">{kindLabel.collection_tag}</span>
      </div>
      <div className="mb-2 text-base">
        Sync filed <strong className="font-medium">{count}</strong> item{count === 1 ? "" : "s"} into{" "}
        <strong className="font-medium">{payload.collectionName}</strong>. Tag {count === 1 ? "it" : "them"}{" "}
        <strong className="font-medium">{payload.collectionName.trim().toLowerCase()}</strong>?
      </div>
      {previewIds.length > 0 && (
        <ul className="m-0 mb-4 list-none p-0 text-sm leading-[19px] text-muted-foreground">
          {previewIds.map((id) => (
            <li key={id} className="cursor-pointer truncate underline-offset-2 hover:text-foreground hover:underline" onClick={() => onNavigate(id)}>
              <ObjectRadioLabel id={id} />
            </li>
          ))}
          {remaining > 0 && <li>and {remaining} more…</li>}
        </ul>
      )}
      <div className="flex gap-2">
        <Button size="sm" onClick={() => approve.mutate({ id: insight.id, options: {} })}>
          Add tag
        </Button>
        <Button variant="outline" size="sm" onClick={() => dismiss.mutate(insight.id)}>
          Never for these
        </Button>
      </div>
      {approve.isError && (
        <div className="mt-2 text-sm text-destructive">Couldn't apply — try again.</div>
      )}
    </div>
  );
}

/**
 * v0.30 (ADR-0045) — the empty feed, saying which kind of empty it is.
 *
 * The sentence this replaces was "No suggestions right now — Insights scans after
 * each Sync, or hit Refresh to scan now", and it had two readings the screen could
 * not distinguish: the scan ran and found nothing, or nothing has been scanned. It
 * asserted the first while the second was often true, which is worse than saying
 * nothing — Refresh is useless advice while the queue is the thing holding you up.
 *
 * The queue counts come from the same two queries the panel beside it uses, so the
 * sentence and the panel cannot disagree. Three states, in D5's precedence order:
 * broken, then waiting, then genuinely idle.
 */
function EmptyFeedReason() {
  const summary = useQueueSummary();
  const failed = useFailedJobs();

  const rows = summary.data ?? [];
  const active = rows
    .filter((r) => r.status === "running" || r.status === "pending")
    .reduce((n, r) => n + r.count, 0);
  const failedCount = failed.data?.length ?? 0;

  if (failedCount > 0) {
    return (
      <div className="text-base leading-[1.6] text-muted-foreground">
        No suggestions — and {failedCount} background job{failedCount === 1 ? "" : "s"}{" "}
        {failedCount === 1 ? "has" : "have"} failed, so some of this Vault was never
        processed. <span className="text-warn">Background work</span> has the reason and
        the retry.
      </div>
    );
  }

  if (active > 0) {
    return (
      <div className="text-base leading-[1.6] text-muted-foreground">
        Nothing to suggest yet — {active} item{active === 1 ? "" : "s"} still being
        processed. Insights can only suggest from work that has finished; Background work
        tracks it.
      </div>
    );
  }

  // The one case where the original sentence was true. Refresh is real advice here and
  // nowhere else, which is why it only appears here.
  return (
    <div className="text-base leading-[1.6] text-muted-foreground">
      No suggestions right now. Everything in this Vault has been processed — Insights
      scans after each Sync, or hit Refresh to scan now.
    </div>
  );
}

// Top-level Insights feed (v0.7 §5.3). Suggest-only: nothing here mutates an Object
// or tag except through an explicit approve action (ADR-0003, D2). Owns its own
// Inspector instance (same self-contained pattern as Board.tsx) so a card's preview
// can jump straight to the full Inspector without round-tripping through App.tsx.
export default function Insights({ filterObjectId }: { filterObjectId?: string | null }) {
  const insightsQ = useInsights();
  const rescan = useRescanInsights();
  const [inspectorId, setInspectorId] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const narrow = useNarrow(rootRef, THREE_COLUMNS_MIN);

  const involvesObject = (insight: Insight, objectId: string): boolean => {
    if (insight.kind === "duplicate") {
      return (insight.payload as DuplicatePayload).objectIds.includes(objectId);
    }
    if (insight.kind === "relationship_suggestion") {
      const p = insight.payload as RelationshipSuggestionPayload;
      return p.from === objectId || p.to === objectId;
    }
    if (insight.kind === "import_placement") {
      return (insight.payload as ImportPlacementPayload).objectIds.includes(objectId);
    }
    if (insight.kind === "collection_tag") {
      return (insight.payload as CollectionTagPayload).objectIds.includes(objectId);
    }
    return false;
  };

  const insights = (insightsQ.data ?? []).filter(
    (i) => !filterObjectId || involvesObject(i, filterObjectId),
  );

  return (
    <div ref={rootRef} className="flex h-full">
      <div className="min-w-0 flex-1 overflow-y-auto px-6 pt-7 pb-12">
        <div className="mx-auto max-w-160">
          <div className="mb-1 flex items-center justify-between">
            <h1 className="m-0 text-xl font-semibold">Insights</h1>
            <Button
              variant="outline"
              size="sm"
              disabled={rescan.isPending}
              onClick={() =>
                rescan.mutate(undefined, {
                  onSuccess: (n) =>
                    toast.success(
                      n === 0 ? "No new suggestions." : `${n} new suggestion${n === 1 ? "" : "s"}.`,
                    ),
                  onError: () => toast.error("Couldn't refresh Insights — try again."),
                })
              }
            >
              <RefreshCw className={rescan.isPending ? "animate-spin" : undefined} />
              {rescan.isPending ? "Scanning…" : "Refresh"}
            </Button>
          </div>
          <p className="mt-0 mb-6 text-base text-pretty text-muted-foreground">
            Suggestions only. Nothing changes until you approve one.
          </p>

          {insights.length === 0 ? (
            <EmptyFeedReason />
          ) : (
            insights.map((insight) => {
              switch (insight.kind) {
                case "duplicate":
                  return <DuplicateCard key={insight.id} insight={insight} onNavigate={setInspectorId} />;
                case "relationship_suggestion":
                  return <RelationshipCard key={insight.id} insight={insight} onNavigate={setInspectorId} />;
                case "tag_duplicate":
                  return <TagDuplicateCard key={insight.id} insight={insight} />;
                case "import_placement":
                  return <ImportPlacementCard key={insight.id} insight={insight} onNavigate={setInspectorId} />;
                case "collection_tag":
                  return <CollectionTagCard key={insight.id} insight={insight} onNavigate={setInspectorId} />;
                default:
                  return null; // collection_suggestion never fires this phase (out of scope)
              }
            })
          )}
        </div>
      </div>
      {/* v0.30 D1: beside the feed, not above it. The panel explains the feed's
          state, so it belongs adjacent to it — stacking it on top would push an
          already-empty feed further down, which is the bug this phase is fixing.
          D2's measurement: 1100px window − 68px rail − 280px here − 320px Inspector
          leaves the feed 432px, about 384px of content inside its `p-6`. Below that the
          panel hides while the Inspector is open (v0.40); it stays mounted, so its scroll
          position and a running Retry are there when it comes back. */}
      <div className={narrow && inspectorId !== null ? "hidden" : "contents"}>
        <BackgroundWorkPanel />
      </div>
      <AnimatedInspector
        open={inspectorId !== null}
        objectId={inspectorId}
        onClose={() => setInspectorId(null)}
        onNavigate={(peer) => setInspectorId(peer.id)}
      />
    </div>
  );
}
