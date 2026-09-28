import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { objectTypeForMime } from "../../apps/mobile/src/lib/share-classify";

// v0.31 (ADR-0048): what Android offers Tesseract for is decided by the share module's
// manifest; what a shared file becomes is decided by `objectTypeForMime`. If the manifest
// lets in a type the classifier has no Object Type for, the sheet saves it and the drain
// throws it away. If the classifier knows a type the manifest never registers, Tesseract
// is silently missing from that share sheet. Neither failure makes a sound.

const MANIFEST = join(
  import.meta.dir,
  "../../apps/mobile/modules/share-intent/android/src/main/AndroidManifest.xml",
);

function filterMimes(xml: string, action: string): string[] {
  const filters = xml.split("<intent-filter>").slice(1).map((f) => f.split("</intent-filter>")[0] ?? "");
  const filter = filters.find((f) => f.includes(`android:name="${action}"`));
  if (!filter) return [];
  return [...filter.matchAll(/android:mimeType="([^"]+)"/g)].map((m) => m[1] ?? "");
}

describe("v0_31 share manifest", () => {
  const xml = readFileSync(MANIFEST, "utf8");
  const single = filterMimes(xml, "android.intent.action.SEND");
  const multiple = filterMimes(xml, "android.intent.action.SEND_MULTIPLE");

  test("offers Tesseract for text and the file families it can store", () => {
    expect(single.sort()).toEqual(
      ["application/ogg", "application/pdf", "audio/*", "image/*", "text/plain", "video/*"].sort(),
    );
  });

  test("offers the same file families for a multi-item share", () => {
    expect(multiple.sort()).toEqual(single.filter((m) => m !== "text/plain").sort());
  });

  test("every registered file type has an Object Type to become", () => {
    for (const mime of multiple) {
      const example = mime.replace("*", "x-example");
      expect({ mime, type: objectTypeForMime(example) }).not.toEqual({ mime, type: null });
    }
  });

  test("never registers a catch-all", () => {
    // */* would put Tesseract on every share sheet, for .docx and .zip too, which
    // it cannot store (ADR-0004).
    expect([...single, ...multiple]).not.toContain("*/*");
  });

  test("keeps the sheet out of Recents and inside the sharing app's task", () => {
    expect(xml).toContain('android:excludeFromRecents="true"');
    expect(xml).toContain('android:taskAffinity=""');
  });
});

describe("v0_31 the headless task ends itself", () => {
  // On RN 0.85 Android, JS's own "task finished" reaches no native module, so the drain
  // service learns the task is over only from `finishShareTask()`. Without that call the
  // phone measured a PARTIAL_WAKE_LOCK held for minutes after a 32 ms task, because
  // Android froze the process before React Native's timeout could run.
  const task = readFileSync(join(import.meta.dir, "../../apps/mobile/src/lib/share-task.ts"), "utf8");

  test("calls finishShareTask in a finally, so a failed drain or sync still ends it", () => {
    const fin = task.indexOf("finally {");
    expect(fin).toBeGreaterThan(-1);
    expect(task.indexOf("finishShareTask()", fin)).toBeGreaterThan(fin);
  });

  test("never waits for the sync without a deadline under Android's freeze window", () => {
    // Measured: with the desktop off, the sync tried three routes, Android froze the
    // process 9 s in, and the wake lock stayed held for minutes. A bare `await runSync()`
    // brings that back.
    expect(task).toContain("withDeadline(runSync(), SHARE_SYNC_DEADLINE_MS)");
    expect(task).not.toMatch(/await runSync\(\)/);
    const ms = Number(/SHARE_SYNC_DEADLINE_MS = ([\d_]+)/.exec(task)?.[1]?.replace(/_/g, ""));
    expect(ms).toBeGreaterThan(0);
    expect(ms).toBeLessThan(9_000);
  });
});
