import AsyncStorage from '@react-native-async-storage/async-storage'

import { createScriptCheckStore, formatScriptCheckLine, type ScriptCheckEntry, type ScriptCheckState } from './scriptChecks'

// v0.37.2 (the user's decision of 2026-12-21): the wrong-script count (`scriptChecks.ts`), kept in
// AsyncStorage like the pipeline timings and logged as a `[script]` line for logcat. Writes are
// fire-and-forget: losing a diagnostics record is never worth failing a transcription over.
const STORAGE_KEY = 'tesseract-script-checks'

const store = createScriptCheckStore({
  read: () => AsyncStorage.getItem(STORAGE_KEY),
  write: (value) => AsyncStorage.setItem(STORAGE_KEY, value),
})

export function subscribeScriptChecks(listener: () => void): () => void {
  return store.subscribe(listener)
}

export function getScriptChecks(): ScriptCheckState {
  return store.get()
}

export function hydrateScriptChecks(): Promise<void> {
  return store.hydrate()
}

/** Count one wrong-script memo. Never throws. */
export function recordScriptCheck(entry: ScriptCheckEntry): void {
  try {
    store.record(entry)
    void store.hydrate()
    console.log(`[script] ${formatScriptCheckLine(entry)}`)
  } catch {
    // Diagnostics only.
  }
}
