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
  resolveKeymap,
  shortcutDef,
  toOverrides,
  type Keymap,
  type ShortcutAction,
} from "../lib/shortcuts";
import { PageHeader, Kbd, settingsCard } from "./settings-ui";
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
  combo,
  capturing,
  error,
  onStartCapture,
  onReset,
}: {
  id: ShortcutAction;
  combo: string;
  capturing: boolean;
  error: string | null;
  onStartCapture: () => void;
  onReset: () => void;
}) {
  const def = shortcutDef(id)!;
  const isDefault = combo === def.defaultCombo;

  return (
    <div className="flex items-center gap-3 border-b border-border px-1 py-2.5">
      <div className="min-w-0 flex-1">
        <div className="text-[13.5px] font-medium">{def.label}</div>
        {(def.hint || def.boardOnly || error) && (
          <div
            className={cn(
              "mt-0.5 text-[11.5px]",
              error ? "text-warn" : "text-muted-foreground",
            )}
          >
            {error ?? def.hint ?? "Only on the Inbox board"}
          </div>
        )}
      </div>

      {def.fixed ? (
        <span
          title="Not rebindable — uses the system paste gesture"
          className="inline-flex items-center gap-1.5"
        >
          <Lock size={13} strokeWidth={1.9} className="text-muted-foreground" />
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
            <span className="text-[12px] text-accent-text">Press a key…</span>
          ) : (
            <ComboDisplay combo={combo} />
          )}
        </button>
      )}

      <Button
        variant="ghost"
        size="icon"
        onClick={onReset}
        disabled={def.fixed || isDefault}
        title={isDefault ? "Already the default" : `Reset to ${def.defaultCombo}`}
        // Was `opacity: fixed || isDefault ? 0.3 : 1` inline, which is exactly the
        // disabled condition — as a class it has to be `disabled:` or shadcn's own
        // `disabled:opacity-50` would win the cascade and dim it to the wrong value.
        className="disabled:opacity-30"
      >
        <RotateCcw size={14} />
      </Button>
    </div>
  );
}

export default function KeyboardSection() {
  const qc = useQueryClient();
  const settings = useQuery({ queryKey: ["settings"], queryFn: api.getSettings });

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
        setError({ id: capturing, message: `${combo} is already used by "${shortcutDef(clash)!.label}".` });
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
  }, [capturing, keymap]);

  if (!keymap) {
    return (
      <div>
        <PageHeader title="Keyboard" />
        <p className="text-[13px] text-muted-foreground">Loading…</p>
      </div>
    );
  }

  const customCount = Object.keys(toOverrides(keymap)).length;

  return (
    <div>
      <PageHeader
        title="Keyboard"
        description="Shortcuts work anywhere in the app. Inside a note, the editor keeps its own Ctrl+Z and Ctrl+V — undo and paste only reach the Inbox when you're not typing."
      />

      {SHORTCUT_GROUPS.map((group) => {
        const rows = SHORTCUTS.filter((s) => s.group === group);
        if (!rows.length) return null;
        return (
          <section key={group} className="mb-6">
            <h2 className="m-0 mb-2 ml-1 text-[11px] font-semibold tracking-[0.06em] text-muted-foreground uppercase">
              {group}
            </h2>
            <div className={cn(settingsCard, "px-4 py-1")}>
              {rows.map((s) => (
                <ShortcutRow
                  key={s.id}
                  id={s.id}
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
            </div>
          </section>
        );
      })}

      <div className="flex items-center gap-3">
        <Button
          variant="outline"
          disabled={customCount === 0}
          onClick={() => void persist(resolveKeymap({}))}
        >
          <RotateCcw size={14} />
          Reset all to defaults
        </Button>
        <span className="text-[12px] text-muted-foreground">
          {customCount === 0
            ? "All shortcuts are at their defaults."
            : `${customCount} customised.`}
        </span>
      </div>
    </div>
  );
}
