import { useCallback, useEffect, useRef, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { disable, enable, isEnabled } from "@tauri-apps/plugin-autostart";
import { appDataDir, homeDir, join } from "@tauri-apps/api/path";
import { useQueryClient } from "@tanstack/react-query";
import { ArrowLeft } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { LogoOpening } from "@/components/onboarding/Logo";
import { DoneStep, MemosStep, ShopStep, StepHeading } from "@/components/onboarding/steps";
import { ViewStep } from "@/components/onboarding/ViewStep";
import { Tour, TOUR_PARTS } from "@/components/onboarding/tour/Tour";
import * as api from "../lib/api";
import { afterEntering, reducedMotion, setEntering, useEntering } from "../lib/entering";
import {
  aiFolder,
  answer,
  canDownload,
  DEFAULT_ANSWERS,
  effective,
  lacksRoom,
  runSetup,
  type AiPlace,
  type Answers,
  type Estimate,
} from "../lib/onboarding";
import { isDevBuild, isMacOS, supportsCloseToTray } from "../lib/platform";
import { cn } from "../lib/utils";
import "@/components/onboarding/onboarding.css";

/**
 * v0.43: first run. Welcome, a tour that can be skipped, a few choices, the folders, and into the app.
 * Nothing is created before "Open Tesseract" (`lib/onboarding.ts` has the order and the rules for a
 * folder that already is a Vault). The way into the app is `components/onboarding/Entering.tsx`.
 */
const STEPS = ["Welcome", "See how it works", "Make it yours", "Let’s set up shop", "You’re all set"] as const;
const [WELCOME, TOUR, YOURS, SHOP, DONE] = [0, 1, 2, 3, 4];

export default function FirstRun() {
  const qc = useQueryClient();
  const leaving = useEntering() !== null;
  const [step, setStep] = useState(WELCOME);
  const [part, setPart] = useState(0);
  /** "Make it yours" is two pages: the main view, then the voice memos. */
  const [memos, setMemos] = useState(false);
  const [given, setGiven] = useState<Answers>(DEFAULT_ANSWERS);
  const [folders, setFolders] = useState<{ vault: string; appData: string } | null>(null);
  const [existing, setExisting] = useState<api.ExistingVault | null>(null);
  /** The folder being looked at (`null` is the usual one). There is no going on until that is done. */
  const [checking, setChecking] = useState<{ dir: string | null } | null>({ dir: null });
  const [unread, setUnread] = useState<{ dir: string | null; error: string } | null>(null);
  const [picking, setPicking] = useState(false);
  const [measured, setMeasured] = useState<{ key: string; estimate: Estimate } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const main = useRef<HTMLElement>(null);
  const logo = useRef<HTMLSpanElement>(null);

  const answers = folders ? effective(given, folders.vault, existing) : given;
  const aiPath = folders && aiFolder(answers, folders.vault, folders.appData);

  /** The folder may already be a Vault, and then its own settings stand (ADR-0046). */
  const latest = useRef(0);
  const readFolder = useCallback(async (dir: string | null) => {
    const turn = ++latest.current;
    setChecking({ dir });
    setUnread(null);
    try {
      const vault = dir ?? (await join(await homeDir(), "TesseractVault"));
      const appData = await appDataDir();
      const found = await api.inspectVault(vault);
      // A slow drive can answer after another folder was picked.
      if (turn !== latest.current) return;
      setExisting(found);
      setFolders({ vault, appData });
    } catch (e) {
      if (turn === latest.current) setUnread({ dir, error: `Couldn’t read ${dir ?? "your home folder"}: ${String(e)}` });
    } finally {
      if (turn === latest.current) setChecking(null);
    }
  }, []);
  useEffect(() => void readFolder(null), [readFolder]);

  const languages = answers.languages.join(",");
  // An estimate counts only for the folder and the languages it was made for.
  const measuring = aiPath && `${languages} ${aiPath}`;
  const estimate: Estimate = isMacOS ? null : measured && measured.key === measuring ? measured.estimate : "loading";
  useEffect(() => {
    if (!aiPath || !measuring) return;
    let current = true;
    const done = (estimate: Estimate) => current && setMeasured({ key: measuring, estimate });
    api.aiSetupEstimate(aiPath, languages.split(",")).then(done, () => done("unknown"));
    return () => {
      current = false;
    };
  }, [aiPath, languages, measuring]);

  // A new step starts at its heading, for the keyboard and for a screen reader.
  useEffect(() => {
    if (step !== WELCOME) main.current?.querySelector<HTMLElement>("[data-step-heading]")?.focus({ preventScroll: true });
    if (main.current) main.current.scrollTop = 0;
  }, [step, memos]);

  const pickFolder = async () => {
    setPicking(true);
    try {
      return await open({ directory: true, multiple: false });
    } catch (e) {
      setUnread({ dir: folders?.vault ?? null, error: `Couldn’t open the folder picker: ${String(e)}` });
      return null;
    } finally {
      setPicking(false);
    }
  };
  const pickVault = async () => {
    const dir = await pickFolder();
    if (dir) await readFolder(dir);
  };
  const pickAiPlace = async (aiPlace: AiPlace) => {
    if (aiPlace !== "own") return setGiven((a) => answer(a, "aiFolder", { aiPlace }));
    const ownAiDir = await pickFolder();
    if (ownAiDir) setGiven((a) => answer(a, "aiFolder", { aiPlace, ownAiDir }));
  };

  const ready = folders !== null && !checking && !picking;
  const finish = async () => {
    if (!ready || busy) return;
    setBusy(true);
    setError(null);
    const result = await runSetup(
      {
        // Never in a dev build (D11): the entry would point at `target\debug\desktop.exe`.
        autostart: supportsCloseToTray && !isDevBuild ? { isEnabled, enable, disable } : null,
        inspectVault: api.inspectVault,
        chooseVault: api.chooseVault,
        saveSettings: api.updateSettings,
        startDownload: canDownload(estimate) && !lacksRoom(estimate) ? api.startAiSetup : null,
      },
      // The answers as given: `runSetup` leaves out what an existing Vault keeps.
      given,
      folders.vault,
      folders.appData,
      supportsCloseToTray,
    );
    if (!result.ok) {
      setError(result.error);
      setBusy(false);
      return;
    }
    afterEntering(() => result.problems.forEach((p) => toast.error(p)));
    const box = logo.current?.getBoundingClientRect();
    if (box && !reducedMotion()) {
      setEntering({ phase: "fade", from: { x: box.x + box.width / 2, y: box.y + box.height / 2, h: box.height }, view: given.mainView ?? "inbox" });
    }
    // Not only the Vault: the app may have read these while it had none.
    for (const key of ["vault", "settings", "speechModels", "aiSetup"]) void qc.invalidateQueries({ queryKey: [key] });
  };

  const next = () => {
    if (step === TOUR && part < TOUR_PARTS.length - 1) return setPart(part + 1);
    if (step === DONE) return void finish();
    if (step === YOURS && !memos) return setMemos(true);
    if (step === WELCOME) setPart(0);
    if (step === TOUR) setMemos(false);
    setStep(step + 1);
  };
  const back = () => {
    if (step === TOUR && part > 0) return setPart(part - 1);
    if (step === YOURS && memos) return setMemos(false);
    if (step === YOURS) setPart(TOUR_PARTS.length - 1);
    setError(null);
    setStep(step - 1);
  };

  return (
    <div
      className={cn("flex h-screen flex-col transition-opacity duration-500 ease-out", leaving && "opacity-0")}
      // The way in draws its own logo from here on.
      data-leaving={leaving || undefined}
    >
      <main ref={main} key={`${step}${step === YOURS && memos}`} className="flex min-h-0 flex-1 overflow-y-auto px-8 pt-7">
        {step === WELCOME && (
          <div className="m-auto flex flex-col items-center gap-7 pb-6">
            <span className="block text-accent-text">
              <LogoOpening size={132} />
            </span>
            <StepHeading className="onb-in-late text-3xl">Welcome to Tesseract</StepHeading>
          </div>
        )}
        {step === TOUR && (
          <div className="onb-in mx-auto flex min-h-88 w-full max-w-6xl flex-col gap-4">
            <StepHeading>See how it works</StepHeading>
            <Tour part={part} onPart={setPart} />
          </div>
        )}
        {step === YOURS && !memos && <ViewStep view={given.mainView} onView={(mainView) => setGiven((a) => ({ ...a, mainView }))} />}
        {step === YOURS && memos && (
          <MemosStep
            answers={answers}
            onLanguages={(l) => setGiven((a) => answer(a, "languages", { languages: l }))}
            onLevel={(level) => setGiven((a) => answer(a, "level", { level }))}
          />
        )}
        {step === SHOP && (
          <ShopStep
            vaultPath={checking?.dir ?? folders?.vault ?? null}
            aiPlace={answers.aiPlace}
            // The one on screen belongs to the folder before.
            aiPath={checking?.dir ? null : aiPath}
            estimate={estimate}
            download={answers.download}
            error={unread?.error ?? null}
            onRetry={() => void readFolder(unread?.dir ?? null)}
            onVault={() => void pickVault()}
            onAiPlace={(p) => void pickAiPlace(p)}
            onDownload={(download) => setGiven((a) => ({ ...a, download }))}
          />
        )}
        {step === DONE && (
          <DoneStep
            logoRef={logo}
            keepRunning={supportsCloseToTray ? answers.keepRunning : null}
            onKeepRunning={(keepRunning) => setGiven((a) => answer(a, "keepRunning", { keepRunning }))}
            error={error}
          />
        )}
      </main>
      <footer className="flex shrink-0 items-center gap-2 px-8 pt-4 pb-6">
        <ol aria-label="Setup steps" className="m-0 flex list-none gap-2 p-0">
          {STEPS.map((name, i) => (
            <li
              key={name}
              aria-current={i === step ? "step" : undefined}
              className={cn(
                "h-1.5 rounded-full transition-[width,background-color] duration-300 ease-out",
                i === step ? "w-5 bg-foreground" : i < step ? "w-1.5 bg-muted-foreground" : "w-1.5 bg-input",
              )}
            >
              <span className="sr-only">{name}</span>
            </li>
          ))}
        </ol>
        {step === YOURS && <span className="ml-2 text-sm text-muted-foreground">{STEPS[YOURS]}</span>}
        <span className="flex-1" />
        {step > WELCOME && (
          <Button variant="ghost" className="text-muted-foreground" onClick={back} disabled={busy}>
            <ArrowLeft /> Back
          </Button>
        )}
        {step === TOUR && (
          <Button variant="ghost" className="text-muted-foreground" onClick={() => {
              setMemos(false);
              setStep(YOURS);
            }}
          >
            Skip tour
          </Button>
        )}
        <Button onClick={next} disabled={busy || (step === YOURS && !given.mainView) || (step >= SHOP && !ready)}>
          {step === DONE ? "Open Tesseract" : "Continue"}
        </Button>
      </footer>
    </div>
  );
}
