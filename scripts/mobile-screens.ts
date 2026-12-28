#!/usr/bin/env bun
/**
 * Drives the installed Android build over ADB and captures one PNG per surface.
 *
 * This is the mobile half of the visual layer, and it is a **different kind of
 * artifact from the desktop's**. `apps/desktop/tests/visual` renders a fixture Vault
 * in a browser and diffs the result against a committed baseline: deterministic, and
 * it fails a build. This one photographs the real app on the real phone, holding the
 * real Vault, and nothing compares the output to anything. There is no emulator in
 * CI and mobile's DB/API/sync layers are outside the jest suite by policy, so a
 * screenshot from here is evidence a human looks at — the same standing as a line in
 * `docs/records/mobile_test.md`, which is where a mobile claim actually gets settled.
 *
 *   bun run screens:mobile                 # every shot, into the default folder
 *   bun run screens:mobile -- --only search,settings
 *   bun run screens:mobile -- --video      # also record a tour of the same route
 *   bun run screens:mobile -- --out C:/tmp/shots
 *
 * Navigation goes through the `tesseract://` deep-link scheme wherever a route has
 * one (AndroidManifest's VIEW filter, app.json's `scheme`), and falls back to tapping
 * a node found by its accessibility label. Taps are resolved from a live
 * `uiautomator dump` rather than hardcoded coordinates: this phone is 1080x2392 at
 * density 420 with a 375 override, and a fixed pixel would be wrong on the next one.
 */

import { inputTextCommand } from "./lib/adb-input-text";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { deflateSync } from "node:zlib";

const HELP = `
Usage: bun run screens:mobile [-- <options>]

  --out <dir>        Where the PNGs land (default screenshots/mobile/)
  --serial <id>      Target a specific adb device (default: the only one attached)
  --only <a,b,c>     Capture just these shots
  --list             Print the shot names and exit
  --video            Also record an mp4 walking the same route
  --no-shots         With --video, record only; skip the stills
  --keyword-query    Word to type in keyword mode (default "scholarship")
  --semantic-query   Phrase to type in semantic mode (default "funding to study abroad")
  --keep-awake       Leave the screen-on setting changed (default: restore it)
  --package <id>     The installed app to drive (default com.v3sper.tesseract; a
                     test build is com.v3sper.tesseract.test)
  --fixture          For UI reviews: drive only the test app, built with the invented
                     Vault. Clears that app first, follows the phone safety rules in
                     docs/ops/paired-test-runs.md, and crops the status bar out of
                     every shot so no notification icon leaves the phone.
  --theme <t>        With --fixture: light or dark. Light shots get a "-light" suffix.
`.trim();

// --- argument parsing ------------------------------------------------------

const argv = process.argv.slice(2);
const flag = (name: string): boolean => argv.includes(`--${name}`);
const value = (name: string): string | null => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && i + 1 < argv.length ? argv[i + 1] : null;
};

// A test build only changes the application id; its classes keep the
// `com.v3sper.tesseract` namespace, so the Activity is named in full rather than as
// `.MainActivity`, which would resolve against the test id and name a class that does
// not exist.
const FIXTURE = flag("fixture");
const PACKAGE = value("package") ?? (FIXTURE ? "com.v3sper.tesseract.test" : "com.v3sper.tesseract");
const THEME = value("theme");
// This mode clears the app's data, and the shots go to outside review models.
if (FIXTURE && PACKAGE !== "com.v3sper.tesseract.test") {
  console.error("--fixture only ever drives com.v3sper.tesseract.test.");
  process.exit(1);
}
// A screen recording can't be cropped before it reaches this PC, and a notification during
// the tour would be in it.
if (FIXTURE && flag("video")) {
  console.error("--fixture can't record video: the shots go to outside review models.");
  process.exit(1);
}
const ACTIVITY = `${PACKAGE}/com.v3sper.tesseract.MainActivity`;

if (flag("help")) {
  console.log(HELP);
  process.exit(0);
}

