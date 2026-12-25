import type { ReactNode, RefObject } from "react";
import { FolderOpen, HardDrive, Orbit, Smartphone } from "lucide-react";
import { DEFAULT_MEMO_CLEANUP, type MemoCleanup } from "@tesseract/shared";
import { LanguagePicker } from "@/components/LanguagePicker";
import { TesseractMark } from "@/components/TesseractMark";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { fmtBytes } from "../../lib/aiSetup";
import { canDownload, lacksRoom, type AiPlace, type Answers, type Estimate } from "../../lib/onboarding";
import { cn, segmentedGroup, segmentedItem } from "../../lib/utils";
import { LevelSlider } from "./LevelSlider";
import { SamplePlayer } from "./tour/parts";
import { MEMO_AT } from "./tour/sample";

/** A step's heading. It takes the focus when the step opens (`FirstRun`), so a screen reader starts there. */
export const StepHeading = ({ children, className, id }: { children: ReactNode; className?: string; id?: string }) => (
  <h1 id={id} tabIndex={-1} data-step-heading className={cn("m-0 text-2xl font-semibold tracking-tight outline-none", className)}>
    {children}
  </h1>
);

/** The sample memo as a level leaves it: changed words tinted, dropped ones struck. */
function MemoAt({ level }: { level: MemoCleanup }) {
  return (
    <p key={level} className="onb-in m-0 text-lg leading-loose" data-testid="memo-at-level">
      {MEMO_AT[level].split(" ").map((w, i) => (
        <span key={i}>
          {w[0] === "+" ? <ins className="onb-changed">{w.slice(1)}</ins> : w[0] === "-" ? <del className="text-muted-foreground">{w.slice(1)}</del> : w}{" "}
        </span>
      ))}
    </p>
  );
}

export function MemosStep({
  answers,
  onLanguages,
  onLevel,
}: {
  answers: Answers;
  onLanguages: (l: string[]) => void;
  onLevel: (l: MemoCleanup) => void;
}) {
  return (
    <div className="onb-in m-auto grid w-full max-w-4xl grid-cols-2 gap-8">
      <div>
        <StepHeading>How do you talk?</StepHeading>
        <h2 className="mt-7 mb-3 text-base font-medium">Languages you speak</h2>
        <LanguagePicker chosen={answers.languages} onChange={onLanguages} />
        <h2 id="onb-level-label" className="mt-7 mb-2 text-base font-medium">
          AI on your voice memos
        </h2>
        <LevelSlider level={answers.level ?? DEFAULT_MEMO_CLEANUP} onChange={onLevel} labelledBy="onb-level-label" />
        <p className="mt-4 mb-0 text-sm text-muted-foreground">Also changes the speech model.</p>
      </div>
      <div className="flex min-h-80 flex-col justify-center gap-5 rounded-xl border bg-surface-raised p-6">
        <SamplePlayer />
        <MemoAt level={answers.level} />
      </div>
    </div>
  );
}

const Rows = ({ children }: { children: ReactNode }) => <div className="mt-5 divide-y rounded-xl border bg-card">{children}</div>;

function Row({ icon, title, line, control, children }: { icon?: ReactNode; title: string; line?: ReactNode; control?: ReactNode; children?: ReactNode }) {
  return (
    <div className="flex items-center gap-3.5 px-4 py-4">
      <span className="w-[18px] shrink-0 self-start text-muted-foreground" aria-hidden>
        {icon}
      </span>
      <div className="min-w-0 flex-1">
        <div className="text-base font-medium">{title}</div>
        {line && <div className="mt-1 text-sm text-muted-foreground">{line}</div>}
        {children}
      </div>
      {control}
    </div>
  );
}
const Path = ({ children }: { children: ReactNode }) => <code className="mt-1.5 block text-sm wrap-anywhere text-muted-foreground">{children}</code>;

const PLACES: { value: AiPlace; label: string }[] = [
  { value: "vault", label: "Inside the Vault" },
  { value: "app", label: "App data folder" },
  { value: "own", label: "Another folder…" },
];

