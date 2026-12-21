import { AndroidConfig, withAndroidManifest, type ConfigPlugin } from 'expo/config-plugins';

type ManifestService = NonNullable<AndroidConfig.Manifest.ManifestApplication['service']>[number];

// v0.26 (ADR-0041): the manifest half of the pipeline foreground service.
//
// This plugin does NOT configure the build we ship. `android/` is committed and
// hand-patched in this project, so the real declaration is the one already in
// `android/app/src/main/AndroidManifest.xml` — exactly the arrangement
// `app.config.ts` documents for the splash. This exists so a future
// `expo prebuild --clean` regenerates the same `<service>` and the same permission
// instead of silently dropping them, at which point `startForegroundService` starts
// failing with "Unable to start service ... not found" and the queue quietly goes
// back to being foreground-only. Change one, change the other.
//
// The Kotlin class lives in the local module (`modules/pipeline-service/`), which
// autolinking compiles into the app — but autolinking does not write manifest
// entries, so a service class with no `<service>` element is a class Android will
// not start.

const SERVICE_NAME = 'expo.modules.pipelineservice.PipelineForegroundService';

// v0.37 (ADR-0058, 2026-12-12; fix round 1): the swipe watch for a recording in progress.
// A plain started service (no foreground type): its only job is `onTaskRemoved`, which
// Android calls only while `stopWithTask` is false.
const WATCH_SERVICE_NAME = 'expo.modules.pipelineservice.RecorderTaskWatchService';

// Required from API 34 for a `dataSync` foreground service. FOREGROUND_SERVICE,
// WAKE_LOCK and POST_NOTIFICATIONS are already declared by other libraries in this
// app, so this is the only one that has to be added.
const PERMISSION = 'android.permission.FOREGROUND_SERVICE_DATA_SYNC';

export const withPipelineService: ConfigPlugin = (config) =>
  withAndroidManifest(config, (mod) => {
    AndroidConfig.Permissions.ensurePermissions(mod.modResults, [PERMISSION]);

    const application = AndroidConfig.Manifest.getMainApplicationOrThrow(mod.modResults);
    application.service = application.service ?? [];

    // Idempotent: prebuild can run repeatedly, and a duplicated `<service>` with
    // differing attributes is a manifest-merger failure rather than a warning.
    if (!application.service.some((s) => s.$['android:name'] === WATCH_SERVICE_NAME)) {
      application.service.push({
        $: {
          'android:name': WATCH_SERVICE_NAME,
          'android:enabled': 'true',
          'android:exported': 'false',
          'android:stopWithTask': 'false',
        },
      } as unknown as ManifestService);
    }

    const existing = application.service.find(
      (s) => s.$['android:name'] === SERVICE_NAME,
    );
    if (existing) return mod;

    // `android:stopWithTask` is not in `ManifestServiceAttributes`, so the literal
    // is built and cast rather than pushed inline — an excess-property error on an
    // attribute Android has had since API 14.
    const service = {
      $: {
        'android:name': SERVICE_NAME,
        'android:enabled': 'true',
        'android:exported': 'false',
        'android:foregroundServiceType': 'dataSync',
        // The whole point: swiping the app out of Recents must not take the queue
        // with it. Note the honest limit stated in ADR-0041 — some OEMs tear the RN
        // host down anyway, and then JS stops regardless of this flag.
        'android:stopWithTask': 'false',
      },
    } as unknown as ManifestService;
    application.service.push(service);

    return mod;
  });

export default withPipelineService;
