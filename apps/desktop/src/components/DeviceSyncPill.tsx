import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Settings as SettingsIcon, Smartphone } from "lucide-react";
import { toast } from "sonner";

import * as api from "@/lib/api";
import {
  deriveDeviceLink,
  deviceLink,
  fmtWhen,
  formatAgo,
  linkPhrase,
  liveDevices,
  withStop,
} from "@/lib/device-link";
import { useDevices, useServerStatus, useSettings } from "@/lib/queries";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";

/**
 * v0.27 (ADR-0042) — the main view's bottom-right answer to "is my phone synced?": on the
 * Inbox, and since v0.42.1 on the Graph while that is the main view.
 *
 * Deliberately not the toolbar's Sync button in a second place. That one is a **verb**
 * — a spinning orbit, top-centre, and it runs the local clustering pass, which has
 * nothing to do with the phone (CONTEXT.md calls the shared word coincidental). This
 * is a **noun**: a phone glyph, a name, and a state. If it ever grows an `Orbit` or
 * an `animate-spin` the two will read as the same control.
 *
 * Everything it says comes from the phone's own report or from the channel the phone
 * is holding open. It never infers from `lastSeenAt`.
 *
 * The `device-presence` / `device-report` events that keep it current are listened for
 * once in `App.tsx`, not here — Settings renders the same states from the same query
 * and must not go stale just because the Board is not mounted.
 */
export function DeviceSyncPill({
  onOpenPhoneSettings,
  onOpenChange,
}: {
  onOpenPhoneSettings: () => void;
  /** v0.42.1: the Graph holds still while the panel is open. */
  onOpenChange?: (open: boolean) => void;
}) {
  const settings = useSettings();
  const serverEnabled = settings.data?.serverEnabled ?? false;
  const devices = useDevices(serverEnabled);
  const status = useServerStatus(serverEnabled);
  const now = useNow();

  // Render nothing until both answers are in. Either one missing derives a state that
  // is wrong *and* alarming — "Phone sync off" or "No phone paired" — and a sentence
  // like that flashing on every visit to the Inbox would train you to distrust it.
  if (settings.isPending || (serverEnabled && devices.isPending)) return null;

  const all = devices.data ?? [];
  const listenError = status.data && !status.data.running ? status.data.error : null;
  const state = deriveDeviceLink({
    serverEnabled,
    // Only a reported failure counts; "not running yet, no error" is the first
    // attempt still in flight at launch and must not flash red.
    listening: listenError === null,
    devices: all,
    now,
  });
  const live = liveDevices(all);

  return (
    <Popover onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>
        <button
          // v0.30: the shape is `.board-pill`, shared with the Background work pill
          // beside it, and the dock positions both. The glyph classes stay
          // device-specific — the halo and the one-state pulse are this pill's, and
          // the work pill deliberately has neither.
          className="board-pill"
          title={state.label}
          aria-label={`Phone sync: ${state.label}`}
        >
          <Smartphone
            size={16}
            strokeWidth={1.9}
            className={cn("device-pill-glyph", state.pulse && "device-pill-glyph-pulse")}
            style={{ color: `var(--${state.tone})` }}
          />
          <span className="board-pill-label">{state.label}</span>
        </button>
      </PopoverTrigger>

      <PopoverContent align="end" side="top" sideOffset={8} className="w-80 p-0">
        <div className="border-b border-border px-4 py-3">
          <div className="text-base font-medium">{state.label}</div>
          {!serverEnabled && (
            <p className="mt-1 text-sm text-muted-foreground">
              Nothing can reach this machine while Phone sync is off.
            </p>
          )}
          {listenError !== null && (
            <p className="mt-1 text-sm text-muted-foreground">
              {withStop(listenError)} Tesseract keeps retrying on its own, and paired phones
              reconnect once it starts. Nothing needs re-pairing.
            </p>
          )}
          {serverEnabled && listenError === null && live.length === 0 && (
            <p className="mt-1 text-sm text-muted-foreground">
              Show a pairing code in Settings and scan it from the phone app.
            </p>
          )}
        </div>

        {live.map((d) => (
          <DeviceDetail key={d.id} device={d} now={now} />
        ))}

        <div className="px-4 py-3">
          <Button variant="outline" size="sm" className="w-full" onClick={onOpenPhoneSettings}>
            <SettingsIcon size={13} /> Open phone sync settings
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}

function DeviceDetail({ device, now }: { device: api.Device; now: number }) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const link = deviceLink(device, now);

  const syncNow = async () => {
    setBusy(true);
    try {
      await api.requestDeviceSync(device.id);
      // The desktop has handed the command over; the phone decides when it lands, so
      // there is nothing to await and nothing to claim beyond "sent".
      toast.success(`Asked ${device.name} to sync.`);
      void qc.invalidateQueries({ queryKey: ["devices"] });
    } catch (e) {
      toast.error(String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="border-b border-border px-4 py-3 last:border-b-0">
      <div className="flex items-baseline justify-between gap-2">
        <span className="truncate text-base">{device.name}</span>
        <span className="shrink-0 text-sm text-muted-foreground">{device.platform}</span>
      </div>
      <div className="mt-1 text-sm text-muted-foreground">
        {linkPhrase(link, device, now)}
        {device.connected ? " · connected" : ""}
      </div>

      {/* v0.37.1 round 10 (ADR-0059): which device to update, in full. */}
      {link === "paused" && (
        <div className="mt-3 rounded-md border border-warn/30 bg-warn/10 px-2.5 py-2">
          <p className="text-sm break-words text-foreground select-text">{device.lastSyncStatus}</p>
        </div>
      )}

      {link === "failed" && (
        <div className="mt-3 rounded-md bg-danger-subtle px-2.5 py-2">
          <div className="text-sm font-medium text-destructive">
            Last error
          </div>
          {/* Verbatim and selectable. The phone calls this the only diagnostic it
              has, and anything that shortens or rewords it is a regression. */}
          <p className="mt-1 text-sm break-words text-destructive select-text">
            {device.lastSyncStatus}
          </p>
        </div>
      )}

      <div className="mt-3 flex items-center gap-2.5">
        <Button
          variant="outline"
          size="xs"
          disabled={!device.connected || busy}
          onClick={() => void syncNow()}
        >
          Sync now
        </Button>
        <span className="text-sm text-balance text-muted-foreground">
          {device.connected
            ? "The phone also syncs itself every 60s."
            : "Open the app on the phone to reach it."}
        </span>
      </div>

      {/* `lastSeenAt` is throttled to one write a minute, so it is shown as a
          relative age and never as a precise time — the schema's own header says so.
          It is the weaker signal here and stays last, under the phone's own account. */}
      <div className="mt-3 text-sm text-muted-foreground">
        Paired {fmtWhen(device.createdAt)} · last request{" "}
        {device.lastSeenAt === null ? "never" : formatAgo(device.lastSeenAt, now)}
      </div>
    </div>
  );
}

/**
 * A clock, because the label is a relative time and nothing else re-renders it.
 *
 * 30s matches `useDevices`'s poll: a faster tick would repaint "3m ago" against data
 * that had not moved, and a slower one would let the pill sit on a stale phrase after
 * the data had.
 */
function useNow(intervalMs = 30_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(t);
  }, [intervalMs]);
  return now;
}
