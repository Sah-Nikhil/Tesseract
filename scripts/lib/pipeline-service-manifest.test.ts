import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// v0.26 (ADR-0041): the pipeline foreground service is declared in TWO places, and
// they are the same fact written twice.
//
// `android/` is committed and hand-patched in this project, so the manifest is what
// actually ships; `apps/mobile/plugins/withPipelineService.ts` exists so a future
// `expo prebuild --clean` regenerates the same thing instead of silently dropping
// it. That is the arrangement `app.config.ts` already documents for the splash — and
// the splash is where this repo learned what two copies of one value cost (the
// `MARK_DP` / `0.4507` pair, which v0.24.12 finally generated from one source).
//
// Neither copy can be generated from the other, so this is the next best thing:
// assert they agree. Every failure mode it guards is silent. A manifest without the
// `<service>` makes `startForegroundService` fail, the TS wrapper swallows it (by
// design — a refused service must never fail a transcription), and the only symptom
// is memos quietly not finishing with the screen off, which is indistinguishable
// from the bug v0.26 fixed. A plugin that disagrees with the manifest is a landmine
// that goes off on some future prebuild with nothing pointing back at this change.
//
// **It lives in `scripts/` rather than `apps/mobile/src/`** because it reads files
// off disk: `apps/mobile`'s tsconfig is `"types": ["jest"]` with no node types
// available anywhere in that workspace, so `node:fs` there is a typecheck error and
// the fix would be a `bun install` a worktree must not do. `scripts` is in the bun
// test scope (v0.27.1) and already typed for exactly this.

const REPO_ROOT = join(import.meta.dir, "..", "..");
const MOBILE = join(REPO_ROOT, "apps", "mobile");

const manifest = readFileSync(
  join(MOBILE, "android", "app", "src", "main", "AndroidManifest.xml"),
  "utf8",
);
const plugin = readFileSync(join(MOBILE, "plugins", "withPipelineService.ts"), "utf8");

const SERVICE_CLASS = "expo.modules.pipelineservice.PipelineForegroundService";
const MODULE_CLASS = "expo.modules.pipelineservice.PipelineServiceModule";
const PERMISSION = "android.permission.FOREGROUND_SERVICE_DATA_SYNC";
const NATIVE_NAME = "PipelineService";

const KOTLIN_DIR = join(
  MOBILE,
  "modules",
  "pipeline-service",
  "android",
  "src",
  "main",
  "java",
  "expo",
  "modules",
  "pipelineservice",
);

/** The `<service …/>` element for our class, as raw text. */
function serviceElement(): string {
  const match = new RegExp(`<service[^>]*${SERVICE_CLASS}[^>]*/>`).exec(manifest);
  return match ? match[0] : "";
}

