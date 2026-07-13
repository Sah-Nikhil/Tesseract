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
  plugins: [
    ...(config.plugins ?? []),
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
    // QR pairing scan (v0.10 D3 payload).
    [
      'expo-camera',
      {
        cameraPermission: 'Allow Tesseract to scan your desktop\'s pairing QR code.',
      },
    ],
  ],
})
