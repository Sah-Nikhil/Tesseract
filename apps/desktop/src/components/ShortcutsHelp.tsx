// v0.16: the Ctrl+/ cheat sheet. Reads the live keymap, so it always reflects
// whatever the user rebound in Settings → Keyboard.

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { MainView } from "../lib/api";
import { SHORTCUTS, SHORTCUT_GROUPS, comboParts, shortcutLabel, type Keymap } from "../lib/shortcuts";
import { Kbd } from "./settings-ui";

export default function ShortcutsHelp({
  open,
  onOpenChange,
  keymap,
  mainView,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  keymap: Keymap;
  mainView: MainView;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent style={{ maxWidth: 560 }}>
        <DialogHeader>
          <DialogTitle>Keyboard shortcuts</DialogTitle>
          <DialogDescription>Change any of these in Settings → Keyboard.</DialogDescription>
        </DialogHeader>

        <div style={{ maxHeight: "60vh", overflowY: "auto", paddingRight: "0.25rem" }}>
          {SHORTCUT_GROUPS.map((group) => (
            <section key={group} style={{ marginBottom: "1.5rem" }}>
              <h3
                style={{
                  fontSize: "var(--text-sm)",
                  fontWeight: "var(--font-weight-medium)",
                  color: "var(--muted-foreground)",
                  margin: "0 0 0.5rem",
                }}
              >
                {group}
              </h3>
              {SHORTCUTS.filter((s) => s.group === group).map((s) => (
                <div
                  key={s.id}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: "1rem",
                    padding: "0.375rem 0",
                    fontSize: "var(--text-base)",
                  }}
                >
                  <span>{shortcutLabel(s, mainView)}</span>
                  <span style={{ display: "inline-flex", gap: "0.25rem", flexShrink: 0 }}>
                    {comboParts(keymap[s.id]).map((p, i) => (
                      <Kbd key={`${p}-${i}`}>{p}</Kbd>
                    ))}
                  </span>
                </div>
              ))}
            </section>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}
