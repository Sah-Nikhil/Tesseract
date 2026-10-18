import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';

import { View } from '@/tw';
import { Button } from '@/components/ui/button';
import { Group, GroupRow } from '@/components/ui/group';
import { Sheet } from '@/components/ui/sheet';
import { Text } from '@/components/ui/text';
import { isPipelineRunning } from '@/ai/pipeline';
import { downloadsInFlight } from '@/api/attachments';
import { AnotherVaultError, WrongDesktopKeyError, disconnectSelf } from '@/api/client';
import { isSyncing, runSync } from '@/api/sync';
import { getDb } from '@/db';
import { countPendingPush } from '@/db/queries';
import { useTokens } from '@/hooks/use-tokens';
import { withAlpha } from '@/lib/color';
import { disconnectWarning, workInProgress, type PhoneWork } from '@/lib/disconnect-guard';
import { clearPairing, loadPairing } from '@/lib/pairing-store';
import {
  disconnectFailureMessage,
  disconnectOutcome,
  type DisconnectOutcome,
} from '@/lib/pairing-route';

const SYNC_FIRST_WAIT_MS = 30_000;

type Step =
  | { kind: 'closed' }
  // `pending` is null until the count arrives: the sheet opens on the tap, not after
  // an await, so a slow database read can never make the button look dead.
  | { kind: 'confirm'; pending: number | null; work: PhoneWork }
  | { kind: 'syncing' }
  | { kind: 'working' }
  | { kind: 'failed'; outcome: Exclude<DisconnectOutcome, 'done'> };

/**
 * v0.30.3 — Settings → **Desktop**: this phone's Disconnect.
 *
 * Disconnect is a revoke (plan D1): the desktop is asked to cut this device off
 * (`DELETE /devices/me`), then the phone forgets its token and the pairing gate takes it
 * to the pairing screen with a "Disconnected" banner. Local Objects stay on the phone.
 *
 * Two steps exist because the user chose them (plan D3/D4):
 *   - **Unsynced changes are named first**, with Sync first, because after a disconnect
 *     nothing leaves this phone until it is paired again.
 *   - **If the desktop can't be told**, the phone says so and offers "Forget on this
 *     phone only" as a second, deliberate choice. It is never done silently: the desktop
 *     would still list this phone and count it toward its device limit, and with a limit
 *     of 1 that refuses the next pairing until the old row is disconnected there.
 */
