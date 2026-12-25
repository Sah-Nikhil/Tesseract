// v0.16: Settings → Keyboard. Rebind any action, with conflict detection, and
// persist the result as an overrides-only map in config.json (D1).

import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { RotateCcw, Lock } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import * as api from "../lib/api";
import {
  SHORTCUTS,
  SHORTCUT_GROUPS,
  comboParts,
  comboRejection,
  eventToCombo,
  findConflict,
  formatCombo,
  inboxOnly,
  resolveKeymap,
  shortcutDef,
  shortcutLabel,
  toOverrides,
  type Keymap,
  type ShortcutAction,
} from "../lib/shortcuts";
import { mainViewOf } from "../lib/mainView";
import { PageHeader, Kbd, SettingsGroup } from "./settings-ui";
import { cn } from "../lib/utils";

function ComboDisplay({ combo, dim }: { combo: string; dim?: boolean }) {
  return (
    <span className={cn("inline-flex items-center gap-1", dim && "opacity-[0.55]")}>
      {comboParts(combo).map((p, i) => (
        <Kbd key={`${p}-${i}`}>{p}</Kbd>
      ))}
    </span>
  );
}

function ShortcutRow({
  id,
  mainView,
  combo,
  capturing,
  error,
  onStartCapture,
  onReset,
}: {
  id: ShortcutAction;
  mainView: api.MainView;
  combo: string;
  capturing: boolean;
  error: string | null;
  onStartCapture: () => void;
  onReset: () => void;
}) {
  const def = shortcutDef(id)!;
  const isDefault = combo === def.defaultCombo;
  const label = shortcutLabel(def, mainView);
  const onlyInbox = inboxOnly(def, mainView);

  return (
    <div className="flex items-center gap-6 px-4 py-3">
      <div className="min-w-0 flex-1">
        <div className="text-base font-medium">{label}</div>
        {(onlyInbox || error) && (
          <div
            className={cn(
              "mt-1 text-sm",
              error ? "text-warn" : "text-muted-foreground",
            )}
          >
            {error ?? "Inbox only"}
          </div>
        )}
      </div>

      {def.fixed ? (
        <span
          title="Not rebindable — uses the system paste gesture"
          className="inline-flex items-center gap-1.5"
        >
          <Lock size={16} strokeWidth={1.9} className="text-muted-foreground" />
          <ComboDisplay combo={combo} dim />
        </span>
      ) : (
        <button
          onClick={onStartCapture}
          className={cn(
            "min-w-[132px] cursor-pointer rounded-lg border px-2 py-1 text-right",
            capturing
              ? "border-dashed border-accent-text bg-accent-subtle"
              : "border-transparent bg-transparent",
          )}
          title="Click, then press the new combination (Esc to cancel)"
        >
          {capturing ? (
            <span className="text-sm text-accent-text">Press a key…</span>
          ) : (
            <ComboDisplay combo={combo} />
          )}
        </button>
      )}

      {/* Only a changed shortcut has anything to reset. Fifteen greyed-out reset
          icons down the right edge were the pane's loudest element; `invisible`
          rather than unmounted, so the combos stay aligned in one column. */}
      <Button
        variant="ghost"
        size="icon"
        onClick={onReset}
        disabled={def.fixed || isDefault}
        title={`Reset to ${formatCombo(def.defaultCombo)}`}
        aria-label={`Reset ${label} to ${formatCombo(def.defaultCombo)}`}
        className={cn((def.fixed || isDefault) && "invisible")}
      >
        <RotateCcw size={14} />
      </Button>
    </div>
  );
}

export default function KeyboardSection() {
  const qc = useQueryClient();
  const settings = useQuery({ queryKey: ["settings"], queryFn: api.getSettings });

  const mainView = mainViewOf(settings.data);

  const [keymap, setKeymap] = useState<Keymap | null>(null);
  const [capturing, setCapturing] = useState<ShortcutAction | null>(null);
  const [error, setError] = useState<{ id: ShortcutAction; message: string } | null>(null);

  // Seed once from config, then the local map is authoritative while editing —
  // re-seeding on every refetch would stomp a rebind mid-capture.
  const seeded = useRef(false);
  useEffect(() => {
    if (seeded.current || !settings.data) return;
    seeded.current = true;
    setKeymap(resolveKeymap(settings.data.shortcuts));
  }, [settings.data]);

  const persist = async (next: Keymap) => {
    setKeymap(next);
    try {
      await api.updateSettings({ shortcuts: toOverrides(next) });
      await qc.invalidateQueries({ queryKey: ["settings"] });
    } catch (e) {
      toast.error(`Couldn't save shortcuts: ${String(e)}`);
    }
  };

  // Capture mode: swallow the next real key press and bind it.
  useEffect(() => {
    if (!capturing || !keymap) return;
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "Escape") {
        setCapturing(null);
        setError(null);
        return;
      }
      const combo = eventToCombo(e);
      if (!combo) return; // bare modifier — keep waiting for the real key

      const rejection = comboRejection(combo);
      if (rejection) {
        setError({ id: capturing, message: rejection });
        return;
      }
      const clash = findConflict(keymap, combo, capturing);
      if (clash) {
        setError({ id: capturing, message: `${formatCombo(combo)} is already used by "${shortcutLabel(shortcutDef(clash)!, mainView)}".` });
        return;
      }
      setError(null);
      setCapturing(null);
      void persist({ ...keymap, [capturing]: combo });
    };
    // Capture phase so the global dispatcher never sees these keys.
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [capturing, keymap, mainView]);

  if (!keymap) {
    return (
      <div>
        <PageHeader title="Keyboard" />
        <p className="text-base text-muted-foreground">Loading…</p>
      </div>
    );
  }

  const customCount = Object.keys(toOverrides(keymap)).length;

  return (
    <div>
      {/* The editor keeps its own Ctrl+Z and Ctrl+V inside a note (D6), which the
          old description spelled out; that is behaviour to discover, not setup. */}
      <PageHeader title="Keyboard" description="Click a shortcut to change it." />

      {SHORTCUT_GROUPS.map((group) => {
        const rows = SHORTCUTS.filter((s) => s.group === group);
        if (!rows.length) return null;
        return (
          <SettingsGroup key={group} title={group}>
            {rows.map((s) => (
              <ShortcutRow
                key={s.id}
                id={s.id}
                mainView={mainView}
                combo={keymap[s.id]}
                capturing={capturing === s.id}
                error={error?.id === s.id ? error.message : null}
                onStartCapture={() => {
                  setError(null);
                  setCapturing(s.id);
                }}
                onReset={() => void persist({ ...keymap, [s.id]: s.defaultCombo })}
              />
            ))}
          </SettingsGroup>
        );
      })}

      {customCount > 0 && (
        <div className="flex items-center gap-3">
          <Button variant="outline" size="sm" onClick={() => void persist(resolveKeymap({}))}>
            <RotateCcw size={14} />
            Reset all to defaults
          </Button>
          <span className="text-sm text-muted-foreground">{customCount} changed</span>
        </div>
      )}
    </div>
  );
}
