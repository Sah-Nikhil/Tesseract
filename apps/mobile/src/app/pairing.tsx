import { useCallback, useRef, useState } from 'react';
import { CameraView, useCameraPermissions, type BarcodeScanningResult } from 'expo-camera';
import { useRouter } from 'expo-router';

import { View, Text, Pressable } from '@/tw';
import { savePairing, type PairingInfo } from '@/lib/pairing-store';
import { api } from '@/api/client';

type ScanState = { kind: 'scanning' } | { kind: 'checking' } | { kind: 'error'; message: string };

function parsePairingPayload(raw: string): PairingInfo | null {
  try {
    const v = JSON.parse(raw) as Partial<PairingInfo>;
    if (typeof v.port !== 'number' || typeof v.token !== 'string' || typeof v.vaultId !== 'string') {
      return null;
    }
    return {
      tsAddr: typeof v.tsAddr === 'string' ? v.tsAddr : null,
      lanAddr: typeof v.lanAddr === 'string' ? v.lanAddr : null,
      port: v.port,
      token: v.token,
      vaultId: v.vaultId,
    };
  } catch {
    return null;
  }
}

// v0.10 D3: one QR scan bootstraps auth (token) + both transports (tsAddr/lanAddr)
// + a Vault-identity sanity check (vaultId). Immediate /health self-test so a
// mis-scan or unreachable desktop fails loudly here, not silently later.
export default function PairingScreen() {
  const [permission, requestPermission] = useCameraPermissions();
  const [state, setState] = useState<ScanState>({ kind: 'scanning' });
  const handledRef = useRef(false);
  const router = useRouter();

  const onScanned = useCallback(
    async (result: BarcodeScanningResult) => {
      if (handledRef.current) return;
      const info = parsePairingPayload(result.data);
      if (!info) {
        setState({ kind: 'error', message: 'That QR code isn’t a Tesseract pairing code.' });
        return;
      }
      handledRef.current = true;
      setState({ kind: 'checking' });
      await savePairing(info);
      try {
        await api.health();
        router.replace('/(tabs)');
      } catch (e) {
        setState({ kind: 'error', message: `Paired, but couldn't reach the desktop: ${String(e)}` });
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
      {state.kind !== 'checking' ? (
        <CameraView
          style={{ flex: 1 }}
          facing="back"
          barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
          onBarcodeScanned={state.kind === 'scanning' ? onScanned : undefined}
        />
      ) : (
        <View className="flex-1 items-center justify-center">
          <Text className="text-foreground">Checking connection…</Text>
        </View>
      )}

      <View className="absolute bottom-0 left-0 right-0 px-6 pb-10 pt-4 bg-background/90">
        <Text className="text-foreground text-base font-semibold text-center mb-1">
          Pair with your desktop
        </Text>
        <Text className="text-muted-foreground text-sm text-center">
          Scan the QR code from Tesseract Settings → Phone sync.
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
