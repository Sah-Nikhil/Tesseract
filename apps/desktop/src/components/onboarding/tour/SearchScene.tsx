import { useMemo, useState } from "react";
import { titleFor } from "../../../lib/objectTitle";
import { QuickSearch } from "../../QuickSearch";
import { PlayAgain } from "./parts";
import { findSamples, splitMatches } from "./sample";
import { typed, useScript } from "./useScript";

const QUERY = "beach house";
const TYPE_FROM = 700;
const TYPE_EACH = 90;

const Marked = ({ text, query }: { text: string; query: string }) => (
  <>{splitMatches(text, query).map((s, i) => (i % 2 ? <mark key={i} className="onb-changed text-inherit">{s}</mark> : s))}</>
);

export function SearchScene() {
  const [query, setQuery] = useState("");
  const [openId, setOpenId] = useState<string | null>(null);
  const script = useScript(() => [
    [
      0,
      () => {
        setQuery("");
        setOpenId(null);
      },
    ],
    ...typed(QUERY, TYPE_FROM, TYPE_EACH, setQuery),
    [TYPE_FROM + QUERY.length * TYPE_EACH + 900, () => setOpenId("memo")],
  ]);
  const hits = useMemo(() => findSamples(query), [query]);
  const found = hits.find((h) => h.object.id === openId);
  return (
    <div className="onb-ground onb-in absolute inset-0 flex flex-col items-center gap-3.5 overflow-y-auto px-6 pt-14 pb-5">
      <PlayAgain show={script.over} onClick={script.play} />
      <div
        className="w-full max-w-md shrink-0 overflow-hidden rounded-xl bg-popover shadow-lg"
        onPointerDownCapture={script.stop}
        onKeyDownCapture={script.stop}
      >
        <QuickSearch
          query={query}
          onQueryChange={(q) => {
            setQuery(q);
            setOpenId(null);
          }}
          results={hits.map((h) => h.object)}
          onOpen={(o) => setOpenId(o.id)}
          empty={query.trim() && "Nothing in this sample matches."}
        />
      </div>
      {found && (
        <article key={found.object.id} className="onb-in w-full max-w-md shrink-0 rounded-xl border border-canvas-card-border bg-canvas-card px-4 py-3.5">
          <h3 className="m-0 text-base font-medium">
            <Marked text={titleFor(found.object)} query={query} />
          </h3>
          <p className="mt-1.5 mb-0 text-base leading-relaxed">
            <Marked text={found.body} query={query} />
          </p>
        </article>
      )}
    </div>
  );
}
