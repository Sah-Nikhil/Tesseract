// v0.45.1: the native recorder is one per process, and `useMemoRecorder` takes a live recording it
// didn't start for a lost one: it stops it and saves it. So a second place using the hook would end a
// recording the moment it mounted. This holds the app to one.
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const SRC = join(import.meta.dir, "../../apps/mobile/src");
const HOST = "components/capture/capture-host.tsx";

const files = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return files(path);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
const using = (pattern: RegExp) =>
  files(SRC)
    .filter((f) => pattern.test(readFileSync(f, "utf8")))
    .map((f) => relative(SRC, f).replaceAll("\\", "/"));

describe("v0_45_1 one recorder for the whole app", () => {
  test("v0_45_1 only the capture host calls useMemoRecorder", () => {
    const callers = using(/\buseMemoRecorder\(/).filter((f) => f !== "hooks/useMemoRecorder.ts");
    expect(callers).toEqual([HOST]);
    expect(readFileSync(join(SRC, HOST), "utf8").match(/\buseMemoRecorder\(/g)).toHaveLength(1);
  });

  // Inside a screen it was mounted again by a share that arrived during a recording, and unmounted by
  // a revoked pairing (review, 2026-12-28).
  test("v0_45_1 the host is drawn once, over the root navigator and not inside a screen", () => {
    expect(using(/<CaptureHost\b/)).toEqual(["components/shell/app-shell.tsx"]);
    const shell = readFileSync(join(SRC, "components/shell/app-shell.tsx"), "utf8");
    expect(shell.match(/<CaptureHost\b/g)).toHaveLength(1);
    expect(shell.indexOf("<CaptureHost")).toBeGreaterThan(shell.indexOf("{children}"));
    // Hidden by a prop, never by not rendering it: that would unmount the recorder.
    expect(shell).not.toMatch(/[?&]\s*\(?\s*<CaptureHost/);

    expect(using(/<AppShell\b/)).toEqual(["app/_layout.tsx"]);
    const root = readFileSync(join(SRC, "app/_layout.tsx"), "utf8");
    expect(root).toMatch(/<AppShell>\s*<Stack\b[^>]*\/>\s*<\/AppShell>/);
  });

  test("v0_45_1 no pairing code is read while a recording is open or being saved", () => {
    const pairing = readFileSync(join(SRC, "app/pairing.tsx"), "utf8");
    expect(pairing).toContain("const recording = useCaptureLocked();");
    expect(pairing).toContain("onBarcodeScanned={state.kind === 'scanning' && !recording ? onScanned : undefined}");
  });

  test("v0_45_1 a cut-off recording becomes a memo before another Vault is asked about", () => {
    const pairing = readFileSync(join(SRC, "app/pairing.tsx"), "utf8");
    const at = (s: string) => {
      expect(pairing).toContain(s);
      return pairing.indexOf(s);
    };
    // And one that can't be saved stops the pairing.
    expect(at("if (!(await finishWaitingRecordings())) {")).toBeLessThan(at("vaultPairingFor(local.choiceSnapshot.vaultId"));
    expect(readFileSync(join(SRC, HOST), "utf8")).toContain("onFinishWaiting(() => finishWaiting())");
  });

  test("v0_45_1 a share goes back to the sections that are open, never over them", () => {
    const share = readFileSync(join(SRC, "app/share/[id].tsx"), "utf8");
    expect(share).toContain("router.dismissTo('/')");
    expect(share).not.toMatch(/router\.(replace|push|navigate)\(/);
  });

  test("v0_45_1 while it records, Back is taken and every touch lands on the host", () => {
    const host = readFileSync(join(SRC, HOST), "utf8");
    expect(host).toContain("if (inSession) showToast('Stop or discard the recording first');");
    expect(host).toContain("onStartShouldSetResponder={() => true}");
    // From the press that starts it until the memo is written, not only while it records.
    expect(host).toContain("const locked = inSession || work !== null;");
    expect(host).toContain("useEffect(() => onLockChange(locked), [locked, onLockChange]);");
    expect(host).toContain("run('saving', recorder.stop)");
    expect(host).toMatch(/const begin = [\s\S]*?run\('starting'/);
    expect(host.match(/recorder\.(start|resumeInterrupted)\(/g)).toHaveLength(2);
    expect(host.match(/begin\(\(\) => recorder\.(start|resumeInterrupted)\(/g)).toHaveLength(2);
  });
});