describe("v0_26 the pipeline service is declared, and both declarations agree", () => {
  test("v0_26 the shipped manifest declares the service and the API-34 permission", () => {
    // Without the element, Android answers `startForegroundService` with "Unable to
    // start service … not found". Without the permission, a `dataSync` service
    // throws SecurityException on API 34+ and works fine on an older phone — which
    // is the worse of the two, because it passes on whatever device you test on.
    expect(serviceElement()).not.toBe("");
    expect(manifest).toContain(PERMISSION);
  });

  test("v0_26 the service carries the attributes ADR-0041 commits to", () => {
    const el = serviceElement();
    expect(el).toContain('android:foregroundServiceType="dataSync"');
    // The headline behaviour: swiping the app out of Recents must not take the
    // queue with it. `true` here undoes the phase and nothing else changes.
    expect(el).toContain('android:stopWithTask="false"');
    expect(el).toContain('android:exported="false"');
    expect(el).toContain('android:enabled="true"');
  });

  test("v0_26 the config plugin writes the same class, permission and attributes", () => {
    expect(plugin).toContain(SERVICE_CLASS);
    expect(plugin).toContain(PERMISSION);
    // Pairwise against the manifest rather than a second literal list, so this keeps
    // holding if an attribute is ever added to both.
    const el = serviceElement();
    for (const attr of ["foregroundServiceType", "stopWithTask", "exported", "enabled"]) {
      const found = new RegExp(`android:${attr}="([^"]*)"`).exec(el);
      expect(found).not.toBeNull();
      expect(plugin).toContain(`'android:${attr}': '${found ? found[1] : ""}'`);
    }
  });

  test("v0_26 app.config.ts still references the plugin", () => {
    // The plugin's entire job is to survive `prebuild --clean`. Dropped from the
    // config, it is a file that runs at no point ever, and nothing says so.
    const appConfig = readFileSync(join(MOBILE, "app.config.ts"), "utf8");
    expect(appConfig).toContain("'./plugins/withPipelineService'");
  });

  test("v0_26 the Kotlin classes the manifest and autolinking name both exist", () => {
    // A renamed package or class is a manifest pointing at nothing — and it builds,
    // because neither the manifest nor `expo-module.config.json` is checked against
    // the source.
    const service = readFileSync(join(KOTLIN_DIR, "PipelineForegroundService.kt"), "utf8");
    expect(service).toContain("package expo.modules.pipelineservice");
    expect(service).toContain("class PipelineForegroundService : Service()");

    const module = readFileSync(join(KOTLIN_DIR, "PipelineServiceModule.kt"), "utf8");
    expect(module).toContain("package expo.modules.pipelineservice");
    expect(module).toContain("class PipelineServiceModule : Module()");
  });

  test("v0_26 expo-module.config.json, the Kotlin Name() and the JS lookup all agree", () => {
    // Autolinking finds `./modules` with no registration anywhere, so a mismatch
    // here reads at runtime as "the module is simply not there" — never as a build
    // error, and `requireOptionalNativeModule` turns it into a silent null by
    // design.
    const config = JSON.parse(
      readFileSync(
        join(MOBILE, "modules", "pipeline-service", "expo-module.config.json"),
        "utf8",
      ),
    ) as { platforms: string[]; android: { modules: string[] } };
    expect(config.platforms).toEqual(["android"]);
    expect(config.android.modules).toEqual([MODULE_CLASS]);

    const module = readFileSync(join(KOTLIN_DIR, "PipelineServiceModule.kt"), "utf8");
    expect(module).toContain(`Name("${NATIVE_NAME}")`);

    const index = readFileSync(
      join(MOBILE, "modules", "pipeline-service", "index.ts"),
      "utf8",
    );
    expect(index).toContain(`requireOptionalNativeModule<PipelineServiceNativeModule>('${NATIVE_NAME}')`);
  });

  test("v0_26 the wake lock still has a ceiling and is released on destroy", () => {
    // The one defect in this phase that costs the user something whether or not they
    // notice it. Three guards, and this pins two of them in the file that owns them
    // (the third, `stopPipelineService()` in the drain's `finally`, is TS).
    const service = readFileSync(join(KOTLIN_DIR, "PipelineForegroundService.kt"), "utf8");
    expect(service).toContain("lock.acquire(WAKE_LOCK_TIMEOUT_MS)");
    expect(service).toContain("override fun onDestroy()");
    expect(service).toMatch(/onDestroy\(\)\s*\{\s*releaseWakeLock\(\)/);
    // A non-sticky service, because a restart after a process kill would hold a
    // wake lock over a JS queue that no longer exists.
    //
    // Asserted as the ABSENCE of the sticky form, not the presence of the
    // non-sticky one. `toContain("return START_NOT_STICKY")` looks equivalent and
    // is not: `onStartCommand` returns in two places, so flipping the one that
    // matters still leaves the other to satisfy it. That exact mistake was in this
    // test when it was written, and only showed up when the flip was tried.
    // (`START_NOT_STICKY` does not contain `START_STICKY` as a substring, so this
    // does not accidentally match itself.)
    expect(service).not.toContain("return START_STICKY");
    expect(service.split("return START_NOT_STICKY").length - 1).toBe(2);
  });
});
