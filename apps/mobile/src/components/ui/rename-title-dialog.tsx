import { useState } from 'react'
import { Modal, KeyboardAvoidingView, Platform } from 'react-native'
import { useQueryClient } from '@tanstack/react-query'
import type { TesseractObject } from '@tesseract/shared'

import { View, Text, Pressable, TextInput } from '@/tw'
import { useTokens } from '@/hooks/use-tokens'
import { getDb } from '@/db'
import { patchLocalObject } from '@/db/queries'
import { runSync } from '@/api/sync'

/** Every query that renders an Object's title. A rename touches one row but shows
 *  on several surfaces, and mobile has no shared invalidator like desktop's
 *  `invalidateObjectViews` — this list is it. */
const TITLE_QUERY_KEYS = [['timeline'], ['captureStream'], ['notes'], ['collectionMembers'], ['search']]

export interface RenameTarget {
  id: string
  /** Seeded with what the row actually displays, so renaming an AI-titled memo
   *  means editing that title rather than retyping it from scratch. */
  initialValue: string
}

/** Build the target for a list row's rename action. */
export function renameTargetFor(object: TesseractObject): RenameTarget {
  return { id: object.id, initialValue: object.title ?? object.aiTitle ?? '' }
}

/**
 * v0.16.1: rename an Object from a list row. Writes the user-owned `title` (which
 * beats `ai_title` everywhere a title is displayed) via `patchLocalObject`, so the
 * edit is local-first with `needs_push=1` and reaches the desktop on the next sync
 * — the same path note/[id].tsx's title field already uses. Clearing the field
 * stores NULL, dropping the override so the AI title shows again.
 *
 * React Native has no `window.prompt` and `Alert.prompt` is iOS-only, so this is a
 * plain `Modal` — the first in the app; there's no dialog primitive to reuse yet.
 */
export function RenameTitleDialog({
  target,
  onClose,
}: {
  target: RenameTarget | null
  onClose: () => void
}) {
  // Mounted only while open, and keyed by id, so the draft state below is seeded
  // at mount and never needs an effect to re-sync when the target changes.
  if (!target) return null
  return <RenameModal key={target.id} target={target} onClose={onClose} />
}

function RenameModal({ target, onClose }: { target: RenameTarget; onClose: () => void }) {
  const qc = useQueryClient()
  const tokens = useTokens()
  const [value, setValue] = useState(target.initialValue)

  const save = async () => {
    const next = value.trim() || null
    onClose()
    const db = await getDb()
    await patchLocalObject(db, target.id, { title: next })
    await Promise.all(TITLE_QUERY_KEYS.map((key) => qc.invalidateQueries({ queryKey: key })))
    void qc.invalidateQueries({ queryKey: ['note', target.id] })
    // Best-effort: the row is already flagged needs_push, so a failure here only
    // means the periodic sync trigger pushes it instead.
    void runSync().catch(() => {})
  }

  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      {/* KeyboardAvoidingView is plain RN (not the `@/tw` CSS-enabled set), so it
          takes a style, not a className — same as note/[id].tsx's toolbar. */}
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        style={{ flex: 1 }}
      >
        <View className="flex-1 items-center justify-center px-6 bg-overlay">
          <View className="w-full rounded-2xl bg-card border border-border p-4">
            <Text className="text-foreground text-base font-semibold mb-1">Rename</Text>
            <Text className="text-muted-foreground text-xs mb-3">
              Leave it empty to fall back to the AI-generated title.
            </Text>
            <TextInput
              autoFocus
              value={value}
              onChangeText={setValue}
              onSubmitEditing={() => void save()}
              returnKeyType="done"
              placeholder="Untitled"
              placeholderTextColor={tokens['muted-foreground']}
              className="text-foreground border border-border rounded-lg px-3 py-2"
            />
            <View className="flex-row justify-end gap-2 mt-4">
              <Pressable onPress={onClose} className="px-4 py-2 rounded-lg bg-muted">
                <Text className="text-foreground">Cancel</Text>
              </Pressable>
              <Pressable onPress={() => void save()} className="px-4 py-2 rounded-lg bg-primary">
                <Text className="text-primary-foreground">Save</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  )
}
