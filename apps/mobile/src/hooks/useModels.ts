import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';

import {
  allowCellularForSession,
  cancelInstall,
  kickInstaller,
  retryInstalls,
} from '@/ai/setup/installer';
import { readinessSnapshot, removeInstalledModel, subscribeReadiness, type ModelReadiness } from '@/ai/setup/resolver';
import { setupSnapshot, setupStore } from '@/ai/setup/setupStore';
import { acceptSpeedOffer, declineSpeedOffer, refreshSpeedOffer } from '@/ai/setup/speedOffer';
import { setupStatusView, type SetupStatusView } from '@/ai/setup/statusView';
import { getDb } from '@/db';
import { getWifiOnlyPref, setWifiOnlyPref } from '@/db/queries';

/** v0.37.2 fix round (review S2): the languages chosen in AI setup, for a memo's "Add Hindi in AI
 *  setup" prompt. Same store and snapshot as `useAiSetup`, so a list of bubbles shares one read. */
export function useSetupLanguages(): readonly string[] {
  return useSyncExternalStore(setupStore.subscribe, setupSnapshot, setupSnapshot).state.languages;
}

/** Which models the next memo would use. Re-renders only when that changes. */
export function useModelReadiness(): ModelReadiness {
  return useSyncExternalStore(subscribeReadiness, readinessSnapshot, readinessSnapshot);
}

/**
 * One-tap AI setup, for screens: the stored and live setup state, readiness, the status line,
 * and the actions. Everything it shows lives in module stores (`ai/setup/`), so downloads keep
 * running when the screen unmounts and the next screen picks them up as they are.
 */
export function useAiSetup() {
  const { state, runtime } = useSyncExternalStore(setupStore.subscribe, setupSnapshot, setupSnapshot);
  const readiness = useModelReadiness();

  // v0.12 D2: Wi-Fi-only by default, persisted in sync_meta.
  const [wifiOnly, setWifiOnlyState] = useState(true);
  useEffect(() => {
    void (async () => {
      const db = await getDb();
      setWifiOnlyState(await getWifiOnlyPref(db));
    })();
  }, []);
  const setWifiOnly = useCallback(async (value: boolean) => {
    setWifiOnlyState(value);
    const db = await getDb();
    await setWifiOnlyPref(db, value);
    kickInstaller();
  }, []);

  useEffect(() => {
    void setupStore.ready();
    // Plan step 6: a suggestion from the phone's own memos is worked out when setup is looked at.
    void refreshSpeedOffer();
  }, []);

  const status: SetupStatusView = setupStatusView({
    state,
    runtime,
    activeSpeechId: readiness.speechId,
    titlesInstalled: readiness.titles,
  });

  return {
    state,
    runtime,
    readiness,
    status,
    wifiOnly,
    setWifiOnly,
    retry: retryInstalls,
    cancel: cancelInstall,
    allowCellular: allowCellularForSession,
    acceptSpeedOffer,
    declineSpeedOffer,
    remove: removeInstalledModel,
  };
}
