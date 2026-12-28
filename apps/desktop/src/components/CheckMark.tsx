/** v0.49: on a box the organiser made and nobody has checked. A click opens its card. */
export default function CheckMark({ name, onOpen }: { name: string; onOpen: () => void }) {
  return (
    <button
      type="button"
      className="box-check"
      aria-label={`Check the box ${name}`}
      title="Nobody has checked this box yet"
      // The box under it is dragged by a press and fills the window on a double-click.
      onPointerDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onClick={(e) => {
        e.stopPropagation();
        onOpen();
      }}
    >
      ?
    </button>
  );
}
