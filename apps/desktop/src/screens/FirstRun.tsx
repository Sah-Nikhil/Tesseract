import { open } from "@tauri-apps/plugin-dialog";
import { FolderOpen, Sparkles } from "lucide-react";
import { useChooseVault } from "../lib/queries";
import { Button } from "@/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";

export default function FirstRun() {
  const chooseVault = useChooseVault();

  const pickFolder = async () => {
    const dir = await open({ directory: true, multiple: false });
    if (typeof dir === "string") chooseVault.mutate(dir);
  };

  return (
    <main
      style={{
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        height: "100vh",
        padding: 16,
      }}
    >
      <Empty className="max-w-md border-none">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <Sparkles />
          </EmptyMedia>
          <EmptyTitle>Welcome to Tesseract</EmptyTitle>
          <EmptyDescription>
            Choose a folder for your Vault. It will hold <code>tesseract.db</code> and an{" "}
            <code>attachments/</code> folder — one copyable directory you can back up.
          </EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <div className="flex w-full flex-col gap-2 sm:flex-row sm:justify-center">
            <Button onClick={pickFolder} disabled={chooseVault.isPending}>
              <FolderOpen /> Choose Vault folder…
            </Button>
            <Button
              variant="outline"
              onClick={() => chooseVault.mutate(null)}
              disabled={chooseVault.isPending}
            >
              Use default
            </Button>
          </div>
          {chooseVault.isError && (
            <p className="text-sm text-destructive">{String(chooseVault.error)}</p>
          )}
        </EmptyContent>
      </Empty>
    </main>
  );
}
