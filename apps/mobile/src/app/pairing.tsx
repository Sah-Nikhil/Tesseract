import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { AppState, Dimensions, Linking, Platform } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import * as Device from 'expo-device';
import { CameraView, useCameraPermissions, type BarcodeScanningResult } from 'expo-camera';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useQueryClient } from '@tanstack/react-query';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { View } from '@/tw';
import { PairingDisc } from '@/components/onboarding/pairing-disc';
import { Bloom } from '@/components/ui/bloom';
import { Button } from '@/components/ui/button';
import { PressableSurface } from '@/components/ui/pressable-surface';
import { RADIUS, Surface } from '@/components/ui/surface';
import { Text } from '@/components/ui/text';
import { useCaptureLocked } from '@/components/shell/app-shell';
import { useTokens } from '@/hooks/use-tokens';
import { glow, withAlpha } from '@/lib/color';
import { startPairingAttempt } from '@/lib/pairing-attempt';
import { getPairingSnapshot, pairingSaveDefinitelyUncommitted, savePairing, subscribePairing } from '@/lib/pairing-store';
import { shouldOfferSetupAfterPairing } from '@/ai/setup/setup';
import { placeAfterPairing } from '@/lib/onboarding';
import { goToPlace } from '@/lib/onboarding-store';
import { pairFailureMessage, parsePairingPayload, type PairingPayload } from '@/lib/pairing-payload';
import {
  keepsUnsent,
  vaultChoices,
  vaultPairingFor,
  vaultQuestion,
  type VaultChoice,
} from '@/lib/vault-switch';
import { finishWaitingRecordings, RECORDING_FIRST } from '@/lib/waiting-recordings';
import { localDataSummary } from '@/db/vault-switch';
import { VaultContentsChangedError, type VaultPairingChoiceSnapshot } from '@/db/vaultSwitchSql';
import { ApiError, pairWithDesktop, revokeUncommittedPairing } from '@/api/client';

type ScanState =
  | { kind: 'scanning' }
  // The desktop is showing an Approve/Deny dialog and this request is parked on the
  // answer. Not a spinner-with-no-meaning: there is a person to go and talk to.
  | { kind: 'awaiting' }
  // v0.46: paired, during the first run only. It says so before going on; a reconnect goes straight in.
  | { kind: 'connected'; desktopName: string | null }
  // v0.31.15 (ADR-0051): the scanned code is for another Vault; the user decides what
  // happens to the notes on the phone before it is claimed.
  | { kind: 'choose'; payload: PairingPayload; known: boolean; objects: number; unsent: number; choiceSnapshot: VaultPairingChoiceSnapshot }
  // v0.31.15: after Cancel on that question. The camera stays on but reads nothing until
  // "Scan again".
  | { kind: 'paused' }
  | { kind: 'error'; message: string };

/**
 * v0.21 (ADR-0032): the QR carries a Pairing Code, not a token.
 *
 * Scanning grants nothing. The code is claimed against `POST /pair`, which blocks
 * until somebody presses Approve on the desktop, and only then is a per-device token
 * minted and returned. Two consequences shape this screen:
 *
 *   * There is a **waiting state**, and it has to say where to look. A request that
 *     appears to hang is the single most likely thing to make someone force-quit the
 *     app halfway through pairing.
 *   * Every failure has to be **its own sentence**. The old screen rendered
 *     `String(e)` for everything, which is how "the desktop declined this" and "your
 *     Wi-Fi is down" ended up looking identical.
 */
/** Shown verbatim in the desktop's approval dialog, so it has to be recognisable. */
function describeThisDevice(): string {
  const name = Device.deviceName ?? Device.modelName;
  return name && name.trim() !== '' ? name : `${Platform.OS} device`;
}

/** Flatten to the plain shape `pairFailureMessage` takes; `null` = never answered. */
function asFailure(e: unknown) {
  return e instanceof ApiError ? { status: e.status, body: e.body } : null;
}

const REASON_BANNERS: Record<string, string> = {
  // v0.21 D13: how this device finds out it was cut off. Without it, a revoked or
  // pre-v0.21 phone lands here with no explanation at all.
  revoked:
    'This device is no longer paired with your desktop. It may have been revoked, or the desktop updated its pairing system. Scan a new code to reconnect.',
  // v0.30.3: this phone's own Disconnect. The revoked sentence ("It may have been
  // revoked…") would be wrong for a user who just pressed the button.
  disconnected:
    'Disconnected from your desktop. Your notes are still on this phone. Scan a new code to pair again.',
};

/** Scan reticle side. 68% of the narrow edge is the size at which a QR fills the
 *  frame at a comfortable arm's length — small enough to imply "bring it closer",
 *  large enough not to demand precision. */
