// One-tap AI setup (docs/plans/one-tap-ai-setup.md) replaced this file's model registry and
// downloader. Model metadata now has one home per artifact — the baseline Whisper in
// `packages/shared/ai-setup/whisper-turbo.json`, the other speech candidates in
// `@tesseract/shared`'s `speech-setup.ts`, the title model in `setup/artifacts.ts` — and
// downloads are the verified, resumable queue in `setup/installer.ts`. Which file a step loads
// is `setup/resolver.ts`.
//
// Kept as a pointer for anyone following an old reference; it exports the resolver's answers
// under their new names only.

export { isSpeechReady, isTitlesReady, resolveSpeechModel, resolveTitleModelPath } from './setup/resolver'
