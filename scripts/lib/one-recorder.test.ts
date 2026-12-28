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
  });

  test("v0_45_1 the host is drawn once, beside the pager and not inside a section", () => {
    expect(using(/<CaptureHost\b/)).toEqual(["app/(tabs)/_layout.tsx"]);
    const layout = readFileSync(join(SRC, "app/(tabs)/_layout.tsx"), "utf8");
    expect(layout.match(/<CaptureHost\b/g)).toHaveLength(1);
    expect(layout.indexOf("<CaptureHost")).toBeGreaterThan(layout.indexOf("</TopTabs>"));
    // Hidden by a prop, never by not rendering it: that would unmount the recorder.
    expect(layout).not.toMatch(/[?&]\s*\(?\s*<CaptureHost/);
  });

  test("v0_45_1 while it records, Back is taken and every touch lands on the host", () => {
    const host = readFileSync(join(SRC, HOST), "utf8");
    expect(host).toContain("if (inSession) showToast('Stop or discard the recording first');");
    expect(host).toContain("onStartShouldSetResponder={() => true}");
    expect(host).toContain("useEffect(() => onLockChange(inSession), [inSession, onLockChange]);");
  });
});
