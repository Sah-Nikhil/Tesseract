import { ChevronDown } from "lucide-react";
import type { FilterSpec, ObjectType } from "@tesseract/shared";
import { useAllTags, useFolderOverview } from "../lib/queries";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

const OBJECT_TYPES: ObjectType[] = [
  "note", "voice_memo", "pdf", "image", "video", "bookmark", "website",
  "canvas_drawing", "task", "project", "contact", "idea", "code_snippet", "research_paper",
];

function toggle<T>(list: T[], item: T): T[] {
  return list.includes(item) ? list.filter((x) => x !== item) : [...list, item];
}

function ChipPicker<T extends string>({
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
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button style={{ fontSize: 12, display: "inline-flex", alignItems: "center", gap: 4 }}>
          {label}
          {selected.length > 0 ? ` (${selected.length})` : ""}
          <ChevronDown size={11} style={{ color: "var(--muted-foreground)" }} />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" style={{ maxHeight: 280, overflowY: "auto" }}>
        {options.length === 0 && (
          <div style={{ fontSize: 12, color: "var(--muted-foreground)", padding: "4px 8px" }}>None yet.</div>
        )}
        {options.map((o) => (
          <DropdownMenuCheckboxItem
            key={o}
            checked={selected.includes(o)}
            onCheckedChange={() => onChange(toggle(selected, o))}
            // keep the menu open while multi-selecting
            onSelect={(e) => e.preventDefault()}
          >
            {labelOf(o)}
          </DropdownMenuCheckboxItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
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

  const fromStr = value.dateFrom ? new Date(value.dateFrom).toISOString().slice(0, 10) : "";
  const toStr = value.dateTo ? new Date(value.dateTo).toISOString().slice(0, 10) : "";

  const active = (value.types?.length ?? 0) + (value.tags?.length ?? 0) + (value.collections?.length ?? 0)
    + (value.dateFrom ? 1 : 0) + (value.dateTo ? 1 : 0);

  return (
    <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
      <ChipPicker
        label="Type"
        options={OBJECT_TYPES}
        labelOf={(t) => t.replace("_", " ")}
        selected={value.types ?? []}
        onChange={(types) => onChange({ ...value, types })}
      />
      <ChipPicker
        label="Tag"
        options={tags.map((t) => t.id)}
        labelOf={(id) => tags.find((t) => t.id === id)?.name ?? id}
        selected={value.tags ?? []}
        onChange={(next) => onChange({ ...value, tags: next })}
      />
      <ChipPicker
        label="Collection"
        options={collections.map((c) => c.id)}
        labelOf={(id) => collections.find((c) => c.id === id)?.name ?? id}
        selected={value.collections ?? []}
        onChange={(next) => onChange({ ...value, collections: next })}
      />
      <input
        type="date"
        value={fromStr}
        title="From"
        onChange={(e) => onChange({ ...value, dateFrom: e.target.value ? new Date(e.target.value).getTime() : null })}
        style={{ fontSize: 12 }}
      />
      <span style={{ fontSize: 12, color: "var(--muted-foreground)" }}>–</span>
      <input
        type="date"
        value={toStr}
        title="To"
        onChange={(e) => onChange({ ...value, dateTo: e.target.value ? new Date(e.target.value).getTime() : null })}
        style={{ fontSize: 12 }}
      />
      {active > 0 && (
        <button onClick={() => onChange({})} style={{ fontSize: 11, color: "var(--muted-foreground)" }}>
          Clear filters
        </button>
      )}
    </div>
  );
}
