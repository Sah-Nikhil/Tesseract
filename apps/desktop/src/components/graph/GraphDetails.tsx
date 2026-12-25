import { useEffect, useRef, type ReactNode } from "react";
import { ChevronDown, ChevronRight, Link2, SquareArrowOutUpRight } from "lucide-react";
import type { GraphGrouping } from "../../graph/contract";
import { objectIdOf, type GraphEntry, type GraphIndex, type GraphLink, type GraphObject } from "../../lib/graphIndex";
import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import { ObjectPreview, ObjectTile } from "./ObjectPreview";
import RelationshipRow from "./RelationshipRow";

/** Choosing a row replaces the panel, and the focused row with it. Focus then goes to the heading,
 *  so the keyboard carries on from the new point instead of the top of the window. */
export const DETAILS_HEADING = "graph-details-heading";
/** Where focus returns when the link picker closes. */
export const LINK_BUTTON = "graph-link-button";

/** Tiles added at a time: a Collection can hold thousands, and all of them must be reachable. */
const PAGE = 48;
const SAMPLE = 3;
const SECTIONS = 24;

// A no-break space: in a narrow panel a number must not end one line and its word start the next.
const count = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString()}\u00a0${n === 1 ? one : many}`;

/** How far each list has been opened, by list name. Kept by the screen, so stepping back can
 *  restore a scroll position that was deep in a long list. */
export type Shown = Record<string, number>;
type ShownProps = { shown: Shown; onShown: (list: string, n: number) => void };

type RowProps = {
  index: GraphIndex;
  hovered: string | null;
  onSelect: (key: string) => void;
  onHover: (key: string | null) => void;
};

/** "Show more", which also presses itself when scrolled to. */
function More({ left, onMore }: { left: number; onMore: () => void }) {
  const ref = useRef<HTMLButtonElement>(null);
  const more = useRef(onMore);
  more.current = onMore;
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const watcher = new IntersectionObserver((hits) => {
      if (hits.some((h) => h.isIntersecting)) more.current();
    });
    watcher.observe(el);
    return () => watcher.disconnect();
  }, [left]);
  return (
    <Button ref={ref} variant="ghost" size="sm" className="mt-3 w-full text-muted-foreground" onClick={onMore}>
      Show more ({left.toLocaleString()} left)
    </Button>
  );
}

/** Three across, or two while the panel is under about 330px: a third column there leaves room
 *  for one short word per line. `sample` is one row of either. */
function Tiles({
  objects,
  sample = false,
  hovered,
  onSelect,
  onHover,
}: { objects: GraphObject[]; sample?: boolean } & Omit<RowProps, "index">) {
  return (
    <div className="@container">
      <div
        className={cn(
          "grid grid-cols-2 gap-x-3 gap-y-3.5 @min-[290px]:grid-cols-3",
          sample && "@max-[290px]:[&>*:nth-child(3)]:hidden",
        )}
      >
        {(sample ? objects.slice(0, SAMPLE) : objects).map((o) => (
          <ObjectTile
            key={o.id}
            object={o}
            hovered={hovered === `object:${o.id}`}
            onSelect={onSelect}
            onHover={onHover}
          />
        ))}
      </div>
    </div>
  );
}

function AllTiles({
  objects,
  shown,
  onShown,
  ...row
}: { objects: GraphObject[]; shown: number; onShown: (n: number) => void } & Omit<RowProps, "index">) {
  return (
    <>
      <Tiles objects={objects.slice(0, shown)} {...row} />
      {objects.length > shown && <More left={objects.length - shown} onMore={() => onShown(shown + PAGE)} />}
    </>
  );
}

const headingButton =
  "-mx-1.5 mb-2 flex w-[calc(100%+12px)] cursor-pointer items-center gap-2 rounded-md px-1.5 py-1 text-left transition-colors duration-100";

/** A Canvas or Collection with a few of its members. The heading selects it. */
function ContainerSection({ entry, index, hovered, onSelect, onHover }: { entry: GraphEntry } & RowProps) {
  const members = index.members(entry.key);
  return (
    <section>
      <button
        type="button"
        data-graph-key={entry.key}
        onClick={() => onSelect(entry.key)}
        onPointerEnter={() => onHover(entry.key)}
        onPointerLeave={() => onHover(null)}
        onFocus={() => onHover(entry.key)}
        onBlur={() => onHover(null)}
        className={cn(headingButton, hovered === entry.key ? "bg-accent" : "hover:bg-accent")}
      >
        <span title={entry.label} className="min-w-0 flex-1 truncate text-base font-semibold">
          {entry.label}
        </span>
        <span className="shrink-0 text-xs whitespace-nowrap text-muted-foreground tabular-nums">
          {members.length.toLocaleString()}
          <span className="sr-only"> Objects</span>
        </span>
        <ChevronRight size={13} className="shrink-0 text-muted-foreground" aria-hidden />
      </button>
      {members.length > 0 && (
        <Tiles sample objects={members} hovered={hovered} onSelect={onSelect} onHover={onHover} />
      )}
    </section>
  );
}

/** A computed list ("Unfiled", "Not linked"). There is no point to select, so it opens here. */
function ListSection({
  title,
  objects,
  startOpen = false,
  index: _index,
  shown,
  onShown,
  ...row
}: { title: string; objects: GraphObject[]; startOpen?: boolean } & ShownProps & RowProps) {
  const listed = shown[title] ?? (startOpen ? PAGE : 0);
  const open = listed > 0;
  if (objects.length === 0) return null;
  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <section>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => onShown(title, open ? 0 : PAGE)}
        className={cn(headingButton, "hover:bg-accent")}
      >
        <span className="min-w-0 flex-1 truncate text-base font-semibold">{title}</span>
        <span className="shrink-0 text-xs whitespace-nowrap text-muted-foreground tabular-nums">{objects.length.toLocaleString()}</span>
        <Chevron size={13} className="shrink-0 text-muted-foreground" aria-hidden />
      </button>
      {open ? (
        <AllTiles objects={objects} shown={listed} onShown={(n) => onShown(title, n)} {...row} />
      ) : (
        <Tiles sample objects={objects} {...row} />
      )}
    </section>
  );
}

function Caption({ children }: { children: ReactNode }) {
  return <p className="m-0 text-sm text-muted-foreground">{children}</p>;
}

function Overview({
  grouping,
  added,
  shown,
  onShown,
  ...row
}: { grouping: GraphGrouping; added: GraphObject[] } & ShownProps & RowProps) {
  const { index } = row;
  const sections = shown.sections ?? SECTIONS;
  const links = index.linked.reduce((n, o) => n + index.outgoing(o.id).length, 0);
  const canvases = index.canvases.filter((c) => c.kind === "canvas").length;
  const containers =
    grouping === "overview"
      ? [...index.canvases, ...index.collections]
      : grouping === "collections"
        ? index.collections
        : [];
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-1.5">
        <h2
          id={DETAILS_HEADING}
          tabIndex={-1}
          className="m-0 rounded-sm text-sm font-normal text-muted-foreground"
        >
          {grouping === "overview" ? "Your Vault" : grouping === "collections" ? "By Collection" : "By Relationship"}
        </h2>
        <p className="m-0 text-base text-pretty">
          {grouping === "overview"
            ? "Pick a Canvas or a Collection to open it out. Pick an Object to see what it is linked to."
            : grouping === "collections"
              ? "Every Object filed in a Collection, whichever Canvas it sits on."
              : links === 0
                ? "Nothing is linked yet. Pick an Object and choose Link to connect it to another."
                : "Objects are drawn together by the links between them, wherever they are filed."}
        </p>
        <p className="m-0 text-sm text-muted-foreground">
          {[
            count(index.objects.size, "Object"),
            grouping === "relationships"
              ? null
              : grouping === "overview" && canvases > 0
                ? count(canvases, "Canvas", "Canvases")
                : null,
            grouping === "relationships" ? null : count(index.collections.length, "Collection"),
            count(links, "Relationship"),
          ]
            .filter(Boolean)
            .join(" · ")}
        </p>
      </div>
      <ListSection title="Just added" objects={added} startOpen shown={shown} onShown={onShown} {...row} />
      {containers.slice(0, sections).map((entry) => (
        <ContainerSection key={entry.key} entry={entry} {...row} />
      ))}
      {containers.length > sections && (
        <More left={containers.length - sections} onMore={() => onShown("sections", sections + SECTIONS)} />
      )}
      {grouping === "overview" && (
        <ListSection title="Location unavailable" objects={index.unplaced} shown={shown} onShown={onShown} {...row} />
      )}
      {grouping === "collections" && <ListSection title="Unfiled" objects={index.unfiled} shown={shown} onShown={onShown} {...row} />}
      {grouping === "relationships" && (
        <>
          <ListSection title="Most linked" objects={index.linked} startOpen shown={shown} onShown={onShown} {...row} />
          <ListSection title="Not linked" objects={index.unlinked} shown={shown} onShown={onShown} {...row} />
        </>
      )}
    </div>
  );
}

function PlaceRow({
  label,
  entry,
  none,
  hovered,
  onSelect,
  onHover,
}: { label: string; entry: GraphEntry | null; none: string } & Omit<RowProps, "index">) {
  return (
    <div className="flex items-baseline justify-between gap-4 py-1.5 text-sm">
      <dt className="shrink-0 text-muted-foreground">{label}</dt>
      <dd className="m-0 min-w-0">
        {entry ? (
          <button
            type="button"
            data-graph-key={entry.key}
            title={entry.label}
            onClick={() => onSelect(entry.key)}
            onPointerEnter={() => onHover(entry.key)}
            onPointerLeave={() => onHover(null)}
            onFocus={() => onHover(entry.key)}
            onBlur={() => onHover(null)}
            className={cn(
              "block max-w-full cursor-pointer truncate rounded-sm underline underline-offset-3 transition-colors",
              hovered === entry.key
                ? "decoration-foreground"
                : "decoration-muted-foreground/40 hover:decoration-foreground",
            )}
          >
            {entry.label}
          </button>
        ) : (
          <span className="text-muted-foreground">{none}</span>
        )}
      </dd>
    </div>
  );
}

function SectionTitle({ title, total }: { title: string; total?: number }) {
  return (
    <div className="mb-2 flex items-center gap-2">
      <h3 className="m-0 text-base font-semibold">{title}</h3>
      {!!total && <span className="shrink-0 text-xs whitespace-nowrap text-muted-foreground tabular-nums">{total.toLocaleString()}</span>}
    </div>
  );
}

function Links({
  title,
  empty,
  links,
  direction,
  onOpen,
  shown,
  onShown,
  ...row
}: {
  title: string;
  empty: string;
  links: GraphLink[];
  direction: "out" | "in";
  onOpen: (key: string) => void;
} & ShownProps & RowProps) {
  const listed = shown[title] ?? PAGE;
  return (
    <section>
      <SectionTitle title={title} total={links.length} />
      {links.length === 0 ? (
        <Caption>{empty}</Caption>
      ) : (
        <ul className="m-0 list-none p-0" aria-label={title}>
          {links.slice(0, listed).map((link) => (
            <RelationshipRow
              key={link.id}
              link={link}
              direction={direction}
              onOpen={onOpen}
              onRemoved={() => document.getElementById(DETAILS_HEADING)?.focus({ preventScroll: true })}
              {...row}
            />
          ))}
        </ul>
      )}
      {links.length > listed && <More left={links.length - listed} onMore={() => onShown(title, listed + PAGE)} />}
    </section>
  );
}

const PREVIEWED = new Set(["image", "bookmark", "website", "note", "canvas_drawing", "custom_canvas"]);

/**
 * The stationary half of the Graph: what the selected point is, everything in it or linked to
 * it, and the way to open it. Every row here is a point on the canvas and the other way round.
 */
export default function GraphDetails({
  grouping,
  selected,
  added,
  shown,
  onShown,
  onOpen,
  openLabel,
  onLink,
  linkCard,
  ...row
}: {
  grouping: GraphGrouping;
  selected: string | null;
  /** Several Objects that were just added, listed first while nothing is selected. */
  added: GraphObject[];
  onOpen: (key: string) => void;
  /** What Open does for this entry, or null while that isn't known yet. */
  openLabel: string | null;
  onLink: () => void;
  /** The open link picker, in place of the buttons. */
  linkCard: ReactNode;
} & ShownProps & RowProps) {
  const { index } = row;
  const { index: _index, ...handlers } = row;
  const entry = selected ? index.entries.get(selected) : undefined;
  if (!entry) return <Overview grouping={grouping} added={added} shown={shown} onShown={onShown} {...row} />;

  const object = index.objects.get(objectIdOf(entry.key) ?? "");
  const holds = entry.kind !== "object";
  const members = holds ? index.members(entry.key) : [];

  return (
    <div className="flex flex-col gap-6" key={entry.key}>
      <div className="flex flex-col gap-3">
        <div className="flex flex-col gap-1.5">
          <Caption>{entry.kind === "inbox" ? "Where captures land" : entry.typeLabel}</Caption>
          <h2
            id={DETAILS_HEADING}
            tabIndex={-1}
            title={entry.label}
            className="m-0 line-clamp-5 rounded-sm text-lg font-semibold tracking-[-0.015em] text-balance wrap-break-word"
          >
            {entry.label}
          </h2>
          {holds && <p className="m-0 text-sm text-muted-foreground">{count(members.length, "Object")}</p>}
        </div>
        {object && PREVIEWED.has(object.type) && <ObjectPreview key={object.id} object={object} large />}
        {linkCard ?? (
          <div className="flex gap-2">
            <Button
              size="sm"
              variant={object ? "default" : "outline"}
              disabled={openLabel === null}
              onClick={() => onOpen(entry.key)}
            >
              <SquareArrowOutUpRight /> {openLabel ?? "Open"}
            </Button>
            {object && (
              <Button id={LINK_BUTTON} size="sm" variant="outline" onClick={onLink}>
                <Link2 /> Link
              </Button>
            )}
          </div>
        )}
      </div>

      {object && (
        <dl className="m-0 border-y py-1">
          <PlaceRow
            label="Canvas"
            entry={index.placeOf(object.id)}
            none="Location unavailable"
            {...handlers}
          />
          <PlaceRow label="Collection" entry={index.collectionOf(object.id)} none="Unfiled" {...handlers} />
        </dl>
      )}

      {holds && (
        <section>
          <SectionTitle title={entry.kind === "collection" ? "In this Collection" : "On this Canvas"} />
          {members.length === 0 ? (
            <Caption>{entry.kind === "collection" ? "Nothing is filed here yet." : "Nothing is on it yet."}</Caption>
          ) : (
            <AllTiles
              objects={members}
              shown={shown.members ?? PAGE}
              onShown={(n) => onShown("members", n)}
              {...handlers}
            />
          )}
        </section>
      )}

      {object && (
        <>
          <Links
            title="Relationships"
            empty="Not linked to anything yet."
            links={index.outgoing(object.id)}
            direction="out"
            onOpen={onOpen}
            shown={shown}
            onShown={onShown}
            {...row}
          />
          <Links
            title="Backlinks"
            empty="Nothing links here."
            links={index.incoming(object.id)}
            direction="in"
            onOpen={onOpen}
            shown={shown}
            onShown={onShown}
            {...row}
          />
        </>
      )}
    </div>
  );
}
