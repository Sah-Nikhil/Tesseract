// Desktop auto-update (ADR-0018). Checks the GitHub Release's latest.json against
// the bundled updater pubkey, downloads the signed NSIS installer, runs it, and
// relaunches. Two entry points with different UX (per the release decision):
//   - checkForUpdatesOnLaunch(): silent unless an update exists; swallows the
//     offline/no-release-yet case (a local-first app is frequently offline).
//   - checkForUpdatesManual(): the Settings "Check for updates" button — reports
//     BOTH outcomes ("up to date" / "update available") and surfaces errors.
import { check, type Update } from "@tauri-apps/plugin-updater";
import { relaunch } from "@tauri-apps/plugin-process";
import { toast } from "sonner";

// Guards against a second install kicking off while one is already downloading
// (e.g. the launch prompt and a manual re-check both firing applyUpdate).
let installing = false;

async function applyUpdate(update: Update): Promise<void> {
  if (installing) return;
  installing = true;
  const id = toast.loading(`Downloading Tesseract v${update.version}…`);
  try {
    await update.downloadAndInstall();
    toast.success("Update installed — restarting…", { id });
    await relaunch();
  } catch (e) {
    installing = false;
    toast.error(`Update failed: ${e instanceof Error ? e.message : String(e)}`, { id });
  }
}

// Persistent toast with an explicit action — installing restarts the app, so we
// ask rather than apply under the user (the "prompt on desktop" decision).
function promptForUpdate(update: Update): void {
  toast(`Update available: v${update.version}`, {
    description: "A new version of Tesseract is ready to install.",
    duration: Infinity,
    action: { label: "Install & Restart", onClick: () => void applyUpdate(update) },
  });
}

export async function checkForUpdatesOnLaunch(): Promise<void> {
  try {
    const update = await check();
    if (update) promptForUpdate(update);
  } catch {
    // Offline, or no GitHub Release / latest.json yet — stay quiet on launch.
  }
}

export async function checkForUpdatesManual(): Promise<void> {
  const id = toast.loading("Checking for updates…");
  try {
    const update = await check();
    if (update) {
      toast.dismiss(id);
      promptForUpdate(update);
    } else {
      toast.success("You're on the latest version", { id });
    }
  } catch (e) {
    toast.error(`Update check failed: ${e instanceof Error ? e.message : String(e)}`, { id });
  }
}