export function DesktopSection() {
  const { data: pairing } = useQuery({ queryKey: ['pairing-info'], queryFn: loadPairing });
  const [step, setStep] = useState<Step>({ kind: 'closed' });

  const tokens = useTokens();
  const pendingNow = async () => countPendingPush(await getDb()).catch(() => null);
  // v0.31.15: read when the sheet opens and again after Sync first, not live: the sheet
  // is the warning, and its text must not change under the user's finger.
  const workNow = (): PhoneWork => ({
    syncing: isSyncing(),
    transcribing: isPipelineRunning(),
    downloading: downloadsInFlight(),
  });

  const open = async () => {
    setStep({ kind: 'confirm', pending: null, work: workNow() });
    const pending = await pendingNow();
    setStep((s) => (s.kind === 'confirm' ? { ...s, pending } : s));
  };

  const syncFirst = async () => {
    setStep({ kind: 'syncing' });
    // A failed sync is reported by the header dot as always; here only the count
    // that follows it matters. v0.31.14: waited on for at most 30 s. On 2026-10-01 it
    // joined a run that sat on "Syncing…" for 4+ minutes, and the sheet had no way
    // out; whatever is still unsent after 30 s is counted below like any other.
    await Promise.race([
      runSync().catch(() => undefined),
      new Promise<void>((resolve) => setTimeout(resolve, SYNC_FIRST_WAIT_MS)),
    ]);
    setStep({ kind: 'confirm', pending: await pendingNow(), work: workNow() });
  };

  const disconnect = async () => {
    setStep({ kind: 'working' });
    let outcome: DisconnectOutcome;
    try {
      outcome = disconnectOutcome(await disconnectSelf());
    } catch (error) {
      outcome = error instanceof WrongDesktopKeyError ? 'wrong-key' :
        error instanceof AnotherVaultError ? 'another-vault' : 'unreachable';
    }
    if (outcome !== 'done') {
      setStep({ kind: 'failed', outcome });
      return;
    }
    // Close before clearing: the clear sends the gate to /pairing, which unmounts this.
    setStep({ kind: 'closed' });
    await clearPairing('disconnected');
  };

  const forgetHere = async () => {
    setStep({ kind: 'closed' });
    await clearPairing('disconnected');
  };

  const close = () => setStep({ kind: 'closed' });
  // v0.30.3: the desktop's own name (its Windows device name, sent on `/pair` and
  // `/health`), never its address — an IP says nothing to a person, and it changes.
  // A desktop older than v0.30.3 sends no name, so this falls back to the generic noun.
  const pending = step.kind === 'confirm' ? (step.pending ?? 0) : 0;
  const working = step.kind === 'confirm' ? workInProgress(step.work) : [];
  const warning = step.kind === 'confirm' ? disconnectWarning(step.work) : null;

  return (
    <>
    {/* v0.30.4: one row, action on the right, the layout every other Settings row
        uses. It stays the red variant: it is the one action here with a consequence
        you cannot undo from the phone. */}
    <Group label="Desktop" className="mb-6">
      <GroupRow>
        <View className="flex-row items-center gap-3">
          <View className="flex-1">
            <Text variant="bodyStrong" numberOfLines={1}>
              {pairing?.desktopName ?? 'Your desktop'}
            </Text>
            <Text variant="caption" className="mt-0.5">
              Paired
            </Text>
          </View>
          <Button
            label="Disconnect"
            size="sm"
            variant="destructive"
            onPress={() => void open()}
            accessibilityLabel="Disconnect from desktop"
          />
        </View>
      </GroupRow>
    </Group>

      {/* Outside the Group: `Group` turns every child element into a divided row.
          Mounted only while open, like every other Sheet here (`sheet.tsx`'s header):
          a Sheet kept mounted and flipped to `open` never presented on the phone. */}
      {step.kind !== 'closed' && (
      <Sheet open onClose={close} title={sheetTitle(step)}>
        {step.kind === 'confirm' && (
          <>
            <Text variant="body">
              This phone stops syncing. Reconnecting needs a new pairing code. Your notes stay
              on this phone.
            </Text>
            {/* v0.31.15: the user asked that Disconnect never cut off work in progress
                without saying so first; continuing is "Disconnect anyway". */}
            {warning && (
              <View className="mt-3 rounded-xl p-3" style={{ backgroundColor: withAlpha(tokens.warn, 0.14) }}>
                {working.map((line) => (
                  <Text key={line} variant="bodyStrong" style={{ color: tokens.warn }}>
                    {line}
                  </Text>
                ))}
                <Text variant="caption" className="mt-1" style={{ color: tokens.warn }}>
                  {warning}
                </Text>
              </View>
            )}
            {pending > 0 && (
              <Text variant="caption" className="mt-3">
                {pending === 1 ? '1 change' : `${pending} changes`}
                {pending === 1 ? " hasn't" : " haven't"} reached the desktop yet and won’t
                until you pair again.
              </Text>
            )}
            <View className="mt-5 flex-row flex-wrap justify-end gap-2">
              <Button label="Cancel" variant="ghost" onPress={close} />
              {pending > 0 && (
                <Button label="Sync first" icon="sync-outline" variant="ghost" onPress={() => void syncFirst()} />
              )}
              <Button
                label={warning ? 'Disconnect anyway' : 'Disconnect'}
                variant="destructive"
                onPress={() => void disconnect()}
              />
            </View>
          </>
        )}

        {(step.kind === 'syncing' || step.kind === 'working') && (
          <Text variant="body">
            {step.kind === 'syncing' ? 'Syncing with your desktop…' : 'Telling your desktop…'}
          </Text>
        )}

        {step.kind === 'failed' && (
          <>
            <Text variant="body">{disconnectFailureMessage(step.outcome)}</Text>
            <View className="mt-5 flex-row flex-wrap justify-end gap-2">
              <Button label="Cancel" variant="ghost" onPress={close} />
              {step.outcome === 'unreachable' && (
                <Button label="Try again" variant="ghost" onPress={() => void disconnect()} />
              )}
              <Button
                label="Forget on this phone only"
                variant="destructive"
                onPress={() => void forgetHere()}
              />
            </View>
          </>
        )}
      </Sheet>
      )}
    </>
  );
}

function sheetTitle(step: Step): string {
  switch (step.kind) {
    case 'failed':
      return step.outcome === 'outdated' ? 'Your desktop can’t be told' : 'Couldn’t reach your desktop';
    case 'syncing':
    case 'working':
      return 'Disconnecting';
    default:
      return 'Disconnect from desktop?';
  }
}
