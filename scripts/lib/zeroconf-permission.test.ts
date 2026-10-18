import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// v0.31.14: mDNS rediscovery (v0.11 D5) had never worked on Android. react-native-zeroconf
// takes a multicast lock before it scans and declares no permission for it, so
// `acquire()` threw, the scan never started, and every later `stop()` threw
// "MulticastLock under-locked" (logcat, 2026-10-01). Nothing failed visibly: an offline
// walk just waited its 5 s and found nothing, and a desktop whose address changed was
// never found on the local network. The permission lives in the committed manifest
// (what ships) and in app.config.ts (what a future `expo prebuild --clean` writes);
// losing either one is silent again, so both are checked here.

const MOBILE = join(import.meta.dir, "..", "..", "apps", "mobile");
const PERMISSION = "android.permission.CHANGE_WIFI_MULTICAST_STATE";

describe("v0_31_14 mDNS rediscovery can take its multicast lock", () => {
  test("v0_31_14 the committed manifest declares the permission", () => {
    const manifest = readFileSync(join(MOBILE, "android", "app", "src", "main", "AndroidManifest.xml"), "utf8");
    expect(manifest).toContain(`<uses-permission android:name="${PERMISSION}"/>`);
  });

  test("v0_31_14 app.config.ts declares it for the next prebuild", () => {
    const config = readFileSync(join(MOBILE, "app.config.ts"), "utf8");
    expect(config).toContain(`'${PERMISSION}'`);
  });

  // v0.32 Stage B: react-native-zeroconf went with the plain-HTTP client, but the
  // permission stays: v0.32.3 finds the desktop on the same Wi-Fi through iroh's own mDNS,
  // which needs the same multicast lock. This test fails if the package comes back, so
  // whoever re-adds it reads why the permission is here.
  test("v0_32 react-native-zeroconf is gone and the permission stays for v0.32.3", () => {
    const pkg = JSON.parse(readFileSync(join(MOBILE, "package.json"), "utf8")) as {
      dependencies: Record<string, string>;
    };
    expect(pkg.dependencies["react-native-zeroconf"]).toBeUndefined();
  });
});