const SERIAL = value("serial");
// The repo root's `screenshots/mobile`, beside the desktop set. These are artifacts of
// the project rather than source belonging to `apps/mobile`, and keeping both halves in
// one place is what makes them browsable as one thing.
const OUT_DIR = value("out") ?? join(import.meta.dir, "..", "screenshots", "mobile");
const ONLY = value("only")?.split(",").map((s) => s.trim()).filter(Boolean) ?? null;

// --- adb -------------------------------------------------------------------

function adb(args: string[], opts: { binary?: boolean } = {}) {
  const full = SERIAL ? ["-s", SERIAL, ...args] : args;
  const proc = Bun.spawnSync(["adb", ...full], { stdout: "pipe", stderr: "pipe" });
  if (proc.exitCode !== 0) {
    const err = Buffer.from(proc.stderr).toString("utf-8").trim();
    throw new Error(`adb ${full.join(" ")} failed: ${err || `exit ${proc.exitCode}`}`);
  }
  return opts.binary ? proc.stdout : Buffer.from(proc.stdout).toString("utf-8");
}

function rawShell(cmd: string): string {
  return adb(["shell", cmd]) as string;
}

// --- the phone safety gate (docs/ops/paired-test-runs.md, rule 1) -----------

/** Null when it's safe to send input to the phone, otherwise why it isn't. */
function unsafeReason(): string | null {
  const keyguard = rawShell(
    "dumpsys window | grep -E 'mDreamingLockscreen|isKeyguardShowing|mShowingLockscreen' || true",
  );
  if (/(mDreamingLockscreen|isKeyguardShowing|mShowingLockscreen)=true/.test(keyguard)) return "the phone is locked";
  const focus = rawShell("dumpsys window | grep mCurrentFocus");
  if (!focus.includes(PACKAGE)) return "the test app isn't focused";
  const top = rawShell("dumpsys activity activities | grep topResumedActivity");
  if (!top.includes(PACKAGE)) return "the test app isn't the top activity";
  // Times only: this grep is why no notification's text ever reaches this machine.
  const times = rawShell(
    "dumpsys notification --noredact | grep -oE '(postTime|mUpdateTimeMs|mInterruptionTimeMs)=[0-9]{13}' || true",
  );
  const now = Number(rawShell("date +%s%3N").trim());
  const posted = [...times.matchAll(/=(\d{13})/g)].map((m) => Number(m[1])).filter((t) => t <= now);
  if (now - Math.max(0, ...posted) < 12_000) return "a notification was just posted";
  return null;
}

/** Waits for the phone to be safe, for up to ten minutes (rule 2). Never forces it. */
function gate(): void {
  if (!FIXTURE) return;
  const deadline = Date.now() + 10 * 60_000;
  for (;;) {
    const reason = unsafeReason();
    if (!reason) return;
    if (reason === "the phone is locked") throw new Error(reason);
    if (Date.now() > deadline) throw new Error(`phone not safe to drive after 10 minutes: ${reason}`);
    console.log(`  waiting: ${reason}`);
    Bun.sleepSync(reason === "a notification was just posted" ? 5_000 : 60_000);
  }
}

/** Startup may find the test app or launcher; neither indicates the owner is using the phone. */
function waitForIdleAtStart(): void {
  if (!FIXTURE) return;
  const deadline = Date.now() + 10 * 60_000;
  for (;;) {
    const keyguard = rawShell("dumpsys window | grep -E 'mDreamingLockscreen|isKeyguardShowing|mShowingLockscreen' || true");
    if (/(mDreamingLockscreen|isKeyguardShowing|mShowingLockscreen)=true/.test(keyguard)) throw new Error("the phone is locked");
    const focus = rawShell("dumpsys window | grep mCurrentFocus");
    const top = rawShell("dumpsys activity activities | grep topResumedActivity");
    if ([focus, top].every((s) => s.includes(PACKAGE) || s.includes("com.nothing.launcher"))) return;
    if (Date.now() > deadline) throw new Error("phone not idle after 10 minutes");
    console.log("  waiting: another app or shade is in front");
    Bun.sleepSync(60_000);
  }
}

