import type { FailedJob } from "./api";

/**
 * v0.40.4: a failed job's stored reason (`sync_jobs.last_error`), in plain words.
 *
 * The Background work panel printed every failed job with its full technical text, so four
 * recordings that failed the same way filled the panel four times. Failures are grouped by
 * reason now, and the reason has to be recognisable: the same failure carries a different
 * number, address or quote each time ("no speech found in the recording (2.9s …)").
 *
 * The words only name the failure. The original text is still shown under it, because that is
 * what makes a failure possible to look into (ADR-0030).
 */
export interface FailureReason {
  /** The same for every failure that belongs on one line. */
  key: string;
  label: string;
}

export interface FailureGroup extends FailureReason {
  jobs: FailedJob[];
}

/** A pre-v0.20.5 failure has no recorded reason. Say that rather than inventing one. */
export const REASON_NOT_RECORDED = "Reason not recorded — this job failed before Tesseract kept them.";

/** An unknown reason's own text can be a whole server log; one line of it names the failure. */
const LABEL_MAX = 120;

/**
 * The texts the Rust core writes, mostly in `jobs/mod.rs`, `ai/`, `models_host/` and
 * `link_preview.rs`. **The first match wins, so the order matters:** a model server that can't
 * start may quote "os error 2", which on its own means a missing file, and its address in an
 * error reads like a web page's.
 */
const RULES: [RegExp, string][] = [
  // These two quote someone else's words (what Whisper heard, a page's title), so they go first.
  [/^no speech found/i, "No speech in the recording"],
  [/answered with an error page/i, "The web page couldn't be opened"],
  // Before the local addresses below, which are how a model server is known.
  [/^fetching the page failed: https?:\/\/\S+ (returned \d{3}|redirected)/i, "The web page couldn't be opened"],

  // Model servers.
  [/\b(model|engine|slot)\b.*\bnot (installed|downloaded)\b/i, "An AI model isn't installed"],
  [
    /failed to spawn|exited before becoming ready|did not become ready|could not be watched|no local port available/i,
    "The AI model couldn't start",
  ],
  [/\bnot loaded\b|model was unloaded|(embedder|generative) gone/i, "The AI model wasn't loaded"],
  [/too large to process|input \(\d+ tokens\) is too large/i, "The text is too long for the AI model"],
  [
    /(llama|whisper|speech)-server|chat completion returned|chat response missing|returned non-JSON|embeddings? response|(captioning|generative) model failed|https?:\/\/(127\.0\.0\.1|localhost)[:/]/i,
    "The AI model failed",
  ],

  // Files.
  [/os error (112|28)\)|disk is full/i, "The disk is full"],
  [/os error [23]\)|cannot find the (file|path)|no such file|file is missing from the Vault/i, "The file is missing"],
  [
    /not been written to the Vault yet|not reached the desktop yet|no audio on the desktop/i,
    "The file hasn't reached the desktop",
  ],
  [
    /unrecognised audio container|unsupported audio codec|audio file (is empty|has no playable track|decoded to no frames)|error (reading|decoding) audio|the Opus stream|the decoder panicked|decoded to no audio|could not read the recording|^invalid audio/i,
    "The recording can't be read",
  ],
  [/no extractable text/i, "No text found in the file"],
  [/image embedding failed/i, "The image couldn't be processed"],
  [/^embedding failed/i, "The AI model failed"],

  // Link previews.
  [/bookmark (has|have) no URL/i, "The bookmark has no link"],
  [/refusing to preview/i, "The link isn't allowed to be previewed"],
  [
    /could not look up|has no address|error sending request|connection (refused|reset|closed)|timed out/i,
    "The website couldn't be reached",
  ],
  [/fetching the page failed|https?:\/\/\S+ (returned \d{3}|redirected)/i, "The web page couldn't be opened"],

  // The Vault itself.
  [/no longer exists/i, "The item no longer exists"],
  [
    /^(storing|queueing|reading the Object|starting the job|finishing the job)\b.* failed|database is locked|no Vault is open/i,
    "The Vault couldn't be read or saved",
  ],
];

export function failureReason(lastError: string | null): FailureReason {
  const text = lastError?.trim();
  if (!text) return { key: "none", label: REASON_NOT_RECORDED };
  const known = RULES.find(([pattern]) => pattern.test(text));
  if (known) return { key: `known:${known[1]}`, label: known[1] };
  const line = text.split(/\r?\n/, 1)[0].trim();
  return {
    // The whole text, not the line shown: two failures that only start alike are two failures.
    key: `text:${text}`,
    label: line.length > LABEL_MAX ? `${line.slice(0, LABEL_MAX - 1).trimEnd()}…` : line,
  };
}

/** One group per reason, the most common first. Equal counts keep the list's own order, which
 *  is newest failure first, and so do the jobs inside a group. */
export function groupFailures(failed: readonly FailedJob[]): FailureGroup[] {
  const groups = new Map<string, FailureGroup>();
  for (const job of failed) {
    const reason = failureReason(job.lastError);
    const group = groups.get(reason.key);
    if (group) group.jobs.push(job);
    else groups.set(reason.key, { ...reason, jobs: [job] });
  }
  return [...groups.values()].sort((a, b) => b.jobs.length - a.jobs.length);
}
