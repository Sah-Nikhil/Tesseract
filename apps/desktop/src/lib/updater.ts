// Desktop auto-update (ADR-0018). Checks the GitHub Release's latest.json against
// the bundled updater pubkey, downloads the signed NSIS installer, runs it, and
// relaunches. Two entry points with different UX (per the release decision):
//   - checkForUpdatesOnLaunch(): silent unless an update exists; swallows the
//     offline/no-release-yet case (a local-first app is frequently offline).
//   - checkForUpdatesManual(): the Settings "Check for updates" button — reports
//     BOTH outcomes ("up to date" / "update available") and surfaces errors.
import { check, type Update } from "@tauri-apps/plugin-updater";
import { toast } from "sonner";
import { prepareUpdateInstall, requestRestart } from "./api";
import type { QuitOutcome } from "./quitFlow";

// Guards against a second install kicking off while one is already downloading
// (e.g. the launch prompt and a manual re-check both firing applyUpdate).
let installing = false;
/** Fix round 13: a downloaded update waiting for its restart's turn in the close queue. */
let ready: { update: Update; toastId: string | number; error: string | null } | null = null;

// v0.36 fix round 5 (review r4, P3-4): the restart lets open editors save first, as a Quit does.
// Fix round 11: and waits for them, asking if a save fails or is slow. Fix round 13 (closes run
// one at a time): the update is downloaded first, then the restart is asked of Rust
// (`request_restart`), which queues it like any close; `App.tsx` runs its wait and question and,
// on quit, calls `installAndRestart`. Installing only then matters on Windows, where the
// installer ends the process from inside `install()` — before round 13 `downloadAndInstall` did,
// so no editor got to save first.
async function applyUpdate(update: Update): Promise<void> {
  if (installing) return;
  installing = true;
  const id = toast.loading(`Downloading Tesseract v${update.version}…`);
  try {
    await update.download();
  } catch (e) {
    installing = false;
    toast.error(`Update failed: ${e instanceof Error ? e.message : String(e)}`, { id });
    return;
  }
  ready = { update, toastId: id, error: null };
  toast.loading("Update downloaded. Saving your notes before restarting…", { id });
  try {
    await requestRestart();
  } catch (e) {
    ready = null;
    installing = false;
    toast.error(`Update failed: ${e instanceof Error ? e.message : String(e)}`, { id });
  }
}

/** The order a restart's install runs in, once the saves are safe (fix round 14, review r13
 *  P3-1): stop the model servers (Windows: `install()` ends the process from inside the plugin,
 *  so `RunEvent::Exit` never runs), install, and only then let Rust restart. */
export interface InstallSteps {
  prepare: () => Promise<void>;
  install: () => Promise<void>;
  carryOut: () => Promise<boolean>;
}

export async function runInstall(steps: InstallSteps): Promise<boolean> {
  await steps.prepare();
  await steps.install();
  return steps.carryOut();
}

/** `App.tsx`, once a restart's saves are safe: install the downloaded update, then let Rust
 *  restart (`finish_close`). Rejects when the install fails (the restart is then cancelled; the
 *  model servers start again when next needed). */
export async function installAndRestart(carryOut: () => Promise<boolean>): Promise<boolean> {
  const r = ready;
  if (!r) return carryOut();
  let installed = false;
  try {
    return await runInstall({
      prepare: () => prepareUpdateInstall(),
      install: async () => {
        await r.update.install();
        installed = true;
        toast.success("Update installed — restarting…", { id: r.toastId });
      },
      carryOut,
    });
  } catch (e) {
    if (!installed) r.error = e instanceof Error ? e.message : String(e);
    throw e;
  }
}

/** `App.tsx`: the restart's turn is over without a restart ("Don't quit", a failed install). */
export function restartEnded(outcome: QuitOutcome): void {
  const r = ready;
  if (outcome === "quit") return;
  ready = null;
  installing = false;
  if (!r) return;
  if (r.error) toast.error(`Update failed: ${r.error}`, { id: r.toastId });
  else toast.info("The update wasn't installed. Tesseract offers it again the next time it starts.", { id: r.toastId });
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

/** What a failed check says. A release published without a file for this system (the Mac's come
 *  only from CI) is not an error the user can act on, so it gets a plain sentence. */
export function updateCheckMessage(e: unknown): string {
  const text = e instanceof Error ? e.message : String(e);
  if (/fallback platforms|platform `[^`]*` was not found/.test(text)) {
    return "The latest release has no version for this system yet.";
  }
  return `Update check failed: ${text}`;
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
    toast.error(updateCheckMessage(e), { id });
  }
}
