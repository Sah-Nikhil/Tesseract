import { useMemo } from "react";
import type { Collection } from "@tesseract/shared";
import { boxName } from "@tesseract/shared";
import { otherBoxes } from "../lib/groupCards";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./ui/select";

/** Every box but the ones already offered as buttons. Nothing when there is none. */
export default function OtherBox({
  all,
  except,
  label,
  disabled,
  onChoose,
}: {
  all: ReadonlyMap<string, Collection>;
  except: ReadonlySet<string>;
  label: string;
  disabled: boolean;
  onChoose: (id: string, name: string) => void;
}) {
  const others = useMemo(() => otherBoxes(all, except, boxName), [all, except]);
  if (others.length === 0) return null;
  return (
    <Select value="" disabled={disabled} onValueChange={(id) => onChoose(id, others.find((o) => o.id === id)?.name ?? "")}>
      <SelectTrigger className="w-full" aria-label={label}>
        <SelectValue placeholder={`${label}…`} />
      </SelectTrigger>
      <SelectContent>
        {others.map((o) => (
          <SelectItem key={o.id} value={o.id}>
            {o.name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
