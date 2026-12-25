import { Check } from "lucide-react";
import { SPEECH_LANGUAGES } from "@tesseract/shared";
import { toggleLanguage } from "../lib/speechModels";
import { cn } from "../lib/utils";

/** v0.40: the languages the user speaks, as the phone's AI setup shows them: one pill each, several
 *  allowed, the last one stays on. Used by first run and Settings. */
export function LanguagePicker({
  chosen,
  onChange,
  className,
}: {
  chosen: readonly string[];
  onChange: (languages: string[]) => void;
  className?: string;
}) {
  return (
    <div role="group" aria-label="Languages you speak" className={cn("flex flex-wrap gap-1.5", className)}>
      {SPEECH_LANGUAGES.map((l) => {
        const on = chosen.includes(l.code);
        const last = on && chosen.length === 1;
        return (
          <button
            key={l.code}
            type="button"
            role="checkbox"
            aria-checked={on}
            title={last ? "At least one language stays chosen" : undefined}
            onClick={() => !last && onChange(toggleLanguage(chosen, l.code))}
            className={cn(
              "inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[13px] leading-5",
              on ? "border-accent-border bg-accent-subtle text-foreground" : "text-muted-foreground hover:bg-secondary",
            )}
          >
            {on && <Check size={13} />}
            {l.name}
          </button>
        );
      })}
    </div>
  );
}
