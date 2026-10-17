import type { ConfigContext, ExpoConfig } from 'expo/config'

// Extends the static config in app.json. No auth plugin (v0.11 has no accounts —
// device pairing via QR is the gate, CONTEXT.md: single-user, one Vault). Native
// model-integration plugins carried over from Diktafone verbatim (ADR-0011) —
// dormant until v0.12 wires actual inference, but the native linking must be
// present from the first `expo prebuild` or a later add means a full re-prebuild.
export default ({ config }: ConfigContext): ExpoConfig => ({
  ...config,
  name: config.name ?? 'Tesseract',
  slug: config.slug ?? 'tesseract-mobile',
  android: {
    ...config.android,
    // v0.31.14 — mDNS rediscovery (v0.11 D5) needs a multicast lock, and acquiring one
    // without this permission throws. react-native-zeroconf declares nothing, so its
    // scan never started on Android and every later stop threw "MulticastLock
    // under-locked". The committed manifest carries it too; a test keeps them equal.
    permissions: [...(config.android?.permissions ?? []), 'android.permission.CHANGE_WIFI_MULTICAST_STATE'],
    // v0.32.1 — no Google Drive copy of the phone's plaintext database, memos and
    // attachments. Expo's `withAllowBackup` writes this into the manifest on prebuild;
    // the committed manifest says the same, and `./plugins/withNoBackup` below adds the
    // Android 12+ rules that also cover device-to-device transfer. A test keeps all
    // three in step (scripts/lib/no-android-backup.test.ts).
    allowBackup: false,
  },
  plugins: [
    ...(config.plugins ?? []),
    // v0.24.4 — the splash. This entry does NOT configure the build we ship:
    // `android/` is committed and hand-patched in this project (docs/ops/git-release.md's
    // Gotchas), so the real configuration is the native files themselves —
    // res/values{,-night}/colors.xml, res/values/styles.xml, MainActivity.kt and the
    // two vector drawables copied from assets/splash/. It exists so that a future
    // `expo prebuild --clean` regenerates the SAME splash instead of silently
    // restoring Expo's white-ground placeholder, which is what it had been showing
    // since the project was scaffolded. Change one, change the other.
    //
    // `drawable` (not `image`) because the mark is a vector: it stays crisp at every
    // density and a palette change is a one-line edit rather than ten re-rendered
    // PNGs. Taking this branch means the plugin copies the XML verbatim and ignores
    // `imageWidth` — the 288dp canvas and 160dp mark are baked into the files.
    [
      'expo-splash-screen',
      {
        backgroundColor: '#f9f9f9', // --background, light  (packages/shared/src/tokens.ts)
        dark: { backgroundColor: '#111111' }, // --background, dark
        android: {
          drawable: {
            icon: './assets/splash/splashscreen_logo.xml',
            darkIcon: './assets/splash/splashscreen_logo_night.xml',
          },
        },
      },
    ],
    // Allow cleartext HTTP so the sync client can reach the desktop over LAN/Tailscale
    // (http://, no TLS — ADR-0011 local-only, single-user). Debug manifests already
    // set this; release/main did not, so release builds silently failed every sync
    // push. Placed here (not the generated manifest) so `prebuild --clean` can't drop it.
    ['expo-build-properties', { android: { usesCleartextTraffic: true } }],
    // On-device LLM/embeddings runtime (Qwen3 + EmbeddingGemma, v0.12).
    'llama.rn',
    // On-device recording (v0.11 D7 — voice memo capture; transcription is v0.12).
    ['expo-audio', { microphonePermission: 'Allow Tesseract to record voice memos.' }],
    [
      '@siteed/audio-studio',
      {
        enablePhoneStateHandling: false,
        enableDeviceDetection: false,
        iosConfig: { microphoneUsageDescription: 'Allow Tesseract to record voice memos.' },
      },
    ],
    // v0.26 (ADR-0041) — the transcription queue's Android foreground service.
    //
    // Referenced by path, not imported and passed as a function: `ExpoConfig`'s
    // `plugins` type admits `string | [string, any]` and nothing else, so an inline
    // `ConfigPlugin` fails the typecheck (checked — it is not a style choice).
    //
    // Same standing as the splash entry above: `android/` is committed and already
    // carries the `<service>` and the permission, so this exists to keep a future
    // `expo prebuild --clean` from silently dropping them. Change one, change the
    // other.
    './plugins/withPipelineService',
    // v0.32.1 — `android:dataExtractionRules` and its res/xml file, so a future
    // `expo prebuild --clean` keeps device-to-device transfer excluded as well. Same
    // standing as the entry above: the committed `android/` already carries both.
    './plugins/withNoBackup',
    // QR pairing scan (v0.10 D3 payload).
    [
      'expo-camera',
      {
        cameraPermission: 'Allow Tesseract to scan your desktop\'s pairing QR code.',
      },
    ],
  ],
})
