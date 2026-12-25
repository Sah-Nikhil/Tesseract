import { useContext, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import {
  ArrowDownLeft,
  ArrowUpRight,
  Lightbulb,
  Link2,
  Pencil,
  Pin,
  PinOff,
  TriangleAlert,
  Waypoints,
  X,
} from "lucide-react";
import { formatDuration, UNTITLED_LABEL } from "@tesseract/shared";
import type { Relationship, RelationshipType, TesseractObject } from "@tesseract/shared";
import { useQueryClient } from "@tanstack/react-query";
import {
  invalidateObjectViews,
  useAddTag,
  useAttachments,
  useCreateRelationship,
  useDeleteRelationship,
  useObject,
  useObjectFailedJobs,
  useObjectHasPendingInsight,
  useObjectTags,
  useObjects,
  useRelationships,
  useRemoveTag,
  useUpdateObject,
  useUpdateRelationshipType,
} from "../lib/queries";
import * as api from "../lib/api";
import { setPinned as apiSetPinned } from "../lib/api";
import { objectLabel, searchObjects } from "../lib/search";
import { titleFor } from "../lib/objectTitle";
import AudioPlayer from "./AudioPlayer";
import TypeIcon from "./TypeIcon";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "./ui/select";
import { jobLabel } from "../lib/jobs";
import { ShowInGraphContext } from "../lib/showInGraph";
import { RELATIONSHIP_TYPES, relationshipLabel } from "../lib/relationships";
import { cn, nativeControl } from "../lib/utils";

// The five <SelectItem>s both dropdowns in this file offer. Identical in each, so
// they are built once — the difference between the two is only the trigger.
const relationshipItems = RELATIONSHIP_TYPES.map((t) => (
  <SelectItem key={t} value={t}>
    {relationshipLabel(t)}
  </SelectItem>
));

/* ------------------------------------------------------------------ panel kit

   The Inspector's own miniature layout system, modelled on t3code's
   `settingsLayout.tsx` (SettingsSection / SettingsRow) and scaled down one step
   because this is a 320px rail, not a 1024px settings page.

   The rule it encodes, and the reason the panel used to read as flat: a section
   is a *foreground-weight heading* with a count and an action beside it — not an
   11px uppercase micro-label. Uppercase muted labels give every level of the
   hierarchy the same visual weight, so nothing looks like a heading and nothing
   looks like a control. `.section-label` (global.css) is still right for the
   screens that use it as a column caption; it was wrong as this panel's only
   structural device. */

// A card is the panel's one unit of depth: border + card fill + hairline shadow.
// Everything else sits flat on the rail, so a card actually means something.
const panelCard = "rounded-xl border bg-card shadow-xs";

// Absent content is muted *and* smaller than real content — an empty state should
// not compete with a filled one for attention.
const emptyNote = "text-sm text-muted-foreground/70";

// Icon-only affordance small enough to sit inside a tag pill or a relationship row,
// where even Button's `icon-xs` (24px) would stretch the line.
const miniButton =
  "inline-flex items-center justify-center rounded-sm text-muted-foreground outline-none " +
  "transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50";

// Destructive affordances hide until the row is hovered (or the button itself is
// focused, so the keyboard path is unaffected). With four relationships on screen,
// always-on ✕ glyphs were most of the panel's visual noise.
//
// Only for a **full-width** row, where the hidden button still has its own column at
// the right edge and hiding it leaves no visible hole. A shrink-to-fit element (the tag
// pill) must NOT use this: `opacity-0` still occupies layout, so the pill renders with
// ~20px of dead space after the tag name. That was the first cut, and it looked broken.
const revealOnRowHover =
  "opacity-0 transition-opacity group-hover/row:opacity-100 focus-visible:opacity-100";

// SelectTrigger's height is variant-scoped (`data-[size=sm]:h-8`), which compiles to a
// two-class selector — a plain `h-7` in className loses on specificity and is silently
// dropped, leaving a 32px control next to a 28px Input. Override the *variant*, not the
// utility. Same story for the chevron: it ships a hardcoded `size-4`, so shrinking it
// needs `!` (twMerge can't reconcile classes on two different elements).
const triggerH7 = "data-[size=sm]:h-7 w-full rounded-lg py-0 [&>svg]:size-3.5!";

// A list row that is itself a target: bleeds into the panel's padding so the
// highlight reads as full-width, the way the reference sidebars do.
const listRow =
  "group/row -mx-2.5 flex items-center gap-2.5 rounded-lg px-2.5 py-2 transition-colors hover:bg-accent/60";

function Section({
  title,
  count,
  action,
  children,
}: {
  title: string;
  /** Rendered as a pill beside the heading. Pass only when a total is meaningful. */
  count?: number;
  /** Top-right slot — where a section's own verb lives (cf. "Folders  +"). */
  action?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section className="space-y-2.5">
      <div className="flex min-h-6 items-center gap-2">
        <h3 className="text-base font-medium">{title}</h3>
        {count !== undefined && count > 0 && (
          <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-muted px-1.5 text-xs font-medium text-muted-foreground tabular-nums">
            {count}
          </span>
        )}
        {action && <div className="ms-auto flex items-center">{action}</div>}
      </div>
      {children}
    </section>
  );
}

// Label left, value right — the properties-table shape. `tabular-nums` keeps the
// two dates' digits in the same columns, which is most of why it reads as a table.
function DetailRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3 px-3 py-2.5">
      <span className="shrink-0 text-sm text-muted-foreground">{label}</span>
      <span className="min-w-0 truncate text-sm font-medium tabular-nums">{children}</span>
    </div>
  );
}

