import { useState } from "react";
import { CalendarIcon, Check, ChevronsUpDown, X } from "lucide-react";
import type { DateRange } from "react-day-picker";
import { format } from "date-fns";
import type { FilterSpec, ObjectType } from "@tesseract/shared";
import { useAllTags, useFolderOverview } from "../lib/queries";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Calendar } from "@/components/ui/calendar";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";

const OBJECT_TYPES: ObjectType[] = [
  "note", "voice_memo", "pdf", "image", "video", "bookmark", "website",
  "canvas_drawing", "task", "project", "contact", "idea", "code_snippet", "research_paper",
];

function toggle<T>(list: T[], item: T): T[] {
  return list.includes(item) ? list.filter((x) => x !== item) : [...list, item];
}

/** Searchable multi-select (Popover + cmdk Command). Trigger shows the label and,
 *  once anything's picked, a count badge — replacing v0.9's bare `Type (2)` text. */
function MultiSelect<T extends string>({
  label,
  options,
  labelOf,
  selected,
  onChange,
}: {
  label: string;
  options: T[];
  labelOf: (o: T) => string;
  selected: T[];
  onChange: (next: T[]) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          size="sm"
          role="combobox"
          aria-expanded={open}
          className="h-8 gap-1.5 border-dashed font-normal"
        >
          {label}
          {selected.length > 0 && (
            <Badge
              variant="secondary"
              className="ml-0.5 h-5 rounded-sm px-1.5 font-mono text-[11px]"
            >
              {selected.length}
            </Badge>
          )}
          <ChevronsUpDown className="ml-0.5 size-3.5 opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-56 p-0">
        <Command>
          <CommandInput placeholder={`Filter ${label.toLowerCase()}…`} className="h-9" />
          <CommandList>
            <CommandEmpty>None found.</CommandEmpty>
            <CommandGroup>
              {options.map((o) => {
                const isSelected = selected.includes(o);
                return (
                  <CommandItem
                    key={o}
                    value={labelOf(o)}
                    onSelect={() => onChange(toggle(selected, o))}
                  >
                    <div
                      className={cn(
                        "flex size-4 items-center justify-center rounded-[4px] border",
                        isSelected
                          ? "border-primary bg-primary text-primary-foreground"
                          : "border-input [&_svg]:invisible",
                      )}
                    >
                      <Check className="size-3" />
                    </div>
                    <span>{labelOf(o)}</span>
                  </CommandItem>
                );
              })}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

/** Date-range picker: one Popover holding a two-month range Calendar, replacing the
 *  pair of native `input[type=date]` boxes. Writes epoch-ms into the FilterSpec. */
function DateRangeFilter({
  from,
  to,
  onChange,
}: {
  from: number | null;
  to: number | null;
  onChange: (from: number | null, to: number | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const range: DateRange | undefined = from ? { from: new Date(from), to: to ? new Date(to) : undefined } : undefined;

  const label = from
    ? to
      ? `${format(new Date(from), "MMM d")} – ${format(new Date(to), "MMM d")}`
      : format(new Date(from), "MMM d, yyyy")
    : "Date range";

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          size="sm"
          className={cn(
            "h-8 gap-1.5 border-dashed font-normal",
            !from && "text-muted-foreground",
          )}
        >
          <CalendarIcon className="size-3.5 opacity-70" />
          {label}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-auto p-0">
        <Calendar
          mode="range"
          numberOfMonths={2}
          defaultMonth={range?.from}
          selected={range}
          onSelect={(r) =>
            onChange(
              r?.from ? r.from.getTime() : null,
              r?.to ? r.to.getTime() : null,
            )
          }
        />
      </PopoverContent>
    </Popover>
  );
}

// v0.9 D4/D6: the shared filter-chip row — Type / Tag / Collection / date range.
// Used verbatim by both Search and Timeline (one compiler, two consumers).
export default function FilterBar({
  value,
  onChange,
}: {
  value: FilterSpec;
  onChange: (next: FilterSpec) => void;
}) {
  const tagsQ = useAllTags();
  const foldersQ = useFolderOverview();
  const tags = tagsQ.data ?? [];
  const collections = foldersQ.data?.collections ?? [];

  const active = (value.types?.length ?? 0) + (value.tags?.length ?? 0) + (value.collections?.length ?? 0)
    + (value.dateFrom ? 1 : 0) + (value.dateTo ? 1 : 0);

  return (
    <div className="flex flex-wrap items-center gap-2">
      <MultiSelect
        label="Type"
        options={OBJECT_TYPES}
        labelOf={(t) => t.replace(/_/g, " ")}
        selected={value.types ?? []}
        onChange={(types) => onChange({ ...value, types })}
      />
      <MultiSelect
        label="Tag"
        options={tags.map((t) => t.id)}
        labelOf={(id) => tags.find((t) => t.id === id)?.name ?? id}
        selected={value.tags ?? []}
        onChange={(next) => onChange({ ...value, tags: next })}
      />
      <MultiSelect
        label="Collection"
        options={collections.map((c) => c.id)}
        labelOf={(id) => collections.find((c) => c.id === id)?.name ?? id}
        selected={value.collections ?? []}
        onChange={(next) => onChange({ ...value, collections: next })}
      />
      <DateRangeFilter
        from={value.dateFrom ?? null}
        to={value.dateTo ?? null}
        onChange={(dateFrom, dateTo) => onChange({ ...value, dateFrom, dateTo })}
      />
      {active > 0 && (
        <Button
          variant="ghost"
          size="sm"
          className="h-8 px-2 text-muted-foreground"
          onClick={() => onChange({})}
        >
          Clear
          <X className="size-3.5" />
        </Button>
      )}
    </div>
  );
}
