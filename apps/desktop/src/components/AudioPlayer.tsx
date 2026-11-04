import { useEffect, useImperativeHandle, useRef, useState, type CSSProperties, type ReactNode, type Ref } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { AlertTriangle, Pause, Play, RotateCcw, RotateCw } from "lucide-react";
import { formatDuration } from "@tesseract/shared";
import { cn } from "../lib/utils";
// Trimmed to `.ap-seek` only — the seek bar keeps plain CSS, see the file's header.
import "./audio-player.css";

// v0.18 transport chrome, converted from audio-player.css. One layout for both
// hosts: it has to survive the 320px Inspector and the wide Memo View, so the seek
// bar gets its own full-width row and the transport sits under it, not beside it.
//
// `[&:hover:not(:disabled)]:` is deliberate rather than Tailwind's `not-disabled:`
// variant — it reproduces the old selector exactly, and a disabled transport that
// still lights up on hover is the failure this guards.
const apBtn =
  "inline-flex h-7 min-w-7 cursor-pointer items-center justify-center rounded-md border-none bg-transparent px-1.5 py-0 text-foreground transition-colors duration-100 disabled:cursor-default disabled:opacity-[0.45]";

// Hover is a branch, not a layer: `.ap-play:hover` set its own background and beat
// `.ap-btn:hover` on source order. Emitting both classes on the play button would
// leave that to tailwind-merge; splitting them means it isn't a question.
const apBtnHover = "[&:hover:not(:disabled)]:bg-accent";
const apPlay =
  "mx-0.5 size-8 rounded-full bg-primary text-primary-foreground [&:hover:not(:disabled)]:opacity-90";

/**
 * v0.18: the one audio transport in the desktop app — the Memo View's player and
 * the Inspector's audio section are the same component, for the same reason
 * `formatDuration` lives in `packages/shared`: two of them would drift.
 *
 * It replaces v0.16.1's bare `<audio controls>`. The native transport is fine for
 * "does this file play at all", but a voice memo is listened to, not sampled —
 * a scrub bar you can actually hit, ±10s, and a playback-rate control are the
 * three things that make a 6-minute memo reviewable. `convertFileSrc` is the same
 * asset-protocol mechanism image previews use (the Rust side has already resolved
 * the Vault-relative attachment path to an absolute one by the time it reaches us).
 */

/** A skip arrow with its distance inside it: bare circular arrows read as undo and redo. */
function SkipGlyph({ icon }: { icon: ReactNode }) {
  return (
    <span className="relative inline-flex">
      {icon}
      <span className="absolute inset-0 grid place-items-center pt-px text-[7.5px] font-medium">10</span>
    </span>
  );
}

const SPEEDS = [1, 1.25, 1.5, 2, 2.25] as const;
const SKIP_MS = 10_000;

/**
 * One memo plays at a time, app-wide. Not hypothetical: the Memo View shows a
 * player *and* can have the Inspector open beside it, whose audio section is a
 * second player on the same memo — without this, hitting play on both talks over
 * itself. Module-level rather than context for the same reason `lib/undo.ts` is:
 * this app has no central store, and the coordination is one variable.
 */
let activeEl: HTMLAudioElement | null = null;

/** v0.31.31: what the Memo View's transcript lines drive (ADR-0054). */
export interface AudioPlayerHandle {
  /** Jump to `ms` and play from there. */
  playFrom: (ms: number) => void;
}

