import { useState } from "react";
import { RefreshCw } from "lucide-react";
import { toast } from "sonner";
import type {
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
  useInsights,
  useObject,
  useRescanInsights,
} from "../lib/queries";
import { RELATIONSHIP_TYPES, relationshipLabel } from "../lib/relationships";
import { objectLabel } from "../lib/search";
import { summarize } from "../lib/tiptap";
import { AnimatedInspector } from "../components/Inspector";
import { Button } from "../components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../components/ui/select";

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

const cardStyle: React.CSSProperties = {
  border: "1px solid var(--border)",
  borderRadius: 14,
  padding: 12,
  marginBottom: 12,
  background: "var(--card)",
};

const kindLabel: Record<string, string> = {
  duplicate: "Possible duplicate",
  relationship_suggestion: "Related notes",
  tag_duplicate: "Duplicate tags",
  import_placement: "Imported placement",
};

const previewBox: React.CSSProperties = {
  flex: 1,
  minWidth: 0,
  border: "1px solid var(--border)",
  borderRadius: 10,
  padding: 8,
};

function ObjectPreview({ objectId, onNavigate }: { objectId: string; onNavigate: (id: string) => void }) {
  const q = useObject(objectId);
  const o = q.data;
  if (!o) return <div style={previewBox}>Loading…</div>;
  return (
    <div style={previewBox}>
      <div
        style={{
          fontWeight: 600,
          fontSize: 13,
          cursor: "pointer",
          textDecoration: "underline",
          overflow: "hidden",
          textOverflow: "ellipsis",
          whiteSpace: "nowrap",
        }}
        onClick={() => onNavigate(o.id)}
      >
        {objectLabel(o)}
      </div>
      <div style={{ fontSize: 12, color: "var(--muted-foreground)", marginTop: 2, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
        {snippetOf(o) || <em>No preview</em>}
      </div>
      <div style={{ fontSize: 11, color: "var(--muted-foreground)", marginTop: 4 }}>
        {o.type} · Created {fmtDate(o.createdAt)} · Modified {fmtDate(o.modifiedAt)}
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
    <div style={cardStyle}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
        <span className="section-label">{kindLabel[kind] ?? kind}</span>
        <Button variant="ghost" size="xs" onClick={onDismiss}>
          Dismiss
        </Button>
      </div>
      {children}
      {error && <div style={{ color: "var(--destructive)", fontSize: 12, marginTop: 6 }}>{error}</div>}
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
      <div style={{ display: "flex", gap: 8 }}>
        <ObjectPreview objectId={a} onNavigate={onNavigate} />
        <ObjectPreview objectId={b} onNavigate={onNavigate} />
      </div>
      <div style={{ fontSize: 11, color: "var(--muted-foreground)", margin: "6px 0" }}>
        {Math.round(payload.similarity * 100)}% similar ({payload.space} space)
      </div>
      {!merging ? (
        <div style={{ display: "flex", gap: 6 }}>
          <Button size="sm" onClick={() => approve.mutate({ id: insight.id, options: { action: "link" } })}>
            Link as duplicates
          </Button>
          <Button variant="outline" size="sm" onClick={() => { setSurvivor(defaultSurvivor); setMerging(true); }}>
            Merge…
          </Button>
        </div>
      ) : (
        <div style={{ border: "1px solid var(--border)", borderRadius: 10, padding: 8 }}>
          <div style={{ fontSize: 12, marginBottom: 6 }}>Keep which one?</div>
          <label style={{ display: "block", fontSize: 12 }}>
            <input type="radio" checked={survivor === a} onChange={() => setSurvivor(a)} /> <ObjectRadioLabel id={a} />
          </label>
          <label style={{ display: "block", fontSize: 12 }}>
            <input type="radio" checked={survivor === b} onChange={() => setSurvivor(b)} /> <ObjectRadioLabel id={b} />
          </label>
          <div style={{ fontSize: 11, color: "var(--warn)", margin: "6px 0" }}>
            The other object moves to Trash (15 days to restore it if this was a mistake).
          </div>
          <div style={{ display: "flex", gap: 6 }}>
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
      <div style={{ display: "flex", gap: 8 }}>
        <ObjectPreview objectId={payload.from} onNavigate={onNavigate} />
        <ObjectPreview objectId={payload.to} onNavigate={onNavigate} />
      </div>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 4, margin: "6px 0" }}>
        {payload.evidence.map((e) => (
          <span
            key={e}
            style={{
              background: "var(--secondary)",
              border: "1px solid var(--border)",
              borderRadius: 999,
              padding: "2px 8px",
              fontSize: 11,
            }}
          >
            {e}
          </span>
        ))}
      </div>
      <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
        <Select value={type} onValueChange={(v) => setType(v as RelationshipType)}>
          <SelectTrigger size="sm" aria-label="Relationship type" className="text-xs">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {RELATIONSHIP_TYPES.map((t) => (
              <SelectItem key={t} value={t} className="text-xs">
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
        <label key={id} style={{ display: "block", fontSize: 13, marginBottom: 4 }}>
          <input type="radio" checked={survivor === id} onChange={() => setSurvivor(id)} />{" "}
          {nameOf(id)} <span style={{ color: "var(--muted-foreground)", fontSize: 11 }}>({payload.counts[id] ?? 0} uses)</span>
        </label>
      ))}
      <Button size="sm" onClick={() => approve.mutate({ id: insight.id, options: { survivorId: survivor } })}>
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
    <div style={cardStyle}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
        <span className="section-label">{kindLabel.import_placement}</span>
      </div>
      <div style={{ fontSize: 13, marginBottom: 6 }}>
        <strong>{payload.objectIds.length}</strong> note{payload.objectIds.length === 1 ? "" : "s"} imported into{" "}
        <strong>{payload.collectionName}</strong>
      </div>
      {previewIds.length > 0 && (
        <ul style={{ margin: "0 0 8px", paddingLeft: 18, fontSize: 12, color: "var(--muted-foreground)" }}>
          {previewIds.map((id) => (
            <li key={id} style={{ cursor: "pointer" }} onClick={() => onNavigate(id)}>
              <ObjectRadioLabel id={id} />
            </li>
          ))}
          {remaining > 0 && <li>and {remaining} more…</li>}
        </ul>
      )}
      <div style={{ display: "flex", gap: 6 }}>
        <Button size="sm" onClick={() => approve.mutate({ id: insight.id, options: {} })}>
          Keep placement (pin)
        </Button>
        <Button variant="outline" size="sm" onClick={() => dismiss.mutate(insight.id)}>
          Let Sync decide
        </Button>
      </div>
      {approve.isError && (
        <div style={{ color: "var(--destructive)", fontSize: 12, marginTop: 6 }}>Couldn't apply — try again.</div>
      )}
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
    return false;
  };

  const insights = (insightsQ.data ?? []).filter(
    (i) => !filterObjectId || involvesObject(i, filterObjectId),
  );

  return (
    <div style={{ display: "flex", height: "100%" }}>
      <div style={{ flex: 1, minWidth: 0, overflowY: "auto", padding: 24 }}>
        <div style={{ maxWidth: 640, margin: "0 auto" }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 4 }}>
            <h2 style={{ fontSize: 18 }}>Insights</h2>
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
          <p style={{ fontSize: 12, color: "var(--muted-foreground)", marginBottom: 16 }}>
            Suggestions only — nothing changes until you approve one.
          </p>

          {insights.length === 0 ? (
            <div style={{ fontSize: 13, color: "var(--muted-foreground)" }}>
              No suggestions right now — Insights scans after each Sync, or hit Refresh to scan now.
            </div>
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
                default:
                  return null; // collection_suggestion never fires this phase (out of scope)
              }
            })
          )}
        </div>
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
