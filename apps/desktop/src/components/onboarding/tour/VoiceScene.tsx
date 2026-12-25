import { useState } from "react";
import { Ear, Mic } from "lucide-react";
import { SHOW_AS_HEARD, SHOW_CLEANED } from "@tesseract/shared";
import { Button } from "@/components/ui/button";
import { PlayAgain, SamplePlayer } from "./parts";
import { MEMO_CLEAN, MEMO_HEARD, MEMO_SUMMARY, MEMO_TITLE, WAVE } from "./sample";
import { useScript, type Beat } from "./useScript";

const WORDS = MEMO_CLEAN.split(" ").length;
const WRITE_FROM = 3900;
const WRITE_EACH = 65;

export function VoiceScene() {
  const [played, setPlayed] = useState(0);
  const [phase, setPhase] = useState<"recording" | "working" | "writing" | "done">("recording");
  const [words, setWords] = useState(0);
  const [heard, setHeard] = useState(false);
  const script = useScript(() => [
    [
      0,
      () => {
        setPlayed(0);
        setPhase("recording");
        setWords(0);
        setHeard(false);
      },
    ],
    ...WAVE.map((_, i): Beat => [200 + i * 48, () => setPlayed(i + 1)]),
    [3000, () => setPhase("working")],
    [WRITE_FROM, () => setPhase("writing")],
    ...Array.from({ length: WORDS }, (_, i): Beat => [WRITE_FROM + i * WRITE_EACH, () => setWords(i + 1)]),
    [WRITE_FROM + WORDS * WRITE_EACH + 450, () => setPhase("done")],
  ]);
  const done = phase === "done";
  return (
    <div className="onb-in absolute inset-0 overflow-y-auto px-8 pt-13 pb-6">
      <PlayAgain show={script.over} onClick={script.play} />
      <h3 className="m-0 mb-4 flex items-center gap-2.5 text-lg font-semibold">
        <Mic size={16} strokeWidth={1.75} className="shrink-0 text-accent-text" />
        <span key={done ? "titled" : "untitled"} className="onb-in">
          {done ? MEMO_TITLE : "Voice memo"}
        </span>
      </h3>
      <SamplePlayer played={played} recording={phase === "recording"} />
      <p role="status" className="mt-2.5 mb-0 h-5 text-sm text-muted-foreground">
        {phase === "recording" ? "Recording on your phone" : phase === "working" ? "Transcribing on this computer…" : ""}
      </p>
      {(phase === "writing" || done) && (
        <section className="onb-in mt-2">
          <div className="flex h-7 items-center justify-between">
            <span className="text-sm font-medium text-muted-foreground">Transcript</span>
            {done && (
              <Button variant="ghost" size="sm" className="-mr-2.5 text-muted-foreground" onClick={() => setHeard(!heard)}>
                <Ear /> {heard ? SHOW_CLEANED : SHOW_AS_HEARD}
              </Button>
            )}
          </div>
          <p className="mt-1.5 mb-0 text-base leading-relaxed">
            {(heard ? MEMO_HEARD : MEMO_CLEAN).split(" ").map((w, i) => (
              <span key={`${heard}-${i}`} className="onb-word" data-in={done || i < words ? "" : undefined}>
                {w}{" "}
              </span>
            ))}
          </p>
        </section>
      )}
      {done && (
        <section className="onb-in mt-5">
          <span className="text-sm font-medium text-muted-foreground">Summary</span>
          <p className="mt-1.5 mb-0 text-base leading-relaxed">{MEMO_SUMMARY}</p>
        </section>
      )}
    </div>
  );
}
