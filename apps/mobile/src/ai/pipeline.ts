import { File } from 'expo-file-system'

import { getDb } from '@/db'
import {
  applyMoldResult,
  applyTranscript,
  getContentText,
  listPendingPipeline,
  setPipelineStage,
} from '@/db/queries'
import { wrapPlainText } from '@/lib/tiptap'

import { isModelDownloaded, MODELS } from './modelManager'
import { moldTranscript } from './molding'
import { nextStageOnFailure, parseStage } from './pipelineStage'
import { transcribeAudio } from './transcription'

let running = false

/**
 * v0.12 D3: the foreground pipeline queue — one memo at a time, models loaded per
 * task and released. Call on app foreground and right after every recording (the
 * two trigger points D3 names); re-entrant-safe via the module-level `running` guard,
 * so an overlapping trigger just no-ops rather than double-processing a row.
 *
 * Crash/kill-safe by construction: progress is persisted in `pending_pipeline`
 * after every step (queries.ts), so a relaunch's next call to this function simply
 * resumes whatever stage each row was last left at (D3).
 */
export async function runPipelineQueue(): Promise<void> {
  if (running) return
  running = true
  try {
    const db = await getDb()
    // Rows whose required model isn't downloaded are skipped for this whole run
    // (D8: the bubble offers setup instead of burning the auto-retry budget) —
    // tracked locally so the loop doesn't spin on the same un-processable row.
    const modelMissingFor = new Set<string>()
    for (;;) {
      const pending = (await listPendingPipeline(db)).filter((r) => !modelMissingFor.has(r.id))
      const row = pending[0]
      if (!row) break

      const { step } = parseStage(row.stage)
      const modelReady =
        step === 'transcribe' ? isModelDownloaded(MODELS.whisperTurbo) : isModelDownloaded(MODELS.qwen3)
      if (!modelReady) {
        modelMissingFor.add(row.id)
        continue
      }

      try {
        if (step === 'transcribe') {
          if (!row.wavPath) throw new Error('missing wav_path for a transcribe-stage row')
          const { transcript } = await transcribeAudio(row.wavPath, { memoId: row.id })
          await applyTranscript(db, row.id, wrapPlainText(transcript))
          try {
            // No `await`: expo-file-system's `File.delete()` is `(): void`, i.e.
            // synchronous. The await was on `undefined` and did nothing — the
            // try/catch is what makes this best-effort, and it still does, because
            // a synchronous throw is exactly what it catches.
            new File(row.wavPath).delete()
          } catch {
            // best-effort — a leftover WAV wastes space but never blocks the pipeline
          }
        } else {
          const contentText = await getContentText(db, row.id)
          const mold = await moldTranscript(contentText, { memoId: row.id })
          await applyMoldResult(db, row.id, mold)
        }
      } catch {
        await setPipelineStage(db, row.id, nextStageOnFailure(row.stage))
      }
    }
  } finally {
    running = false
  }
}
