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
import { PageHeader, Kbd, cardStyle } from "./settings-ui";

function ComboDisplay({ combo, dim }: { combo: string; dim?: boolean }) {
  return (
    <span style={{ display: "inline-flex", gap: 4, alignItems: "center", opacity: dim ? 0.55 : 1 }}>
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
    <div
      style={{
        display: "flex",
        alignItems: "center",
        gap: 12,
        padding: "10px 4px",
        borderBottom: "1px solid var(--border)",
      }}
    >
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontSize: 13.5, fontWeight: 500 }}>{def.label}</div>
        {(def.hint || def.boardOnly || error) && (
          <div
            style={{
              fontSize: 11.5,
              marginTop: 2,
              color: error ? "var(--warn, var(--destructive))" : "var(--muted-foreground)",
            }}
          >
            {error ?? def.hint ?? "Only on the Inbox board"}
          </div>
        )}
      </div>

      {def.fixed ? (
        <span
          title="Not rebindable — uses the system paste gesture"
          style={{ display: "inline-flex", alignItems: "center", gap: 6 }}
        >
          <Lock size={13} strokeWidth={1.9} style={{ color: "var(--muted-foreground)" }} />
          <ComboDisplay combo={combo} dim />
        </span>
      ) : (
        <button
          onClick={onStartCapture}
          style={{
            border: capturing ? "1px dashed var(--accent-text)" : "1px solid transparent",
            background: capturing ? "var(--accent-subtle)" : "transparent",
            borderRadius: 8,
            padding: "4px 8px",
            cursor: "pointer",
            minWidth: 132,
            textAlign: "right",
          }}
          title="Click, then press the new combination (Esc to cancel)"
        >
          {capturing ? (
            <span style={{ fontSize: 12, color: "var(--accent-text)" }}>Press a key…</span>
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
        style={{ opacity: def.fixed || isDefault ? 0.3 : 1 }}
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
      toast.error(`Couldn't save shortcuts: ${e}`);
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
        <p style={{ color: "var(--muted-foreground)", fontSize: 13 }}>Loading…</p>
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
          <section key={group} style={{ marginBottom: 24 }}>
            <h2
              style={{
                fontSize: 11,
                fontWeight: 600,
                textTransform: "uppercase",
                letterSpacing: "0.06em",
                color: "var(--muted-foreground)",
                margin: "0 0 8px 4px",
              }}
            >
              {group}
            </h2>
            <div style={{ ...cardStyle, padding: "4px 16px" }}>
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

      <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
        <Button
          variant="outline"
          disabled={customCount === 0}
          onClick={() => void persist(resolveKeymap({}))}
        >
          <RotateCcw size={14} />
          Reset all to defaults
        </Button>
        <span style={{ fontSize: 12, color: "var(--muted-foreground)" }}>
          {customCount === 0
            ? "All shortcuts are at their defaults."
            : `${customCount} customised.`}
        </span>
      </div>
    </div>
  );
}