/** Every tap, swipe, key and text goes through here, so none can skip the gate. */
const shell = (cmd: string) => {
  if (/^input\b/.test(cmd)) gate();
  return rawShell(cmd);
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// --- the UI tree -----------------------------------------------------------

interface Node {
  label: string;
  text: string;
  desc: string;
  klass: string;
  clickable: boolean;
  focused: boolean;
  bounds: [number, number, number, number];
}

/**
 * `uiautomator dump /dev/tty` writes the XML to stdout instead of a file on the
 * device, which saves a pull and a delete per call. It also prints a trailing
 * "UI hierchary dumped to: /dev/tty" line, hence the slice at the last `>`.
 *
 * `exec-out`, not `shell`: over `shell` the XML never arrives at all — only that
 * trailing line does — because the pty layer eats it. The failure is silent and
 * looks exactly like an app with no accessible nodes, which is how it cost an hour.
 */
function dump(): Node[] {
  const raw = adb(["exec-out", "uiautomator", "dump", "/dev/tty"]) as string;
  const xml = raw.slice(0, raw.lastIndexOf(">") + 1);
  const nodes: Node[] = [];
  for (const m of xml.matchAll(/<node[^>]*>/g)) {
    const tag = m[0];
    const attr = (name: string) => new RegExp(`${name}="([^"]*)"`).exec(tag)?.[1] ?? "";
    if (FIXTURE && attr("package") !== PACKAGE) continue;
    const b = /bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/.exec(tag);
    if (!b) continue;
    const text = attr("text");
    const desc = attr("content-desc");
    nodes.push({
      label: desc || text,
      text,
      desc,
      klass: attr("class"),
      clickable: attr("clickable") === "true",
      focused: attr("focused") === "true",
      bounds: [Number(b[1]), Number(b[2]), Number(b[3]), Number(b[4])],
    });
  }
  return nodes;
}

/** Matches loosely: the app writes "Transcription pending…" with a real ellipsis. */
const matches = (node: Node, needle: string) =>
  [node.label, node.text].some((t) => t.toLowerCase().includes(needle.toLowerCase()));

async function waitForText(needle: string, timeoutMs = 15_000): Promise<Node> {
  const deadline = Date.now() + timeoutMs;
  let last: Node[] = [];
  while (Date.now() < deadline) {
    last = dump();
    const hit = last.find((n) => matches(n, needle));
    if (hit) return hit;
    await sleep(500);
  }
  const seen = last
    .map((n) => n.label)
    .filter(Boolean)
    .slice(0, 20)
    .join(", ");
  throw new Error(`timed out waiting for "${needle}". On screen: ${seen || "(nothing labelled)"}`);
}

async function tap(needle: string, opts: { clickableOnly?: boolean } = {}) {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const hit = dump().find(
      (n) => matches(n, needle) && (!opts.clickableOnly || n.clickable),
    );
    if (hit) {
      const [x1, y1, x2, y2] = hit.bounds;
      shell(`input tap ${Math.round((x1 + x2) / 2)} ${Math.round((y1 + y2) / 2)}`);
      await sleep(900);
      return;
    }
    await sleep(500);
  }
  throw new Error(`nothing tappable labelled "${needle}"`);
}

/**
 * Focus the one text field on screen, whatever it currently holds.
 *
 * Tapping the placeholder works only while the field is empty — the placeholder is
 * the first thing typing removes — so a second shot on the same screen could never
 * find it. The EditText is there either way.
 */
async function tapField() {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const field = dump().find((n) => n.klass === "android.widget.EditText");
    if (field) {
      const [x1, y1, x2, y2] = field.bounds;
      shell(`input tap ${Math.round((x1 + x2) / 2)} ${Math.round((y1 + y2) / 2)}`);
      await sleep(700);
      return;
    }
    await sleep(500);
  }
  throw new Error("no text field on screen");
}

/** Empties the focused field. `KEYCODE_DEL` x60 covers any query worth typing. */
function clearField() {
  shell("input keyevent KEYCODE_MOVE_END");
  shell(`input keyevent ${new Array(60).fill("KEYCODE_DEL").join(" ")}`);
}

