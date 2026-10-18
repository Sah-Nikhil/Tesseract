import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..", "..");
const clientPath = join(root, "apps", "mobile", "src", "api", "client.ts");
const configPath = join(root, "apps", "mobile", "app.config.ts");
const manifestPath = join(root, "apps", "mobile", "android", "app", "src", "main", "AndroidManifest.xml");

function hasPlainHttp(source: string): boolean {
  return source.includes("http:" + "//");
}

function enablesCleartext(source: string): boolean {
  return source.includes("usesCleartext" + "Traffic");
}

describe("v0_32 iroh-only source guards", () => {
  test("rejects a plain HTTP route in the phone client", () => {
    expect(hasPlainHttp("fetch('http:" + "//desktop/health')")).toBe(true);
    expect(hasPlainHttp("irohFetch(peer, '/health')")).toBe(false);
    expect(hasPlainHttp(readFileSync(clientPath, "utf8"))).toBe(false);
  });

  test("rejects cleartext flags in both shipping Android inputs", () => {
    expect(enablesCleartext("<application android:usesCleartext" + "Traffic='true'>")).toBe(true);
    expect(enablesCleartext(readFileSync(configPath, "utf8"))).toBe(false);
    expect(enablesCleartext(readFileSync(manifestPath, "utf8"))).toBe(false);
  });
});
