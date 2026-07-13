import { open } from "@tauri-apps/plugin-dialog";
import { useChooseVault } from "../lib/queries";

export default function FirstRun() {
  const chooseVault = useChooseVault();

  const pickFolder = async () => {
    const dir = await open({ directory: true, multiple: false });
    if (typeof dir === "string") chooseVault.mutate(dir);
  };

  return (
    <main style={{ maxWidth: 480, margin: "10vh auto", padding: 16 }}>
      <h1>Welcome to Tesseract</h1>
      <p>
        Choose a folder for your Vault. It will hold <code>tesseract.db</code>{" "}
        and an <code>attachments/</code> folder — one copyable directory you can
        back up.
      </p>
      <div style={{ display: "flex", gap: 8, marginTop: 16 }}>
        <button onClick={pickFolder} disabled={chooseVault.isPending}>
          Choose Vault folder…
        </button>
        <button
          onClick={() => chooseVault.mutate(null)}
          disabled={chooseVault.isPending}
        >
          Use default
        </button>
      </div>
      {chooseVault.isError && (
        <p style={{ color: "var(--destructive)" }}>{String(chooseVault.error)}</p>
      )}
    </main>
  );
}
