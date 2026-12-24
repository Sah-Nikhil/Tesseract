import { useState, type KeyboardEvent } from "react";
import {
  ArrowLeft,
  Bookmark,
  FileText,
  FileType2,
  Image,
  LayoutDashboard,
  Orbit,
  PenLine,
  Square,
  type LucideIcon,
} from "lucide-react";
import { bookmarkUrl } from "@tesseract/shared";
import { useReturnFocus } from "../lib/useReturnFocus";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Command, CommandEmpty, CommandInput, CommandItem, CommandList, CommandSeparator } from "@/components/ui/command";
import { Button } from "@/components/ui/button";

/** What can be started without another word. */
export type CreateNow = "note" | "drawing" | "image" | "pdf" | "sync";
/** What needs a link or a name first. */
export type CreateNamed = "bookmark" | "canvas" | "box";

/** The Inbox toolbar's actions, in its order. `find` is what else a person might type for one. */
const ACTIONS: { id: CreateNow | CreateNamed; label: string; icon: LucideIcon; find: string[] }[] = [
  { id: "note", label: "Note", icon: FileText, find: ["write", "text"] },
  { id: "image", label: "Image", icon: Image, find: ["photo", "picture", "file"] },
  { id: "pdf", label: "PDF", icon: FileType2, find: ["document", "file"] },
  { id: "bookmark", label: "Bookmark", icon: Bookmark, find: ["link", "url", "website"] },
  { id: "drawing", label: "Drawing", icon: PenLine, find: ["sketch"] },
  { id: "canvas", label: "Canvas", icon: LayoutDashboard, find: ["board"] },
  { id: "box", label: "Box", icon: Square, find: ["collection", "folder", "group"] },
];

const ASK: Record<CreateNamed, { title: string; placeholder: string; confirm: string }> = {
  bookmark: { title: "Add bookmark", placeholder: "Paste a link", confirm: "Add" },
  canvas: { title: "New canvas", placeholder: "Name the canvas", confirm: "Create" },
  box: { title: "New box", placeholder: "Name the box", confirm: "Create" },
};

const kbd = "rounded-[4px] border bg-background px-1.5 font-sans text-xs leading-[17px] text-muted-foreground";

/**
 * v0.42.1: everything the Inbox's top bar can add, and Sync, from any screen: Ctrl+N or the
 * Graph's New button while the Graph is the main view. Shaped like the search popup. A Bookmark,
 * Canvas or Box asks for its link or name in the same place.
 */
export default function CreateBar({
  start,
  syncing,
  shortcuts,
  offers,
  onClose,
  onPick,
  onNamed,
}: {
  /** Opens on this question instead of the list ("New box" has its own shortcut). */
  start: CreateNamed | null;
  syncing: boolean;
  /** Key combinations to show beside the actions that have one. */
  shortcuts: Partial<Record<CreateNow | CreateNamed, string>>;
  /** Where things land from this screen. A Custom Canvas holds no boxes and nests two deep at most. */
  offers: { place: string; canvas: boolean; box: boolean };
  onClose: () => void;
  onPick: (what: CreateNow) => void;
  onNamed: (what: CreateNamed, value: string) => void;
}) {
  const [asking, setAsking] = useState<CreateNamed | null>(start);
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);

  const { onCloseAutoFocus } = useReturnFocus();

  const ask = (what: CreateNamed | null) => {
    setAsking(what);
    setValue("");
    setError(null);
  };
  const confirm = () => {
    const typed = value.trim();
    if (!asking || !typed) return;
    const usable = asking === "bookmark" ? bookmarkUrl(typed) : typed;
    if (usable === null) setError("That isn't a web address.");
    else onNamed(asking, usable);
  };
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "Enter") {
      e.preventDefault();
      confirm();
    } else if (e.key === "Backspace" && value === "" && !start) {
      e.preventDefault();
      ask(null);
    }
  };

  const question = asking && ASK[asking];
  const Icon = ACTIONS.find((a) => a.id === asking)?.icon;
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        className="top-[10vh] translate-y-0 gap-0 overflow-hidden p-0"
        showCloseButton={false}
        onCloseAutoFocus={onCloseAutoFocus}
        onEscapeKeyDown={(e) => {
          // One step back first, when there is a list to go back to.
          if (!asking || start) return;
          e.preventDefault();
          ask(null);
        }}
      >
        <DialogHeader className="sr-only">
          <DialogTitle>{question ? question.title : "Add to your Vault"}</DialogTitle>
          <DialogDescription>
            {question ? question.placeholder : `Pick what to add. It lands on ${offers.place}.`}
          </DialogDescription>
        </DialogHeader>
        {question ? (
          <div>
            <div className="flex h-11 items-center gap-2.5 border-b px-3.5">
              {Icon && <Icon className="size-4 shrink-0 opacity-50" aria-hidden />}
              <input
                key={asking}
                autoFocus
                value={value}
                onChange={(e) => {
                  setValue(e.target.value);
                  setError(null);
                }}
                onKeyDown={onKey}
                placeholder={question.placeholder}
                aria-label={question.title}
                aria-invalid={error ? true : undefined}
                aria-describedby={error ? "create-bar-error" : undefined}
                className="h-10 w-full min-w-0 bg-transparent text-sm outline-hidden placeholder:text-muted-foreground"
              />
            </div>
            <div className="flex min-h-12 items-center gap-2 px-2.5 py-2">
              {!start && (
                <Button variant="ghost" size="sm" onClick={() => ask(null)}>
                  <ArrowLeft /> All
                </Button>
              )}
              {error && (
                <p id="create-bar-error" role="alert" className="m-0 min-w-0 text-sm text-destructive">
                  {error}
                </p>
              )}
              <Button size="sm" className="ml-auto" disabled={!value.trim()} onClick={confirm}>
                {question.confirm}
              </Button>
            </div>
          </div>
        ) : (
          <Command label="Add to your Vault">
            <CommandInput autoFocus placeholder="Add a note, image, link…" />
            <CommandList className="max-h-[min(360px,55vh)]">
              <CommandEmpty>Nothing here by that name.</CommandEmpty>
              {ACTIONS.filter(({ id }) => (id !== "box" || offers.box) && (id !== "canvas" || offers.canvas)).map(({ id, label, icon: ItemIcon, find }) => (
                <CommandItem
                  key={id}
                  value={label}
                  keywords={find}
                  onSelect={() => (id in ASK ? ask(id as CreateNamed) : onPick(id as CreateNow))}
                >
                  <ItemIcon />
                  <span>{label}</span>
                  {shortcuts[id] && <kbd className={`ml-auto ${kbd}`}>{shortcuts[id]}</kbd>}
                </CommandItem>
              ))}
              <CommandSeparator className="my-1.5" />
              <CommandItem value="Sync" keywords={["organise", "organize", "file"]} disabled={syncing} onSelect={() => onPick("sync")}>
                <Orbit className={syncing ? "animate-spin" : undefined} />
                <span>{syncing ? "Syncing…" : "Sync"}</span>
              </CommandItem>
            </CommandList>
            <div className="flex items-center gap-1.5 border-t px-4 py-2.5 text-sm text-muted-foreground">
              <kbd className={kbd}>↑↓</kbd>
              to move
              <kbd className={`ml-2 ${kbd}`}>Esc</kbd>
              to close
              <span className="ml-auto truncate">Lands on {offers.place}</span>
            </div>
          </Command>
        )}
      </DialogContent>
    </Dialog>
  );
}
