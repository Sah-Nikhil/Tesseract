import * as Device from 'expo-device';
import { Paths } from 'expo-file-system';
import { Platform } from 'react-native';
import { chipKey, ramClassGb, type SpeechDeviceProfile, type SpeechRuntimeBuild, type TranscribeCppCpuVariant } from '@tesseract/shared';

import { readHardwareProfile } from '@modules/pipeline-service';

import { transcribeCpp } from '../transcribeCpp';
import { declaredTranscribeCppVariant, PHONE_SPEECH_CANDIDATES, phoneSpeechRuntimes } from './artifacts';
import { setupInstalledSpeechIds, stagingFile, statFile } from './resolver';
import type { DeviceCheckSummary } from './setupStore';

// One-tap AI setup, step 1 of "Choose the model": read the chip, total RAM, current memory
// pressure and free space, off the UI thread. The native probe (`DeviceProbe.kt`) is the
// source; expo-device and expo-file-system fill in only what an older build cannot say.

/** whisper.rn ships native libraries for these ABIs only. */
const WHISPER_ABIS = ['arm64-v8a', 'x86_64'];

/**
 * The transcribe.cpp CPU build this phone runs (v0.37), decided by `declaredTranscribeCppVariant`
 * from `info()`, which reads /proc/cpuinfo and loads nothing (`version()` would load a library,
 * so it is never called here). Null when the module is not in this build (jest, iOS, an older
 * APK), cannot say, or its library failed to load.
 */
export function transcribeCppVariantHere(): TranscribeCppCpuVariant | null {
  if (Platform.OS !== 'android' || !transcribeCpp.available) return null;
  return declaredTranscribeCppVariant(transcribeCpp.info());
}

/** The speech runtime builds this phone declares (`profile.runtimes`), also for the language
 *  picker's note before any device check. */
export function phoneRuntimeBuildsHere(): SpeechRuntimeBuild[] {
  return phoneSpeechRuntimes(transcribeCppVariantHere());
}

export interface DeviceCheck {
  profile: SpeechDeviceProfile;
  summary: DeviceCheckSummary;
}

/** Yields to the event loop first, so Continue's navigation renders before the probe runs. */
export async function checkDevice(): Promise<DeviceCheck> {
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  const hw = readHardwareProfile();
  const totalRamBytes = hw?.totalMem ?? Device.totalMemory ?? null;
  let freeBytes: number | null = hw?.freeBytes ?? null;
  if (freeBytes === null) {
    try {
      freeBytes = Paths.availableDiskSpace;
    } catch {
      freeBytes = null;
    }
  }
  const abis = hw?.abis ?? Device.supportedCpuArchitectures ?? [];
  const chip = hw ? chipKey(hw.socManufacturer, hw.socModel, hw.hardware) : null;
  const stagedBytes: Record<string, number> = {};
  for (const c of PHONE_SPEECH_CANDIDATES) {
    const size = statFile(stagingFile(c.artifact))?.size ?? 0;
    if (size > 0) stagedBytes[c.id] = size;
  }
  const profile: SpeechDeviceProfile = {
    chip,
    totalRamBytes,
    lowRamDevice: hw?.lowRamDevice ?? false,
    freeBytes,
    // The runtimes this build ships, when whisper.rn's native library can load here. Unknown
    // ABIs (no probe, no expo-device answer) keep today's behaviour: Android has it.
    // transcribe.cpp is declared with the exact CPU build it loads here (v0.37).
    runtimes:
      Platform.OS === 'android' && (abis.length === 0 || abis.some((a) => WHISPER_ABIS.includes(a)))
        ? phoneRuntimeBuildsHere()
        : [],
    installedIds: setupInstalledSpeechIds(),
    stagedBytes,
  };
  return {
    profile,
    summary: {
      checkedAt: Date.now(),
      chip,
      ramGb: ramClassGb(totalRamBytes),
      totalRamBytes,
      freeBytes,
      lowMemory: hw?.lowMemory ?? false,
      thermalStatus: hw?.thermalStatus ?? -1,
      model: hw ? `${hw.manufacturer ?? ''} ${hw.model ?? ''}`.trim() : (Device.modelName ?? null),
    },
  };
}
