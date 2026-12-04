// v0.36.1 (ADR-0056): Settings → About → Third-party licences. Every component the
// installer ships, its version and licence, searchable, each row opening onto its licence
// texts. The idea follows takyon's licence view; the list is Tesseract's own dependencies
// and the UI is Tesseract's (settings-ui, shadcn, lucide).
//
// The data is `THIRD_PARTY_NOTICES.json`, generated with the notices text from the same
// dependency graph and read only when this view mounts (`third_party_licences`), never at
// startup. Offline by construction: no row links out. A build without the file (a
// `--no-bundle` test build) gets Rust's sentence in place of the list, never an empty one.

import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, ChevronRight } from "lucide-react";
import { toast } from "sonner";
import type { LicenceComponent, ThirdPartyLicences as Licences } from "@tesseract/shared";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import * as api from "../lib/api";
import { KIND_LABEL, filterLicences, licenceKey, licencePanelId } from "../lib/licences";
import { cn } from "../lib/utils";
import { PageHeader } from "./settings-ui";

/** Tauri rejects with the command's error string; anything else is a bug worth seeing. */
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

export default function ThirdPartyLicences({ onBack }: { onBack: () => void }) {
  const query = useQuery({
    queryKey: ["third-party-licences"],
    queryFn: api.thirdPartyLicences,
    // A file baked into the install: it cannot change while the app runs, and a retry
    // can't make a missing one appear.
    staleTime: Infinity,
    retry: false,
  });
  const [search, setSearch] = useState("");
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());

  const error = query.error ? message(query.error) : null;
  useEffect(() => {
    if (error) toast.error(error);
  }, [error]);

  const data = query.data;
  const shown = useMemo(() => (data ? filterLicences(data.components, search) : []), [data, search]);
  const searching = search.trim().length > 0;

  const toggle = (key: string) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (!next.delete(key)) next.add(key);
      return next;
    });

  return (
    <>
      <Button variant="ghost" size="sm" className="mb-3 -ml-2 text-muted-foreground" onClick={onBack}>
        <ArrowLeft />
        About
      </Button>
      {/* One of the two panes with a description (Keyboard is the other): OR and AND in
          the licence column read as code otherwise. */}
      <PageHeader
        title="Third-party licences"
        description="These components keep their own licences. OR means a choice of licence; AND means both apply."
      />

      <div className="mb-3 flex items-center gap-3">
        <Input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          onKeyDown={(e) => {
            // Clears the search rather than doing anything else, while there is one.
            if (e.key === "Escape" && search) {
              e.stopPropagation();
              setSearch("");
            }
          }}
          placeholder="Search components and licences"
          aria-label="Search components and licences"
          disabled={!data}
          className="h-8 text-[13px]"
        />
        {data && (
          <span className="shrink-0 text-[12px] text-muted-foreground tabular-nums" role="status">
            {searching ? `${shown.length} of ${data.components.length}` : `${data.components.length} components`}
          </span>
        )}
      </div>

      <div className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card">
        {error ? (
          <p className="m-0 px-4 py-3 text-[13px] leading-[1.5] text-destructive" role="alert">
            {error}
          </p>
        ) : !data ? (
          <p className="m-0 px-4 py-3 text-[13px] text-muted-foreground">Reading the licence list…</p>
        ) : shown.length === 0 ? (
          <p className="m-0 px-4 py-3 text-[13px] text-muted-foreground">No component matches “{search.trim()}”.</p>
        ) : (
          shown.map((c) => (
            <LicenceRow
              key={licenceKey(c)}
              c={c}
              data={data}
              open={open.has(licenceKey(c))}
              onToggle={() => toggle(licenceKey(c))}
            />
          ))
        )}
      </div>
    </>
  );
}

function LicenceRow({
  c,
  data,
  open,
  onToggle,
}: {
  c: LicenceComponent;
  data: Licences;
  open: boolean;
  onToggle: () => void;
}) {
  const panel = licencePanelId(c);
  return (
    <div>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={open ? panel : undefined}
        onClick={onToggle}
        title={c.licenceName ?? "No licence declared"}
        className={cn(
          "flex w-full cursor-pointer items-center gap-2.5 border-none px-4 py-2 text-left focus-visible:outline-none",
          open
            ? "bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
            : "bg-transparent hover:bg-accent focus-visible:bg-accent",
        )}
      >
        <ChevronRight
          size={14}
          aria-hidden
          className={cn("shrink-0 text-muted-foreground transition-transform", open && "rotate-90")}
        />
        <span className="min-w-0 truncate text-[13px] text-foreground">{c.name}</span>
        <span className="shrink-0 font-mono text-[11.5px] text-muted-foreground tabular-nums">{c.version}</span>
        <span className="shrink-0 rounded-sm border border-border px-1.5 py-px text-[10.5px] text-muted-foreground">
          {KIND_LABEL[c.kind]}
        </span>
        <span className="min-w-0 flex-1 truncate text-right font-mono text-[11.5px] text-muted-foreground">
          {c.licence ?? "No licence declared"}
        </span>
      </button>

      {open && (
        <div id={panel} className="flex flex-col gap-3 px-4 pt-2 pb-3.5 pl-10">
          <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-[12px]">
            <dt className="text-muted-foreground">Licence</dt>
            <dd className="m-0 select-text text-foreground">{c.licenceName ?? "None declared by the package"}</dd>
            {c.repository && (
              <>
                <dt className="text-muted-foreground">Source</dt>
                <dd className="m-0 font-mono text-[11.5px] break-all text-foreground select-text">{c.repository}</dd>
              </>
            )}
          </dl>
          {c.canonical && (
            <p className="m-0 text-[12px] leading-[1.5] text-muted-foreground">
              This package ships no licence text, so the standard SPDX text is shown.
            </p>
          )}
          {c.texts.length === 0 && (
            <p className="m-0 text-[12px] leading-[1.5] text-muted-foreground">
              No licence text is available for this package.
            </p>
          )}
          {c.texts.map((i) => {
            const t = data.texts[i];
            if (!t) return null;
            return (
              <figure key={i} className="m-0 flex flex-col gap-1.5">
                <figcaption className="font-mono text-[11.5px] text-muted-foreground">{t.name}</figcaption>
                <pre className="m-0 max-h-64 overflow-auto rounded-md border border-border bg-background p-3 font-mono text-[11.5px] leading-relaxed break-words whitespace-pre-wrap text-foreground select-text">
                  {t.text}
                </pre>
              </figure>
            );
          })}
        </div>
      )}
    </div>
  );
}
