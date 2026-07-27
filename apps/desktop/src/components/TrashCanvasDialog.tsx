import type { CanvasObject } from "@tesseract/shared";
import { useCanvasPreviews } from "../lib/queries";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";

/**
 * v0.17 (§14 risk row): trashing a Custom Canvas recursively soft-deletes its
 * children, so ONE click can Trash 50 Objects. Every other type uses a plain
 * confirm; this one has to state the count, because the blast radius isn't visible
 * from the card.
 *
 * The count comes from the same live `canvas_previews` call the card itself uses —
 * no second counting path to drift.
 */
export default function TrashCanvasDialog({
  target,
  onCancel,
  onConfirm,
}: {
  /** null = closed. */
  target: CanvasObject | null;
  onCancel: () => void;
  onConfirm: (o: CanvasObject) => void;
}) {
  const previewsQ = useCanvasPreviews(target ? [target.id] : []);
  const count = previewsQ.data?.[0]?.childCount ?? 0;
  const name = target?.title ?? target?.aiTitle ?? "this canvas";

  return (
    <AlertDialog open={target !== null} onOpenChange={(o) => !o && onCancel()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Move “{name}” to Trash?</AlertDialogTitle>
          <AlertDialogDescription>
            {previewsQ.isPending
              ? "Counting what's inside…"
              : count > 0
                ? `This also moves its ${count} item${count === 1 ? "" : "s"} to Trash. Restoring the canvas brings all of them back.`
                : "This canvas is empty."}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel onClick={onCancel}>Cancel</AlertDialogCancel>
          <AlertDialogAction onClick={() => target && onConfirm(target)}>
            Move to Trash
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
