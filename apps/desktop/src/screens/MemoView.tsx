import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { ArrowLeft, Copy, PanelRight, Pencil } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  activeLineIndex,
  canSaveTranscript,
  formatDuration,
  markTerms,
  transcriptDraft,
  transcriptLines,
  type MatchTerm,
} from "@tesseract/shared";
import { useAttachments, useObject, useSetMemoTranscript } from "../lib/queries";
import { contentBlocks } from "../lib/tiptap";
import { cn, nativeControl } from "../lib/utils";
import AudioPlayer, { type AudioPlayerHandle } from "../components/AudioPlayer";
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
 * v0.18 kept it read-only: NoteEditor's autosave runs `deriveTitle` over any Object
 * whose `source` isn't `import` (a memo's is `capture_stream`) and would overwrite the
 * memo's title with its first transcript line 600ms after opening.
 *
 * v0.31.31: editable, through its own save path and never the note editor. Edit turns
 * the transcript into a plain text box (a blank line between paragraphs), Save sends it
 * to `set_memo_transcript`, which writes `content` only — the title is never touched —
 * and marks the transcript the user's (`transcriptBy: 'user'`). Nothing automatic
 * replaces that afterwards: not the desktop's own transcription, not a phone push
 * (ADR-0049). Save stays off until the words would really change. The AI title and
 * summary are made again from the edit, and its timings are cleared.
 *
 * v0.31.31 also: a memo with timings (ADR-0054) shows one line per Whisper segment — a
 * click plays from its start, the line playing is lit — and a memo opened from Search's
 * results marks the words its keyword half matched (`highlight`), scrolled into view.
 */