function fmtDate(ts: number): string {
  return new Date(ts).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

/**
 * v0.16.1: playback for a Voice Memo's audio, the AAC copy the phone recorded and
 * pushed. Until then nothing on the desktop could play it — a double-click on the
 * card fell through to `openPath`, handing the file to the OS default player.
 *
 * v0.18: the bare `<audio controls>` became `<AudioPlayer>`, shared with the Memo
 * View so the two transports can't drift. The transcript itself is deliberately
 * NOT here — it doesn't belong in a 320px metadata rail; that's what the Memo
 * View is for.
 */
function AudioSection({ object }: { object: TesseractObject }) {
  const attachmentsQ = useAttachments(object.type === "voice_memo" ? object.id : null);
  if (object.type !== "voice_memo") return null;
  const audio = (attachmentsQ.data ?? []).find((a) => a.mimeType?.startsWith("audio/"));
  const duration = formatDuration(object.durationMs);
  return (
    <Section
      title="Audio"
      action={
        duration && <span className="text-xs text-muted-foreground tabular-nums">{duration}</span>
      }
    >
      {audio ? (
        <AudioPlayer filePath={audio.filePath} fallbackMs={object.durationMs} />
      ) : (
        <div className={emptyNote}>
          {attachmentsQ.isLoading ? "Loading…" : "No audio synced for this memo yet."}
        </div>
      )}
    </Section>
  );
}

/**
 * v0.18.2: a link's comment — your observation about the page, edited where you
 * already inspect the Object. It is `object_ext_bookmark.comment`, deliberately a
 * field of its own: v0.18.1 briefly stored it in `objects.title`, which conflated
 * "what this is called" with "what I think about it" and meant a rename destroyed
 * the remark.
 *
 * Saves on blur rather than per-keystroke — a comment is written in one go, and
 * every save bumps `modified_at` (it has to, so the phone pulls it), so debounced
 * autosave here would churn the sync cursor for no benefit.
 */
function CommentSection({ object, onSaved }: { object: TesseractObject; onSaved: () => void }) {
  const stored = object.extBookmark?.comment ?? "";
  const [draft, setDraft] = useState(stored);
  const [saving, setSaving] = useState(false);

  // Re-seed when the panel swaps to a different Object (the Inspector reuses one
  // mounted instance across selections) or when a sync pulls a newer comment.
  useEffect(() => {
    setDraft(stored);
  }, [object.id, stored]);

  if (object.type !== "bookmark" && object.type !== "website") return null;

  const save = () => {
    if (draft === stored) return;
    setSaving(true);
    void api
      .setBookmarkComment(object.id, draft.trim() || null)
      .then(onSaved)
      .catch((e) => toast.error(`Couldn't save comment: ${e}`))
      .finally(() => setSaving(false));
  };

  return (
    <Section
      title="Comment"
      action={saving && <span className="text-sm text-muted-foreground">Saving…</span>}
    >
      <textarea
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={save}
        placeholder="Your notes on this link…"
        rows={3}
        className={cn(
          nativeControl,
          // font-sans, not inherit: preflight gives a textarea `font: inherit`, but the
          // old inline `fontFamily: inherit` was doing that job explicitly. Naming the
          // token keeps it true if a parent ever sets a different family.
          //
          // field-sizing-content grows the box with the text instead of leaving four
          // empty rows under a one-line remark. Unsupported in WebKit (so macOS keeps
          // the fixed `rows` + resize handle) — a progressive enhancement, not a
          // dependency.
          "field-sizing-content min-h-16 w-full resize-y rounded-lg px-3 py-2 font-sans",
          "text-sm leading-relaxed placeholder:text-muted-foreground",
        )}
      />
    </Section>
  );
}

/**
 * The Object's name, renamable in place — double-click the title, or use the pencil
 * (double-click alone is invisible, and this panel is the only rename path for a
 * bookmark, image, pdf, task or contact).
 *
 * Writes `objects.title` and nothing else. That matters for a Bookmark: the display
 * chain is `title ?? aiTitle ?? content`, and v0.16.1's bug was a fetched og:title
 * landing in `title` and masking exactly this rename. Clearing the field writes
 * **null**, not `""`, so the Object falls back down that chain instead of displaying
 * as blank.
 *
 * `useUpdateObject` invalidates the object views, so the card behind the panel
 * re-titles immediately — the same reason `togglePin` had to stop using a bare
 * `refetch()`.
 */
function TitleField({ object, pinned }: { object: TesseractObject; pinned: boolean }) {
  const updateObject = useUpdateObject();
  const [editing, setEditing] = useState(false);
  // Seeded from `title ?? aiTitle`, deliberately not `?? content`: for a Bookmark with
  // no name yet, `content` is the raw URL, and pre-filling the box with it means the
  // first save freezes a URL into `title` where a real name should go.
  const stored = object.title ?? object.aiTitle ?? "";
  const [draft, setDraft] = useState(stored);

  // v0.31.1: with no name yet, show what every other screen shows (a bookmark's URL,
  // a note's first line, "Voice memo"), not "Untitled".
  const shown = stored || titleFor(object);

  const commit = () => {
    setEditing(false);
    const next = draft.trim();
    if (next === stored) return;
    updateObject.mutate(
      { id: object.id, patch: { title: next || null } },
      {
        onSuccess: () => {
          // A note's title is re-derived from its first line on every autosave
          // (`NoteEditor`'s `deriveTitle`, skipped only for imports), so a rename here
          // survives exactly until the next keystroke in the editor. Say so at the
          // moment it applies rather than letting it look like a lost save.
          if (object.type === "note" && object.source !== "import") {
            toast("Renamed · a note's title re-derives from its first line when you edit it");
          } else {
            toast(next ? "Renamed" : "Title cleared");
          }
        },
        onError: (e) => toast.error(`Couldn't rename: ${e}`),
      },
    );
  };

  if (editing) {
    return (
      <Input
        autoFocus
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onFocus={(e) => e.currentTarget.select()}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") commit();
          if (e.key === "Escape") {
            setDraft(stored);
            setEditing(false);
          }
        }}
        placeholder="Untitled"
        aria-label="Object title"
        className="h-7 rounded-lg text-lg font-semibold"
      />
    );
  }

  return (
    <div className="group/title flex items-start gap-1">
      <h2
        onDoubleClick={() => {
          setDraft(stored);
          setEditing(true);
        }}
        title={`${shown}\n\nDouble-click to rename`}
        className="line-clamp-3 flex-1 cursor-text rounded-sm text-lg leading-snug font-semibold tracking-[-0.015em] wrap-break-word"
      >
        {pinned && (
          <Pin size={11} className="mr-1 mb-px inline-block align-baseline text-accent-text" />
        )}
        {shown}
      </h2>
      <button
        onClick={() => {
          setDraft(stored);
          setEditing(true);
        }}
        title="Rename"
        aria-label="Rename"
        className={cn(
          miniButton,
          "mt-px size-4 shrink-0 opacity-0 transition-opacity",
          "group-hover/title:opacity-100 focus-visible:opacity-100",
        )}
      >
        <Pencil size={10} />
      </button>
    </div>
  );
}

