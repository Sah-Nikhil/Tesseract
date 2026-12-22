// v0.35 (ADR-0055 amendment, 2026-11-17): "Restore this version" on the phone.
//
// The whole sequence (claim the note, wait for its editor to close and save, hold the
// note, push, restore, write and read back, seed the cache) is `lib/phone-restore.ts`,
// where jest drives it. This file wires the real steps in and owns the confirm sheet,
// the same Sheet-with-steps pattern Disconnect uses (`disconnect-desktop.tsx`).
//
// ADR-0055 amendment 2: a restore runs only with the note's editor closed. Claiming the
// note makes the note screen under this one swap its body for "Restoring…", which
// unmounts the editor and saves its last text; the restore goes on once that save is
// done. The restore is owned per note by `noteWriteGate`, not by this component, so
// leaving this screen and coming back joins it instead of starting a second one.

import { useEffect, useState } from 'react';
import { useRouter } from 'expo-router';
import { useQueryClient } from '@tanstack/react-query';
import type { TesseractObject } from '@tesseract/shared';

import { View } from '@/tw';
import { restoreNoteVersion } from '@/api/client';
import { pushNoteNow } from '@/api/push-note';
import { pairingForRun } from '@/api/sync';
import { isCredentialCurrent } from '@/lib/pairing-store';
import { applyRestoredNote, getNoteSyncState } from '@/db/queries';
import { Button } from '@/components/ui/button';
import { Sheet } from '@/components/ui/sheet';
import { Text } from '@/components/ui/text';
import { LOCAL_LIST_QUERY_KEYS } from '@/lib/local-refresh';
import { noteDrafts } from '@/lib/note-drafts';
import { noteWriteGate } from '@/lib/note-session';
import { canRetryRestore, restoreOutcomeMessage } from '@/lib/note-restore';
import { phoneRestoreMessage, runPhoneRestore, type PhoneRestoreDeps, type PhoneRestoreResult } from '@/lib/phone-restore';
import { showToast } from '@/lib/toast';

type Failure = Exclude<PhoneRestoreResult, { kind: 'restored'; verified: true }>;

type Step =
  | { kind: 'closed' }
  | { kind: 'confirm' }
  | { kind: 'working' }
  | { kind: 'result'; result: Failure };


function realDeps(
  noteId: string,
  versionId: string,
  generation: number,
  cache: { seed: (local: TesseractObject) => void; forget: () => void },
): PhoneRestoreDeps {
  const run = () => pairingForRun(generation);
  return {
    flushOpen: () => noteDrafts.flushOpen(noteId),
    whenClosed: () => noteDrafts.whenClosed(noteId),
    loadNote: async () => getNoteSyncState((await run()).db, noteId),
    pushPending: () => pushNoteNow(noteId, generation),
    restore: (modifiedAt) => restoreNoteVersion(noteId, versionId, modifiedAt, generation),
    // One transaction for the check and the write, then a read-back (`applyRestoredNote`).
    // Also writes a 409's current row.
    writeLocal: async (object) => applyRestoredNote((await run()).db, object),
    seed: (local) => { if (isCredentialCurrent(generation)) cache.seed(local); },
    forget: () => { if (isCredentialCurrent(generation)) cache.forget(); },
  };
}

function canRetry(result: Failure): boolean {
  switch (result.kind) {
    case 'restored':
    case 'busy':
      return false;
    case 'save-failed':
    case 'still-open':
    case 'writer-busy':
      return true;
    default:
      return canRetryRestore(result);
  }
}

