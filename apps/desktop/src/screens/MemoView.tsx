import { useEffect, useRef, useState } from "react";
import { useNarrow } from "../lib/useNarrow";
import { toast } from "sonner";
import { ArrowLeft, Copy, Ear, PanelRight, Pencil, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  activeLineIndex,
  canSaveTranscript,
  formatDuration,
  FROZEN_SCRIPT_NOTE,
  heardTranscript,
  markTerms,
  BACK_TO_EDIT_ACTION,
  OFFER_ORIGINAL_ACTION,
  OFFER_ORIGINAL_NOTE,
  parseHindiScript,
  SHOW_AS_HEARD,
  SHOW_CLEANED,
  SHOWING_ORIGINAL_NOTE,
  STALE_ORIGINAL_NOTE,
  transcriptViewOffer,
  transcriptDraft,
  transcriptLines,
  type MatchTerm,
  answerSpellingAsk,
  SPELLING_KEPT,
  SPELLING_NO,
  SPELLING_YES,
  spellingQuestion,
  wrongScriptJobMessage,
} from "@tesseract/shared";
import * as api from "../lib/api";
import {
  useAttachments,
  useObject,
  useObjectFailedJobs,
  useSetMemoTranscript,
  useSetTranscriptView,
  useSettings,
  useTranscribeMemoAgain,
} from "../lib/queries";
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
  const [asHeard, setAsHeard] = useState(false);
  const saveTranscript = useSetMemoTranscript();
  // v0.37.1 round 6 (ADR-0060, 2026-12-13): corrections of the last save that look like
  // spelling fixes, asked about one by one; nothing is learned without a yes.
  const [asks, setAsks] = useState<api.LearnedSpelling[]>([]);
  // Round 7 (review S6): a Yes being stored; its buttons wait.
  const [answering, setAnswering] = useState(false);
  const retranscribe = useTranscribeMemoAgain();
  // v0.37.1 (the user's decision of 2026-12-16): a transcription that stayed in the wrong script
  // stored nothing; its failed job carries the message the memo shows ("Couldn't transcribe this
  // memo in Hindi."), with Transcribe again.
  const failedJobs = useObjectFailedJobs(memoId, 5000);
  // v0.37.1 round 3: the Hindi script, for the "Show the original Devanagari" offer.
  const settings = useSettings();
  const setView = useSetTranscriptView();
  // v0.31.31 (ADR-0054): the player a tapped line drives, and where it is.
  const player = useRef<AudioPlayerHandle>(null);
  // v0.40: with the Inspector open in a small window, the title keeps the header and the
  // date leaves it: the Inspector beside it shows the date.
  const mainRef = useRef<HTMLElement>(null);
  const headerNarrow = useNarrow(mainRef, 560);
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
      <div style={{ padding: "1rem", color: "var(--muted-foreground)" }}>
        {objectQ.isLoading ? "Loading memo…" : "This memo no longer exists."}
      </div>
    );
  }

  // Reachable for real: trash the memo from another surface while it's the open
  // screen, or follow a stale route after a purge. Same guard CustomCanvas keeps.
  if (memo.type !== "voice_memo") {
    return (
      <div style={{ padding: "1rem", color: "var(--muted-foreground)" }}>
        This Object is not a voice memo.
        <div>
          <Button variant="outline" size="sm" onClick={onBack} className="mt-2">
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

  // v0.40: the words as heard, beside the clean version of them. Looking changes nothing.
  const heardWords = heardTranscript(memo.transcriptOriginal, parseHindiScript(settings.data?.hindiScript), memo.transcriptBy);
  const showHeard = asHeard && heardWords !== null && draft === null;
  const copyTranscript = () => {
    navigator.clipboard
      .writeText(showHeard ? heardWords : transcript)
      .then(() => toast("Transcript copied"))
      .catch((e) => toast.error(`Couldn't copy: ${e}`));
  };

  const transcribeAgain = async () => {
    try {
      await retranscribe.mutateAsync(memo.id);
      toast("Transcribing again on this computer");
    } catch (e) {
      toast.error(`Couldn't transcribe it again: ${String(e)}`);
    }
  };

  const wrongScript = wrongScriptJobMessage(failedJobs.data);
  const editing = draft !== null;
  const saveable = editing && canSaveTranscript(paragraphs, draft) && !saveTranscript.isPending;
  // v0.37.1 round 4 (the user's decision of 2026-12-12): with Devanagari chosen, an edited Hindi
  // memo shows its kept edit or its original, by its synced view. Nothing is replaced, so no
  // confirmation.
  const offer = editing
    ? null
    : transcriptViewOffer(
        parseHindiScript(settings.data?.hindiScript),
        memo.transcriptOriginal ?? null,
        memo.transcriptBy,
        memo.transcriptView,
        paragraphs.join("\n"),
        memo.transcriptOriginalStale,
      );
  const chooseView = async (view: "edit" | "original") => {
    try {
      await setView.mutateAsync({ id: memo.id, view });
    } catch (e) {
      toast.error(`Couldn't switch the transcript: ${String(e)}`);
    }
  };
  // Round 7 (review S6): the question stays until the spelling is stored or the answer is No.
  const answerAsk = async (a: api.LearnedSpelling, keep: boolean) => {
    if (answering) return;
    setAnswering(true);
    const r = await answerSpellingAsk(asks, a, keep, (x) => api.learnSpelling(x.word, x.latin));
    setAsks(r.asks);
    setAnswering(false);
    if (r.error) toast.error(`Couldn't keep the spelling: ${r.error}`);
    if (r.kept) toast(SPELLING_KEPT);
  };
  const saveEdit = async () => {
    if (draft === null || !saveable) return;
    try {
      // Round 6: asked after the save, computed before it (while the memo shows its derived Latin).
      const suggestions = await api.memoSpellingSuggestions(memo.id, draft).catch(() => []);
      await saveTranscript.mutateAsync({ id: memo.id, text: draft });
      setDraft(null);
      setAsks(suggestions);
      toast("Transcript saved");
    } catch (e) {
      // The edit stays in the box, so nothing typed is lost to a failed save.
      toast.error(`Couldn't save the transcript: ${String(e)}`);
    }
  };

  return (
    <div style={{ display: "flex", height: "100vh" }}>
      <main ref={mainRef} style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column" }}>
        <header
          style={{
            display: "flex",
            alignItems: "center",
            gap: "0.625rem",
            height: "3rem",
            flexShrink: 0,
            padding: "0 1rem",
            borderBottom: "1px solid var(--border)",
          }}
        >
          <Button variant="ghost" size="sm" className="-ml-2 text-muted-foreground" onClick={onBack} title="Back">
            <ArrowLeft /> Back
          </Button>
          <TypeIcon type="voice_memo" size={16} color="var(--accent-text)" />
          <strong
            style={{
              fontSize: "var(--text-lg)",
              fontWeight: "var(--font-weight-medium)",
              minWidth: 0,
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
          >
            {title}
          </strong>
          {!headerNarrow && <span className="text-sm whitespace-nowrap text-muted-foreground">
            {duration && `${duration} · `}
            {new Date(memo.createdAt).toLocaleString(undefined, {
              month: "short",
              day: "numeric",
              year: "numeric",
              hour: "numeric",
              minute: "2-digit",
            })}
          </span>}
          <Button
            variant="ghost"
            size="icon-sm"
            title={inspectorOpen ? "Hide Inspector" : "Show Inspector"}
            aria-pressed={inspectorOpen}
            style={
              inspectorOpen
                ? { flexShrink: 0, marginLeft: "auto", color: "var(--accent-text)", background: "var(--accent-subtle)" }
                : { flexShrink: 0, marginLeft: "auto", color: "var(--muted-foreground)" }
            }
            onClick={() => {
              setInspectorId(memo.id);
              setInspectorOpen((o) => !o);
            }}
          >
            <PanelRight />
          </Button>
        </header>

        <div style={{ flex: 1, overflowY: "auto", padding: "1.75rem 1.5rem 3rem" }}>
          <div style={{ maxWidth: 720, margin: "0 auto", display: "flex", flexDirection: "column", gap: "1.5rem" }}>
            <div
              style={{
                border: "1px solid var(--border)",
                borderRadius: "var(--radius)",
                background: "var(--card)",
                padding: "1rem",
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
                <div style={{ fontSize: "var(--text-sm)", color: "var(--muted-foreground)" }}>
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
                <div className="section-label" style={{ marginBottom: "0.5rem" }}>
                  Summary
                </div>
                <div style={{ fontSize: "var(--text-base)", lineHeight: 1.6 }}>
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
                  marginBottom: "0.5rem",
                }}
              >
                <span style={{ display: "flex", alignItems: "baseline", gap: "0.5rem" }}>
                  <span className="section-label">Transcript</span>
                  {/* v0.37 (ADR-0058, 2026-12-08): the phone's engine stopped early. No title
                      or summary is made from these words until it is transcribed again or
                      kept (on the phone, or automatically after the Vault's threshold). */}
                  {memo.transcriptBy === "mobile_partial" && (
                    <span
                      className="text-sm text-warn"
                      title="The phone's transcription stopped early. No title is made from it until it is transcribed again or kept."
                    >
                      Incomplete
                    </span>
                  )}
                  {memo.transcriptBy === "user" && (
                    <span
                      className="text-sm text-muted-foreground"
                      title="Your edit. Transcribing again on either device won't replace it."
                    >
                      Edited
                    </span>
                  )}
                </span>
                {editing ? (
                  <span style={{ display: "flex", gap: "0.5rem" }}>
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
                    <span style={{ display: "flex", gap: "0.5rem" }}>
                      {memo.transcriptBy === "mobile_partial" && (
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => void transcribeAgain()}
                          disabled={retranscribe.isPending || !audio}
                          title={
                            audio
                              ? "Transcribe the recording again on this computer. The complete text replaces this."
                              : "The recording hasn't reached this computer yet."
                          }
                        >
                          <RotateCcw /> Transcribe again
                        </Button>
                      )}
                      {heardWords !== null && (
                        <Button
                          variant="ghost"
                          size="sm"
                          className="-mr-1 text-muted-foreground"
                          aria-pressed={showHeard}
                          onClick={() => setAsHeard((v) => !v)}
                          title={showHeard ? "Show the cleaned-up transcript." : "Show every word as it was heard."}
                        >
                          <Ear /> {showHeard ? SHOW_CLEANED : SHOW_AS_HEARD}
                        </Button>
                      )}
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
                    "text-base leading-relaxed",
                  )}
                />
              ) : showHeard ? (
                <p style={{ fontSize: "var(--text-base)", lineHeight: 1.7, margin: 0 }} data-testid="memo-heard">
                  {heardWords}
                </p>
              ) : lines ? (
                // v0.31.31 (ADR-0054): a click on a sentence plays from there, and the
                // one being played is lit. v0.31.35: the sentences run on as one paragraph,
                // not one block each, so the transcript still reads as prose.
                <p ref={transcriptRef} style={{ fontSize: "var(--text-base)", lineHeight: 1.7, margin: 0 }} data-testid="memo-lines">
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
                <div ref={transcriptRef} style={{ fontSize: "var(--text-base)", lineHeight: 1.7 }}>
                  {paragraphs.map((p, i) => (
                    <p key={i} style={{ margin: "0 0 0.75rem" }}>
                      <Marked text={p} terms={highlight} />
                    </p>
                  ))}
                </div>
              ) : wrongScript ? null : (
                <div style={{ fontSize: "var(--text-base)", color: "var(--muted-foreground)" }}>
                  No transcript. Either the phone hasn't finished transcribing this memo yet, or
                  the recording produced nothing to transcribe.
                </div>
              )}
              {wrongScript && !editing && (
                <p className="mt-2 flex items-center gap-2 text-base text-muted-foreground" data-testid="memo-wrong-script">
                  <span>{wrongScript}</span>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => void transcribeAgain()}
                    disabled={retranscribe.isPending || !audio}
                    title={
                      audio
                        ? "Transcribe the recording again on this computer."
                        : "The recording hasn't reached this computer yet."
                    }
                  >
                    <RotateCcw /> Transcribe again
                  </Button>
                </p>
              )}
              {asks.map((a) => (
                <p key={a.word} className="mt-2 flex items-center gap-2 text-base" data-testid="memo-spelling-ask">
                  <span>{spellingQuestion(a.word, a.latin)}</span>
                  <Button size="sm" disabled={answering} onClick={() => void answerAsk(a, true)}>
                    {SPELLING_YES}
                  </Button>
                  <Button variant="ghost" size="sm" disabled={answering} onClick={() => void answerAsk(a, false)}>
                    {SPELLING_NO}
                  </Button>
                </p>
              ))}
              {/* v0.37.1 (ADR-0060, 2026-12-10): an edited Hindi transcript no longer follows
                  the Hindi script setting; say so where the user would look for the change. */}
              {offer === "show-original" || offer === "back-to-edit" ? (
                <p className="mt-2 flex items-center gap-2 text-sm text-muted-foreground" data-testid="memo-offer-original">
                  <span>{offer === "show-original" ? OFFER_ORIGINAL_NOTE : SHOWING_ORIGINAL_NOTE}</span>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => void chooseView(offer === "show-original" ? "original" : "edit")}
                    disabled={setView.isPending}
                  >
                    {offer === "show-original" ? OFFER_ORIGINAL_ACTION : BACK_TO_EDIT_ACTION}
                  </Button>
                </p>
              ) : (
                offer === "frozen" ? (
                  <p className="mt-2 text-sm text-muted-foreground" data-testid="memo-script-frozen">
                    {FROZEN_SCRIPT_NOTE}
                  </p>
                ) : (
                  offer === "stale" && (
                    <p className="mt-2 text-sm text-muted-foreground" data-testid="memo-original-stale">
                      {STALE_ORIGINAL_NOTE}
                    </p>
                  )
                )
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
