// v0.35 round 11: the note screen's offer of the phone's own version, kept after "Take the
// desktop's version" (`lib/phone-copy.ts`). Shown on every note screen that has a copy,
// editable or read-only, so the phone's text is never out of reach: a note whose desktop
// version has a table, a wikilink or a markdown body still shows the phone's words here,
// readable and selectable. A part is removed from the database only after it was used and
// its save succeeded, or when the user discards the copy.

import { useState } from 'react';

import { ScrollView, View } from '@/tw';
import { Button } from '@/components/ui/button';
import { Text } from '@/components/ui/text';
import {
  canUsePhoneBody,
  phoneCopyBodyText,
  phoneCopyMessage,
  type PhoneCopyPart,
  type StoredPhoneCopy,
} from '@/lib/phone-copy';
import { showToast } from '@/lib/toast';

/** Lines of the phone's text shown before "Show all". */
const PREVIEW_LINES = 6;

export function PhoneCopyStrip({
  copies,
  editable,
  applyTitle,
  applyBody,
  remove,
}: {
  /** The note's copies, newest first; the strip offers the newest. */
  copies: StoredPhoneCopy[];
  /** Whether the note screen edits this note (its editor is mounted). */
  editable: boolean;
  /** Put the phone's title back; resolves true once it is saved. */
  applyTitle: (title: string | null) => Promise<boolean>;
  /** Put the phone's body into the open editor; resolves true once it is saved. */
  applyBody: (content: string | null) => Promise<boolean>;
  /** Drop one part (after it was used) or the whole copy (`null`, discarded). Resolves
   *  false when nothing was removed because the note is gone (round 13): the save went
   *  nowhere, so the copy stays. */
  remove: (key: string, part: PhoneCopyPart | null) => Promise<boolean>;
}) {
  const [busy, setBusy] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const first = copies[0];
  if (!first) return null;
  const { key, copy } = first;
  const bodyUsable = copy.body ? canUsePhoneBody(copy.body, editable) : false;
  const bodyText = copy.body ? phoneCopyBodyText(copy.body) : '';

  const run = async (work: () => Promise<boolean>, part: PhoneCopyPart | null, failure: string) => {
    setBusy(true);
    try {
      if (!(await work()) || !(await remove(key, part))) showToast(failure);
    } catch (e) {
      showToast(`${failure} (${String(e)})`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <View className="gap-2 bg-muted px-4 py-2">
      <Text variant="caption">{phoneCopyMessage(copy, { bodyUsable, more: copies.length - 1 })}</Text>
      {copy.title ? (
        <View className="gap-1">
          <Text variant="caption" className="text-foreground" selectable>
            {`Phone’s title: ${copy.title.value ?? 'no title'}`}
          </Text>
          <View className="flex-row justify-end">
            <Button
              label="Use this title"
              size="sm"
              variant="ghost"
              disabled={busy}
              onPress={() => {
                const value = copy.title?.value ?? null;
                void run(() => applyTitle(value), 'title', "Couldn't save the title. Your phone's version is still kept.");
              }}
            />
          </View>
        </View>
      ) : null}
      {copy.body ? (
        <View className="gap-1">
          <Text variant="caption">Phone’s text:</Text>
          <ScrollView className={expanded ? 'max-h-[240px]' : undefined} nestedScrollEnabled>
            <Text
              variant="caption"
              className="text-foreground"
              selectable
              numberOfLines={expanded ? undefined : PREVIEW_LINES}
            >
              {bodyText || '(empty)'}
            </Text>
          </ScrollView>
          <View className="flex-row justify-end gap-2">
            {bodyText.length > 0 ? (
              <Button
                label={expanded ? 'Show less' : 'Show all'}
                size="sm"
                variant="ghost"
                onPress={() => setExpanded((v) => !v)}
              />
            ) : null}
            {bodyUsable ? (
              <Button
                label="Use this text"
                size="sm"
                variant="ghost"
                disabled={busy}
                onPress={() => {
                  const content = copy.body?.content ?? null;
                  void run(() => applyBody(content), 'body', "Couldn't save the text. Your phone's version is still kept.");
                }}
              />
            ) : null}
          </View>
        </View>
      ) : null}
      <View className="flex-row justify-end">
        <Button
          label="Discard phone’s version"
          size="sm"
          variant="ghost"
          disabled={busy}
          onPress={() =>
            void run(() => Promise.resolve(true), null, "Couldn't discard your phone's version. It is still kept.")
          }
        />
      </View>
    </View>
  );
}
