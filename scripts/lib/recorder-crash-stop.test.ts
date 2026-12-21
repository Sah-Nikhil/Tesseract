// v0.37.2 (ADR-0058, 2026-12-22 amendment): a crash ends the recording at once.
//
// Android keeps a crashed process alive while its crash dialog is up (five minutes at most), and
// audio-studio's recording thread kept reading the microphone in it (device run, 2026-12-21).
// `RecorderCrashStop.kt` stops the recorder before the crash is reported. Kotlin does not run
// here and no build checks these links: the recorder is reached by name (no compile dependency),
// so a renamed method in a new audio-studio would only log a line at launch. What the handler
// does at run time is checked on the phone (`mobile_test.md` § v0.37.2, the crash rows).

import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const MOBILE = join(import.meta.dir, "..", "..", "apps", "mobile");
const KOTLIN = join(MOBILE, "modules", "pipeline-service", "android", "src", "main", "java", "expo", "modules", "pipelineservice");
const AUDIO_STUDIO = join(MOBILE, "node_modules", "@siteed", "audio-studio", "android", "src", "main", "java", "net", "siteed", "audiostudio");

/** Source without its comments, so a rule can't be satisfied by a sentence about it. */
function code(path: string): string {
  return readFileSync(path, "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|\s)\/\/.*$/gm, "$1");
}

/** The body of the first block that opens on the line matching `head`. */
function block(source: string, head: RegExp): string {
  const at = head.exec(source);
  if (!at) return "";
  const open = source.indexOf("{", at.index + at[0].length - 1);
  let depth = 0;
  for (let i = open; i < source.length; i++) {
    if (source[i] === "{") depth++;
    else if (source[i] === "}" && --depth === 0) return source.slice(open + 1, i);
  }
  return "";
}

const crashStop = code(join(KOTLIN, "RecorderCrashStop.kt"));

describe("v0_37_2 a crash stops the recording", () => {
  test("v0_37_2 the handler is installed when the module is created", () => {
    const onCreate = block(code(join(KOTLIN, "PipelineServiceModule.kt")), /OnCreate \{/);
    expect(onCreate).toContain("RecorderCrashStop.install()");
  });

  test("v0_37_2 the crash is always handed on, after the recorder is stopped", () => {
    const handler = block(crashStop, /override fun uncaughtException\([^)]*\) \{/);
    const [before, after] = handler.split(/\bfinally \{/);
    expect(before).toContain("stopRecorder()");
    expect(before).not.toContain("return");
    expect(after).toContain("previous.uncaughtException(thread, error)");
    // The previous handler is Android's: it reports the crash and ends the process.
    const install = block(crashStop, /fun install\(\) \{/);
    const read = install.indexOf("Thread.getDefaultUncaughtExceptionHandler()");
    expect(read).toBeGreaterThan(-1);
    expect(install.indexOf("Thread.setDefaultUncaughtExceptionHandler(")).toBeGreaterThan(read);
  });

  test("v0_37_2 no other code of ours replaces the crash handler", () => {
    const setters: string[] = [];
    const walk = (dir: string) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        if (e.name === "build" || e.name === "node_modules" || e.name === ".cxx") continue;
        const path = join(dir, e.name);
        if (e.isDirectory()) walk(path);
        else if (/\.(kt|java)$/.test(e.name) && code(path).includes("setDefaultUncaughtExceptionHandler")) setters.push(e.name);
      }
    };
    walk(join(MOBILE, "modules"));
    walk(join(MOBILE, "android", "app", "src"));
    expect(setters).toEqual(["RecorderCrashStop.kt"]);
  });

  test("v0_37_2 audio-studio still has every name the handler looks up", () => {
    const manager = code(join(AUDIO_STUDIO, "AudioRecorderManager.kt"));
    expect(manager).toContain("package net.siteed.audiostudio");
    expect(crashStop).toContain('Class.forName("net.siteed.audiostudio.AudioRecorderManager")');
    expect(manager).toMatch(/^class AudioRecorderManager\(/m);

    expect(crashStop).toContain('companion.javaClass.getMethod("getInstance")');
    expect(block(manager, /companion object \{/)).toMatch(/^\s*fun getInstance\(\): AudioRecorderManager\?/m);

    expect(crashStop).toContain('manager.getMethod("isRecording")');
    expect(manager).toMatch(/^ {4}val isRecording: Boolean$/m);

    expect(crashStop).toContain('manager.getMethod("cleanup")');
    expect(manager).toMatch(/^ {4}fun cleanup\(\) \{/m);
  });

  test("v0_37_2 audio-studio's cleanup says closed only after both recorders stopped", () => {
    // The handler reads `isRecording` to know the microphone is off. If the flag were cleared
    // first, a failing MediaRecorder stop would look like success and keep the mic open.
    const cleanup = block(code(join(AUDIO_STUDIO, "AudioRecorderManager.kt")), /^ {4}fun cleanup\(\) \{/m);
    const order = ["audioRecord?.stop()", "compressedRecorder?.stop()", "compressedRecorder?.release()", "_isRecording.set(false)", "updateWavHeader(file)"];
    const at = order.map((s) => cleanup.indexOf(s));
    expect(at).not.toContain(-1);
    expect(at).toEqual([...at].sort((a, b) => a - b));
  });

  test("v0_37_2 a shrunk build would keep the class the handler finds by name", () => {
    const rules = readFileSync(join(MOBILE, "android", "app", "proguard-rules.pro"), "utf8");
    expect(rules).toMatch(/^-keep class net\.siteed\.audiostudio\.AudioRecorderManager\*\* \{ \*; \}$/m);
  });
});
