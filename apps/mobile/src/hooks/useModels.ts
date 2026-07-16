import { useCallback, useEffect, useRef, useState } from 'react'
import * as Network from 'expo-network'
import {
  ensureModel,
  isModelDownloaded,
  isModelDownloading,
  isAbortError,
  abortDownload,
  modelFileSize,
  deleteModel,
  MODELS,
} from '@/ai/modelManager'
import type { ModelDescriptor } from '@/ai/types'
import { getDb } from '@/db'
import { getWifiOnlyPref, setWifiOnlyPref } from '@/db/queries'

// The on-device models surfaced in Settings, in display order. (embeddingGemma is
// not in the registry yet — added with M5 semantic search.)
const UI_MODELS: ModelDescriptor[] = [MODELS.whisperTurbo, MODELS.qwen3]

export type UiModelKey = 'whisperTurbo' | 'qwen3'

export type ModelStatus = {
  descriptor: ModelDescriptor
  /** Fully downloaded and size-verified. */
  downloaded: boolean
  /** Actual on-disk bytes (grows live while downloading; 0 if absent). */
  sizeBytes: number
  /** A download is currently running. */
  downloading: boolean
  /** 0..1 progress while downloading. */
  fraction: number
  /** Last download error, cleared when a new install starts. */
  error: string | null
}

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e))

function snapshot(descriptor: ModelDescriptor, prev?: ModelStatus): ModelStatus {
  return {
    descriptor,
    downloaded: isModelDownloaded(descriptor),
    sizeBytes: modelFileSize(descriptor),
    downloading: prev?.downloading ?? isModelDownloading(descriptor.key),
    fraction: prev?.fraction ?? 0,
    error: prev?.error ?? null,
  }
}

/**
 * Tracks install state of the on-device models and exposes manual install/remove.
 * Downloads live in modelManager's in-flight map, so they keep running (and can be
 * rejoined) even if this hook's component unmounts mid-download.
 */
export function useModels() {
  const [statuses, setStatuses] = useState<Record<string, ModelStatus>>(() => {
    const init: Record<string, ModelStatus> = {}
    for (const d of UI_MODELS) init[d.key] = snapshot(d)
    return init
  })
  // v0.12 D2: Wi-Fi-only-by-default, persisted (db/queries.ts's sync_meta-backed pref).
  const [wifiOnly, setWifiOnlyState] = useState(true)
  useEffect(() => {
    void (async () => {
      const db = await getDb()
      setWifiOnlyState(await getWifiOnlyPref(db))
    })()
  }, [])
  const setWifiOnly = useCallback(async (value: boolean) => {
    setWifiOnlyState(value)
    const db = await getDb()
    await setWifiOnlyPref(db, value)
  }, [])

  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  const patch = useCallback((key: string, next: Partial<ModelStatus>) => {
    if (!mounted.current) return
    setStatuses((prev) => ({ ...prev, [key]: { ...prev[key], ...next } }))
  }, [])

  /** Re-read on-disk state (e.g. after returning to the screen). */
  const refresh = useCallback(() => {
    if (!mounted.current) return
    setStatuses((prev) => {
      const next: Record<string, ModelStatus> = {}
      for (const d of UI_MODELS) next[d.key] = snapshot(d, prev[d.key])
      return next
    })
  }, [])

  useEffect(() => {
    refresh()
  }, [refresh])

  /**
   * v0.12 D2: Wi-Fi-only by default — a download is refused on cellular unless
   * either the persisted preference is off, or the caller passes `allowCellular`
   * (the Settings screen's per-download "download anyway" override).
   */
  const install = useCallback(
    async (key: UiModelKey, allowCellular = false) => {
      const descriptor = MODELS[key as Exclude<keyof typeof MODELS, 'embeddingGemma'>]
      if (wifiOnly && !allowCellular) {
        const state = await Network.getNetworkStateAsync()
        if (state.type !== Network.NetworkStateType.WIFI) {
          patch(key, {
            error: 'Wi-Fi-only downloads are on and this connection isn’t Wi-Fi. Allow cellular to continue.',
          })
          return
        }
      }
      patch(key, { downloading: true, error: null, fraction: 0 })
      try {
        await ensureModel(descriptor, (p) => patch(key, { fraction: p.fraction }))
        patch(key, {
          downloading: false,
          fraction: 1,
          downloaded: true,
          sizeBytes: modelFileSize(descriptor),
        })
      } catch (e) {
        // A user-triggered abort isn't a failure — reset the row, no error banner.
        if (isAbortError(e)) patch(key, { downloading: false, fraction: 0, error: null })
        else patch(key, { downloading: false, error: message(e) })
      }
    },
    [patch, wifiOnly],
  )

  /** Abort an in-flight download; install()'s catch resets the row on rejection. */
  const abort = useCallback((key: UiModelKey) => {
    abortDownload(key)
  }, [])

  const remove = useCallback(
    (key: UiModelKey) => {
      deleteModel(MODELS[key as Exclude<keyof typeof MODELS, 'embeddingGemma'>])
      patch(key, { downloaded: false, sizeBytes: 0, fraction: 0, error: null })
    },
    [patch],
  )

  const models = UI_MODELS.map((d) => statuses[d.key])
  return { models, install, abort, remove, refresh, wifiOnly, setWifiOnly }
}
