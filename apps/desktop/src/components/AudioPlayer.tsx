import { useEffect, useRef, useState } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { Pause, Play, RotateCcw, RotateCw } from "lucide-react";
import { formatDuration } from "@tesseract/shared";
import "./audio-player.css";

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

export default function AudioPlayer({
  filePath,
  /**
   * `objects.duration_ms` (v0.16.1), used until the element reports its own.
   * Worth having: metadata for a file served over the asset protocol can take a
   * beat to arrive, and a total that pops in late reads as a broken recording.
   */
  fallbackMs = null,
}: {
  filePath: string;
  fallbackMs?: number | null;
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

  const cycleSpeed = () => setSpeed((s) => SPEEDS[(SPEEDS.indexOf(s) + 1) % SPEEDS.length]);

  return (
    <div className="audio-player">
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
        onTimeUpdate={(e) => setPositionMs(e.currentTarget.currentTime * 1000)}
        onPlay={(e) => {
          if (activeEl && activeEl !== e.currentTarget) activeEl.pause();
          activeEl = e.currentTarget;
          setPlaying(true);
        }}
        onPause={() => setPlaying(false)}
        onEnded={() => setPlaying(false)}
        onError={() => setFailed(true)}
      />

      <input
        className="ap-seek"
        type="range"
        min={0}
        max={totalMs ?? 1}
        step={100}
        value={seekable ? Math.min(positionMs, totalMs) : 0}
        disabled={!seekable || failed}
        aria-label="Seek"
        onChange={(e) => seekTo(Number(e.target.value))}
      />

      <div className="ap-row">
        <button
          className="ap-btn"
          onClick={() => seekTo(positionMs - SKIP_MS)}
          disabled={!seekable || failed}
          title="Back 10 seconds"
        >
          <RotateCcw size={14} />
        </button>
        <button
          className="ap-btn ap-play"
          onClick={toggle}
          disabled={failed}
          title={playing ? "Pause" : "Play"}
        >
          {playing ? <Pause size={15} /> : <Play size={15} />}
        </button>
        <button
          className="ap-btn"
          onClick={() => seekTo(positionMs + SKIP_MS)}
          disabled={!seekable || failed}
          title="Forward 10 seconds"
        >
          <RotateCw size={14} />
        </button>

        <span className="ap-time">
          {failed ? (
            "Couldn't play this file"
          ) : (
            <>
              {formatDuration(positionMs) ?? "0:00"}
              {totalMs != null && ` / ${formatDuration(totalMs)}`}
            </>
          )}
        </span>

        <button
          className="ap-btn ap-speed"
          onClick={cycleSpeed}
          disabled={failed}
          title="Playback speed"
        >
          {speed}×
        </button>
      </div>
    </div>
  );
}
