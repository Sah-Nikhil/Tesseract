import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  DATA_EXTRACTION_RULES_NAME,
  DATA_EXTRACTION_RULES_XML,
  withNoBackup,
} from "../../apps/mobile/plugins/withNoBackup";

// v0.32.1: Android Auto Backup must not copy the phone's private storage anywhere.
// That storage holds `tesseract.db` (plaintext SQLite), memos, attachments and the
// share spool; a Google Drive backup is encrypted to the user's Google account, not
// to the paired devices (docs/ops/security_findings.md § 4, the "Mobile:" watchlist item).
//
// Three things have to agree, and losing any one is silent: the app keeps working
// and Android quietly starts backing it up again.
// - app.config.ts `android.allowBackup: false` (what a future `expo prebuild` writes);
// - the committed manifest's `android:allowBackup="false"` (what ships, since
//   `android/` is committed and hand-patched);
// - the Android 12+ `android:dataExtractionRules` file, because on some phones
//   `allowBackup="false"` still lets a device-to-device transfer copy app data.

const MOBILE = join(import.meta.dir, "..", "..", "apps", "mobile");
const SRC = join(MOBILE, "android", "app", "src");
const read = (path: string) => readFileSync(path, "utf8");

/**
 * The domains each section must exclude, written out here rather than imported from the
 * plugin, so dropping one from both the plugin and the committed file still fails.
 * `external` (getExternalFilesDir) and `device_root` (device-protected storage) sit
 * outside `root`, so `root` alone doesn't cover them.
 */
const REQUIRED_DOMAINS = ["root", "file", "database", "sharedpref", "external", "device_root"];

/** The opening `<application …>` tag of a manifest, as raw text. */
function applicationTag(manifest: string): string {
  return /<application\b[^>]*>/.exec(manifest)?.[0] ?? "";
}

/** The body of the one `<name>` section of a rules file; fails on zero or several. */
function section(xml: string, name: string): string {
  const matches = [...xml.matchAll(new RegExp(`<${name}\\b[^>]*>([\\s\\S]*?)</${name}>`, "g"))];
  expect(matches.length).toBe(1);
  return matches[0][1];
}

/** `domain` of every `<exclude … path="."/>` (whole-domain) rule in a section. */
function wholeDomainExcludes(body: string): string[] {
  const domains: string[] = [];
  for (const [element] of body.matchAll(/<exclude\b[^>]*\/>/g)) {
    const domain = /\bdomain="([^"]*)"/.exec(element)?.[1];
    const path = /\bpath="([^"]*)"/.exec(element)?.[1];
    if (domain && (path === "." || path === "./")) domains.push(domain);
  }
  return domains;
}

/**
 * The same XML, ignoring line endings and surrounding whitespace. Not byte equality:
 * Expo's `XML.writeXMLAsync` writes the host's newline and drops the final one, which
 * Android's parser doesn't care about.
 */
const normalise = (xml: string) => xml.replace(/\r\n/g, "\n").trim();

describe("v0_32_1 the phone's data stays out of Android backups", () => {
  const config = read(join(MOBILE, "app.config.ts"));
  const manifest = read(join(SRC, "main", "AndroidManifest.xml"));
  const application = applicationTag(manifest);

  test("v0_32_1 app.config.ts turns allowBackup off for the next prebuild", () => {
    expect(config).toMatch(/^\s*allowBackup:\s*false,?\s*$/m);
    expect(config).not.toMatch(/allowBackup:\s*true/);
  });

  test("v0_32_1 the committed manifest turns allowBackup off", () => {
    expect(application).toContain('android:name=".MainApplication"');
    expect(application).toContain('android:allowBackup="false"');
  });

  test("v0_32_1 no build-type manifest turns allowBackup back on", () => {
    // A debug or other source-set manifest outranks `main` in the merge, so one
    // saying "true" (with a tools:replace) would back up that build.
    const manifests = readdirSync(SRC, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => join(SRC, entry.name, "AndroidManifest.xml"))
      .filter((path) => existsSync(path));
    expect(manifests.length).toBeGreaterThan(1);
    const enabling = manifests.filter((path) => /android:allowBackup="true"/.test(read(path)));
    expect(enabling).toEqual([]);
  });

  test("v0_32_1 the manifest points at a rules file that exists", () => {
    const ref = /android:dataExtractionRules="@xml\/([A-Za-z0-9_]+)"/.exec(application)?.[1];
    expect(ref).toBe(DATA_EXTRACTION_RULES_NAME);
    expect(existsSync(join(SRC, "main", "res", "xml", `${ref}.xml`))).toBe(true);
  });

  test("v0_32_1 the rules exclude every app domain from cloud backup and device transfer", () => {
    const rules = read(join(SRC, "main", "res", "xml", `${DATA_EXTRACTION_RULES_NAME}.xml`));
    expect(rules).toContain("<data-extraction-rules>");
    for (const name of ["cloud-backup", "device-transfer"]) {
      const body = section(rules, name);
      // An `<include>` turns the section into an allow-list, so none belongs here.
      expect(body).not.toMatch(/<include\b/);
      // Compared as a sorted list so a failure names the section and the domain that is
      // missing or extra.
      const excluded = [...new Set(wholeDomainExcludes(body))].sort();
      expect({ section: name, excluded }).toEqual({ section: name, excluded: [...REQUIRED_DOMAINS].sort() });
    }
  });

  test("v0_32_1 the committed rules file matches what the prebuild plugin writes", () => {
    const rules = read(join(SRC, "main", "res", "xml", `${DATA_EXTRACTION_RULES_NAME}.xml`));
    expect(normalise(rules)).toBe(normalise(DATA_EXTRACTION_RULES_XML));
  });

  test("v0_32_1 app.config.ts registers the plugin that writes the rules", () => {
    expect(config).toContain("'./plugins/withNoBackup'");
  });
});

// The plugin only matters on a future `expo prebuild`, which this repo never runs, so
// these call its two mods directly, the way prebuild would, against a scratch folder.
describe("v0_32_1 the prebuild plugin writes the same thing", () => {
  type Mod = (config: Record<string, unknown>) => Promise<{ modResults: unknown }>;
  const mods = (withNoBackup({ name: "t", slug: "t" }) as unknown as { mods: { android: Record<string, Mod> } })
    .mods.android;

  test("v0_32_1 the manifest mod points the application at the rules file", async () => {
    const manifest = { manifest: { $: {}, application: [{ $: { "android:name": ".MainApplication" } }] } };
    const { modResults } = await mods.manifest({ modResults: manifest, modRequest: { platform: "android" } });
    const attrs = (modResults as typeof manifest).manifest.application[0].$ as Record<string, string>;
    expect(attrs["android:dataExtractionRules"]).toBe(`@xml/${DATA_EXTRACTION_RULES_NAME}`);
  });

  test("v0_32_1 the dangerous mod writes the committed rules file", async () => {
    const root = mkdtempSync(join(tmpdir(), "tesseract-no-backup-"));
    try {
      await mods.dangerous({ modResults: {}, modRequest: { platform: "android", platformProjectRoot: root } });
      const written = read(join(root, "app", "src", "main", "res", "xml", `${DATA_EXTRACTION_RULES_NAME}.xml`));
      const committed = read(join(SRC, "main", "res", "xml", `${DATA_EXTRACTION_RULES_NAME}.xml`));
      expect(normalise(written)).toBe(normalise(committed));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
