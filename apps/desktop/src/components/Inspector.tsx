import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { ArrowLeft, ArrowRight, Lightbulb, Pin, X } from "lucide-react";
import { formatDuration } from "@tesseract/shared";
import type { Relationship, RelationshipType, TesseractObject } from "@tesseract/shared";
import { useQueryClient } from "@tanstack/react-query";
import {
  invalidateObjectViews,
  useAddTag,
  useAttachments,
  useCreateRelationship,
  useDeleteRelationship,
  useObject,
  useObjectHasPendingInsight,
  useObjectTags,
  useObjects,
  useRelationships,
  useRemoveTag,
  useUpdateRelationshipType,
} from "../lib/queries";
import * as api from "../lib/api";
import { setPinned as apiSetPinned } from "../lib/api";
import { objectLabel, searchObjects } from "../lib/search";
import AudioPlayer from "./AudioPlayer";

const RELATIONSHIP_TYPES: RelationshipType[] = [
  "relatedTo",
  "partOf",
  "blocks",
  "duplicateOf",
  "mentions",
];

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
    <div>
      <div className="section-label" style={{ marginBottom: 6 }}>
        Audio {duration && <span style={{ color: "var(--muted-foreground)" }}>· {duration}</span>}
      </div>
      {audio ? (
        <AudioPlayer filePath={audio.filePath} fallbackMs={object.durationMs} />
      ) : (
        <div style={{ fontSize: 12, color: "var(--muted-foreground)" }}>
          {attachmentsQ.isLoading ? "Loading…" : "No audio synced for this memo yet."}
        </div>
      )}
    </div>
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
    <div>
      <div className="section-label" style={{ marginBottom: 6 }}>
        Comment{saving && <span style={{ color: "var(--muted-foreground)" }}> · saving…</span>}
      </div>
      <textarea
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={save}
        placeholder="Your notes on this link…"
        rows={4}
        style={{
          width: "100%",
          boxSizing: "border-box",
          resize: "vertical",
          fontFamily: "inherit",
          fontSize: 13,
          lineHeight: 1.5,
        }}
      />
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
  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        gap: 6,
        padding: "4px 0",
        fontSize: 13,
      }}
    >
      <span
        title={direction === "out" ? "Outgoing" : "Incoming (backlink)"}
        style={{ display: "inline-flex", color: "var(--muted-foreground)" }}
      >
        {direction === "out" ? <ArrowRight size={13} /> : <ArrowLeft size={13} />}
      </span>
      <select
        value={rel.type}
        onChange={(e) => onRetype(e.target.value as RelationshipType)}
        style={{ fontSize: 11 }}
      >
        {RELATIONSHIP_TYPES.map((t) => (
          <option key={t} value={t}>
            {t}
          </option>
        ))}
      </select>
      <span
        onClick={() => onNavigate({ id: rel.peer.id, type: rel.peer.type })}
        style={{ flex: 1, cursor: "pointer", textDecoration: "underline", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
      >
        {rel.peer.title ?? rel.peer.aiTitle ?? "Untitled"}
      </span>
      <button
        onClick={onDelete}
        title="Remove relationship"
        style={{ fontSize: 11, display: "inline-flex", alignItems: "center" }}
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

  if (!object) {
    return (
      <aside className={inspectorAnim} data-state={state} onAnimationEnd={handleAnimEnd} style={inspectorStyle}>
        <div style={{ color: "var(--muted-foreground)", fontSize: 13 }}>Loading…</div>
      </aside>
    );
  }

  const togglePin = () =>
    void apiSetPinned(object.id, !object.pinned).then(() => objectQ.refetch());

  const handleAddTag = () => {
    const name = tagInput.trim();
    if (!name) return;
    // v0.19.4 (ADR-0024): tagging no longer pins, so the toast no longer claims it
    // does — that copy was the only warning the user got that curating tags had just
    // opted the Object out of Sync.
    addTag.mutate(name, { onSuccess: () => showToast("Tag added") });
    setTagInput("");
  };

  const linkResults: TesseractObject[] = linking
    ? searchObjects(allObjectsQ.data ?? [], linkQuery, { excludeId: object.id, limit: 8 })
    : [];

  return (
    <aside className={inspectorAnim} data-state={state} onAnimationEnd={handleAnimEnd} style={inspectorStyle}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <strong className="section-label">Inspector</strong>
        <button onClick={onClose} title="Close" style={{ display: "inline-flex", alignItems: "center" }}>
          <X size={13} />
        </button>
      </div>

      <div>
        <div
          style={{
            fontSize: 15,
            fontWeight: 600,
            wordBreak: "break-word",
            display: "flex",
            alignItems: "center",
            gap: 5,
          }}
        >
          {object.pinned && <Pin size={13} style={{ flexShrink: 0, color: "var(--accent-text)" }} />}
          <span>{object.title ?? object.aiTitle ?? "Untitled"}</span>
        </div>
        <div style={{ fontSize: 12, color: "var(--muted-foreground)", marginTop: 2 }}>
          {object.type}
          {/* v0.16.1: voice memos only — null for every other type, so nothing renders. */}
          {formatDuration(object.durationMs) && ` · ${formatDuration(object.durationMs)}`}
          {" · "}Created {fmtDate(object.createdAt)} · Modified {fmtDate(object.modifiedAt)}
        </div>
        <button onClick={togglePin} style={{ marginTop: 8 }}>
          {object.pinned ? "Un-pin (let Sync manage)" : "Pin (keep here)"}
        </button>
        {/* v0.19.4 (ADR-0024): filing and pinning are separate claims now, so the
            Inspector says which one is in force. Without this the two states are
            indistinguishable — the card sits in a box either way. */}
        {object.filedByUser && !object.pinned && (
          <div style={{ fontSize: 12, color: "var(--muted-foreground)", marginTop: 6 }}>
            Filed here by you — Sync won't move it, but still suggests tags.
          </div>
        )}
        {hasPendingInsight && onOpenInsights && (
          <button
            onClick={() => onOpenInsights(object.id)}
            style={{
              marginTop: 8,
              marginLeft: 8,
              color: "var(--accent-text)",
              display: "inline-flex",
              alignItems: "center",
              gap: 4,
            }}
          >
            <Lightbulb size={13} /> Suggestions available
          </button>
        )}
      </div>

      <AudioSection object={object} />

      <CommentSection
        object={object}
        onSaved={() => {
          void objectQ.refetch();
          // The card on whichever canvas is behind the panel renders the comment too.
          invalidateObjectViews(qc);
        }}
      />

      <div>
        <div className="section-label" style={{ marginBottom: 6 }}>Tags</div>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 4, marginBottom: 6 }}>
          {(tagsQ.data ?? []).map((t) => (
            <span
              key={t.id}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 4,
                background: "var(--secondary)",
                border: "1px solid var(--border)",
                borderRadius: 999,
                padding: "2px 8px",
                fontSize: 12,
              }}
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
                style={{ fontSize: 10, lineHeight: 1, display: "inline-flex", alignItems: "center" }}
              >
                <X size={10} />
              </button>
            </span>
          ))}
          {(tagsQ.data ?? []).length === 0 && (
            <span style={{ fontSize: 12, color: "var(--muted-foreground)" }}>No tags.</span>
          )}
        </div>
        <div style={{ display: "flex", gap: 4 }}>
          <input
            value={tagInput}
            onChange={(e) => setTagInput(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && handleAddTag()}
            placeholder="Add tag…"
            style={{ flex: 1, minWidth: 0 }}
          />
          <button onClick={handleAddTag}>Add</button>
        </div>
      </div>

      <div>
        <div className="section-label" style={{ marginBottom: 6 }}>Relationships</div>
        {(relQ.data?.outgoing ?? []).map((r) => (
          <RelRow
            key={r.id}
            rel={r}
            direction="out"
            onNavigate={onNavigate}
            onDelete={() => deleteRel.mutate(r.id)}
            onRetype={(type) => updateRelType.mutate({ id: r.id, type })}
          />
        ))}
        {(relQ.data?.outgoing.length ?? 0) === 0 && (
          <div style={{ fontSize: 12, color: "var(--muted-foreground)" }}>None.</div>
        )}

        <div className="section-label" style={{ marginTop: 12, marginBottom: 6 }}>Backlinks</div>
        {(relQ.data?.incoming ?? []).map((r) => (
          <RelRow
            key={r.id}
            rel={r}
            direction="in"
            onNavigate={onNavigate}
            onDelete={() => deleteRel.mutate(r.id)}
            onRetype={(type) => updateRelType.mutate({ id: r.id, type })}
          />
        ))}
        {(relQ.data?.incoming.length ?? 0) === 0 && (
          <div style={{ fontSize: 12, color: "var(--muted-foreground)" }}>None.</div>
        )}
      </div>

      <div>
        {!linking ? (
          <button onClick={() => setLinking(true)}>Link to…</button>
        ) : (
          <div style={{ border: "1px solid var(--border)", borderRadius: 10, padding: 8 }}>
            <input
              autoFocus
              value={linkQuery}
              onChange={(e) => setLinkQuery(e.target.value)}
              placeholder="Search objects…"
              style={{ width: "100%", marginBottom: 6, boxSizing: "border-box" }}
            />
            <select
              value={linkType}
              onChange={(e) => setLinkType(e.target.value as RelationshipType)}
              style={{ marginBottom: 6, width: "100%" }}
            >
              {RELATIONSHIP_TYPES.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>
            <div style={{ maxHeight: 160, overflowY: "auto" }}>
              {linkResults.map((o) => (
                <div
                  key={o.id}
                  onClick={() => {
                    createRel.mutate({
                      from: object.id,
                      to: o.id,
                      type: linkType,
                      origin: "manual_picker",
                    });
                    setLinking(false);
                    setLinkQuery("");
                  }}
                  style={{ padding: "4px 6px", cursor: "pointer", fontSize: 13 }}
                >
                  {objectLabel(o)}{" "}
                  <span style={{ color: "var(--muted-foreground)", fontSize: 11 }}>{o.type}</span>
                </div>
              ))}
              {linkResults.length === 0 && (
                <div style={{ fontSize: 12, color: "var(--muted-foreground)" }}>No matches.</div>
              )}
            </div>
            <button onClick={() => setLinking(false)} style={{ marginTop: 6 }}>
              Cancel
            </button>
          </div>
        )}
      </div>
    </aside>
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

const inspectorStyle: React.CSSProperties = {
  width: 320,
  flexShrink: 0,
  borderLeft: "1px solid var(--border)",
  padding: 16,
  overflowY: "auto",
  display: "flex",
  flexDirection: "column",
  gap: 16,
  height: "100vh",
  boxSizing: "border-box",
};