function typeText(text: string) {
  if (FIXTURE && !dump().some((n) => n.klass === "android.widget.EditText" && n.focused)) {
    throw new Error("no focused test-app text field");
  }
  shell(inputTextCommand(text));
}

/** The first clickable row inside a list, for "open whatever note is at the top". */
async function tapFirstRowBelow(y: number) {
  const row = dump()
    .filter((n) => n.clickable && n.bounds[1] > y && n.bounds[3] - n.bounds[1] > 60)
    .sort((a, b) => a.bounds[1] - b.bounds[1])[0];
  if (!row) throw new Error(`no tappable row below y=${y}`);
  const [x1, y1, x2, y2] = row.bounds;
  shell(`input tap ${Math.round((x1 + x2) / 2)} ${Math.round((y1 + y2) / 2)}`);
  await sleep(1200);
}

// --- navigation ------------------------------------------------------------

async function deepLink(path: string) {
  gate();
  // `-p`: with a test build installed beside the real app, both claim `tesseract://`,
  // and an unaddressed link opens Android's "Open with" chooser instead of a screen.
  adb(["shell", "am", "start", "-a", "android.intent.action.VIEW", "-d", `tesseract://${path}`, "-p", PACKAGE]);
  await sleep(1400);
}

async function back() {
  shell("input keyevent KEYCODE_BACK");
  await sleep(900);
}

// --- capture ---------------------------------------------------------------

let captured = 0;

/** How tall the status bar is. Refuses to guess: a wrong answer would leak its icons. */
function statusBarHeight(): number {
  const windows = rawShell("dumpsys window");
  const m =
    /statusBars[^\n]*?frame=\[0,0\]\[\d+,(\d+)\]/.exec(windows) ??
    /ITYPE_STATUS_BAR[^\n]*?frame=\[0,0\]\[\d+,(\d+)\]/.exec(windows) ??
    /mStatusBarHeight=(\d+)/.exec(windows);
  if (!m) throw new Error("couldn't find the status bar's height, so no shot was taken");
  return Number(m[1]);
}

/** PNG's chunk checksum. */
function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let k = 0; k < 8; k += 1) crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Buffer {
  const typed = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const out = Buffer.alloc(typed.length + 8);
  out.writeUInt32BE(data.length, 0);
  typed.copy(out, 4);
  out.writeUInt32BE(crc32(typed), typed.length + 4);
  return out;
}

/**
 * The screen as a PNG with the status bar gone. From `screencap`'s raw output rather than
 * by decoding its PNG, so the status bar's pixels are never written to this machine's disk.
 */
function croppedScreencap(): Uint8Array {
  const raw = Buffer.from(adb(["exec-out", "screencap"], { binary: true }) as Uint8Array);
  const width = raw.readUInt32LE(0);
  const height = raw.readUInt32LE(4);
  // 1 is RGBA_8888, the only layout the rows below can be copied from as they are.
  if (raw.readUInt32LE(8) !== 1) throw new Error(`unexpected screencap format ${raw.readUInt32LE(8)}`);
  const pixels = raw.subarray(raw.length - width * height * 4);
  const top = statusBarHeight();
  const rows = height - top;
  const filtered = Buffer.alloc(rows * (width * 4 + 1));
  for (let y = 0; y < rows; y += 1) {
    const at = y * (width * 4 + 1);
    filtered[at] = 0;
    pixels.copy(filtered, at + 1, (y + top) * width * 4, (y + top + 1) * width * 4);
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(rows, 4);
  header[8] = 8; // bits per channel
  header[9] = 6; // RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", header),
    pngChunk("IDAT", deflateSync(filtered)),
    pngChunk("IEND", new Uint8Array(0)),
  ]);
}

