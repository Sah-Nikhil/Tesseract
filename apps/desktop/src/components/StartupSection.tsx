import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  disable as disableAutostart,
  enable as enableAutostart,
  isEnabled as isAutostartEnabled,
} from "@tauri-apps/plugin-autostart";
import { toast } from "sonner";
import { Switch } from "@/components/ui/switch";
import { SettingRow, SettingsGroup } from "./settings-ui";
import * as api from "../lib/api";
import { isDevBuild, supportsCloseToTray } from "../lib/platform";

// v0.19.7: the three controls that decide how long this process lives. Rendered in
// Settings → General. It sat under Phone sync until the settings declutter, because
// Phone sync is the feature that dies when the app isn't running (ADR-0009); the
// switches themselves are about the app, so they moved to the app's own pane.
//
// The two halves come from different places on purpose (ADR-0026):
//
//   - `closeToTray` / `startMinimized` are `VaultConfig` fields, read and written
//     through the ordinary `update_settings` path. Nothing outside Tesseract can
//     change what ✕ does, so there is nothing to drift against.
//   - launch-at-startup is **OS state** and has no config field at all. Windows'
//     Task Manager → Startup apps and macOS' System Settings → Login Items both flip
//     it behind the app's back with no event to observe, so a mirrored bool would
//     confidently display the wrong thing. `isEnabled()` is re-read on every mount.
const AUTOSTART_KEY = ["autostart"] as const;

export default function StartupSection() {
  const qc = useQueryClient();
  const settings = useQuery({ queryKey: ["settings"], queryFn: api.getSettings });
  // D7: the OS is the source of truth, so this must be re-read whenever the section
  // is shown — not cached from an earlier visit that a Task Manager change has since
  // invalidated.
  const autostart = useQuery({
    queryKey: AUTOSTART_KEY,
    queryFn: isAutostartEnabled,
    staleTime: 0,
    refetchOnMount: "always",
  });
  const [busy, setBusy] = useState(false);

  const cfg = settings.data;
  const autostartOn = autostart.data === true;

  const patch = async (p: api.SettingsPatch) => {
    setBusy(true);
    try {
      await api.updateSettings(p);
      await qc.invalidateQueries({ queryKey: ["settings"] });
    } finally {
      setBusy(false);
    }
  };

  const setAutostart = async (on: boolean) => {
    setBusy(true);
    try {
      if (on) await enableAutostart();
      else await disableAutostart();
    } catch (e) {
      // Registry/plist writes fail for reasons the app can't fix (policy, a locked
      // hive). Say so rather than leaving a switch that snaps back with no reason.
      toast.error(`Could not ${on ? "enable" : "disable"} launch at login: ${String(e)}`);
    } finally {
      setBusy(false);
      // Refetch either way: on failure this snaps the switch back to what the OS
      // actually says, which is the only state worth showing.
      await qc.invalidateQueries({ queryKey: AUTOSTART_KEY });
    }
  };

  return (
    <SettingsGroup title={supportsCloseToTray ? "Startup & tray" : "Startup"}>
      {supportsCloseToTray && (
        <SettingRow
          label="Keep running in the tray when I close the window"
          hint="The close button hides to the tray instead of quitting."
          htmlFor="settings-close-to-tray"
          control={
            <Switch
              id="settings-close-to-tray"
              checked={!!cfg?.closeToTray}
              disabled={busy || !cfg}
              onCheckedChange={(checked) => void patch({ closeToTray: checked })}
            />
          }
        />
      )}

      <SettingRow
        label="Start Tesseract when I log in"
        hint={
          // D11: a dev build must never register itself — the entry would point at
          // `target\debug\desktop.exe` and outlive an uninstall of the real app.
          isDevBuild ? (
            "Not available in a development build."
          ) : autostart.isError ? (
            <span className="text-destructive">Couldn't read this setting: {String(autostart.error)}</span>
          ) : undefined
        }
        htmlFor="settings-autostart"
        control={
          <Switch
            id="settings-autostart"
            checked={autostartOn}
            disabled={busy || isDevBuild || autostart.isLoading}
            onCheckedChange={(checked) => void setAutostart(checked)}
          />
        }
      />

      {/* D9: visible but disabled while autostart is off. A control that vanishes
          reads as a feature the app lost; the indent is what says it depends on the
          row above. D10: named for where the window goes — once a tray exists,
          "minimized" is ambiguous. The mechanism still passes `--minimized`. */}
      <SettingRow
        indent
        label={supportsCloseToTray ? "Start hidden in the tray" : "Start with the window hidden"}
        disabled={!autostartOn}
        htmlFor="settings-start-minimized"
        control={
          <Switch
            id="settings-start-minimized"
            checked={!!cfg?.startMinimized}
            disabled={busy || !cfg || !autostartOn}
            onCheckedChange={(checked) => void patch({ startMinimized: checked })}
          />
        }
      />
    </SettingsGroup>
  );
}
