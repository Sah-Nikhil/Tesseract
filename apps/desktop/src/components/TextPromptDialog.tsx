import { useEffect, useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";

// Shared shadcn Dialog for the "type a name/URL, confirm" prompts that used to be
// window.prompt() (New Box, rename box/folder/tag, add bookmark) — one component
// so all of them get the same look and Enter-to-confirm behavior.
export default function TextPromptDialog({
  open,
  onOpenChange,
  title,
  description,
  label,
  placeholder,
  initialValue = "",
  confirmLabel = "Save",
  allowEmpty = false,
  validate,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  label?: string;
  placeholder?: string;
  initialValue?: string;
  confirmLabel?: string;
  // v0.16.1: opt in to confirming an empty string. Every naming prompt (box, folder,
  // tag, URL) wants the default — empty is meaningless there. Renaming an Object
  // does not: clearing the box means "drop my override, use the AI title again".
  allowEmpty?: boolean;
  /** v0.31.1: a reason to refuse the value, shown under the box; null accepts it. */
  validate?: (value: string) => string | null;
  onConfirm: (value: string) => void;
}) {
  const [value, setValue] = useState(initialValue);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setValue(initialValue);
      setError(null);
    }
  }, [open, initialValue]);

  const submit = () => {
    const trimmed = value.trim();
    if (!trimmed && !allowEmpty) return;
    const refused = validate?.(trimmed) ?? null;
    if (refused) {
      setError(refused);
      return;
    }
    onConfirm(trimmed);
    onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          {description && <DialogDescription>{description}</DialogDescription>}
        </DialogHeader>
        <div className="flex flex-col gap-2">
          {label && <label className="text-sm text-muted-foreground">{label}</label>}
          <Input
            autoFocus
            value={value}
            placeholder={placeholder}
            onChange={(e) => {
              setValue(e.target.value);
              setError(null);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") submit();
            }}
            aria-invalid={error ? true : undefined}
          />
          {error && (
            <p role="alert" className="text-[12px] text-destructive">
              {error}
            </p>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={submit} disabled={!value.trim() && !allowEmpty}>
            {confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