function screencap(name: string) {
  let png: Uint8Array;
  if (FIXTURE) {
    // The keyboard is the phone's, not the app's: it shows the owner's languages, and it
    // would take half the screen in a shot meant to judge the app.
    if (/mInputShown=true/.test(rawShell("dumpsys input_method | grep mInputShown || true"))) {
      shell("input keyevent KEYCODE_BACK");
      Bun.sleepSync(800);
    }
    // The gate before and after: a notification arriving during the shot could be in it.
    for (let attempt = 0; ; attempt += 1) {
      gate();
      png = croppedScreencap();
      const reason = unsafeReason();
      if (!reason) break;
      if (attempt >= 5) throw new Error(`no clean shot of ${name}: ${reason}`);
    }
    name = THEME === "light" ? `${name}-light` : name;
  } else {
    png = adb(["exec-out", "screencap", "-p"], { binary: true }) as Uint8Array;
  }
  const file = join(OUT_DIR, `${name}.png`);
  writeFileSync(file, png);
  captured += 1;
  console.log(`  ${name}.png  (${(png.byteLength / 1024).toFixed(0)} KB)`);
}

// --- the shot list ---------------------------------------------------------

interface Shot {
  name: string;
  /** What has to be on screen before the shutter fires. */
  settle: string;
  go: () => Promise<void>;
  /** Puts back what `go` left open, after the shot. */
  leave?: () => Promise<void>;
}

/**
 * The two search queries, side by side on purpose.
 *
 * Keyword is a word that is literally in the Vault — FTS5 can only match what was
 * typed. Semantic is deliberately a phrase that is **not** in any note, because a
 * query whose words appear in the text proves nothing about which engine answered it.
 */
const KEYWORD_QUERY = value("keyword-query") ?? (FIXTURE ? "pairing" : "scholarship");
const SEMANTIC_QUERY = value("semantic-query") ?? "funding to study abroad";

const SHOTS: Shot[] = [
  {
    name: "home",
    settle: "Your day goes here",
    go: async () => {
      await deepLink("");
    },
  },
  {
    name: "stream",
    // The Views button says which view is open. "Vault" alone is always in the bar at the top.
    settle: "Views. Stream is open",
    go: async () => {
      await deepLink("vault/stream");
    },
  },
  {
    name: "compose",
    settle: "A thought, captured from the tour",
    go: async () => {
      await deepLink("");
      // The + button and the pencil have no words on screen, only spoken names.
      await tap("Capture. Hold to record a voice memo");
      await sleep(900);
      await tap("Thought");
      await sleep(700);
      // Nothing is sent: the shot ends with the draft in the box, so this writes no Object.
      typeText("A thought, captured from the tour");
      await sleep(700);
    },
    // Left open, the box would be over every shot after this one.
    leave: async () => {
      await tap("Close", { clickableOnly: true });
      await waitForText("Capture. Hold to record a voice memo");
    },
  },
  {
    name: "notes",
    settle: "Views. Notes is open",
    go: async () => {
      await deepLink("vault/notes");
    },
  },
  {
    name: "note-detail",
    settle: "",
    go: async () => {
      await deepLink("vault/notes");
      await waitForText("New");
      await tapFirstRowBelow(300);
    },
  },
  {
    name: "browse",
    settle: "Views. Folders is open",
    go: async () => {
      await deepLink("vault");
    },
  },
  {
    name: "timeline",
    settle: "Views. Timeline is open",
    go: async () => {
      await deepLink("vault/timeline");
    },
  },
  // --- Search: both modes, empty and answered (v0.25, ADR-0037) -------------
  //
  // Keyword runs on the phone's own FTS5 and is the default. Semantic sends the
  // query string to the desktop, which ranks it and returns ids — so these two
  // shots are of two different machines, and the semantic one needs the desktop
  // awake and reachable. When it isn't, the screen falls back to keyword and says
  // so in a sentence that stays on screen; that sentence is worth a picture too,
  // which is why this captures whatever came back rather than asserting a mode.
  {
    name: "search-keyword-empty",
    settle: "Search your Vault",
    go: async () => {
      await deepLink("search");
    },
  },
  {
    name: "search-keyword-results",
    settle: "Keyword",
    go: async () => {
      await deepLink("search");
      await tapField();
      clearField();
      typeText(KEYWORD_QUERY);
      // 400ms debounce, then a local FTS5 query.
      await sleep(2500);
    },
  },
  {
    name: "search-semantic-empty",
    settle: "Semantic",
    go: async () => {
      await deepLink("search");
      await tapField();
      clearField();
      await tap("Semantic", { clickableOnly: true });
      await sleep(800);
    },
  },
  {
    name: "search-semantic-results",
    settle: "Semantic",
    go: async () => {
      await deepLink("search");
      await tap("Semantic", { clickableOnly: true });
      await tapField();
      clearField();
      typeText(SEMANTIC_QUERY);
      // The first semantic search after an idle desktop pays a model load —
      // `ensure_embedder` spawns llama-server on demand. Seconds, not milliseconds.
      await sleep(20_000);
    },
  },
  {
    name: "settings",
    settle: "Settings",
    go: async () => {
      await deepLink("settings");
    },
  },
  {
    name: "settings-lower",
    settle: "Settings",
    go: async () => {
      await deepLink("settings");
      await waitForText("Settings");
      shell("input swipe 540 1800 540 600 400");
      await sleep(900);
    },
  },
  {
    name: "transcription-queue",
    settle: "",
    go: async () => {
      await deepLink("transcription-queue");
    },
  },
  {
    // v0.30.4: the pipeline timings left Settings for their own screen.
    name: "diagnostics",
    settle: "Diagnostics",
    go: async () => {
      await deepLink("diagnostics");
    },
  },
  {
    name: "pairing",
    settle: "",
    go: async () => {
      await deepLink("pairing");
    },
  },
];

