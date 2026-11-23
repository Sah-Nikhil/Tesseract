// v0.35 round 13: the note screen for an id that is no longer on the phone. Before, the
// screen waited for a row that would never come and showed "Loading…" for ever; a phone
// copy kept for that note (`lib/phone-copy.ts`) was then out of reach. Now it says the note
// is gone and opens what the phone kept of it: the notes its copies became
// (`lib/phone-copy-rescue.ts`), or, for a copy a sync has not turned into a note yet, a
// button that does it now.

import { useEffect, useState } from 'react';
import { useRouter } from 'expo-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { UNTITLED_LABEL } from '@tesseract/shared';

import { View } from '@/tw';
import { getDb } from '@/db';
import { missingNoteLeftovers, rescueOrphanPhoneCopies } from '@/db/queries';
import { isSyncing, subscribeSyncActivity } from '@/api/sync';
import { Bloom } from '@/components/ui/bloom';
import { Button } from '@/components/ui/button';
import { ScreenHeader } from '@/components/ui/screen-header';
import { Text } from '@/components/ui/text';
import { onRunEnd } from '@/lib/local-refresh';
import { missingNoteMessage, missingNoteQueryKey } from '@/lib/phone-copy-rescue';
import { showToast } from '@/lib/toast';

export function MissingNote({ id }: { id: string }) {
  const router = useRouter();
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const { data } = useQuery({
    queryKey: [...missingNoteQueryKey(id)],
    queryFn: async () => missingNoteLeftovers(await getDb(), id),
  });
  // A sync run may turn a leftover copy into a note, or bring the note back.
  useEffect(
    () =>
      subscribeSyncActivity(
        onRunEnd(isSyncing, () => {
          void qc.invalidateQueries({ queryKey: [...missingNoteQueryKey(id)] });
          void qc.invalidateQueries({ queryKey: ['note', id] });
        }),
      ),
    [qc, id],
  );

  const keepNow = async () => {
    setBusy(true);
    try {
      const made = await rescueOrphanPhoneCopies(await getDb(), id);
      await qc.invalidateQueries({ queryKey: [...missingNoteQueryKey(id)] });
      if (made.length === 1) router.replace(`/note/${made[0]}`);
    } catch (e) {
      showToast(`Couldn't keep your phone's version. It is still on this phone. (${String(e)})`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <View className="flex-1 bg-background">
      <Bloom height={0.3} />
      <ScreenHeader title="" eyebrow="Note" onBack={() => router.back()} />
      <View className="gap-3 px-6 pt-6">
        <Text variant="body">
          {missingNoteMessage({ rescued: data?.rescued.length ?? 0, leftover: data?.leftover ?? 0 })}
        </Text>
        {data && data.leftover > 0 ? (
          <View className="flex-row">
            <Button
              label="Keep it as a new note"
              size="sm"
              variant="primary"
              disabled={busy}
              onPress={() => void keepNow()}
            />
          </View>
        ) : null}
        {data?.rescued.map((note) => (
          <View key={note.id} className="flex-row">
            <Button
              label={`Open “${note.title || UNTITLED_LABEL}”`}
              size="sm"
              variant="primary"
              onPress={() => router.replace(`/note/${note.id}`)}
            />
          </View>
        ))}
      </View>
    </View>
  );
}