function RelRow({
  rel,
  direction,
  onNavigate,
  onDelete,
  onRetype,
}: {
  rel: Relationship;
  direction: "out" | "in";
  onNavigate: (peer: { id: string; type: string }) => void;
  onDelete: () => void;
  onRetype: (type: RelationshipType) => void;
}) {
  const peerTitle = rel.peer.title ?? rel.peer.aiTitle ?? UNTITLED_LABEL[rel.peer.type];
  return (
    <div className={listRow}>
      <span
        title={direction === "out" ? "Outgoing" : "Incoming (backlink)"}
        className="grid size-6 shrink-0 place-items-center rounded-md bg-muted text-muted-foreground"
      >
        {direction === "out" ? <ArrowUpRight size={14} /> : <ArrowDownLeft size={14} />}
      </span>
      <div className="min-w-0 flex-1">
        <button
          onClick={() => onNavigate({ id: rel.peer.id, type: rel.peer.type })}
          title={peerTitle}
          className="block w-full truncate text-left text-base font-medium transition-colors hover:text-accent-text hover:underline"
        >
          {peerTitle}
        </button>
        {/* The type is data first and editable second, so this trigger wears no
            permanent frame — it gains one when the pointer enters the *row*, which is
            what keeps it discoverable without putting a bordered 60px control on every
            line. `h-auto` and the small text override SelectTrigger's h-8/text-sm;
            everything else (the themed popup, keyboard nav, the checkmark) is the
            vendored component's. */}
        <Select value={rel.type} onValueChange={(v) => onRetype(v as RelationshipType)}>
          <SelectTrigger
            size="sm"
            title="Change relationship type"
            aria-label="Relationship type"
            className={cn(
              // `data-[size=sm]:h-4` and `[&>svg]:size-3!`, not `h-4`/`size-3` —
              // see triggerH7 for why the plain utilities are dropped.
              "-ml-1 mt-0.5 gap-1 rounded-sm px-1 py-0 data-[size=sm]:h-4.5 [&>svg]:size-3!",
              "border-transparent bg-transparent text-sm text-muted-foreground shadow-none",
              "transition-colors group-hover/row:border-input hover:text-foreground",
              "dark:bg-transparent dark:hover:bg-transparent",
            )}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>{relationshipItems}</SelectContent>
        </Select>
      </div>
      <button
        onClick={onDelete}
        title="Remove relationship"
        aria-label={`Remove relationship to ${peerTitle}`}
        className={cn(miniButton, revealOnRowHover, "size-5 shrink-0")}
      >
        <X size={11} />
      </button>
    </div>
  );
}