// The invented Vault's own ids, for screens the real set can only reach by luck. The
// real set's semantic results need a desktop, and its pairing shot is a black camera.
if (FIXTURE) {
  for (const skipped of ["search-semantic-results", "pairing"]) {
    SHOTS.splice(SHOTS.findIndex((s) => s.name === skipped), 1);
  }
  SHOTS.push(
    {
      name: "memo-detail",
      settle: "Walk-and-talk",
      go: async () => {
        await deepLink("memo/obj-memo-standup");
      },
    },
    {
      name: "image-detail",
      settle: "",
      go: async () => {
        await deepLink("image/obj-image-board");
      },
    },
  );
}

// --- video -----------------------------------------------------------------

/**
 * `screenrecord` writes to the device and is pulled afterwards; it cannot stream.
 * The 180s limit is the tool's own maximum per file, and the tour is well inside it.
 */
async function recordTour(outFile: string) {
  const devicePath = "/sdcard/tesseract-tour.mp4";
  shell(`rm -f ${devicePath}`);
  const rec = Bun.spawn(
    [
      "adb",
      ...(SERIAL ? ["-s", SERIAL] : []),
      "shell",
      "screenrecord",
      "--bit-rate",
      "8000000",
      "--time-limit",
      "180",
      devicePath,
    ],
    { stdout: "ignore", stderr: "ignore" },
  );
  await sleep(2500); // screenrecord takes a moment to start actually recording

  try {
    await walkTheApp();
  } catch (e) {
    // A step that could not find its target must not cost the footage already shot.
    console.error(`  tour stopped early: ${(e as Error).message}`);
  }

  // SIGINT is what stops screenrecord cleanly and flushes the moov atom; killing the
  // adb client alone leaves an unplayable file on the device.
  shell("pkill -SIGINT screenrecord || true");
  await sleep(3000);
  rec.kill();
  adb(["pull", devicePath, outFile]);
  shell(`rm -f ${devicePath}`);
  console.log(`  ${outFile}`);
}