const FRAME = Math.round(
  Math.min(Dimensions.get('window').width, Dimensions.get('window').height) * 0.68,
);

export default function PairingScreen() {
  const [permission, requestPermission, readPermission] = useCameraPermissions();
  const allowed = permission?.granted ?? false;
  // v0.46: allowed in Android's settings page, which tells the app nothing; looked at on the way back.
  useEffect(() => {
    if (allowed) return;
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'active') void readPermission().catch(() => undefined);
    });
    return () => sub.remove();
  }, [allowed, readPermission]);
  const tokens = useTokens();
  // v0.45.1: a recording can still be running here when the desktop revoked this phone. Its memo goes
  // into the notes that are on the phone now, so no code is read until it is saved or discarded.
  const recording = useCaptureLocked();
  const [state, setState] = useState<ScanState>({ kind: 'scanning' });
  const handledRef = useRef(false);
  const approvingRef = useRef(false);
  const router = useRouter();
  const queryClient = useQueryClient();
  const { reason, onboarding } = useLocalSearchParams<{ reason?: string; onboarding?: string }>();
  // v0.46: opened from the first run's connect step, which is still underneath.
  const firstRun = onboarding === '1';
  const insets = useSafeAreaInsets();
  // v0.46: revoked before "Connected" was left. The gate leaves this screen alone, so it has to notice
  // for itself, say why, and scan again.
  const pairing = useSyncExternalStore(subscribePairing, getPairingSnapshot, getPairingSnapshot);
  if (state.kind === 'connected' && pairing.paired === false) setState({ kind: 'scanning' });
  const why = reason ?? pairing.reason;
  const banner = why ? REASON_BANNERS[why] : undefined;

  const pairNow = useCallback(
    async (payload: PairingPayload, choice: VaultChoice | null, choiceSnapshot?: VaultPairingChoiceSnapshot) => {
      if (approvingRef.current) return;
      approvingRef.current = true;
      setState({ kind: 'awaiting' });

      // The code is single-use, so this gets ONE address, not a walk over both. A
      // failed attempt on Tailscale followed by a retry on the LAN would burn the
      // code on the first and be refused as already-used on the second.
      const addr = payload.tsAddr ?? payload.lanAddr;
      if (!addr) {
        setState({
          kind: 'error',
          message: 'That code has no address to connect to. Check Tailscale is running on the desktop.',
        });
        handledRef.current = false;
        approvingRef.current = false;
        return;
      }

      const isNewest = startPairingAttempt();
      try {
        const res = await pairWithDesktop(addr, payload.port, {
          code: payload.code,
          deviceName: describeThisDevice(),
          platform: Platform.OS === 'ios' ? 'ios' : 'android',
        });
        // v0.46: another code was scanned while this one waited. The newer request is the user's answer.
        if (!isNewest()) {
          await revokeUncommittedPairing(addr, payload.port, res.token);
          return;
        }
        // A code can authorize only its own Vault. Re-scan after a desktop Vault change.
        if (res.vaultId !== payload.vaultId) {
          await revokeUncommittedPairing(addr, payload.port, res.token);
          setState({ kind: 'error', message: 'The desktop changed Vaults. Ask your desktop for a new code and scan it again.' });
          handledRef.current = false;
          return;
        }
        // The selected Vault and its credential commit before the pairing gate starts sync.
        try {
          await savePairing(
            {
              tsAddr: payload.tsAddr,
              lanAddr: payload.lanAddr,
              port: payload.port,
              vaultId: res.vaultId,
              token: res.token,
              deviceId: res.deviceId,
              desktopName: res.desktopName ?? null,
            },
            choice ? keepsUnsent(choice) : null,
            choiceSnapshot,
          );
        } catch (e) {
          if (pairingSaveDefinitelyUncommitted(e)) await revokeUncommittedPairing(addr, payload.port, res.token);
          if (e instanceof VaultContentsChangedError) throw e;
          setState({ kind: 'error', message: 'Your desktop approved this phone, but the pairing couldn’t be saved. Scan a new code to retry.' });
          handledRef.current = false;
          return;
        }
        queryClient.clear();
        // One-tap AI setup: a phone that has never chosen its languages and AI level is asked once,
        // right after its first pairing (`/welcome`'s talk step since v0.46); a re-pair goes straight on.
        const next = placeAfterPairing(await shouldOfferSetupAfterPairing());
        if (firstRun) {
          // Set before anything is shown, so that Back from here lands on the next step and never on
          // "Connect your desktop" again.
          goToPlace(next);
          handledRef.current = false;
          setState({ kind: 'connected', desktopName: res.desktopName ?? null });
        } else if (next.step === 'talk') {
          goToPlace(next);
          router.replace('/welcome');
        } else {
          router.replace('/(tabs)');
        }
      } catch (e) {
        setState({
          kind: 'error',
          message: e instanceof VaultContentsChangedError ? e.message : pairFailureMessage(asFailure(e)),
        });
        handledRef.current = false;
      } finally {
        approvingRef.current = false;
      }
    },
    [router, queryClient, firstRun],
  );

  const onScanned = useCallback(
    async (result: BarcodeScanningResult) => {
      if (handledRef.current) return;
      const payload = parsePairingPayload(result.data);
      if (!payload) {
        setState({ kind: 'error', message: 'That QR code isn’t a Tesseract pairing code.' });
        return;
      }
      handledRef.current = true;
      // v0.31.15 (ADR-0051): a Vault the phone's notes didn't come from is asked about
      // before the code is claimed, so "Cancel" costs nothing. The QR names its Vault.
      let local = await localDataSummary().catch(() => null);
      // v0.45.1: a recording that was cut off becomes a memo of the Vault it was made in, so the
      // question below counts it. Only for another Vault: with the same one it can wait on its card.
      if (local && local.choiceSnapshot.vaultId !== payload.vaultId) {
        if (!(await finishWaitingRecordings())) {
          setState({ kind: 'error', message: RECORDING_FIRST });
          handledRef.current = false;
          return;
        }
        local = await localDataSummary().catch(() => null);
      }
      if (!local) {
        setState({ kind: 'error', message: 'Couldn’t check the notes on this phone. Scan the code again to retry.' });
        handledRef.current = false;
        return;
      }
      const decision = vaultPairingFor(local.choiceSnapshot.vaultId, payload.vaultId, local.objects);
      if (decision.kind === 'ask') {
        setState({ kind: 'choose', payload, known: decision.known, ...local });
        return;
      }
      await pairNow(payload, null);
    },
    [pairNow],
  );

  /** Back to the first run, which has moved on to its next step underneath. */
  const leaveFirstRunScan = () => router.dismissTo('/welcome');

  const retry = () => {
    handledRef.current = false;
    setState({ kind: 'scanning' });
  };

  // Only over the camera: while the desktop is asked, and once it said yes, there is nothing to close.
  const close = firstRun ? (
    <PressableSurface
      onPress={() => router.back()}
      accessibilityLabel="Go back"
      scaleTo={0.9}
      className="absolute left-3 h-[48px] w-[48px] items-center justify-center rounded-full bg-secondary"
      style={{ top: insets.top + 4 }}
    >
      <Ionicons name="close" size={22} color={tokens.foreground} />
    </PressableSurface>
  ) : null;

  if (!permission) {
    return <View className="flex-1 bg-background" />;
  }

  if (!permission.granted) {
    return (
      <View className="flex-1 items-center justify-center bg-background px-8">
        <Bloom />
        <View className="mb-5 h-16 w-16 items-center justify-center rounded-full bg-surface-raised">
          <Ionicons name="qr-code-outline" size={30} color={tokens.primary} />
        </View>
        <Text variant="title" className="mb-2 text-center">
          Camera access needed
        </Text>
        <Text variant="body" className="mb-6 text-center text-muted-foreground">
          Tesseract needs the camera to scan your desktop&apos;s pairing QR code. It is used
          for nothing else.
        </Text>
        {/* v0.46: after two refusals Android never asks again, and this button did nothing. */}
        <Button
          label={permission.canAskAgain ? 'Allow camera access' : 'Open settings'}
          size="lg"
          onPress={() => void (permission.canAskAgain ? requestPermission() : Linking.openSettings())}
        />
        {close}
      </View>
    );
  }

  if (state.kind === 'awaiting' || state.kind === 'connected') {
    const connected = state.kind === 'connected';
    return (
      <View className="flex-1 bg-background px-5" style={{ paddingBottom: insets.bottom + 18 }}>
        <Bloom />
        <View className="flex-1 items-center justify-center px-3" accessibilityLiveRegion="polite">
          <PairingDisc connected={connected} />
          <Text variant="headline" className="mb-2 mt-7 text-center">
            {connected ? 'Connected' : 'Approve on your desktop'}
          </Text>
          <Text variant="body" className="text-center text-muted-foreground">
            {connected ? (state.desktopName ?? 'Your desktop') : 'Nothing is shared until you do.'}
          </Text>
        </View>
        {connected ? <Button label="Continue" variant="lead" size="lg" block onPress={leaveFirstRunScan} /> : null}
      </View>
    );
  }

  return (
    <View className="flex-1 bg-background">
      <CameraView
        style={{ flex: 1 }}
        facing="back"
        barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
        onBarcodeScanned={state.kind === 'scanning' && !recording ? onScanned : undefined}
      />
      {/* A warm scan frame over the live camera. Not decoration: a full-bleed
          camera feed with no reticle gives no clue how close to hold the phone,
          and this is the very first screen a new device ever shows. */}
      <View pointerEvents="none" className="absolute inset-0 items-center justify-center">
        <View
          style={{
            width: FRAME,
            height: FRAME,
            borderRadius: RADIUS.xl,
            borderWidth: 2,
            borderColor: withAlpha(tokens.primary, 0.9),
            // `boxShadow`, never `elevation` (v0.31.32, see `glow`).
            boxShadow: glow(tokens['glow-primary'], 0.55, 36),
          }}
        />
      </View>
      {close}

      <View className="absolute bottom-0 left-0 right-0 px-5 pb-10 pt-4">
        <Surface elevation="floating">
          <View className="px-5 py-4">
            {banner && state.kind === 'scanning' && (
              <View className="mb-3 rounded-xl p-3" style={{ backgroundColor: withAlpha(tokens.warn, 0.14) }}>
                <Text variant="caption" style={{ color: tokens.warn }}>
                  {banner}
                </Text>
              </View>
            )}
            {state.kind === 'choose' ? (
              <VaultQuestion
                known={state.known}
                objects={state.objects}
                unsent={state.unsent}
                onChoose={(choice) => void pairNow(state.payload, choice, state.choiceSnapshot)}
                // v0.31.15: pause, not back to scanning. The QR is usually still in front
                // of the camera, and scanning again re-asked the same question at once, so
                // Cancel looked as if it did nothing (the user's choice, 2026-10-02).
                onCancel={() => setState({ kind: 'paused' })}
              />
            ) : state.kind === 'paused' ? (
              <>
                <Text variant="heading" className="mb-1 text-center">
                  Scanning paused
                </Text>
                <Text variant="caption" className="text-center">
                  Nothing changed on this phone. Scan again when the code you want is in view.
                </Text>
                <Button label="Scan again" icon="scan-outline" onPress={retry} className="mt-3 self-center" />
              </>
            ) : (
              <>
                <Text variant="heading" className="mb-1 text-center">
                  Pair with your desktop
                </Text>
                <Text variant="caption" className="text-center">
                  On the desktop, open Settings → Phone sync, turn it on and choose Show pairing code.
                </Text>
              </>
            )}
            {/* ADR-0032: every refusal keeps its OWN sentence — 401 wrong, 409
                already used, 410 expired-or-locked, denied. `pairFailureMessage`
                owns that mapping; collapsing them into one message is what makes a
                pairing screen useless, so this renders it verbatim. */}
            {state.kind === 'error' && (
              <>
                <View
                  className="mt-3 rounded-xl p-3"
                  style={{ backgroundColor: tokens['danger-subtle'] }}
                >
                  <Text variant="caption" className="text-center text-danger-text">
                    {state.message}
                  </Text>
                </View>
                <Button label="Try again" icon="refresh" onPress={retry} className="mt-3 self-center" />
              </>
            )}
          </View>
        </Surface>
      </View>
    </View>
  );
}