// Presence wrapper: hosts pass `open` instead of conditionally mounting, so the
// panel survives long enough to play its slide-out. It also remembers the last
// objectId, so the content stays put during the exit even after the host has
// already cleared its selection (the `setInspectorId(null)` screens).
export function AnimatedInspector({
  open,
  objectId,
  onClose,
  onNavigate,
  onOpenInsights,
}: {
  open: boolean;
  objectId: string | null;
  onClose: () => void;
  onNavigate: (peer: { id: string; type: string }) => void;
  onOpenInsights?: (objectId: string) => void;
}) {
  const [mounted, setMounted] = useState(open);
  const lastId = useRef<string | null>(objectId);
  if (objectId) lastId.current = objectId;

  useEffect(() => {
    if (open) {
      setMounted(true);
      return;
    }
    // onAnimationEnd normally unmounts at ~200ms; this is the fallback for when the
    // exit animation never fires (e.g. prefers-reduced-motion) so it can't get stuck.
    const t = setTimeout(() => setMounted(false), 400);
    return () => clearTimeout(t);
  }, [open]);

  if (!mounted) return null;
  const id = objectId ?? lastId.current;
  if (!id) return null;

  return (
    <Inspector
      objectId={id}
      state={open ? "open" : "closed"}
      onExited={() => setMounted(false)}
      onClose={onClose}
      onNavigate={onNavigate}
      onOpenInsights={onOpenInsights}
    />
  );
}

