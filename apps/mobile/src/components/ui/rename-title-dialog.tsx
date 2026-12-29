import { useState } from 'react'
import { BottomSheetTextInput } from '@gorhom/bottom-sheet'
import { useQueryClient } from '@tanstack/react-query'
import type { TesseractObject } from '@tesseract/shared'

import { View } from '@/tw'
import { Button } from './button'
import { Sheet } from './sheet'
import { RADIUS } from './surface'
import { Text } from './text'
import { useTokens } from '@/hooks/use-tokens'
import { textSelectionColors } from '@/lib/text-selection'
import { getDb } from '@/db'
import { ObjectGoneError, patchLocalObject } from '@/db/queries'
import { runSync } from '@/api/sync'
import { NoteRestoringError } from '@/lib/note-session'
import { showToast } from '@/lib/toast'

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
 * React Native has no `window.prompt` and `Alert.prompt` is iOS-only, so this was
 * originally a plain `Modal` — the first in the app, with no dialog primitive to
 * reuse. v0.24 (ADR-0036) moved it onto the shared `Sheet`, which it now shares
 * with the sync detail panel: a fade-in centred card gave no sense of where it came
 * from or how to dismiss it, and the two dialogs had duplicated the same card
 * recipe independently.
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
    try {
      await patchLocalObject(db, target.id, { title: next })
    } catch (e) {
      // v0.35 (ADR-0055 amendment 2): a phone restore of this note holds its row; the
      // rename is refused rather than written around the restore.
      if (e instanceof NoteRestoringError) {
        showToast('This note is being restored. Rename it again when that finishes.')
        return
      }
      if (e instanceof ObjectGoneError) {
        showToast('This was deleted for good on your computer.')
        return
      }
      throw e
    }
    await Promise.all(TITLE_QUERY_KEYS.map((key) => qc.invalidateQueries({ queryKey: key })))
    void qc.invalidateQueries({ queryKey: ['note', target.id] })
    // Best-effort: the row is already flagged needs_push, so a failure here only
    // means the periodic sync trigger pushes it instead.
    void runSync().catch(() => {})
  }

  return (
    // v0.31.12: `keyboardAware`, or the keyboard covers the field, Save and Cancel.
    <Sheet open onClose={onClose} title="Rename" keyboardAware>
      <Text variant="caption" className="mb-3">
        Leave it empty to fall back to the AI-generated title.
      </Text>
      {/* `BottomSheetTextInput`, not the `@/tw` one: gorhom tracks focus through
          its own input to know when to lift the sheet. A plain TextInput here
          leaves the field sitting behind the keyboard, and so does a Sheet
          without `keyboardAware`. Being a raw component it takes `style`, never
          `className`. */}
      <BottomSheetTextInput
        autoFocus
        value={value}
        onChangeText={setValue}
        onSubmitEditing={() => void save()}
        returnKeyType="done"
        placeholder="Untitled"
        placeholderTextColor={tokens['muted-foreground']}
        // Android draws the caret and selection in a stock teal unless told
        // otherwise — off-palette, same correction as the Stream's composer.
        {...textSelectionColors(tokens.primary)}
        style={{
          color: tokens.foreground,
          backgroundColor: tokens['surface-raised'],
          borderWidth: 1,
          borderColor: tokens['hairline-top'],
          borderRadius: RADIUS.md,
          paddingHorizontal: 14,
          paddingVertical: 11,
          fontSize: 15,
          includeFontPadding: false,
        }}
      />
      <View className="mt-5 flex-row justify-end gap-2">
        <Button label="Cancel" variant="ghost" onPress={onClose} />
        <Button label="Save" icon="checkmark" onPress={() => void save()} />
      </View>
    </Sheet>
  )
}
