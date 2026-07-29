import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  disable as disableAutostart,
  enable as enableAutostart,
  isEnabled as isAutostartEnabled,
} from "@tauri-apps/plugin-autostart";
import { toast } from "sonner";
import { Switch } from "@/components/ui/switch";
import { cardStyle } from "./settings-ui";
import * as api from "../lib/api";
import { isDevBuild, supportsCloseToTray } from "../lib/platform";

// v0.19.7 — "Staying open": the three controls that decide how long this process
// lives. Rendered inside Settings → Phone sync, because that is the section whose
// feature dies when the app isn't running (ADR-0009: the desktop app *is* the
// backend, so every capture made while it's closed sits in the phone's queue).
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

const rowStyle: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 10,
  fontSize: 13,
};

const hintStyle: React.CSSProperties = {
  margin: "4px 0 0 44px",
  fontSize: 12,
  color: "var(--muted-foreground)",
};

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
    <div style={{ ...cardStyle, marginTop: 16 }}>
      <h3 style={{ margin: "0 0 4px", fontSize: 14, fontWeight: 600 }}>Staying open</h3>
      <p style={{ margin: "0 0 14px", fontSize: 12, color: "var(--muted-foreground)" }}>
        Your phone can only sync while Tesseract is running on this machine. Anything you
        capture while it's closed waits in the phone's queue until you open it again.
      </p>

      {supportsCloseToTray && (
        <>
          <label style={rowStyle}>
            <Switch
              checked={!!cfg?.closeToTray}
              disabled={busy || !cfg}
              onCheckedChange={(checked) => void patch({ closeToTray: checked })}
            />
            Keep running in the tray when I close the window
          </label>
          <p style={hintStyle}>
            Off, ✕ quits Tesseract as usual. On, ✕ hides the window and leaves it in the
            system tray — click the tray icon to bring it back, or right-click it to quit.
          </p>
        </>
      )}

      <label style={{ ...rowStyle, marginTop: 14 }}>
        <Switch
          checked={autostartOn}
          disabled={busy || isDevBuild || autostart.isLoading}
          onCheckedChange={(checked) => void setAutostart(checked)}
        />
        Start Tesseract when I log in
      </label>
      {isDevBuild ? (
        // D11: a dev build must never register itself — the entry would point at
        // `target\debug\desktop.exe` and outlive an uninstall of the real app.
        <p style={hintStyle}>Not available in a development build — install Tesseract to use this.</p>
      ) : (
        autostart.isError && (
          <p style={{ ...hintStyle, color: "var(--destructive)" }}>
            Couldn't read the current setting: {String(autostart.error)}
          </p>
        )
      )}

      {/* D9: visible but disabled when autostart is off, with the reason. A control
          that vanishes reads as a feature the app lost, and it hides the relationship
          between the two switches right when the user is deciding about both. */}
      <label style={{ ...rowStyle, marginTop: 12, marginLeft: 24 }}>
        <Switch
          checked={!!cfg?.startMinimized}
          disabled={busy || !cfg || !autostartOn}
          onCheckedChange={(checked) => void patch({ startMinimized: checked })}
        />
        {/* D10: named for where the window goes. Once a tray exists, "minimized" is
            ambiguous — taskbar or tray? The mechanism still passes `--minimized`. */}
        <span style={{ opacity: autostartOn ? 1 : 0.6 }}>Start hidden in the tray</span>
      </label>
      <p style={{ ...hintStyle, marginLeft: 68 }}>
        {autostartOn
          ? "At login Tesseract goes straight to the tray — it syncs without a window appearing."
          : "Available once “Start Tesseract when I log in” is on."}
      </p>
    </div>
  );
}