export function ShopStep({
  vaultPath,
  aiPlace,
  aiPath,
  estimate,
  download,
  error,
  onRetry,
  onVault,
  onAiPlace,
  onDownload,
}: {
  /** Null when the usual place could not be worked out: the person picks one. */
  vaultPath: string | null;
  aiPlace: AiPlace;
  aiPath: string | null;
  estimate: Estimate;
  download: boolean;
  error: string | null;
  onRetry: () => void;
  onVault: () => void;
  onAiPlace: (p: AiPlace) => void;
  onDownload: (on: boolean) => void;
}) {
  const short = lacksRoom(estimate);
  const known = typeof estimate === "object" ? estimate : null;
  return (
    <div className="onb-in m-auto w-full max-w-xl">
      <StepHeading>Let’s set up shop</StepHeading>
      <Rows>
        <Row
          icon={<FolderOpen size={18} strokeWidth={1.75} />}
          title="Your Vault"
          control={
            <Button variant="outline" onClick={onVault}>
              Change…
            </Button>
          }
        >
          {vaultPath && <Path>{vaultPath}</Path>}
        </Row>
        <Row icon={<HardDrive size={18} strokeWidth={1.75} />} title="AI models">
          <ToggleGroup
            type="single"
            spacing={0.5}
            value={aiPlace}
            aria-label="Where AI models go"
            className={cn(segmentedGroup, "mt-2.5")}
            // Picking "Another folder…" again opens the folder dialog again; the others can't be un-picked.
            onValueChange={(v) => (v ? onAiPlace(v as AiPlace) : aiPlace === "own" && onAiPlace("own"))}
          >
            {PLACES.map((p) => (
              <ToggleGroupItem key={p.value} value={p.value} className={segmentedItem}>
                {p.label}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
          {aiPath && <Path>{aiPath}</Path>}
        </Row>
        {canDownload(estimate) && (
          <Row
            title="Download the AI models now"
            line={
              known && short ? (
                <span className="text-destructive">
                  Needs {fmtBytes(known.neededBytes)} free there; {fmtBytes(known.freeBytes ?? 0)} available.
                </span>
              ) : known && known.remainingBytes > 0 ? (
                `${fmtBytes(known.remainingBytes)}, in the background`
              ) : estimate === "loading" ? (
                "…"
              ) : (
                "In the background"
              )
            }
            control={<Switch aria-label="Download the AI models now" checked={download && !short} disabled={short} onCheckedChange={onDownload} />}
          />
        )}
      </Rows>
      {error && (
        <div role="alert" className="mt-4 flex items-center gap-3 text-base text-destructive">
          <span className="min-w-0 flex-1 wrap-anywhere">{error}</span>
          <Button variant="outline" className="text-foreground" onClick={onRetry}>
            Try again
          </Button>
        </div>
      )}
    </div>
  );
}

export function DoneStep({
  logoRef,
  keepRunning,
  onKeepRunning,
  error,
}: {
  logoRef: RefObject<HTMLSpanElement | null>;
  /** Null where the app has no tray to stay in. */
  keepRunning: boolean | null;
  onKeepRunning: (on: boolean) => void;
  error: string | null;
}) {
  return (
    <div className="onb-in m-auto w-full max-w-xl">
      <div className="flex flex-col items-center">
        <span ref={logoRef} data-onb-logo className="block text-accent-text">
          <TesseractMark size={72} className="block" />
        </span>
        <StepHeading className="mt-4">You’re all set</StepHeading>
      </div>
      <Rows>
        {keepRunning !== null && (
          <Row
            icon={<Orbit size={18} strokeWidth={1.75} />}
            title="Keep Tesseract always running"
            line="Starts when you log in, so your phone can sync any time"
            control={<Switch aria-label="Keep Tesseract always running" checked={keepRunning} onCheckedChange={onKeepRunning} />}
          />
        )}
        <Row icon={<Smartphone size={18} strokeWidth={1.75} />} title="Connect your phone" line="In Settings, when you’re ready" />
      </Rows>
      {error && (
        <p role="alert" className="mt-4 mb-0 text-base text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}
