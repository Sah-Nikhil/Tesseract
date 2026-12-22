import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { SYNC_PROTOCOL } from "../../packages/shared/src/sync-protocol";

// v0.37.1 round 10 (ADR-0059; review of round 10, finding 5): a static check, like
// `release-mac-assets.test.ts`, because nothing runs release.yml locally. The first release that
// speaks a sync protocol pauses sync with every earlier release, so its release page must tell
// the user to update the desktop and every paired phone together, and name the protocol the
// code actually speaks.
//
// Round 11 (review of round 10, finding 8): the same notice on a release published by hand
// (`scripts/local-release.ps1` writes it from `scripts/release-sync-notice.md` and the printed
// `gh release create` passes it), and an accurate account of what each device shows: an older
// phone only "API error 426", never a sentence naming the device.

const ROOT = join(import.meta.dir, "..", "..");
const read = (...p: string[]) => readFileSync(join(ROOT, ...p), "utf8").replace(/\r\n/g, "\n");
const RELEASE = read(".github", "workflows", "release.yml");
const COMPAT_RS = read("apps", "desktop", "src-tauri", "src", "server", "compat.rs");
const NOTICE_FILE = read("scripts", "release-sync-notice.md");
const LOCAL = read("scripts", "local-release.ps1");
const LOCAL_DOC = read("docs", "ops", "local_release.md");

const flat = (s: string) => s.split(/\s+/).filter(Boolean).join(" ");

/** The `body: |` block of the release step, unindented. */
function releaseBody(): string {
  const step = RELEASE.slice(RELEASE.indexOf("uses: softprops/action-gh-release"));
  const start = step.indexOf("body: |\n");
  expect(start).toBeGreaterThan(-1);
  const lines = step.slice(start + "body: |\n".length).split("\n");
  const out: string[] = [];
  for (const line of lines) {
    if (line.trim() !== "" && !line.startsWith("            ")) break;
    out.push(line.trim());
  }
  return out.join("\n");
}

function checkNotice(paragraph: string) {
  expect(paragraph).toContain("Update the desktop and every paired phone together.");
  expect(paragraph).toContain("ADR-0059");
  expect(paragraph).toContain(`sync protocol ${SYNC_PROTOCOL} `);
  expect(paragraph).toContain("0.17.0 and earlier");
  expect(paragraph).toContain("sync pauses");
  expect(paragraph).toContain("nothing is lost");
  // What each device really shows: an older phone cannot name the device to update.
  expect(paragraph).toContain('only shows "API error 426"');
  expect(paragraph).toContain("Settings → Phone sync");
  expect(paragraph).not.toContain("each device says which one to update");
}

describe("v0_37_1 round 10: the release page says to update both devices", () => {
  test("v0_37_1 the body leads with the paired-update notice and names the protocol the code speaks", () => {
    const body = releaseBody();
    const paragraph = flat(body.split("\n\n")[0]);
    checkNotice(paragraph);
    // The desktop's copy of the number says the same.
    expect(COMPAT_RS).toContain(`pub const SYNC_PROTOCOL: u32 = ${SYNC_PROTOCOL};`);
    // The checksum instructions are still there, after it.
    expect(body.indexOf("Verify a download")).toBeGreaterThan(body.indexOf("ADR-0059"));
  });
});

describe("v0_37_1 round 11: a release published by hand carries the same notice (review finding 8)", () => {
  test("v0_37_1 the notice file is the CI notice, word for word", () => {
    checkNotice(flat(NOTICE_FILE));
    expect(flat(NOTICE_FILE)).toBe(flat(releaseBody().split("\n\n")[0]));
  });
  test("v0_37_1 local-release.ps1 writes it and the printed publish command passes it", () => {
    expect(LOCAL).toContain('"release-sync-notice.md"');
    expect(LOCAL).toContain('"release-notes.md"');
    const publish = LOCAL.slice(LOCAL.indexOf("gh release create"));
    expect(publish).toContain("--notes-file releases\\v$Version\\release-notes.md");
    expect(publish).toContain("--generate-notes");
    // The written notes are never uploaded as an asset.
    expect(publish.slice(0, publish.indexOf("--notes-file"))).not.toContain("release-notes.md");
    // The how-to's publish command says the same.
    expect(LOCAL_DOC.slice(LOCAL_DOC.indexOf("gh release create"))).toContain("--notes-file releases\\v0.4.0\\release-notes.md");
  });
});

// v0.37.1 round 12 (review of round 11, finding 8): `bun run release --local` and the mode-A
// command in docs/ops/releases-master.md published with `--generate-notes` alone, so a release
// cut that way had no paired-update notice.
describe("v0_37_1 round 12: the Bun local release carries the same notice (review finding 8)", () => {
  test("v0_37_1 writeReleaseNotes writes the notice file, word for word, with no byte-order mark", async () => {
    const { mkdtempSync, readFileSync: readBytes, rmSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { writeReleaseNotes } = await import("./release-utils");
    const dir = mkdtempSync(join(tmpdir(), "release-notes-"));
    try {
      const path = writeReleaseNotes(join(dir, "v9.9.9"));
      const bytes = readBytes(path);
      expect(bytes[0]).not.toBe(0xef);
      expect(bytes.toString("utf8").replace(/\r\n/g, "\n")).toBe(NOTICE_FILE);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("v0_37_1 the printed publish command passes the notes and never uploads them", async () => {
    const { localPublishCommand } = await import("./release-utils");
    for (const opts of [{ android: true, unsigned: false }, { android: false, unsigned: true }]) {
      const cmd = localPublishCommand("1.2.3", opts);
      expect(cmd).toContain("--notes-file releases\\v1.2.3\\release-notes.md");
      expect(cmd).toContain("--generate-notes");
      expect(cmd.slice(0, cmd.indexOf("--notes-file"))).not.toContain("release-notes.md");
      expect(cmd.includes("_android.apk")).toBe(opts.android);
      expect(cmd.includes("latest.json")).toBe(!opts.unsigned);
    }
  });

  test("v0_37_1 release.ts --local writes the notes and prints that command", () => {
    const release = read("scripts", "release.ts");
    const local = release.slice(release.indexOf("function local("), release.indexOf("// --- git"));
    expect(local).toContain("writeReleaseNotes(");
    expect(local).toContain("localPublishCommand(version");
    // Written before the summary that prints the command.
    expect(local.indexOf("writeReleaseNotes(")).toBeLessThan(local.indexOf("localPublishCommand(version"));
  });

  test("v0_37_1 releases-master.md mode A publishes with the notes file", () => {
    const master = read("docs", "ops", "releases-master.md");
    const modeA = master.slice(master.indexOf("## A. Run local-only"), master.indexOf("## B."));
    const publish = modeA.slice(modeA.indexOf("gh release create"));
    expect(publish).toContain("--notes-file releases\\v<version>\\release-notes.md");
    expect(publish.slice(0, publish.indexOf("--notes-file"))).not.toContain("release-notes.md");
  });
});