// Right-side panel: metadata, tags, relationships/backlinks, "Link to..." (v0.6 §5.4).
// The "Backlinks panel" required by ROADMAP is the `incoming` section here.
export default function Inspector({
  objectId,
  onClose,
  onNavigate,
  onOpenInsights,
  state = "open",
  onExited,
}: {
  objectId: string;
  onClose: () => void;
  onNavigate: (peer: { id: string; type: string }) => void;
  onOpenInsights?: (objectId: string) => void;
  // Driven by <AnimatedInspector>: "closed" plays the slide-out, and onAnimationEnd
  // then fires onExited so the wrapper can unmount it once the exit finishes.
  state?: "open" | "closed";
  onExited?: () => void;
}) {
  const qc = useQueryClient();
  const objectQ = useObject(objectId);
  const relQ = useRelationships(objectId);
  const tagsQ = useObjectTags(objectId);
  const allObjectsQ = useObjects();
  const hasPendingInsight = useObjectHasPendingInsight(objectId);
  const failedJobs = useObjectFailedJobs(objectId);
  const showInGraph = useContext(ShowInGraphContext); // v0.42

  const createRel = useCreateRelationship(objectId);
  const deleteRel = useDeleteRelationship(objectId);
  const updateRelType = useUpdateRelationshipType(objectId);
  const addTag = useAddTag(objectId);
  const removeTag = useRemoveTag(objectId);

  const [tagInput, setTagInput] = useState("");
  const [linking, setLinking] = useState(false);
  const [linkQuery, setLinkQuery] = useState("");
  const [linkType, setLinkType] = useState<RelationshipType>("relatedTo");

  const object = objectQ.data;

  const showToast = (msg: string) => toast(msg);

  // Only the aside's own exit animation (not a bubbled child animation) unmounts it.
  const handleAnimEnd = (e: React.AnimationEvent<HTMLElement>) => {
    if (e.target === e.currentTarget && state === "closed") onExited?.();
  };

  const shell = (children: React.ReactNode) => (
    <aside
      aria-label="Inspector"
      className={cn(inspectorChrome, inspectorAnim)}
      data-state={state}
      onAnimationEnd={handleAnimEnd}
    >
      {children}
    </aside>
  );

  if (!object) {
    return shell(<div className="p-4 text-base text-muted-foreground">Loading…</div>);
  }

  // `invalidateObjectViews`, not `objectQ.refetch()`: pinning is one flag with several
  // renderings. `set_pinned` also writes `box_placed` (canvas.rs), which changes the
  // card's pin glyph, whether its box re-grids around it, and whether Sync's next pass
  // counts it — none of which live in this panel's `["object", id]` query. Refetching
  // only that left the Inbox card behind the panel showing the old state until its own
  // 15s poll caught up; every other pin entry point (Board's context menu, Folders)
  // has always invalidated broadly.
  const togglePin = () =>
    void apiSetPinned(object.id, !object.pinned).then(() => invalidateObjectViews(qc));

  const handleAddTag = () => {
    const name = tagInput.trim();
    if (!name) return;
    // v0.19.4 (ADR-0024): tagging no longer pins, so the toast no longer claims it
    // does — that copy was the only warning the user got that curating tags had just
    // opted the Object out of Sync.
    addTag.mutate(name, { onSuccess: () => showToast("Tag added") });
    setTagInput("");
  };

  const closeLinker = () => {
    setLinking(false);
    setLinkQuery("");
  };

  const linkResults: TesseractObject[] = linking
    ? searchObjects(allObjectsQ.data ?? [], linkQuery, { excludeId: object.id, limit: 8 })
    : [];

  const duration = formatDuration(object.durationMs);
  const tags = tagsQ.data ?? [];
  const outgoing = relQ.data?.outgoing ?? [];
  const incoming = relQ.data?.incoming ?? [];

  // v0.19.4 (ADR-0024): filing and pinning are separate claims, so the panel says
  // which one is in force — without this the two states are indistinguishable, since
  // the card sits in a box either way. Stated as one sentence under the control
  // rather than as a second notice below the button (t3code's SettingsRow shape:
  // the explanation belongs beside the switch, not inside its label).
  const pinExplainer = object.pinned
    ? "Pinned — Sync won't move this Object."
    : object.filedByUser
      ? "Filed here by you — Sync won't move it, but still suggests tags."
      : "Sync may re-file this Object.";

  return shell(
    <>
      {/* Identity stays put while the rest scrolls: at 320px the metadata below can
          easily outrun the viewport, and losing "which Object am I editing?" is how
          you retype a tag onto the wrong card. */}
      <header className="sticky top-0 z-10 flex items-start gap-2.5 border-b bg-background/95 px-4 py-3 backdrop-blur-sm">
        <span className="mt-px grid size-8 shrink-0 place-items-center rounded-lg border border-accent-border/60 bg-accent-subtle">
          <TypeIcon type={object.type} size={16} color="var(--accent-text)" />
        </span>
        <div className="min-w-0 flex-1">
          {/* Keyed by id: <AnimatedInspector> reuses one mounted Inspector across
              selections, so without this a half-typed rename would carry over to the
              next Object you click. */}
          <TitleField key={object.id} object={object} pinned={object.pinned} />
          <div className="mt-0.5 text-sm text-muted-foreground capitalize">
            {object.type.replace(/_/g, " ")}
            {/* v0.16.1: voice memos only — null for every other type. */}
            {duration && ` · ${duration}`}
          </div>
        </div>
        <Button
          variant="ghost"
          size="icon-xs"
          onClick={onClose}
          title="Close"
          aria-label="Close inspector"
          className="-mr-1 shrink-0"
        >
          <X size={13} />
        </Button>
      </header>

      <div className="flex flex-col gap-6 px-4 pt-4 pb-8">
        {/* v0.20.5: first, because it explains behaviour the rest of the panel would
            otherwise make look like a mystery — an Object whose embedding failed is
            invisible to Sync entirely (it INNER JOINs object_embeddings_text), so it
            gets no tags and lands in no Collection while appearing perfectly normal
            here. Absent for the overwhelming majority of Objects. */}
        {!!failedJobs.data?.length && (
          <div className={cn(panelCard, "border-warn/40 bg-warn/5 p-3")}>
            <div className="flex items-center gap-2 text-sm font-medium text-warn">
              <TriangleAlert size={16} /> Background work failed
            </div>
            <ul className="m-0 mt-2 list-none space-y-2 p-0">
              {failedJobs.data.map((j) => (
                <li key={j.id} className="text-sm leading-[1.45]">
                  <span className="text-muted-foreground">{jobLabel(j.jobType)}: </span>
                  {j.lastError ?? "reason not recorded"}
                </li>
              ))}
            </ul>
            <p className="m-0 mt-2 text-sm text-muted-foreground/80">
              Insights → Background work can retry these.
            </p>
          </div>
        )}

        {/* Dates and pinning share one card because they answer the same question —
            "what is the state of this Object?" — and a 320px rail cannot afford a
            heading over every two rows. */}
        <div className={cn(panelCard, "divide-y")}>
          <DetailRow label="Created">{fmtDate(object.createdAt)}</DetailRow>
          <DetailRow label="Modified">{fmtDate(object.modifiedAt)}</DetailRow>
          <div className="flex items-start justify-between gap-3 px-3 py-3">
            <div className="min-w-0 space-y-1">
              <div className="text-base font-medium">Pinning</div>
              <p className="text-sm leading-[1.45] text-muted-foreground/80">
                {pinExplainer}
              </p>
            </div>
            <Button
              variant={object.pinned ? "secondary" : "outline"}
              size="xs"
              onClick={togglePin}
              className="mt-px shrink-0"
            >
              {object.pinned ? <PinOff size={12} /> : <Pin size={12} />}
              {object.pinned ? "Un-pin" : "Pin"}
            </Button>
          </div>
        </div>

        {hasPendingInsight && onOpenInsights && (
          <Button
            variant="outline"
            size="sm"
            onClick={() => onOpenInsights(object.id)}
            className="w-full justify-start rounded-xl border-accent-border bg-accent-subtle text-sm text-accent-text hover:bg-accent-subtle/70 dark:bg-accent-subtle"
          >
            <Lightbulb size={13} /> Suggestions available
          </Button>
        )}

        <AudioSection object={object} />

        <CommentSection
          object={object}
          onSaved={() => {
            void objectQ.refetch();
            // The card on whichever canvas is behind the panel renders the comment too.
            invalidateObjectViews(qc);
          }}
        />

        <Section title="Tags" count={tags.length}>
          {tags.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {tags.map((t) => (
                <span
                  key={t.id}
                  className="group/tag inline-flex items-center h-6 gap-1 rounded-md border border-accent-border/60 bg-accent-subtle pr-1 pl-2 text-xs font-medium text-accent-text"
                >
                  {t.name}
                  <button
                    onClick={() =>
                      // v0.19.4 (ADR-0024): the removal is remembered so Sync can't
                      // re-add this tag to this Object — worth saying, because it is the
                      // one lasting effect of the click.
                      removeTag.mutate(t.id, {
                        onSuccess: () => showToast("Tag removed · won't be suggested again"),
                      })
                    }
                    title="Remove tag"
                    aria-label={`Remove tag ${t.name}`}
                    // Always present, just quiet — see revealOnRowHover's note for why
                    // a pill can't hide it. Muted → full on pill hover, so it stays
                    // legible as a target without reading as a row of ✕s.
                    className={cn(
                      "grid size-4 place-items-center rounded-full text-accent-text/50 outline-none",
                      "transition-colors group-hover/tag:text-accent-text/80",
                      "hover:bg-accent-border/60 hover:text-accent-text!",
                      "focus-visible:ring-[3px] focus-visible:ring-ring/50",
                    )}
                  >
                    <X size={12} />
                  </button>
                </span>
              ))}
            </div>
          )}
          <div className="flex gap-2">
            <Input
              value={tagInput}
              onChange={(e) => setTagInput(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && handleAddTag()}
              placeholder={tags.length ? "Add tag…" : "No tags yet — add one…"}
              className="h-7 flex-1 rounded-lg text-sm"
            />
            <Button size="xs" onClick={handleAddTag} className="h-7 px-2.5">
              Add
            </Button>
          </div>
        </Section>

        <Section
          title="Relationships"
          count={outgoing.length}
          action={
            !linking && (
              <>
                {showInGraph && (
                  <Button
                    variant="ghost"
                    size="xs"
                    onClick={() => showInGraph(object.id)}
                    title="See what this is linked to"
                    className="text-muted-foreground hover:text-foreground"
                  >
                    <Waypoints size={12} /> Show in Graph
                  </Button>
                )}
                <Button
                  variant="ghost"
                  size="xs"
                  onClick={() => setLinking(true)}
                  title="Link to another Object"
                  className="-mr-1.5 text-muted-foreground hover:text-foreground"
                >
                  <Link2 size={12} /> Link
                </Button>
              </>
            )
          }
        >
          {/* The picker opens under its own section heading rather than at the bottom
              of the panel, so the verb and its result are in the same place. */}
          {linking && (
            <div className={cn(panelCard, "space-y-2 p-2 shadow-md")}>
              <Input
                autoFocus
                value={linkQuery}
                onChange={(e) => setLinkQuery(e.target.value)}
                onKeyDown={(e) => e.key === "Escape" && closeLinker()}
                placeholder="Search objects…"
                className="h-7 rounded-lg text-sm"
              />
              <Select value={linkType} onValueChange={(v) => setLinkType(v as RelationshipType)}>
                <SelectTrigger size="sm" aria-label="Relationship type" className={triggerH7}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>{relationshipItems}</SelectContent>
              </Select>
              <div className="max-h-44 overflow-y-auto">
                {linkResults.map((o) => (
                  <button
                    key={o.id}
                    onClick={() => {
                      createRel.mutate({
                        from: object.id,
                        to: o.id,
                        type: linkType,
                        origin: "manual_picker",
                      });
                      closeLinker();
                    }}
                    className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-accent"
                  >
                    <TypeIcon type={o.type} size={16} />
                    <span className="min-w-0 flex-1 truncate text-sm">{objectLabel(o)}</span>
                    <span className="shrink-0 text-sm text-muted-foreground capitalize">
                      {o.type.replace(/_/g, " ")}
                    </span>
                  </button>
                ))}
                {linkResults.length === 0 && (
                  <div className={cn(emptyNote, "px-2 py-1.5")}>
                    {linkQuery ? "No matches." : "Type to search."}
                  </div>
                )}
              </div>
              <Button variant="ghost" size="xs" onClick={closeLinker} className="h-7 w-full">
                Cancel
              </Button>
            </div>
          )}

          {outgoing.map((r) => (
            <RelRow
              key={r.id}
              rel={r}
              direction="out"
              onNavigate={onNavigate}
              onDelete={() => deleteRel.mutate(r.id)}
              onRetype={(type) => updateRelType.mutate({ id: r.id, type })}
            />
          ))}
          {outgoing.length === 0 && !linking && (
            <div className={emptyNote}>Not linked to anything yet.</div>
          )}
        </Section>

        <Section title="Backlinks" count={incoming.length}>
          {incoming.map((r) => (
            <RelRow
              key={r.id}
              rel={r}
              direction="in"
              onNavigate={onNavigate}
              onDelete={() => deleteRel.mutate(r.id)}
              onRetype={(type) => updateRelType.mutate({ id: r.id, type })}
            />
          ))}
          {incoming.length === 0 && <div className={emptyNote}>Nothing links here.</div>}
        </Section>
      </div>
    </>,
  );
}

// Panel kept inline (no portal); tw-animate-css slides + fades it in from the right
// edge on open and back out on close — the Sheet-style entrance/exit the user asked
// for, without the modal overlay/backdrop a real Sheet would impose on all 6 hosts.
// The off-screen overshoot is masked by App.tsx's root overflow:hidden.
const inspectorAnim =
  "duration-200 ease-out " +
  "data-[state=open]:animate-in data-[state=open]:fade-in data-[state=open]:slide-in-from-right-4 " +
  "data-[state=closed]:animate-out data-[state=closed]:fade-out data-[state=closed]:slide-out-to-right-4";

// w-80 is the 320px the AudioSection comment calls "a 320px metadata rail" — keep the
// two in step. h-screen + overflow-y-auto makes the panel scroll independently of the
// screen behind it, which is why it is a fixed height and not h-full.
//
// No padding here: the header is sticky and full-bleed, so padding lives on the
// header and the scrolling body separately.
const inspectorChrome =
  "flex h-screen w-80 shrink-0 flex-col overflow-y-auto border-l bg-background";
