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
import type { VaultSync } from "../lib/useVaultSync";

/**
 * v0.13 D9: pending import-placement insights block Sync until they are reviewed (in Insights)
 * or explicitly overridden here. Mounted once in `App.tsx`, beside the Sync it answers for.
 */
export default function SyncGateDialog({ sync, onReview }: { sync: VaultSync; onReview: () => void }) {
  const n = sync.unreviewedImports;
  return (
    <AlertDialog open={n !== null} onOpenChange={(open) => !open && sync.dismissGate()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Unreviewed import placements</AlertDialogTitle>
          <AlertDialogDescription>
            {n} imported folder{n === 1 ? "" : "s"} {n === 1 ? "is" : "are"} still unpinned and waiting for review in
            Insights. Sync may re-file them elsewhere before you get to look.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel
            onClick={() => {
              sync.dismissGate();
              onReview();
            }}
          >
            Review now
          </AlertDialogCancel>
          <AlertDialogAction
            onClick={() => {
              sync.dismissGate();
              void sync.sync(true);
            }}
          >
            Sync anyway
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
