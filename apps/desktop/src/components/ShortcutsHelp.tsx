// v0.16: the Ctrl+/ cheat sheet. Reads the live keymap, so it always reflects
// whatever the user rebound in Settings → Keyboard.

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { SHORTCUTS, SHORTCUT_GROUPS, comboParts, type Keymap } from "../lib/shortcuts";
import { Kbd } from "./settings-ui";

export default function ShortcutsHelp({
  open,
  onOpenChange,
  keymap,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  keymap: Keymap;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent style={{ maxWidth: 560 }}>
        <DialogHeader>
          <DialogTitle>Keyboard shortcuts</DialogTitle>
          <DialogDescription>Change any of these in Settings → Keyboard.</DialogDescription>
        </DialogHeader>

        <div style={{ maxHeight: "60vh", overflowY: "auto", paddingRight: 4 }}>
          {SHORTCUT_GROUPS.map((group) => (
            <section key={group} style={{ marginBottom: 18 }}>
              <h3
                style={{
                  fontSize: 11,
                  fontWeight: 600,
                  textTransform: "uppercase",
                  letterSpacing: "0.06em",
                  color: "var(--muted-foreground)",
                  margin: "0 0 6px",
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
                    gap: 16,
                    padding: "5px 0",
                    fontSize: 13,
                  }}
                >
                  <span>{s.label}</span>
                  <span style={{ display: "inline-flex", gap: 4, flexShrink: 0 }}>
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