export default function MemoView({
  memoId,
  onBack,
  onOpenInsights,
  highlight,
}: {
  memoId: string;
  onBack: () => void;
  onOpenInsights?: (id: string) => void;
  /** v0.31.31: opened from Search's results, the words its keyword half matched here.
   *  Absent from every other surface, and for a result found only by meaning or a tag. */
  highlight?: MatchTerm[];
}) {
  const objectQ = useObject(memoId);
  const attachmentsQ = useAttachments(memoId);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [inspectorId, setInspectorId] = useState<string>(memoId);
  // v0.31.31: the edit in progress, or null while the transcript is only shown.
  const [draft, setDraft] = useState<string | null>(null);
  const saveTranscript = useSetMemoTranscript();
  // v0.31.31 (ADR-0054): the player a tapped line drives, and where it is.
  const player = useRef<AudioPlayerHandle>(null);
  const [positionMs, setPositionMs] = useState(0);
  // No line is lit until something has played or a line was clicked.
  const [heard, setHeard] = useState(false);
  const transcriptRef = useRef<HTMLDivElement>(null);
  const scrolledToMark = useRef(false);

  const memo = objectQ.data;
  const audio = (attachmentsQ.data ?? []).find((a) => a.mimeType?.startsWith("audio/"));

  // v0.31.31: opened from Search, bring the first marked word into view once.
  useEffect(() => {
    if (scrolledToMark.current || !highlight?.length || !memo) return;
    const first = transcriptRef.current?.querySelector("mark");
    if (!first) return;
    scrolledToMark.current = true;
    first.scrollIntoView({ block: "center" });
  }, [memo, highlight, attachmentsQ.data]);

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
  // v0.31.31: lines to tap only with audio to play and segments that are these words.
  const lines = audio ? transcriptLines(paragraphs, memo.transcriptSegments) : null;
  const playing = lines && heard ? activeLineIndex(lines, positionMs) : -1;

  const copyTranscript = () => {
    navigator.clipboard
      .writeText(transcript)
      .then(() => toast("Transcript copied"))
      .catch((e) => toast.error(`Couldn't copy: ${e}`));
  };

  const editing = draft !== null;
  const saveable = editing && canSaveTranscript(paragraphs, draft) && !saveTranscript.isPending;
  const saveEdit = async () => {
    if (draft === null || !saveable) return;
    try {
      await saveTranscript.mutateAsync({ id: memo.id, text: draft });
      setDraft(null);
      toast("Transcript saved");
    } catch (e) {
      // The edit stays in the box, so nothing typed is lost to a failed save.
      toast.error(`Couldn't save the transcript: ${String(e)}`);
    }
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
          <Button variant="ghost" size="sm" className="-ml-2 text-muted-foreground" onClick={onBack} title="Back">
            <ArrowLeft /> Back
          </Button>
          <TypeIcon type="voice_memo" size={15} color="var(--accent-text)" />
          <strong
            style={{
              fontSize: 13,
              fontWeight: "var(--font-weight-medium)",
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

        <div style={{ flex: 1, overflowY: "auto", padding: "28px 24px" }}>
          <div style={{ maxWidth: 720, margin: "0 auto", display: "flex", flexDirection: "column", gap: 22 }}>
            <div
              style={{
                border: "1px solid var(--border)",
                borderRadius: "var(--radius)",
                background: "var(--card)",
                padding: 12,
              }}
            >
              {audio ? (
                <AudioPlayer
                  filePath={audio.filePath}
                  fallbackMs={memo.durationMs}
                  handle={player}
                  onPosition={(ms) => {
                    setPositionMs(ms);
                    setHeard(true);
                  }}
                />
              ) : (
                <div style={{ fontSize: 12.5, color: "var(--muted-foreground)" }}>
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
                <div style={{ fontSize: 14, lineHeight: 1.6 }}>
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
                <span style={{ display: "flex", alignItems: "baseline", gap: 8 }}>
                  <span className="section-label">Transcript</span>
                  {memo.transcriptBy === "user" && (
                    <span
                      className="text-[11px] text-muted-foreground"
                      title="Your edit. Transcribing again on either device won't replace it."
                    >
                      Edited
                    </span>
                  )}
                </span>
                {editing ? (
                  <span style={{ display: "flex", gap: 6 }}>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => setDraft(null)}
                      disabled={saveTranscript.isPending}
                    >
                      Cancel
                    </Button>
                    <Button size="sm" onClick={() => void saveEdit()} disabled={!saveable}>
                      {saveTranscript.isPending ? "Saving…" : "Save"}
                    </Button>
                  </span>
                ) : (
                  transcript && (
                    <span style={{ display: "flex", gap: 6 }}>
                      <Button
                        variant="ghost"
                        size="sm"
                        className="-mr-1 text-muted-foreground"
                        onClick={() => setDraft(transcriptDraft(paragraphs))}
                        title="Correct the transcript. The memo's title stays as it is."
                      >
                        <Pencil /> Edit
                      </Button>
                      <Button variant="ghost" size="sm" className="-mr-2.5 text-muted-foreground" onClick={copyTranscript} title="Copy transcript">
                        <Copy /> Copy
                      </Button>
                    </span>
                  )
                )}
              </div>
              {editing ? (
                <textarea
                  aria-label="Transcript"
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Escape" && !saveTranscript.isPending) setDraft(null);
                    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) void saveEdit();
                  }}
                  autoFocus
                  rows={8}
                  className={cn(
                    nativeControl,
                    "field-sizing-content min-h-40 w-full resize-y px-3 py-2 font-sans",
                    "text-[14px] leading-relaxed",
                  )}
                />
              ) : lines ? (
                // v0.31.31 (ADR-0054): a click on a sentence plays from there, and the
                // one being played is lit. v0.31.35: the sentences run on as one paragraph,
                // not one block each, so the transcript still reads as prose.
                <p ref={transcriptRef} style={{ fontSize: 14, lineHeight: 1.7, margin: 0 }} data-testid="memo-lines">
                  {lines.map((l, i) => (
                    <span key={i}>
                      {i > 0 ? " " : null}
                      <span
                        role="button"
                        tabIndex={0}
                        onClick={() => player.current?.playFrom(l.startMs)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            player.current?.playFrom(l.startMs);
                          }
                        }}
                        title={`Play from ${formatDuration(l.startMs) ?? "0:00"}`}
                        aria-current={i === playing ? "true" : undefined}
                        className={cn(
                          "cursor-pointer rounded-sm box-decoration-clone",
                          i === playing ? "bg-accent-subtle" : "hover:bg-secondary",
                        )}
                      >
                        <Marked text={l.text} terms={highlight} />
                      </span>
                    </span>
                  ))}
                </p>
              ) : paragraphs.length > 0 ? (
                <div ref={transcriptRef} style={{ fontSize: 14, lineHeight: 1.7 }}>
                  {paragraphs.map((p, i) => (
                    <p key={i} style={{ margin: "0 0 12px" }}>
                      <Marked text={p} terms={highlight} />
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

/** v0.31.31: text with a search's matched words in `<mark>` (`markTerms`). */
function Marked({ text, terms }: { text: string; terms?: MatchTerm[] }) {
  if (!terms?.length) return <>{text}</>;
  return (
    <>
      {markTerms(text, terms).map((p, i) =>
        p.mark ? (
          <mark key={i} className="rounded-sm bg-primary/30 text-foreground">
            {p.text}
          </mark>
        ) : (
          <span key={i}>{p.text}</span>
        ),
      )}
    </>
  );
}
