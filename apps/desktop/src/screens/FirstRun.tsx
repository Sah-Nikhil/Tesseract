import { useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { enable as enableAutostart } from "@tauri-apps/plugin-autostart";
import { homeDir, join } from "@tauri-apps/api/path";
import { ArrowLeft, FolderOpen, HardDrive, Mic } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  DEFAULT_MEMO_CLEANUP,
  DEFAULT_SPEECH_LANGUAGES,
  MEMO_CLEANUP_OPTIONS,
  type MemoCleanup,
} from "@tesseract/shared";
import { useChooseVault } from "../lib/queries";
import { LanguagePicker } from "@/components/LanguagePicker";
import { Button } from "@/components/ui/button";
import { TesseractMark } from "@/components/TesseractMark";
import { Switch } from "@/components/ui/switch";
import * as api from "../lib/api";
import { cn } from "../lib/utils";
import { isDevBuild, supportsCloseToTray, supportsOneTapAiSetup } from "../lib/platform";
import { requestAiSetupOffer } from "../lib/aiSetup";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";

// v0.14.5: first run is two steps — Vault folder, then where AI models should
// live. `vaultPath` is always resolved to a concrete path before step 2 (even
// the "Use default" choice resolves `%USERPROFILE%\TesseractVault` client-side
// via the same tauri path APIs Rust's `home_dir()` uses) so the "Inside the
// Vault" AI option can build `{vault}\ai` without waiting on a round trip.
// v0.40: between them, what the phone's setup asks too (the user's decision of 2026-12-23): the
// languages the user speaks, from which Tesseract picks the speech models, and the level of AI for
// voice memos (`memoCleanup`).
type Step = "vault" | "memos" | "ai";

