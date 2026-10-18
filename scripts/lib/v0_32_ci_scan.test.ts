import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// Override the root only when checking that a broken copy turns these guards red.
const ROOT = process.env.V0_32_RULE_SCAN_ROOT ?? join(import.meta.dir, "..", "..");
const read = (...parts: string[]) => readFileSync(join(ROOT, ...parts), "utf8");
const RUST_SCRIPT = "apps/mobile/modules/iroh-transport/build-rust.sh";

function alpnLiteral(source: string): string | null {
  return /\bpub\s+const\s+ALPN\s*:\s*&\[u8\]\s*=\s*b"([^"]+)"\s*;/.exec(source)?.[1] ?? null;
}

function mobileAlpn(): string | null {
  const lib = read("apps", "mobile", "modules", "iroh-transport", "rust", "src", "lib.rs");
  if (/^\s*pub\s+use\s+framing::ALPN\s*;/m.test(lib)) {
    return alpnLiteral(read("apps", "mobile", "modules", "iroh-transport", "rust", "src", "framing.rs"));
  }
  return alpnLiteral(lib);
}

type Step = {
  name?: string;
  uses?: string;
  if?: string;
  run?: string;
  with?: Record<string, string>;
  "continue-on-error"?: boolean;
};

function actionSteps(): Step[] {
  const action = Bun.YAML.parse(read(".github", "actions", "android-apk", "action.yml")) as {
    runs?: { using?: string; steps?: Step[] };
  };
  expect(action.runs?.using).toBe("composite");
  expect(Array.isArray(action.runs?.steps)).toBe(true);
  return action.runs!.steps!;
}

describe("v0_32 iroh transport CI guards", () => {
  test("v0_32 desktop and mobile export the same ALPN literal", () => {
    const desktop = alpnLiteral(read("apps", "desktop", "src-tauri", "src", "server", "iroh_transport.rs"));
    const mobile = mobileAlpn();
    expect(desktop).toBe("tesseract/1");
    expect(mobile).toBe("tesseract/1");
    expect(desktop).toBe(mobile);
  });

  test("v0_32 Android action builds Rust before Gradle and checks the finished APK", () => {
    const steps = actionSteps();
    const rust = steps.findIndex((step) => step.run?.trim() === `bash ${RUST_SCRIPT}`);
    const gradle = steps.findIndex((step) => /\.\/gradlew assembleRelease\b/.test(step.run ?? ""));
    const alignment = steps.findIndex((step) => step.run?.trim() ===
      `bash ${RUST_SCRIPT} --check-apk apps/mobile/android/app/build/outputs/apk/release/app-release.apk`);
    expect(rust).toBeGreaterThanOrEqual(0);
    expect(gradle).toBeGreaterThan(rust);
    expect(alignment).toBeGreaterThan(gradle);
    expect(steps[alignment]?.if).toBeUndefined();
    expect(steps[alignment]?.["continue-on-error"]).toBeUndefined();
  });

  test("v0_32 Android action pins the Rust NDK, leaves Gradle's NDK alone, and restores Rust objects on tags", () => {
    const steps = actionSteps();
    expect(steps.some((step) => step.uses === "dtolnay/rust-toolchain@1.98.1" &&
      step.with?.targets === "aarch64-linux-android")).toBe(true);
    const install = steps.find((step) => step.run?.includes("cargo install cargo-ndk"))?.run ?? "";
    expect(install).toContain("cargo install cargo-ndk --version 4.1.2 --locked");
    expect(install).toContain('sdkmanager" --install "ndk;28.2.13676358"');
    expect(install).toContain("ANDROID_NDK_HOME=$ANDROID_HOME/ndk/28.2.13676358");
    const gradle = steps.find((step) => /\.\/gradlew assembleRelease\b/.test(step.run ?? ""))?.run ?? "";
    // r28 is only for cargo-ndk. The C++ modules (llama.rn, whisper.rn, ...) keep the NDK
    // every tested APK was built with, so Gradle gets no override.
    expect(gradle).toContain("assembleRelease");
    expect(gradle).not.toContain("ndkVersion");
    const rustCaches = steps.filter((step) => step.with?.path === "apps/mobile/modules/iroh-transport/rust/target");
    expect(rustCaches).toHaveLength(2);
    expect(rustCaches.map((step) => [step.uses, step.if])).toEqual([
      ["actions/cache@v6", "inputs.save-caches == 'true'"],
      ["actions/cache/restore@v6", "inputs.save-caches != 'true'"],
    ]);
  });
});
