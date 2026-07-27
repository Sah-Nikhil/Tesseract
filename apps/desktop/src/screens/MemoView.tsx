import { useState } from "react";
import { toast } from "sonner";
import { ArrowLeft, Copy, PanelRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { formatDuration } from "@tesseract/shared";
import { useAttachments, useObject } from "../lib/queries";
import { contentBlocks } from "../lib/tiptap";
import AudioPlayer from "../components/AudioPlayer";
import TypeIcon from "../components/TypeIcon";
import { AnimatedInspector } from "../components/Inspector";

/**
 * v0.18: a Voice Memo's own screen — the transcript, readable, next to the audio
 * it came from.
 *
 * Until now the desktop could do neither. A memo's transcript has been sitting in
 * `objects.content` since v0.12 (the phone writes it there, Tiptap-wrapped, and
 * pushes it) and the only desktop surface that ever showed it was a 120-character
 * card snippet — `snippetFor` returns "" for anything that isn't a note, so even
 * that was blank. Double-clicking a memo card fell through to `openPath`, handing
 * the file to the OS default player and leaving the app entirely.
 *
 * Deliberately read-only. The transcript is model output, so editing it is a real
 * want — but `content` is also what the embedding/FTS index is built from and what
 * the desktop enrichment pass reads, and NoteEditor's autosave would additionally
 * run `deriveTitle` over it (a memo's `source` is `capture_stream`, not `import`)
 * and overwrite the memo's title with its first transcript line 600ms after
 * opening. Making it editable is a phase, not a prop — see ROADMAP § v0.18.
 */
export default function MemoView({
  memoId,
  onBack,
  onOpenInsights,
}: {
  memoId: string;
  onBack: () => void;
  onOpenInsights?: (id: string) => void;
}) {
  const objectQ = useObject(memoId);
  const attachmentsQ = useAttachments(memoId);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [inspectorId, setInspectorId] = useState<string>(memoId);

  const memo = objectQ.data;
  const audio = (attachmentsQ.data ?? []).find((a) => a.mimeType?.startsWith("audio/"));

  if (!memo) {
    return (
      <div style={{ padding: 16, color: "var(--muted-foreground)" }}>
        {objectQ.isLoading ? "Loading memo…" : "This memo no longer exists."}
      </div>
    );
  }

  // Reachable for real: trash the memo from another surface while it's the open
  // screen, or follow a stale route after a purge. Same guard CustomCanvas keeps.
  if (memo.type !== "voice_memo") {
    return (
      <div style={{ padding: 16, color: "var(--muted-foreground)" }}>
        This Object is not a voice memo.
        <div>
          <Button variant="outline" size="sm" onClick={onBack} style={{ marginTop: 8 }}>
            <ArrowLeft /> Back
          </Button>
        </div>
      </div>
    );
  }

  const title = memo.title ?? memo.aiTitle ?? "Voice memo";
  const duration = formatDuration(memo.durationMs);
  const paragraphs = contentBlocks(memo.content, memo.contentFormat);
  const transcript = paragraphs.join("\n\n");

  const copyTranscript = () => {
    navigator.clipboard
      .writeText(transcript)
      .then(() => toast("Transcript copied"))
      .catch((e) => toast.error(`Couldn't copy: ${e}`));
  };

  return (
    <div style={{ display: "flex", height: "100vh" }}>
      <main style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column" }}>
        <header
          style={{
            display: "flex",
            alignItems: "center",
            gap: 10,
            padding: "8px 16px",
            borderBottom: "1px solid var(--border)",
          }}
        >
          <Button variant="outline" size="sm" onClick={onBack} title="Back">
            <ArrowLeft /> Back
          </Button>
          <TypeIcon type="voice_memo" size={15} color="var(--accent-text)" />
          <strong
            style={{
              fontSize: 14,
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
          >
            {title}
          </strong>
          <span style={{ fontSize: 12, color: "var(--muted-foreground)", whiteSpace: "nowrap" }}>
            {duration && `${duration} · `}
            {new Date(memo.createdAt).toLocaleString(undefined, {
              month: "short",
              day: "numeric",
              year: "numeric",
              hour: "numeric",
              minute: "2-digit",
            })}
          </span>
          <Button
            variant="ghost"
            size="icon-sm"
            title={inspectorOpen ? "Hide Inspector" : "Show Inspector"}
            aria-pressed={inspectorOpen}
            style={
              inspectorOpen
                ? { marginLeft: "auto", color: "var(--accent-text)", background: "var(--accent-subtle)" }
                : { marginLeft: "auto", color: "var(--muted-foreground)" }
            }
            onClick={() => {
              setInspectorId(memo.id);
              setInspectorOpen((o) => !o);
            }}
          >
            <PanelRight />
          </Button>
        </header>

        <div style={{ flex: 1, overflowY: "auto", padding: "16px 24px" }}>
          <div style={{ maxWidth: 760, margin: "0 auto", display: "flex", flexDirection: "column", gap: 20 }}>
            <div
              style={{
                border: "1px solid var(--border)",
                borderRadius: "var(--radius)",
                background: "var(--card)",
                padding: 12,
              }}
            >
              {audio ? (
                <AudioPlayer filePath={audio.filePath} fallbackMs={memo.durationMs} />
              ) : (
                <div style={{ fontSize: 12, color: "var(--muted-foreground)" }}>
                  {attachmentsQ.isLoading
                    ? "Loading audio…"
                    : "No audio synced for this memo yet — the phone pushes the recording on its next sync."}
                </div>
              )}
            </div>

            {/* v0.12's mold step (on-device) or the desktop enrichment pass wrote
                this; it's a different artefact from the transcript, so it gets its
                own block rather than being prepended to it. */}
            {memo.aiSummary && (
              <div>
                <div className="section-label" style={{ marginBottom: 6 }}>
                  Summary
                </div>
                <div style={{ fontSize: 13, lineHeight: 1.6, color: "var(--muted-foreground)" }}>
                  {memo.aiSummary}
                </div>
              </div>
            )}

            <div>
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  marginBottom: 6,
                }}
              >
                <span className="section-label">Transcript</span>
                {transcript && (
                  <Button variant="ghost" size="sm" onClick={copyTranscript} title="Copy transcript">
                    <Copy /> Copy
                  </Button>
                )}
              </div>
              {paragraphs.length > 0 ? (
                <div style={{ fontSize: 14, lineHeight: 1.7 }}>
                  {paragraphs.map((p, i) => (
                    <p key={i} style={{ margin: "0 0 12px" }}>
                      {p}
                    </p>
                  ))}
                </div>
              ) : (
                <div style={{ fontSize: 13, color: "var(--muted-foreground)" }}>
                  No transcript. Either the phone hasn't finished transcribing this memo yet, or
                  the recording produced nothing to transcribe.
                </div>
              )}
            </div>
          </div>
        </div>
      </main>

      <AnimatedInspector
        open={inspectorOpen}
        objectId={inspectorId}
        onClose={() => setInspectorOpen(false)}
        // Relationship/backlink rows swap the panel onto the peer rather than
        // navigating away — the memo stays the screen you're on.
        onNavigate={(peer) => setInspectorId(peer.id)}
        onOpenInsights={onOpenInsights}
      />
    </div>
  );
}
