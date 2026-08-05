import { useCallback, useRef, useState } from 'react';
import { Platform } from 'react-native';
import * as Device from 'expo-device';
import { CameraView, useCameraPermissions, type BarcodeScanningResult } from 'expo-camera';
import { useLocalSearchParams, useRouter } from 'expo-router';

import { View, Text, Pressable } from '@/tw';
import { savePairing } from '@/lib/pairing-store';
import { pairFailureMessage, parsePairingPayload } from '@/lib/pairing-payload';
import { ApiError, pairWithDesktop } from '@/api/client';

type ScanState =
  | { kind: 'scanning' }
  // The desktop is showing an Approve/Deny dialog and this request is parked on the
  // answer. Not a spinner-with-no-meaning: there is a person to go and talk to.
  | { kind: 'awaiting' }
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
};

export default function PairingScreen() {
  const [permission, requestPermission] = useCameraPermissions();
  const [state, setState] = useState<ScanState>({ kind: 'scanning' });
  const handledRef = useRef(false);
  const router = useRouter();
  const { reason } = useLocalSearchParams<{ reason?: string }>();
  const banner = reason ? REASON_BANNERS[reason] : undefined;

  const onScanned = useCallback(
    async (result: BarcodeScanningResult) => {
      if (handledRef.current) return;
      const payload = parsePairingPayload(result.data);
      if (!payload) {
        setState({ kind: 'error', message: 'That QR code isn’t a Tesseract pairing code.' });
        return;
      }
      handledRef.current = true;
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
        return;
      }

      try {
        const res = await pairWithDesktop(addr, payload.port, {
          code: payload.code,
          deviceName: describeThisDevice(),
          platform: Platform.OS === 'ios' ? 'ios' : 'android',
        });
        await savePairing({
          tsAddr: payload.tsAddr,
          lanAddr: payload.lanAddr,
          port: payload.port,
          vaultId: res.vaultId,
          token: res.token,
          deviceId: res.deviceId,
        });
        router.replace('/(tabs)');
      } catch (e) {
        setState({ kind: 'error', message: pairFailureMessage(asFailure(e)) });
        handledRef.current = false;
      }
    },
    [router],
  );

  const retry = () => {
    handledRef.current = false;
    setState({ kind: 'scanning' });
  };

  if (!permission) {
    return <View className="flex-1 bg-background" />;
  }

  if (!permission.granted) {
    return (
      <View className="flex-1 items-center justify-center bg-background px-6">
        <Text className="text-foreground text-lg font-semibold mb-2">Camera access needed</Text>
        <Text className="text-muted-foreground text-sm text-center mb-4">
          Tesseract needs the camera to scan your desktop&apos;s pairing QR code.
        </Text>
        <Pressable
          className="bg-primary px-4 py-2 rounded-md"
          onPress={() => void requestPermission()}
        >
          <Text className="text-primary-foreground font-medium">Allow camera access</Text>
        </Pressable>
      </View>
    );
  }

  return (
    <View className="flex-1 bg-background">
      {state.kind !== 'awaiting' ? (
        <CameraView
          style={{ flex: 1 }}
          facing="back"
          barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
          onBarcodeScanned={state.kind === 'scanning' ? onScanned : undefined}
        />
      ) : (
        <View className="flex-1 items-center justify-center px-8">
          <Text className="text-foreground text-base font-semibold text-center mb-2">
            Waiting for approval
          </Text>
          <Text className="text-muted-foreground text-sm text-center">
            Go to your desktop and approve this device. Nothing is shared until you do.
          </Text>
        </View>
      )}

      <View className="absolute bottom-0 left-0 right-0 px-6 pb-10 pt-4 bg-background/90">
        {banner && state.kind === 'scanning' && (
          <Text className="text-warn text-sm text-center mb-3">{banner}</Text>
        )}
        <Text className="text-foreground text-base font-semibold text-center mb-1">
          Pair with your desktop
        </Text>
        <Text className="text-muted-foreground text-sm text-center">
          On the desktop, open Settings → Phone sync and choose Show pairing code.
        </Text>
        {state.kind === 'error' && (
          <>
            <Text className="text-destructive text-sm text-center mt-3">{state.message}</Text>
            <Pressable className="bg-primary px-4 py-2 rounded-md mt-3 self-center" onPress={retry}>
              <Text className="text-primary-foreground font-medium">Try again</Text>
            </Pressable>
          </>
        )}
      </View>
    </View>
  );
}