export default function FirstRun() {
  const chooseVault = useChooseVault();
  const qc = useQueryClient();
  const [step, setStep] = useState<Step>("vault");
  const [vaultPath, setVaultPath] = useState<string | null>(null);
  const [aiBusy, setAiBusy] = useState(false);
  const [languages, setLanguages] = useState<string[]>([...DEFAULT_SPEECH_LANGUAGES]);
  const [memoCleanup, setMemoCleanup] = useState<MemoCleanup>(DEFAULT_MEMO_CLEANUP);
  // v0.19.7 D2b: close-to-tray still *defaults* off — this only changes where the
  // question is asked. Default-off's real cost is discoverability: the switch lives
  // in Settings → General, and nobody visits Settings to solve a problem they
  // don't know they have. First run is the one moment the user is already making
  // setup decisions. Windows-only, like the Settings row (D17).
  //
  // v0.30.2: the switch now means "Tesseract is always running", which is what its
  // own justification — your phone can only sync while it's running — was always
  // arguing for. Closing to the tray alone keeps it alive only until the next
  // reboot. On, it registers launch at login, starts hidden in the tray, and closes
  // to the tray. The three stay separate switches in Settings → General → Startup & tray.
  const [keepRunning, setKeepRunning] = useState(false);
  const [autostartError, setAutostartError] = useState<string | null>(null);

  const pickVaultFolder = async () => {
    const dir = await open({ directory: true, multiple: false });
    if (typeof dir === "string") {
      setVaultPath(dir);
      setStep("memos");
    }
  };

  // Not a React hook despite the name shape below being avoided on purpose —
  // renamed off the `use*` prefix (was `useDefaultVault`/`useVaultAiFolder`)
  // because eslint's react-hooks/rules-of-hooks treats any `use*`-named
  // function call as a hook call, and flagged these as "hook called inside a
  // callback" even though they're plain async helpers, not hooks.
  const pickDefaultVault = async () => {
    const dir = await join(await homeDir(), "TesseractVault");
    setVaultPath(dir);
    setStep("memos");
  };

  const finish = async (aiDir: string | null) => {
    // Registered before the Vault is created, not in `onSuccess`: FirstRun unmounts
    // the moment `choose_vault` succeeds and App's <Toaster> is not mounted yet, so a
    // failure reported afterwards would reach nobody. Failing here sends the user
    // back to the switch with the reason. Never in a dev build (D11) — the entry
    // would point at `target\debug\desktop.exe`.
    if (supportsCloseToTray && keepRunning && !isDevBuild) {
      try {
        await enableAutostart();
        setAutostartError(null);
      } catch (e) {
        setAutostartError(String(e));
        setStep("vault");
        return;
      }
    }
    // One-tap AI setup: offered once the app is open, not here. This screen unmounts
    // the moment `choose_vault` succeeds, so anything it started or showed would go
    // with it; the flag is read by App's `AiSetupOffer`, which only shows on Windows
    // and only when something is missing from the folder chosen below.
    requestAiSetupOffer();
    // `mutateAsync`, not `mutate` with callbacks: this screen unmounts once the Vault exists, and
    // React Query drops the callbacks of a component that is gone, which would lose the answers.
    try {
      await chooseVault.mutateAsync({ path: vaultPath, aiDir });
    } catch {
      return; // shown on the last step through `chooseVault.isError`
    }
    // D2b: written straight after `choose_vault` rather than threaded through it
    // — that command already creates the Vault, the attachments folder, the AI
    // folder, opens the DB and writes the first config; it has enough jobs. The
    // config it just wrote is on disk by the time this runs.
    //
    // `closeToTrayPromptShown` is set whichever way the switch was left: the
    // question *was* asked here, and leaving it off is an answer. That is what
    // stops the first-Phone-sync-enable prompt asking the same thing a second
    // time — D2b is "whichever comes first, once", not "both".
    //
    // Only on the platforms where the switch is rendered (D17). On macOS nothing
    // was asked, so nothing is recorded.
    try {
      await api.updateSettings({
        speechLanguages: languages,
        memoCleanup,
        ...(supportsCloseToTray && {
          closeToTray: keepRunning,
          // Consulted only on a `--minimized` launch, i.e. the login entry
          // registered above — inert wherever autostart is off.
          startMinimized: keepRunning,
          closeToTrayPromptShown: true,
        }),
      });
    } catch (e) {
      toast.error(`Couldn't save your setup choices: ${String(e)}`);
    }
    // The app may already have read these, and the setup offer's size depends on the languages.
    for (const key of ["settings", "speechModels", "aiSetup"]) void qc.invalidateQueries({ queryKey: [key] });
  };

  const pickCustomAiFolder = async () => {
    setAiBusy(true);
    try {
      const dir = await open({ directory: true, multiple: false });
      if (typeof dir === "string") await finish(dir);
    } finally {
      setAiBusy(false);
    }
  };

  const pickVaultAiFolder = async () => {
    if (!vaultPath) return;
    const dir = await join(vaultPath, "ai");
    await finish(dir);
  };

  if (step === "vault") {
    return (
      <main
        style={{
          display: "flex",
          // `safe`: a window shorter than the card scrolls instead of losing its top.
          alignItems: "safe center",
          justifyContent: "center",
          height: "100vh",
          overflowY: "auto",
          padding: "1rem",
        }}
      >
        <div className="w-full max-w-[468px] rounded-xl border bg-card p-7">
          <TesseractMark size={40} className="mb-5 text-accent-text" />
          <h1 className="m-0 text-xl font-semibold">Welcome to Tesseract</h1>
          <p className="mt-2 mb-6 text-base leading-[1.55] text-pretty text-muted-foreground">
            Choose a folder for your Vault. It will hold <code className="text-sm">tesseract.db</code> and an{" "}
            <code className="text-sm">attachments/</code> folder, one copyable directory you can back up.
          </p>
          <div className="flex gap-2">
            <Button onClick={() => void pickVaultFolder()}>
              <FolderOpen /> Choose Vault folder…
            </Button>
            <Button variant="outline" onClick={() => void pickDefaultVault()}>
              Use default
            </Button>
          </div>
          {supportsCloseToTray && (
            <label className="mt-6 flex items-start justify-between gap-6 border-t pt-6 text-base">
              <span>
                Keep Tesseract always running
                <span className="mt-1 block text-sm text-muted-foreground">
                  Starts when you log in and stays in the system tray when you close the
                  window, so your phone can sync any time. You can change each part later
                  in Settings.
                </span>
              </span>
              <Switch
                checked={keepRunning}
                onCheckedChange={setKeepRunning}
                className="mt-0.5 shrink-0"
              />
            </label>
          )}
          {autostartError && (
            <p className="mt-2 mb-0 text-base text-destructive">
              Couldn&apos;t set Tesseract to start when you log in: {autostartError}. Turn
              the switch off to continue without it.
            </p>
          )}
          {/* v0.24.11: said here because this is the last moment before the app has
                a Vault worth reading, and the alternative is saying nothing at all —
                the switch itself lives in Settings, which nobody visits to solve a
                problem they don't know they have (the same reasoning as the tray
                switch above). It is a statement of what the app already does, not a
                control: phone sync is off, and its encrypted path is the default. */}
            <h2 className="mt-6 mb-2 border-t pt-6 text-base font-medium">About phone sync</h2>
          <p className="m-0 text-sm text-muted-foreground">
            Phone sync is off until you turn it on in Settings. When you do, Tesseract
            reaches your phone over <span className="text-foreground">Tailscale</span>,
            which is encrypted.
          </p>
          <p className="mt-3 mb-0 rounded-lg border border-warn/35 bg-warn/8 px-3 py-2.5 text-sm text-foreground/85">
            The plain Wi-Fi fallback is <span className="text-foreground">off by default</span>:
            it sends your notes and your phone&apos;s access token unencrypted, so anyone on
            the same network can read them. Turn it on only if you need it.
          </p>
        </div>
      </main>
    );
  }

  if (step === "memos") {
    return (
      // Scrolls when the window is shorter than the step; the auto margin centres it otherwise.
      <main style={{ display: "flex", height: "100vh", overflowY: "auto", padding: "1rem" }}>
        <Empty className="m-auto max-w-lg flex-none border-none md:py-6">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <Mic />
            </EmptyMedia>
            <EmptyTitle>Which languages do you speak?</EmptyTitle>
            <EmptyDescription>Tesseract picks its speech models from these.</EmptyDescription>
          </EmptyHeader>
          <EmptyContent className="max-w-md">
            <LanguagePicker className="justify-center" chosen={languages} onChange={setLanguages} />
            <div className="mt-3 w-full text-center">
              <h2 className="m-0 text-lg font-semibold">How much AI should run on your voice memos?</h2>
              <p className="mt-1 mb-0 text-sm text-muted-foreground">
                For now this changes memos in Hindi, or Hindi mixed with English.
              </p>
            </div>
            <div className="flex w-full flex-col gap-2" role="radiogroup" aria-label="Level of AI">
              {MEMO_CLEANUP_OPTIONS.map((o) => (
                <button
                  key={o.value}
                  type="button"
                  role="radio"
                  aria-checked={memoCleanup === o.value}
                  onClick={() => setMemoCleanup(o.value)}
                  className={cn(
                    "w-full rounded-lg border px-4 py-3 text-left text-base",
                    memoCleanup === o.value ? "border-accent-border bg-accent-subtle" : "hover:bg-secondary",
                  )}
                >
                  <span className="font-medium">{o.label}</span>
                  <span className="mt-1 block text-sm text-muted-foreground">{o.hint}</span>
                </button>
              ))}
            </div>
            <Button className="mt-1 w-full" onClick={() => setStep("ai")}>
              Continue
            </Button>
            <Button variant="ghost" size="sm" className="text-muted-foreground" onClick={() => setStep("vault")}>
              <ArrowLeft /> Back
            </Button>
          </EmptyContent>
        </Empty>
      </main>
    );
  }

  return (
    <main
      style={{
        display: "flex",
        // `safe`: in a window shorter than the step, it scrolls instead of losing its top.
        alignItems: "safe center",
        justifyContent: "center",
        height: "100vh",
        overflowY: "auto",
        padding: "1rem",
      }}
    >
      <Empty className="max-w-md border-none">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <HardDrive />
          </EmptyMedia>
          <EmptyTitle>Where should AI models go?</EmptyTitle>
          <EmptyDescription>
            Local AI models (search, titles, captions, transcription) are multi-GB files. Pick
            where they should live — you can change this later in Settings.
            {supportsOneTapAiSetup && " Next, Tesseract offers to download them in the background."}
          </EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <div className="flex w-full flex-col gap-2">
            <Button
              onClick={() => void finish(null)}
              disabled={chooseVault.isPending}
              className="justify-start"
            >
              Default (app data folder)
            </Button>
            <Button
              variant="outline"
              onClick={() => void pickVaultAiFolder()}
              disabled={chooseVault.isPending}
              className="justify-start"
            >
              Inside the Vault (<code>ai\</code> subfolder)
            </Button>
            <Button
              variant="outline"
              onClick={() => void pickCustomAiFolder()}
              disabled={aiBusy || chooseVault.isPending}
              className="justify-start"
            >
              <FolderOpen /> Custom folder…
            </Button>
          </div>
          <Button
            variant="ghost"
            size="sm"
            className="mt-1 text-muted-foreground"
            onClick={() => setStep("memos")}
            disabled={chooseVault.isPending}
          >
            <ArrowLeft /> Back
          </Button>
          {chooseVault.isError && (
            <p className="text-sm text-destructive">{String(chooseVault.error)}</p>
          )}
        </EmptyContent>
      </Empty>
    </main>
  );
}