/** The route the camera follows. Split out so a failure in it is recoverable. */
async function walkTheApp() {
  await deepLink("");
  await sleep(2500);
  for (const view of ["vault", "vault/stream", "vault/notes", "vault/timeline"]) {
    await deepLink(view);
    await sleep(2200);
  }
  // Both search modes on camera, in the order the screen defaults to them. The deep
  // link rather than the tab tap: "Search" matches the screen's own header too, and a
  // tap that lands there navigates nowhere and leaves no field to type in.
  await deepLink("search");
  await tapField();
  clearField();
  typeText(KEYWORD_QUERY);
  await sleep(3000);
  await tap("Semantic", { clickableOnly: true });
  await sleep(8000);
  await deepLink("settings");
  await sleep(2000);
  shell("input swipe 540 1800 540 700 500");
  await sleep(1800);
  await deepLink("transcription-queue");
  await sleep(2200);
  await back();
  await deepLink("");
  await sleep(2000);
}

// --- main ------------------------------------------------------------------

if (flag("list")) {
  for (const s of SHOTS) console.log(s.name);
  process.exit(0);
}

const devices = (adb(["devices"]) as string)
  .split("\n")
  .slice(1)
  .filter((l) => l.trim().endsWith("device"));
if (devices.length === 0) {
  console.error("No adb device attached. Plug the phone in and authorise USB debugging.");
  process.exit(1);
}

if (!existsSync(OUT_DIR)) mkdirSync(OUT_DIR, { recursive: true });

const installed = shell(`dumpsys package ${PACKAGE} | grep versionName`).trim();
console.log(`Device: ${devices[0].split("\t")[0]}  ${installed || "(version unknown)"}`);
console.log(`Out:    ${OUT_DIR}\n`);

// A screen that sleeps mid-tour photographs the lock screen. Restored at the end
// unless --keep-awake says to leave it.
waitForIdleAtStart();
const priorStayOn = shell("settings get global stay_on_while_plugged_in").trim();
let changedStayOn = false;
// The fixture run starts only when the unlocked phone is idle. It never dismisses
// the lock screen or notification shade.
let failed = 0;
try {
  shell("settings put global stay_on_while_plugged_in 7");
  changedStayOn = true;
  if (FIXTURE) {
    // Rule 3: a locked phone stops the run; only the test package is cleared.
    waitForIdleAtStart();
    rawShell(`pm clear ${PACKAGE}`);
    for (const permission of ["POST_NOTIFICATIONS", "RECORD_AUDIO", "CAMERA"]) {
      rawShell(`pm grant ${PACKAGE} android.permission.${permission} || true`);
    }
  } else {
    shell("input keyevent KEYCODE_WAKEUP");
    shell("cmd statusbar collapse || true");
  }
  waitForIdleAtStart();
  adb(["shell", "am", "force-stop", PACKAGE]);
  adb(["shell", "am", "start", "-n", ACTIVITY]);
  await sleep(6000); // cold start: splash, then the JS bundle

  if (FIXTURE && THEME) {
    await deepLink("settings");
    await tap(THEME === "light" ? "Light" : "Dark", { clickableOnly: true });
    await sleep(800);
  }

  if (!flag("no-shots")) {
    for (const shot of SHOTS) {
      if (ONLY && !ONLY.includes(shot.name)) continue;
      try {
        await shot.go();
        if (shot.settle) await waitForText(shot.settle);
        await sleep(600); // let animations land before the shutter
        screencap(shot.name);
        await shot.leave?.();
      } catch (e) {
        failed += 1;
        console.error(`  ${shot.name}: ${(e as Error).message}`);
      }
      // Dismiss a keyboard or a pushed screen so the next shot starts clean.
      shell("input keyevent KEYCODE_ESCAPE");
    }
  }

  if (flag("video")) {
    console.log("\nRecording tour…");
    await recordTour(join(OUT_DIR, "tesseract-mobile-tour.mp4"));
  }
} finally {
  if (changedStayOn && !flag("keep-awake")) {
    // "null" means it was never set, so putting it back means removing it.
    shell(
      priorStayOn && priorStayOn !== "null"
        ? `settings put global stay_on_while_plugged_in ${priorStayOn}`
        : "settings delete global stay_on_while_plugged_in",
    );
  }
}

console.log(`\n${captured} shot${captured === 1 ? "" : "s"} written, ${failed} failed.`);
process.exit(failed > 0 ? 1 : 0);