/** v0.31.15 (ADR-0051): asked when the scanned code is for a Vault the phone's notes did
 *  not come from. Every choice is made before the code is claimed; Cancel scans again. */
function VaultQuestion({
  known,
  objects,
  unsent,
  onChoose,
  onCancel,
}: {
  known: boolean;
  objects: number;
  unsent: number;
  onChoose: (choice: VaultChoice) => void;
  onCancel: () => void;
}) {
  const { title, body } = vaultQuestion(known, objects, unsent);
  const choices = vaultChoices(unsent);
  return (
    <>
      <Text variant="heading" className="mb-1 text-center">
        {title}
      </Text>
      <Text variant="caption" className="text-center">
        {body}
      </Text>
      {/* Side by side, centred, Cancel first and the safest choice last (the user's ask:
          the stacked buttons sat unevenly); they wrap only when the labels don't fit. */}
      <View className="mt-4 flex-row flex-wrap items-center justify-center gap-2">
        <Button label="Cancel" variant="ghost" onPress={onCancel} />
        {[...choices].reverse().map(({ choice, label }) => (
          <Button
            key={choice}
            label={label}
            // Starting fresh removes captures that never reached a desktop: red, when it
            // is the choice that loses something.
            variant={choice === 'start-fresh' && unsent > 0 ? 'destructive' : 'primary'}
            onPress={() => onChoose(choice)}
          />
        ))}
      </View>
    </>
  );
}
