import { useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { THREE_COLUMNS_MIN, useNarrow } from "../lib/useNarrow";
import { ChevronDown, ChevronRight, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import type {
  ApproveInsightOptions,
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
import {
  defaultOpenKind,
  FIRST_ROWS,
  focusAfterRemoval,
  groupInsights,
  involvesObject,
  MORE_ROWS,
  rememberedGroups,
  similarityOf,
  type GroupKind,
  type InsightGroup,
} from "../lib/insightGroups";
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

/** What one suggestion is called, on its open card. The groups' names are in `insightGroups`. */
const kindLabel: Record<GroupKind, string> = {
  duplicate: "Possible duplicate",
  relationship_suggestion: "Related notes",
  tag_duplicate: "Duplicate tags",
  import_placement: "Imported folder",
  collection_tag: "Tag from a folder",
};

/** What an open card can do. The mutations live in the feed, not in the card: answering a card
 *  takes it off the screen at once, so a card could never show that its own answer failed. */
interface CardProps {
  insight: Insight;
  onNavigate: (id: string) => void;
  onApprove: (options: ApproveInsightOptions) => void;
  onDismiss: () => void;
}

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

function DuplicateCard({ insight, onNavigate, onApprove }: CardProps) {
  const payload = insight.payload as DuplicatePayload;
  const [a, b] = payload.objectIds;
  const [merging, setMerging] = useState(false);
  const [survivor, setSurvivor] = useState<string>(a);
  const objA = useObject(a);
  const objB = useObject(b);

  // Merge dialog default survivor = newer (D5.3), once both objects are loaded.
  const defaultSurvivor =
    objA.data && objB.data ? (objA.data.createdAt >= objB.data.createdAt ? a : b) : a;

  return (
    <>
      <div className="flex gap-4">
        <ObjectPreview objectId={a} onNavigate={onNavigate} />
        <ObjectPreview objectId={b} onNavigate={onNavigate} />
      </div>
      <div className="mt-3 mb-4 text-sm text-muted-foreground" title={`Compared in ${payload.space} space`}>
        {Math.round(payload.similarity * 100)}% similar
      </div>
      {!merging ? (
        <div className="flex gap-2">
          <Button size="sm" onClick={() => onApprove({ action: "link" })}>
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
            <Button size="sm" onClick={() => onApprove({ action: "merge", survivorId: survivor })}>
              Confirm merge
            </Button>
            <Button variant="outline" size="sm" onClick={() => setMerging(false)}>
              Cancel
            </Button>
          </div>
        </div>
      )}
    </>
  );
}

function ObjectRadioLabel({ id }: { id: string }) {
  const q = useObject(id);
  return <>{q.data ? objectLabel(q.data) : "…"}</>;
}

function RelationshipCard({ insight, onNavigate, onApprove }: CardProps) {
  const payload = insight.payload as RelationshipSuggestionPayload;
  const [type, setType] = useState<RelationshipType>(payload.suggestedType);

  return (
    <>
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
        <Button size="sm" onClick={() => onApprove({ type })}>
          Link
        </Button>
      </div>
    </>
  );
}

function useTagName() {
  const tagsQ = useAllTags();
  return (id: string) => tagsQ.data?.find((t) => t.id === id)?.name ?? id;
}

function TagDuplicateCard({ insight, onApprove }: CardProps) {
  const payload = insight.payload as TagDuplicatePayload;
  const [a, b] = payload.tagIds;
  const [survivor, setSurvivor] = useState(payload.defaultSurvivorId);
  const nameOf = useTagName();

  return (
    <>
      {[a, b].map((id) => (
        <label key={id} className="mb-2 flex items-center gap-2 text-base">
          <input type="radio" checked={survivor === id} onChange={() => setSurvivor(id)} />
          {nameOf(id)} <span className="text-sm text-muted-foreground">{payload.counts[id] ?? 0} uses</span>
        </label>
      ))}
      <Button size="sm" className="mt-2" onClick={() => onApprove({ survivorId: survivor })}>
        Merge tags
      </Button>
    </>
  );
}

// v0.13 D8: one card per imported folder-Collection per import batch (not per
// note — a 1000-note vault mustn't create 1000 cards). It has its own words for
// Approve and Dismiss, so both buttons are in the card (`OWN_DISMISS`).
function ImportPlacementCard({ insight, onNavigate, onApprove, onDismiss }: CardProps) {
  const payload = insight.payload as ImportPlacementPayload;
  const previewIds = payload.objectIds.slice(0, 3);
  const remaining = payload.objectIds.length - previewIds.length;

  return (
    <>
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
        <Button size="sm" onClick={() => onApprove({})}>
          Keep placement (pin)
        </Button>
        <Button variant="outline" size="sm" onClick={onDismiss}>
          Let Sync decide
        </Button>
      </div>
    </>
  );
}

// v0.20.6 (ADR-0031): one card per Collection Sync filed into, offering its name as a
// Tag on the members. Its own Approve/Dismiss wording, like ImportPlacementCard. The
// dismiss wording matters here: it is not "not now", it writes a Tag opt-out per Object,
// so the button has to say something that survives being taken literally.
function CollectionTagCard({ insight, onNavigate, onApprove, onDismiss }: CardProps) {
  const payload = insight.payload as CollectionTagPayload;
  const previewIds = payload.objectIds.slice(0, 3);
  const remaining = payload.objectIds.length - previewIds.length;
  const count = payload.objectIds.length;

  return (
    <>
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
        <Button size="sm" onClick={() => onApprove({})}>
          Add tag
        </Button>
        <Button variant="outline" size="sm" onClick={onDismiss}>
          Never for these
        </Button>
      </div>
    </>
  );
}

/** The kinds whose card carries its own Dismiss button, with its own words. */
const OWN_DISMISS: ReadonlySet<GroupKind> = new Set<GroupKind>(["import_placement", "collection_tag"]);

function CardBody(props: CardProps) {
  switch (props.insight.kind) {
    case "duplicate":
      return <DuplicateCard {...props} />;
    case "relationship_suggestion":
      return <RelationshipCard {...props} />;
    case "tag_duplicate":
      return <TagDuplicateCard {...props} />;
    case "import_placement":
      return <ImportPlacementCard {...props} />;
    case "collection_tag":
      return <CollectionTagCard {...props} />;
    default:
      return null; // collection_suggestion never fires this phase (out of scope)
  }
}

/** One Object's name in a row. The row asks for it, and only rows on screen are mounted, so a
 *  closed group of thirty asks for nothing. */
function ObjectName({ id }: { id: string }) {
  const q = useObject(id);
  const name = q.data ? objectLabel(q.data) : q.isPending ? "…" : "Missing item";
  return (
    <span className="truncate" title={name}>
      {name}
    </span>
  );
}

/** "A and B" on one line. Each name gives way only as far as it has to: a short name beside a
 *  long one stays whole. */
function Pair({ a, b }: { a: ReactNode; b: ReactNode }) {
  return (
    <span className="grid grid-cols-[minmax(0,max-content)_max-content_minmax(0,max-content)] gap-1.5">
      {a}
      <span className="text-muted-foreground">and</span>
      {b}
    </span>
  );
}

/** What a closed row says it is about. */
function RowSummary({ insight }: { insight: Insight }) {
  const nameOf = useTagName();
  switch (insight.kind) {
    case "duplicate": {
      const [a, b] = (insight.payload as DuplicatePayload).objectIds;
      return <Pair a={<ObjectName id={a} />} b={<ObjectName id={b} />} />;
    }
    case "relationship_suggestion": {
      const { from, to } = insight.payload as RelationshipSuggestionPayload;
      return <Pair a={<ObjectName id={from} />} b={<ObjectName id={to} />} />;
    }
    case "tag_duplicate": {
      const [a, b] = (insight.payload as TagDuplicatePayload).tagIds.map(nameOf);
      return <Pair a={<span className="truncate">{a}</span>} b={<span className="truncate">{b}</span>} />;
    }
    default: {
      const { objectIds, collectionName } = insight.payload as ImportPlacementPayload | CollectionTagPayload;
      const verb = insight.kind === "import_placement" ? "imported" : "filed";
      const text = `${objectIds.length} item${objectIds.length === 1 ? "" : "s"} ${verb} into ${collectionName}`;
      return (
        <span className="block truncate" title={text}>
          {text}
        </span>
      );
    }
  }
}

/** One suggestion: a line that opens into its card, in place. */
function InsightRow({
  insight,
  kind,
  open,
  alone,
  error,
  onToggle,
  ...actions
}: Omit<CardProps, "insight"> & {
  insight: Insight;
  kind: GroupKind;
  open: boolean;
  /** The only suggestion there is: shown open, with nothing to close. */
  alone?: boolean;
  error: string | null;
  onToggle: () => void;
}) {
  const id = useId();
  const similarity = similarityOf(insight);
  return (
    <div data-insight={insight.id} tabIndex={-1} className="px-4 py-2 outline-none">
      <div
        className={cn("flex items-center gap-3 text-base", !open && "cursor-pointer")}
        onClick={open ? undefined : onToggle}
      >
        <div id={`${id}-about`} className="min-w-0 flex-1">
          {open ? (
            <span className="text-sm font-medium text-muted-foreground">{kindLabel[kind]}</span>
          ) : (
            <RowSummary insight={insight} />
          )}
        </div>
        {!open && similarity !== null && (
          <span className="shrink-0 text-sm tabular-nums text-muted-foreground" title="How alike the two are">
            {Math.round(similarity * 100)}%
          </span>
        )}
        {open && !OWN_DISMISS.has(kind) && (
          <Button
            variant="ghost"
            size="sm"
            className={cn("font-normal text-muted-foreground", alone && "-mr-2.5")}
            onClick={actions.onDismiss}
          >
            Dismiss
          </Button>
        )}
        {/* One button for both states, so the keyboard stays on it when the card opens. */}
        {!alone && (
          <Button
            id={`${id}-toggle`}
            data-toggle
            variant="outline"
            size="sm"
            aria-expanded={open}
            aria-labelledby={`${id}-toggle ${id}-about`}
            onClick={(e) => {
              e.stopPropagation();
              onToggle();
            }}
          >
            {open ? "Close" : "Review"}
          </Button>
        )}
      </div>
      {open && (
        <div className="pt-2 pb-2">
          <CardBody insight={insight} {...actions} />
          {error && (
            <div role="alert" className="mt-2 text-sm text-destructive">
              {error}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** One kind of suggestion: a line with a count, opening to its first rows. */
function Group({
  group,
  open,
  expandedId,
  onToggle,
  row,
}: {
  group: InsightGroup;
  open: boolean;
  expandedId: string | null;
  onToggle: () => void;
  row: (insight: Insight, kind: GroupKind) => ReactNode;
}) {
  const [limit, setLimit] = useState(FIRST_ROWS);
  // A card that is open stays on screen even if a fresh scan sorts new rows above it.
  const shown = Math.max(limit, group.insights.findIndex((i) => i.id === expandedId) + 1);
  const left = group.insights.length - shown;
  const Icon = open ? ChevronDown : ChevronRight;
  return (
    <section className={cn(settingsCard, "mb-4 overflow-hidden p-0")}>
      <h2 className="m-0 text-base font-medium">
        <button
          type="button"
          data-group={group.kind}
          aria-expanded={open}
          className="flex w-full items-center gap-2 rounded-xl px-4 py-3 text-left outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:ring-inset"
          onClick={() => {
            // Closed and opened again, a group starts from its first rows.
            setLimit(FIRST_ROWS);
            onToggle();
          }}
        >
          <Icon size={16} className="shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1 truncate">{group.label}</span>
          <span className="shrink-0 font-normal tabular-nums text-muted-foreground">{group.insights.length}</span>
        </button>
      </h2>
      {open && (
        <ul className="m-0 list-none p-0">
          {group.insights.slice(0, shown).map((insight) => (
            <li key={insight.id} className="border-t border-border">
              {row(insight, group.kind)}
            </li>
          ))}
          {left > 0 && (
            <li className="border-t border-border px-4 py-2">
              <Button
                variant="ghost"
                size="sm"
                className="-ml-2.5 font-normal text-muted-foreground"
                onClick={() => setLimit(shown + MORE_ROWS)}
              >
                Show {Math.min(left, MORE_ROWS)} more
              </Button>
            </li>
          )}
        </ul>
      )}
    </section>
  );
}

/**
 * v0.40.4: the feed itself: one group per kind, one line per suggestion, one card open at a
 * time. It answers "what is needed from me" on one screen; the detail is a click away.
 */
function Feed({
  insights,
  filtered,
  onNavigate,
}: {
  insights: Insight[];
  /** Opened from one Object: everything about it is shown, whatever was closed before. */
  filtered: boolean;
  onNavigate: (id: string) => void;
}) {
  const approve = useApproveInsight();
  const dismiss = useDismissInsight();
  const groups = groupInsights(insights);
  const total = groups.reduce((n, g) => n + g.insights.length, 0);

  const [chosen, setChosen] = useState<ReadonlyMap<GroupKind, boolean>>(() =>
    filtered ? new Map() : new Map(rememberedGroups),
  );
  const [defaultKind, setDefaultKind] = useState<GroupKind | null>(null);
  const nextDefault = defaultOpenKind(defaultKind, groups);
  if (nextDefault !== defaultKind) setDefaultKind(nextDefault);
  const isOpen = (kind: GroupKind) => chosen.get(kind) ?? (filtered || kind === nextDefault);

  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [failure, setFailure] = useState<{ id: string; message: string } | null>(null);

  const toggleGroup = (group: InsightGroup) => {
    const open = !isOpen(group.kind);
    setChosen(new Map(chosen).set(group.kind, open));
    if (!filtered) rememberedGroups.set(group.kind, open);
    if (!open && group.insights.some((i) => i.id === expandedId)) setExpandedId(null);
  };

  // Answering a card removes it and the button that was pressed, which would drop the keyboard
  // back to the top of the page. It goes to what took the card's place instead.
  const rootRef = useRef<HTMLDivElement>(null);
  const answered = useRef<{ id: string; kind: GroupKind; index: number } | null>(null);
  useLayoutEffect(() => {
    const gone = answered.current;
    if (!gone || insights.some((i) => i.id === gone.id)) return;
    answered.current = null;
    if (document.activeElement && document.activeElement !== document.body) return;
    const target = focusAfterRemoval(groups, gone);
    const root = rootRef.current;
    if (!target || !root) return;
    if ("group" in target) {
      root.querySelector<HTMLElement>(`[data-group="${target.group}"]`)?.focus();
      return;
    }
    const row = root.querySelector<HTMLElement>(`[data-insight="${CSS.escape(target.row)}"]`);
    // The last suggestion left is open already and has no Review button: its card, then.
    (row?.querySelector<HTMLElement>("[data-toggle]") ?? row)?.focus();
  });

  const answer = async (insight: Insight, kind: GroupKind, run: () => Promise<unknown>) => {
    const index = groups.find((g) => g.kind === kind)?.insights.findIndex((i) => i.id === insight.id) ?? 0;
    answered.current = { id: insight.id, kind, index };
    setFailure(null);
    try {
      await run();
    } catch {
      // The queries hook has put the suggestion back. Open it again, saying why it is still here.
      answered.current = null;
      setChosen((m) => new Map(m).set(kind, true));
      setExpandedId(insight.id);
      setFailure({ id: insight.id, message: "Couldn't apply — try again." });
    }
  };

  const row = (insight: Insight, kind: GroupKind, alone = false) => (
    <InsightRow
      key={insight.id}
      insight={insight}
      kind={kind}
      alone={alone}
      open={alone || expandedId === insight.id}
      error={failure?.id === insight.id ? failure.message : null}
      onToggle={() => setExpandedId(expandedId === insight.id ? null : insight.id)}
      onNavigate={onNavigate}
      onApprove={(options) => void answer(insight, kind, () => approve.mutateAsync({ id: insight.id, options }))}
      onDismiss={() => void answer(insight, kind, () => dismiss.mutateAsync(insight.id))}
    />
  );

  // Here rather than beside the feed: answering the last suggestion must leave this mounted, or
  // an answer that fails would have nowhere to say so.
  if (total === 0) return <EmptyFeedReason />;

  return (
    <div ref={rootRef}>
      {total === 1 ? (
        <div className={cn(settingsCard, "p-0 py-2")}>{row(groups[0].insights[0], groups[0].kind, true)}</div>
      ) : (
        groups.map((group) => (
          <Group
            key={group.kind}
            group={group}
            open={isOpen(group.kind)}
            expandedId={expandedId}
            onToggle={() => toggleGroup(group)}
            row={row}
          />
        ))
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

  const insights = (insightsQ.data ?? []).filter(
    (i) => !filterObjectId || involvesObject(i, filterObjectId),
  );
  const total = groupInsights(insights).reduce((n, g) => n + g.insights.length, 0);

  return (
    <div ref={rootRef} className="flex h-full">
      <div className="min-w-0 flex-1 overflow-y-auto px-6 pt-7 pb-12">
        <div className="mx-auto max-w-160">
          <div className="mb-1 flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-baseline gap-2">
              <h1 className="m-0 text-xl font-semibold">Insights</h1>
              {total > 0 && (
                <span className="truncate text-base text-muted-foreground">
                  {total} {filterObjectId ? "about this item" : "to review"}
                </span>
              )}
            </div>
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

          {insightsQ.isPending ? (
            <div className="text-base text-muted-foreground">Loading…</div>
          ) : insightsQ.isError && !insightsQ.data ? (
            // Not `EmptyFeedReason`: that would call a feed that never loaded an empty one.
            <div className="text-base text-destructive">Couldn't load your suggestions — leave Insights and come back to try again.</div>
          ) : (
            // Keyed, so the whole feed and one Object's suggestions don't share what is open.
            <Feed
              key={filterObjectId ?? "all"}
              insights={insights}
              filtered={!!filterObjectId}
              onNavigate={setInspectorId}
            />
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