export default function AudioPlayer({
  filePath,
  /**
   * `objects.duration_ms` (v0.16.1), used until the element reports its own.
   * Worth having: metadata for a file served over the asset protocol can take a
   * beat to arrive, and a total that pops in late reads as a broken recording.
   */
  fallbackMs = null,
  handle,
  onPosition,
}: {
  filePath: string;
  fallbackMs?: number | null;
  /** v0.31.31: lets a tapped transcript line move the playhead. */
  handle?: Ref<AudioPlayerHandle>;
  /** v0.31.31: the playhead, so the Memo View can light the line being played. */
  onPosition?: (ms: number) => void;
}) {
  const ref = useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = useState(false);
  const [positionMs, setPositionMs] = useState(0);
  const [mediaMs, setMediaMs] = useState<number | null>(null);
  const [speed, setSpeed] = useState<(typeof SPEEDS)[number]>(1);
  const [failed, setFailed] = useState(false);

  // A streamed source can report `Infinity`/NaN until it has fully loaded, which
  // would make the seek bar's max meaningless — fall back to the stored length.
  const totalMs = mediaMs ?? (fallbackMs != null && fallbackMs > 0 ? fallbackMs : null);
  const seekable = totalMs != null;

  // New memo (the Inspector reuses one mounted player across selections): drop
  // every piece of the old file's state, not just the source.
  useEffect(() => {
    setPlaying(false);
    setPositionMs(0);
    setMediaMs(null);
    setFailed(false);
  }, [filePath]);

  useEffect(() => {
    if (ref.current) ref.current.playbackRate = speed;
  }, [speed, filePath]);

  // Navigating away has to stop the audio. React removes the <audio> from the DOM,
  // but `activeEl` still holds a reference to it — a detached element that was
  // playing keeps playing, so the memo would follow you to the next screen.
  useEffect(() => {
    const el = ref.current;
    return () => {
      el?.pause();
      if (activeEl === el) activeEl = null;
    };
  }, []);

  const toggle = () => {
    const el = ref.current;
    if (!el || failed) return;
    if (playing) {
      el.pause();
      return;
    }
    // Pressing play on a finished memo should replay it, not no-op at the end.
    if (totalMs != null && positionMs >= totalMs - 250) el.currentTime = 0;
    void el.play().catch(() => setFailed(true));
  };

  const seekTo = (ms: number) => {
    const el = ref.current;
    if (!el || !seekable) return;
    const clamped = Math.max(0, Math.min(ms, totalMs));
    el.currentTime = clamped / 1000;
    setPositionMs(clamped);
  };

  // v0.31.31: a tapped line plays from its start. Not clamped to `totalMs`: the line's
  // time comes from the same recording, and an unknown total must not stop the jump.
  useImperativeHandle(
    handle,
    () => ({
      playFrom: (ms: number) => {
        const el = ref.current;
        const at = Math.max(0, ms);
        // The playhead (and the lit line) move at once, before the media catches up.
        setPositionMs(at);
        onPosition?.(at);
        if (!el || failed) return;
        el.currentTime = at / 1000;
        void el.play().catch(() => setFailed(true));
      },
    }),
    [failed, onPosition],
  );

  const cycleSpeed = () => setSpeed((s) => SPEEDS[(SPEEDS.indexOf(s) + 1) % SPEEDS.length]);

  return (
    <div className="flex w-full flex-col gap-1.5">
      <audio
        ref={ref}
        src={convertFileSrc(filePath)}
        preload="metadata"
        onLoadedMetadata={(e) => {
          const d = e.currentTarget.duration;
          if (Number.isFinite(d) && d > 0) setMediaMs(d * 1000);
        }}
        onDurationChange={(e) => {
          const d = e.currentTarget.duration;
          if (Number.isFinite(d) && d > 0) setMediaMs(d * 1000);
        }}
        onTimeUpdate={(e) => {
          const ms = e.currentTarget.currentTime * 1000;
          setPositionMs(ms);
          onPosition?.(ms);
        }}
        onPlay={(e) => {
          if (activeEl && activeEl !== e.currentTarget) activeEl.pause();
          activeEl = e.currentTarget;
          setPlaying(true);
        }}
        onPause={() => setPlaying(false)}
        onEnded={() => setPlaying(false)}
        onError={() => setFailed(true)}
      />

      {failed ? (
        <div className="flex items-center gap-2 py-0.5 text-[12.5px] text-warn">
          <AlertTriangle size={14} className="shrink-0" /> Couldn&apos;t play this file
        </div>
      ) : (
      <>
      <input
        className="ap-seek"
        style={{ "--p": `${seekable && totalMs ? (Math.min(positionMs, totalMs) / totalMs) * 100 : 0}%` } as CSSProperties}
        type="range"
        min={0}
        max={totalMs ?? 1}
        step={100}
        value={seekable ? Math.min(positionMs, totalMs) : 0}
        disabled={!seekable}
        aria-label="Seek"
        onChange={(e) => seekTo(Number(e.target.value))}
      />

      <div className="flex items-center gap-1">
        <button
          className={cn(apBtn, apBtnHover)}
          onClick={() => seekTo(positionMs - SKIP_MS)}
          disabled={!seekable}
          title="Back 10 seconds"
        >
          <SkipGlyph icon={<RotateCcw size={21} />} />
        </button>
        <button
          className={cn(apBtn, apPlay)}
          onClick={toggle}
          title={playing ? "Pause" : "Play"}
        >
          {playing ? <Pause size={15} /> : <Play size={15} />}
        </button>
        <button
          className={cn(apBtn, apBtnHover)}
          onClick={() => seekTo(positionMs + SKIP_MS)}
          disabled={!seekable}
          title="Forward 10 seconds"
        >
          <SkipGlyph icon={<RotateCw size={21} />} />
        </button>

        {/* flex-1 absorbs the slack, so the transport doesn't reflow as the digits
            change width; tabular-nums stops the digits themselves jittering. */}
        <span className="ml-1.5 flex-1 truncate text-[12px] tabular-nums text-muted-foreground">
          {formatDuration(positionMs) ?? "0:00"}
          {totalMs != null && ` / ${formatDuration(totalMs)}`}
        </span>

        <button
          // `.ap-speed` re-stated the colour after `.ap-btn` and won on source
          // order; here tailwind-merge resolves the two text-* utilities the same way.
          className={cn(apBtn, apBtnHover, "text-[12px] tabular-nums text-muted-foreground")}
          onClick={cycleSpeed}
          title="Playback speed"
        >
          {speed}×
        </button>
      </div>
      </>
      )}
    </div>
  );
}