export function RestoreVersionControl({ noteId, versionId, generation }: { noteId: string; versionId: string; generation: number }) {
  const router = useRouter();
  const qc = useQueryClient();
  // A restore of this note may already be running (started before this screen was
  // last left): show it as working and join it rather than offer a second one.
  const [step, setStep] = useState<Step>(() =>
    noteWriteGate.restoreOwner(noteId)?.versionId === versionId ? { kind: 'working' } : { kind: 'closed' },
  );

  /** What every ending does to the rest of the app's views of this note. The note's own
   *  query was seeded from the verified row (or forgotten, so it is read again); this
   *  only refreshes the lists and the history. */
  const refreshLists = () => {
    LOCAL_LIST_QUERY_KEYS.forEach((queryKey) => {
      void qc.invalidateQueries({ queryKey: [...queryKey] });
    });
    void qc.invalidateQueries({ queryKey: ['captureStream'] });
    void qc.invalidateQueries({ queryKey: ['noteHistory', noteId] });
  };

  const finish = (result: PhoneRestoreResult) => {
    refreshLists();
    if (result.kind === 'restored' && result.verified) {
      setStep({ kind: 'closed' });
      showToast('Version restored');
      router.dismissTo(`/note/${noteId}`);
      return;
    }
    setStep({ kind: 'result', result: result as Failure });
  };

  const fail = (e: unknown) => {
    setStep({ kind: 'result', result: { kind: 'failed', reason: 'failed' } });
    showToast(`Restore failed: ${String(e)}`);
  };

  // Joining a restore that was already running when this screen mounted.
  useEffect(() => {
    const running = noteWriteGate.restoreOwner(noteId);
    if (!running || running.versionId !== versionId) return;
    let live = true;
    (running.promise as Promise<PhoneRestoreResult>).then(
      (result) => {
        if (live && isCredentialCurrent(generation)) finish(result);
      },
      (e: unknown) => {
        if (live && isCredentialCurrent(generation)) fail(e);
      },
    );
    return () => {
      live = false;
    };
    // Only on mount: a restore started from this screen is awaited by `restore` below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const restore = async () => {
    if (!isCredentialCurrent(generation)) {
      setStep({ kind: 'result', result: { kind: 'failed', reason: 'offline' } });
      return;
    }
    // `claimRestore` is the double-submit guard: a second call joins the first.
    setStep({ kind: 'working' });
    try {
      const result = await runPhoneRestore(
        noteWriteGate,
        noteId,
        versionId,
        realDeps(noteId, versionId, generation, {
          seed: (local) => qc.setQueryData(['note', noteId], local),
          // No verified row (or a restore that changed nothing): never let the body mount
          // from the cache. A reset, not a remove: the note screen's observer stays
          // mounted, sees "no data" and shows Loading until the database read lands.
          forget: () => void qc.resetQueries({ queryKey: ['note', noteId], exact: true }),
        }),
      );
      if (isCredentialCurrent(generation)) finish(result);
      else setStep({ kind: 'result', result: { kind: 'failed', reason: 'offline' } });
    } catch (e) {
      if (isCredentialCurrent(generation)) fail(e);
      else setStep({ kind: 'result', result: { kind: 'failed', reason: 'offline' } });
    }
  };

  const working = step.kind === 'working';
  const close = () => {
    if (!working) setStep({ kind: 'closed' });
  };

  return (
    <>
      <Button
        label="Restore this version"
        icon="arrow-undo-outline"
        variant="ghost"
        size="sm"
        disabled={working}
        onPress={() => setStep({ kind: 'confirm' })}
      />
      {/* Mounted only while open, like every Sheet here (see `sheet.tsx`). Not
          dismissible while working: closing it would only hide a restore that keeps
          going. */}
      {step.kind !== 'closed' && (
        <Sheet
          open
          onClose={close}
          dismissible={!working}
          title={step.kind === 'result' ? 'Not restored' : 'Restore this version?'}
        >
          {step.kind === 'confirm' && (
            <>
              <Text variant="body">
                The note goes back to this version on your desktop and on this phone. Its current text is kept in
                its history, so you can come back to it.
              </Text>
              <View className="mt-5 flex-row flex-wrap justify-end gap-2">
                <Button label="Cancel" variant="ghost" onPress={close} />
                <Button label="Restore" onPress={() => void restore()} />
              </View>
            </>
          )}

          {working && <Text variant="body">Restoring with your desktop…</Text>}

          {step.kind === 'result' && (
            <>
              <Text variant="body">{phoneRestoreMessage(step.result, restoreOutcomeMessage)}</Text>
              <View className="mt-5 flex-row flex-wrap justify-end gap-2">
                <Button label="Close" variant="ghost" onPress={close} />
                {(step.result.kind === 'restored' || step.result.kind === 'save-failed') && (
                  <Button label="Open the note" onPress={() => router.dismissTo(`/note/${noteId}`)} />
                )}
                {canRetry(step.result) && (
                  <Button
                    label={step.result.kind === 'conflict' && step.result.pulled ? 'Restore anyway' : 'Try again'}
                    onPress={() => void restore()}
                  />
                )}
              </View>
            </>
          )}
        </Sheet>
      )}
    </>
  );
}
