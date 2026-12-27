import { useEffect, useRef, useState, type ReactNode } from "react";
import { listen } from "@tauri-apps/api/event";
import { openUrl } from "@tauri-apps/plugin-opener";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Moon,
  Sun,
  Monitor,
  TriangleAlert,
  Check,
  Trash2,
  QrCode,
  SlidersHorizontal,
  Boxes,
  Smartphone,
  Archive,
  Download,
  ExternalLink,
  CircleStop,
  FolderInput,
  Info,
  Inbox,
  Keyboard,
  Play,
  ScrollText,
  Waypoints,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Switch } from "@/components/ui/switch";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { getVersion } from "@tauri-apps/api/app";
import { applyThemePref, useThemePrefValue, type ThemePref } from "../lib/theme";
import { checkForUpdatesManual } from "../lib/updater";
import { useDevices, useServerStatus, useSetAiDataDir, useSettings } from "../lib/queries";
import {
  deviceLink,
  fmtDay,
  deviceStatusLine,
  toneFor,
  visibleDeviceIds,
  withStop,
} from "../lib/device-link";
// v0.16: the settings chrome lives in its own module so KeyboardSection and
// StartupSection can use it without a cycle back through this screen.
import { ApplyButton, PageHeader, SettingRow, SettingsGroup, settingsCard } from "../components/settings-ui";
import {
  VERSION_HISTORY_CHOICES,
  historyChoiceFromValue,
  historyChoiceLabel,
  historyChoiceValue,
} from "../lib/noteHistory";
import { mainViewOf } from "../lib/mainView";
import { draftChanged } from "../lib/settingsDraft";
import { RetagBar, RetagCancelButton, useRetagBar } from "../components/RetagProgress";
import { RetagDialog } from "../components/RetagDialog";
import { MemoTimingsBar, MemoTimingsCancelButton, MemoTimingsDialog, useMemoTimingsBar } from "../components/MemoTimings";
import { AI_LEVEL_LABEL, showsLanguageModel, speechModelsLine } from "../lib/speechModels";
import { LanguagePicker } from "../components/LanguagePicker";
import { bulkDownloadLabel, bulkDownloadSize, fmtMb, isAbortedDownload, isActiveDownload } from "../lib/modelDownloads";
import {
  TRANSCRIPTION_MODE_OPTIONS,
  asTranscriptionMode,
  transcriptionModeHint,
} from "../lib/transcriptionMode";
import { cn, segmentedGroup, segmentedItem } from "../lib/utils";
import KeyboardSection from "../components/KeyboardSection";
import { AiSetupRow, useAiSetup } from "../components/AiSetup";
import { isSetupRunning } from "../lib/aiSetup";
import StartupSection from "../components/StartupSection";
import { TourDialog } from "../components/onboarding/TourDialog";
import ThirdPartyLicences from "../components/ThirdPartyLicences";
import CloseToTrayPrompt from "../components/CloseToTrayPrompt";
import { isMacOS, supportsCloseToTray } from "../lib/platform";
import * as api from "../lib/api";
import { confirmAction } from "../lib/confirm";
import { disconnectWarning } from "../lib/disconnect-warning";
import { fmtSnapshot } from "../lib/backup";
import type { DownloadProgress, SlotModelInfo } from "../lib/api";
import type { ImportProgress, ImportSummary } from "@tesseract/shared";
import {
  FORGET_SPELLING_ACTION,
  HINDI_SCRIPT_OPTIONS,
  hindiScriptHint,
  MEMO_CLEANUP_OPTIONS,
  PHONE_HAS_ITS_LEVEL,
  memoCleanupHint,
  parseMemoCleanup,
  LEARNED_SPELLINGS_EMPTY,
  LEARNED_SPELLINGS_HINT,
  LEARNED_SPELLINGS_LABEL,
  PARTIAL_ACCEPT_AFTER_OPTIONS,
  parseHindiScript,
  parsePartialAcceptAfter,
} from "@tesseract/shared";

// Settings declutter: a slot is named for what it does for the user, never for the
// technique ("Text embedding", "SigLIP2 — image↔image similarity"). The model names
// in each row still say exactly which weights are installed.
const SLOT_LABEL: Record<string, string> = {
  text: "Search & linking",
  generative: "Titles & tags",
  captioning: "Image captions",
  image: "Similar images",
  // v0.28 (ADR-0043): this slot picks up the memos the phone can no longer transcribe
  // itself, and since v0.31.10/v0.31.11 (ADR-0049, ADR-0050) the phone's drafts and the
  // memos it left for the desktop. Which of those exist is the Voice memos row's setting.
  audio: "Transcription",
};

const pctOf = (p: DownloadProgress | null) =>
  p && p.total > 0 ? Math.min(100, Math.round((p.downloaded / p.total) * 100)) : null;

// Thin determinate progress bar on tokens (no shadcn primitive for this yet).
function ProgressBar({ pct }: { pct: number | null }) {
  return (
    <div className="h-1.5 overflow-hidden rounded-full bg-secondary">
      <div
        // Indeterminate (unknown total): animate-pulse so it reads as "working".
        // The width is the one thing that stays inline (plan §4.4) — it is state.
        className={cn(
          "h-full rounded-full bg-accent-text [transition:width_200ms_ease]",
          pct == null && "animate-pulse",
        )}
        style={{ width: pct == null ? "35%" : `${pct}%` }}
      />
    </div>
  );
}

function ModelRow({
  slot,
  model,
  progress,
  onChanged,
}: {
  slot: string;
  model: SlotModelInfo;
  progress: DownloadProgress | null;
  onChanged: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  // Set the instant Abort is pressed so download()'s catch treats the resulting
  // rejection as a deliberate cancel (no error banner) rather than a failure.
  const abortedRef = useRef(false);

  const downloading = isActiveDownload(progress);
  const pct = pctOf(progress);

  const download = async () => {
    setBusy(true);
    setErr(null);
    abortedRef.current = false;
    try {
      await api.downloadModel(slot, model.id);
    } catch (e) {
      if (abortedRef.current) setErr(null);
      else setErr(String(e));
    } finally {
      abortedRef.current = false;
      setBusy(false);
      onChanged();
    }
  };

  const abort = async () => {
    abortedRef.current = true;
    await api.cancelDownload(slot, model.id);
  };

  const remove = async () => {
    if (!(await confirmAction({ title: `Delete ${model.label}?`, okLabel: "Delete", danger: true }))) return;
    setErr(null);
    try {
      await api.deleteModel(slot, model.id);
    } catch (e) {
      setErr(String(e));
    }
    onChanged();
  };

  return (
    <div className="px-4 py-3 text-base">
      <div className="flex items-center gap-2.5">
        <span className="min-w-0 flex-1">
          {model.label}
          <span className="text-muted-foreground"> · {fmtMb(model.sizeMb)}</span>
          {err && <div className="text-sm text-destructive">{err}</div>}
        </span>
        {model.installed ? (
          <>
            <span className="inline-flex items-center gap-1 text-sm text-success">
              <Check size={13} /> Installed
            </span>
            <Button
              variant="ghost"
              size="icon-xs"
              className="text-muted-foreground hover:text-destructive"
              title={`Delete ${model.label}`}
              aria-label={`Delete ${model.label}`}
              onClick={() => void remove()}
            >
              <Trash2 />
            </Button>
          </>
        ) : downloading ? (
          <span className="inline-flex items-center gap-1">
            <span className="text-sm whitespace-nowrap text-muted-foreground">
              {pct != null ? `${pct}%` : "…"}
            </span>
            <Button
              variant="ghost"
              size="icon-xs"
              className="text-muted-foreground hover:text-destructive"
              title={`Stop downloading ${model.label}`}
              aria-label={`Stop downloading ${model.label}`}
              onClick={() => void abort()}
            >
              <CircleStop />
            </Button>
          </span>
        ) : (
          <Button variant="outline" size="sm" onClick={() => void download()} disabled={busy}>
            {busy ? "Starting…" : "Download"}
          </Button>
        )}
      </div>
      {downloading && (
        <div className="mt-2">
          <ProgressBar pct={pct} />
          <div className="mt-1.5 truncate text-xs text-muted-foreground">
            {progress?.file}
            {progress && progress.total > 0
              ? ` — ${fmtMb(progress.downloaded / (1024 * 1024))} / ${fmtMb(progress.total / (1024 * 1024))}`
              : ""}
          </div>
        </div>
      )}
    </div>
  );
}

// --- General (settings declutter) -------------------------------------------
//
// Replaced "Appearance", which had grown to hold two switches that were not about
// appearance at all, and took "Startup & tray" from under Phone sync. The rule the
// pane follows is that everything here is about the app itself, not about a feature.

/** v0.30.7: the readable floors offered. Below 50% card titles stop being text on a
 *  normal display; 100% is the most a fit will ever zoom in. */
const READABLE_ZOOMS = [0.5, 0.6, 0.7, 0.75, 0.8, 0.9, 1];

function GeneralSection() {
  const qc = useQueryClient();
  const settings = useQuery({ queryKey: ["settings"], queryFn: api.getSettings });
  const cfg = settings.data;
  const pref = useThemePrefValue();

  const setTheme = async (v: string) => {
    if (!v) return; // ToggleGroup emits "" when re-clicking the active item
    const p = v as ThemePref;
    applyThemePref(p); // instant, no wait on the config write
    await api.updateSettings({ theme: p });
    await qc.invalidateQueries({ queryKey: ["settings"] });
  };

  const patch = async (p: api.SettingsPatch) => {
    await api.updateSettings(p);
    await qc.invalidateQueries({ queryKey: ["settings"] });
  };

  return (
    <>
      <PageHeader title="General" />

      <SettingsGroup title="Appearance">
        <SettingRow
          label="Theme"
          control={
            <ToggleGroup
              type="single"
              size="sm"
              spacing={0.5}
              className={segmentedGroup}
              value={pref}
              onValueChange={(v) => void setTheme(v)}
              disabled={!cfg}
            >
              <ToggleGroupItem className={segmentedItem} value="light" aria-label="Light theme">
                <Sun size={14} /> Light
              </ToggleGroupItem>
              <ToggleGroupItem className={segmentedItem} value="dark" aria-label="Dark theme">
                <Moon size={14} /> Dark
              </ToggleGroupItem>
              <ToggleGroupItem className={segmentedItem} value="system" aria-label="Follow system theme">
                <Monitor size={14} /> System
              </ToggleGroupItem>
            </ToggleGroup>
          }
        />
      </SettingsGroup>

      {/* v0.42.1: one main view at a time. The other has no sidebar entry, so this is where
          it is switched. Captures land on the Inbox whichever is chosen. */}
      <SettingsGroup title="Main view">
        <SettingRow
          label="Open Tesseract on"
          hint="The other one leaves the sidebar. Captures still land on the Inbox."
          control={
            <ToggleGroup
              type="single"
              size="sm"
              spacing={0.5}
              className={segmentedGroup}
              value={mainViewOf(cfg)}
              onValueChange={(v) => {
                if (v) void patch({ mainView: v as api.MainView });
              }}
              disabled={!cfg}
            >
              <ToggleGroupItem className={segmentedItem} value="inbox" aria-label="Inbox as the main view">
                <Inbox size={14} /> Inbox
              </ToggleGroupItem>
              <ToggleGroupItem className={segmentedItem} value="graph" aria-label="Graph as the main view">
                <Waypoints size={14} /> Graph
              </ToggleGroupItem>
            </ToggleGroup>
          }
        />
      </SettingsGroup>

      {/* v0.30.7: how the Inbox and every Custom Canvas frame themselves on opening.
          Readable fits everything but never zooms out past the chosen level,
          centred on the content; Fit all is v0.19.8's plain fit. The zoom row is a
          qualifier on the first, so it is indented and disabled with it. */}
      <SettingsGroup title="Canvas">
        <SettingRow
          label="When a canvas opens"
          hint={
            (cfg?.canvasOpenMode ?? "readable") === "readable"
              ? "Fit everything, but never smaller than the zoom below."
              : "Fit everything on screen, however small."
          }
          control={
            <ToggleGroup
              type="single"
              size="sm"
              spacing={0.5}
              className={segmentedGroup}
              value={cfg?.canvasOpenMode ?? "readable"}
              onValueChange={(v) => {
                if (v) void patch({ canvasOpenMode: v as api.CanvasOpenMode });
              }}
              disabled={!cfg}
            >
              <ToggleGroupItem className={segmentedItem} value="readable" aria-label="Keep a readable zoom">
                Readable
              </ToggleGroupItem>
              <ToggleGroupItem className={segmentedItem} value="all" aria-label="Fit everything">
                Fit all
              </ToggleGroupItem>
            </ToggleGroup>
          }
        />
        <SettingRow
          indent
          label="Readable zoom"
          disabled={cfg?.canvasOpenMode === "all"}
          control={
            <Select
              value={String(cfg?.canvasReadableZoom ?? 0.75)}
              onValueChange={(v) => void patch({ canvasReadableZoom: Number(v) })}
              disabled={!cfg || cfg.canvasOpenMode === "all"}
            >
              <SelectTrigger size="sm" aria-label="Readable zoom" className="w-24">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {READABLE_ZOOMS.map((z) => (
                  <SelectItem key={z} value={String(z)}>
                    {Math.round(z * 100)}%
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          }
        />
      </SettingsGroup>

      {/* v0.35 (ADR-0055): how long each Note keeps its earlier versions. The daily
          prune drops older ones (and thins what is left); a Note's newest version is
          always kept. A plain number in config.json so a future plan can cap it. */}
      <SettingsGroup title="Notes">
        <SettingRow
          label="Version history"
          hint="How long each note keeps its earlier versions."
          control={
            <Select
              value={historyChoiceValue(cfg?.versionHistoryDays)}
              onValueChange={(v) => void patch({ versionHistoryDays: historyChoiceFromValue(v) })}
              disabled={!cfg}
            >
              <SelectTrigger size="sm" aria-label="Version history" className="w-28">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {VERSION_HISTORY_CHOICES.map((d) => (
                  <SelectItem key={historyChoiceValue(d)} value={historyChoiceValue(d)}>
                    {historyChoiceLabel(d)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          }
        />
      </SettingsGroup>

      {/* v0.17.2 (ADR-0022): a paste fetches the page once and caches its title and
          thumbnail, so the card renders offline. This is the app's only outbound
          request that isn't a download you asked for, which is why it is a switch.
          v0.24.11 (ADR-0039): the second row is a qualifier on the first and means
          nothing on its own, so it is indented and disabled with it. Its hint says
          "your own network" rather than naming address ranges: the ranges are what
          the code checks, not what the user is deciding. */}
      <SettingsGroup title="Links">
        <SettingRow
          label="Fetch link previews"
          hint="Pasted links show the page's title and thumbnail."
          htmlFor="settings-link-previews"
          control={
            <Switch
              id="settings-link-previews"
              checked={cfg?.fetchLinkPreviews ?? true}
              disabled={!cfg}
              onCheckedChange={(c) => void patch({ fetchLinkPreviews: c })}
            />
          }
        />
        <SettingRow
          indent
          label="Also preview links on your own network"
          hint="Off by default. A link sent from your phone would make this computer open it."
          disabled={!cfg?.fetchLinkPreviews}
          htmlFor="settings-private-previews"
          control={
            <Switch
              id="settings-private-previews"
              checked={cfg?.allowPrivateLinkPreviews ?? false}
              disabled={!cfg || !cfg.fetchLinkPreviews}
              onCheckedChange={(c) => void patch({ allowPrivateLinkPreviews: c })}
            />
          }
        />
      </SettingsGroup>

      {/* v0.47 (ADR-0066): the organiser runs after an event as well as on Sync. */}
      <SettingsGroup title="Organising">
        <SettingRow
          label="Keep the Inbox sorted by itself"
          hint="Sorts again a minute after something changes, without pressing Sync. Notes you filed or pinned yourself never move."
          htmlFor="settings-organise-by-itself"
          control={
            <Switch
              id="settings-organise-by-itself"
              checked={cfg?.organiseByItself ?? false}
              disabled={!cfg}
              onCheckedChange={(c) => void patch({ organiseByItself: c })}
            />
          }
        />
      </SettingsGroup>

      {/* v0.19.4 (ADR-0024): the global half of the tag-suggestion switch for
          hand-filed Objects. The per-Collection override lives on the Folder. */}
      <SettingsGroup title="Tags">
        <SettingRow
          label="Suggest tags for objects you filed yourself"
          htmlFor="settings-filed-tags"
          control={
            <Switch
              id="settings-filed-tags"
              checked={cfg?.suggestTagsForFiled ?? true}
              disabled={!cfg}
              onCheckedChange={(c) => void patch({ suggestTagsForFiled: c })}
            />
          }
        />
      </SettingsGroup>

      <StartupSection />
    </>
  );
}

// --- AI models ----------------------------------------------------------------

function ModelsSection() {
  const qc = useQueryClient();
  const slots = useQuery({ queryKey: ["slots"], queryFn: api.listSlots });
  const status = useQuery({ queryKey: ["modelStatus"], queryFn: api.modelStatus });
  const speech = useQuery({ queryKey: ["speechModels"], queryFn: api.speechModelsStatus });
  const settings = useQuery({ queryKey: ["settings"], queryFn: api.getSettings });
  const setAiDataDir = useSetAiDataDir();
  // One-tap AI setup: on Windows the "Recommended models" row is the app-lifetime
  // installer (`components/AiSetup.tsx`); elsewhere the screen-bound loop below stays.
  const setup = useAiSetup();
  const oneTap = setup.data?.supported === true;
  const setupRunning = isSetupRunning(setup.data);
  const [progress, setProgress] = useState<Record<string, DownloadProgress>>({});
  const [bulkBusy, setBulkBusy] = useState(false);
  // Set on the click, not on the first progress event: between the two, a second
  // click would start a second download of the same file.
  const [engineBusy, setEngineBusy] = useState<"llama" | "whisper" | null>(null);
  // v0.30 (D4): these two controls stayed in Settings when the Job queue page moved
  // to Insights. One is a destructive operation over the tag vocabulary, one is a
  // preference about an interruption; neither is a readout. The "N jobs pending"
  // line that used to sit here was a readout, and is gone: the Inbox pill and the
  // Background work panel already say it.
  // v0.31.23: Rebuild AI tags opens a dialog that chooses what to re-tag, and the run
  // goes on in the background; while it does, this row shows its bar and a Cancel.
  const retag = useRetagBar();
  const [retagDialog, setRetagDialog] = useState(false);
  // v0.31.31 (ADR-0054): timings for memos transcribed before they were kept.
  const timings = useMemoTimingsBar({ announce: true });
  const [timingsDialog, setTimingsDialog] = useState(false);

  useEffect(() => {
    const un = listen<DownloadProgress>("model-download-progress", (e) => {
      setProgress((prev) => ({
        ...prev,
        [`${e.payload.slot}:${e.payload.modelId}`]: e.payload,
      }));
      if (e.payload.done) {
        void qc.invalidateQueries({ queryKey: ["slots"] });
        void qc.invalidateQueries({ queryKey: ["speechModels"] });
        // A runtime finished by the installer: the engine rows read this.
        if (e.payload.slot === "server") void qc.invalidateQueries({ queryKey: ["modelStatus"] });
        void qc.invalidateQueries({ queryKey: ["aiSetup"] });
      }
    });
    return () => {
      void un.then((f) => f());
    };
  }, [qc]);

  const refetchSlots = () => qc.invalidateQueries({ queryKey: ["slots"] });
  const refetchStatus = () => qc.invalidateQueries({ queryKey: ["modelStatus"] });

  // "Recommended" = the first model listed per slot (registry lists defaults first,
  // and installed_model() resolves in that order). Excludes fallbacks like
  // Moondream2. The bulk button scopes to the ones not already installed.
  const missingDefaults =
    slots.data?.flatMap((s) => (s.models[0] && !s.models[0].installed ? [{ slot: s.slot, model: s.models[0] }] : [])) ?? [];
  const missingSizeMb = missingDefaults.reduce((n, d) => n + d.model.sizeMb, 0);
  const serverMissing = !!status.data && !status.data.llamaServerInstalled;
  const serverProgress = progress["server:llama-server"] ?? null;
  const serverDownloading = isActiveDownload(serverProgress);
  // v0.28: a second runtime binary, independent of the first. Both are "server"
  // slot keys so they share the progress channel, but a Vault can have either one
  // without the other and the two must be reported separately.
  const whisperMissing = !!status.data && !status.data.whisperServerInstalled;
  const whisperProgress = progress["server:whisper-server"] ?? null;
  const whisperDownloading = isActiveDownload(whisperProgress);
  const nothingToGet = missingDefaults.length === 0 && !serverMissing && !whisperMissing;
  // v0.31.1: the engines count too (lib/modelDownloads.ts). The label summed the models
  // alone and read "(574 MB)" before fetching up to ~670 MB of transcription engine.
  const bulkLabel = bulkDownloadLabel(
    bulkDownloadSize({ modelsMb: missingSizeMb, llamaMissing: serverMissing, whisperMissing }),
  );
  // v0.31.1: Stop ends the whole batch, not just the file in flight. The flag is a ref
  // because the loop below reads it between awaits, long after this render.
  const bulkStop = useRef(false);
  const bulkCurrent = useRef<{ slot: string; id: string } | null>(null);
  // Disable moving the AI folder while anything is mid-download (bulk fetch or
  // any individual model/server download) — the move would race the write.
  const anyDownloading =
    bulkBusy || setupRunning || engineBusy !== null || Object.values(progress).some(isActiveDownload);

  const downloadEngine = async () => {
    setEngineBusy("llama");
    try {
      await api.downloadLlamaServer();
      await refetchStatus();
    } catch (e) {
      toast.error(`AI engine download failed: ${String(e)}`);
    } finally {
      setEngineBusy(null);
    }
  };

  const downloadTranscriptionEngine = async () => {
    setEngineBusy("whisper");
    try {
      await api.downloadWhisperServer();
      await refetchStatus();
      toast.success("Transcription engine installed.");
    } catch (e) {
      toast.error(`Transcription engine download failed: ${String(e)}`);
    } finally {
      setEngineBusy(null);
    }
  };

  const downloadAllDefaults = async () => {
    setBulkBusy(true);
    bulkStop.current = false;
    // In order: the llama-server binary underpins every slot, so it goes first; then
    // v0.28's transcription runtime (8 MB CPU build, ~674 MB cuBLAS, measured
    // 2026-09-21 against b5130); then the models. Sequential, not parallel —
    // multi-GB files back-to-back saturate bandwidth and disk far less painfully
    // than four at once.
    const steps: { slot: string; id: string; label: string; run: () => Promise<unknown> }[] = [
      ...(serverMissing
        ? [{ slot: "server", id: "llama-server", label: "AI engine", run: api.downloadLlamaServer }]
        : []),
      ...(whisperMissing
        ? [{ slot: "server", id: "whisper-server", label: "Transcription engine", run: api.downloadWhisperServer }]
        : []),
      ...missingDefaults.map((d) => ({
        slot: d.slot,
        id: d.model.id,
        label: d.model.label,
        run: () => api.downloadModel(d.slot, d.model.id),
      })),
    ];
    let failed = 0;
    let stopped = false;
    for (const step of steps) {
      if (bulkStop.current) {
        stopped = true;
        break;
      }
      bulkCurrent.current = { slot: step.slot, id: step.id };
      try {
        await step.run();
        if (step.slot === "server") await refetchStatus();
      } catch (e) {
        // A Stop pressed on this item's own row counts as stopping the batch: the
        // user who stops the engine doesn't want the model it exists to run.
        if (bulkStop.current || isAbortedDownload(e)) {
          stopped = true;
          break;
        }
        failed += 1;
        toast.error(`${step.label} failed: ${String(e)}`);
      }
    }
    bulkCurrent.current = null;
    setBulkBusy(false);
    void refetchSlots();
    void refetchStatus();
    if (stopped) toast("Download stopped.");
    else if (failed === 0) toast.success("Recommended models downloaded.");
  };

  const stopAllDefaults = () => {
    bulkStop.current = true;
    const cur = bulkCurrent.current;
    if (cur) void api.cancelDownload(cur.slot, cur.id);
  };

  // v0.14.5: the AI storage folder (models/ + bin/). A dedicated command
  // (`set_ai_data_dir`) because it shuts down every running AI host and moves
  // multi-GB files — not a plain SettingsPatch field.
  const moveFailed = (e: unknown) =>
    toast.error(`Couldn't move the models: ${withStop(String(e))} You can delete them and download again into the new folder.`);

  const changeFolder = async () => {
    const dir = await openDialog({ directory: true, multiple: false });
    if (!dir || typeof dir !== "string") return;
    if (
      !(await confirmAction({
        title: `Move AI models to ${dir}?`,
        description: "Downloaded models move with them.",
        okLabel: "Move",
      }))
    )
      return;
    try {
      await setAiDataDir.mutateAsync(dir);
      toast.success("AI models moved.");
    } catch (e) {
      moveFailed(e);
    }
  };

  const resetFolder = async () => {
    if (!(await confirmAction({ title: "Move AI models back to the default folder?", okLabel: "Move" }))) return;
    try {
      await setAiDataDir.mutateAsync(null);
      toast.success("AI models moved back to the default folder.");
    } catch (e) {
      moveFailed(e);
    }
  };

  const folderBusy = anyDownloading || setAiDataDir.isPending;

  // v0.31.11 (ADR-0050): who transcribes a memo recorded on the phone. The phone has
  // the same control and can change this too; that change arrives as
  // `settings-changed` (App.tsx), which refetches the `["settings"]` query read here.
  const transcriptionMode = asTranscriptionMode(settings.data?.transcriptionMode);
  // v0.37 (ADR-0058, 2026-12-08): when an incomplete phone transcript is kept as it is. One
  // Vault-level value; the phone shows the same control, and its change arrives here as
  // `settings-changed` like the mode's.
  const partialAcceptAfter = parsePartialAcceptAfter(settings.data?.partialAcceptAfter);
  const setPartialAcceptAfter = async (v: string) => {
    try {
      await api.updateSettings({ partialAcceptAfter: parsePartialAcceptAfter(v) });
      await qc.invalidateQueries({ queryKey: ["settings"] });
    } catch (e) {
      toast.error(`Couldn't save that: ${String(e)}`);
    }
  };
  // v0.37.1 (ADR-0060, 2026-12-10): the script Hindi transcripts are shown in. Rust re-derives
  // every Hindi memo nobody edited before the answer, so every list and memo is read again.
  const hindiScript = parseHindiScript(settings.data?.hindiScript);
  const setHindiScript = async (v: string) => {
    try {
      await api.updateSettings({ hindiScript: parseHindiScript(v) });
      await qc.invalidateQueries();
    } catch (e) {
      toast.error(`Couldn't save that: ${String(e)}`);
    }
  };
  // v0.40: applies to memos transcribed from now on; the ones already here keep their words.
  const memoCleanup = parseMemoCleanup(settings.data?.memoCleanup);
  const setMemoCleanup = async (v: string) => {
    try {
      await api.updateSettings({ memoCleanup: parseMemoCleanup(v) });
      await qc.invalidateQueries({ queryKey: ["settings"] });
    } catch (e) {
      toast.error(`Couldn't save that: ${String(e)}`);
    }
  };
  // v0.40: the languages the user speaks. They decide which speech models are listed here and in the
  // setup row above; nothing downloads until the user asks.
  const refetchSpeech = () => {
    void qc.invalidateQueries({ queryKey: ["speechModels"] });
    void qc.invalidateQueries({ queryKey: ["aiSetup"] });
  };
  const setLanguages = async (languages: string[]) => {
    // Shown at once, so a second click before the save returns adds to this one.
    qc.setQueryData<api.SpeechModelsStatus>(["speechModels"], (old) => old && { ...old, languages });
    try {
      await api.updateSettings({ speechLanguages: languages });
      void qc.invalidateQueries({ queryKey: ["settings"] });
    } catch (e) {
      toast.error(`Couldn't save that: ${String(e)}`);
    }
    refetchSpeech();
  };
  const setTranscriptionMode = async (v: string) => {
    try {
      await api.updateSettings({ transcriptionMode: asTranscriptionMode(v) });
      await qc.invalidateQueries({ queryKey: ["settings"] });
    } catch (e) {
      toast.error(`Couldn't save that: ${String(e)}`);
    }
  };

  return (
    <>
      <PageHeader title="AI models" />

      {/* llama-server missing means every slot below is dead, so this one is a
          destructive alert. The transcription engine below is deliberately not:
          it missing means one optional feature is unavailable. */}
      {serverMissing && (
        <div className={cn(settingsCard, "mb-8 border-destructive bg-danger-subtle text-base")}>
          <div className="flex items-center gap-2.5">
            <TriangleAlert size={15} className="shrink-0 text-destructive" />
            <span className="flex-1">The AI engine isn't installed. Nothing below runs without it.</span>
            {serverDownloading ? (
              <Button
                variant="ghost"
                size="sm"
                className="text-muted-foreground hover:text-destructive"
                onClick={() => void api.cancelDownload("server", "llama-server")}
              >
                <CircleStop /> Stop
              </Button>
            ) : (
              <Button variant="outline" size="sm" disabled={anyDownloading} onClick={() => void downloadEngine()}>
                {engineBusy === "llama" ? "Starting…" : "Download engine"}
              </Button>
            )}
          </div>
          {serverDownloading && (
            <div className="mt-2.5">
              <ProgressBar pct={pctOf(serverProgress)} />
            </div>
          )}
        </div>
      )}

      <SettingsGroup title="Setup">
        <SettingRow
          label="Model folder"
          hint={<span className="font-mono text-sm break-all">{status.data?.aiRootDir ?? "…"}</span>}
          control={
            <>
              {!!settings.data?.aiDataDir && (
                <Button variant="ghost" size="sm" onClick={() => void resetFolder()} disabled={folderBusy}>
                  Use default
                </Button>
              )}
              <Button variant="outline" size="sm" onClick={() => void changeFolder()} disabled={folderBusy}>
                {setAiDataDir.isPending ? "Moving…" : "Change…"}
              </Button>
            </>
          }
        />
        {oneTap && setup.data ? (
          <AiSetupRow status={setup.data} disabled={setAiDataDir.isPending} />
        ) : (
          <SettingRow
            label="Recommended models"
            control={
              nothingToGet ? (
                <span className="inline-flex items-center gap-1 text-sm text-success">
                  <Check size={13} /> Installed
                </span>
              ) : bulkBusy ? (
                <Button
                  variant="ghost"
                  size="sm"
                  className="text-muted-foreground hover:text-destructive"
                  onClick={stopAllDefaults}
                >
                  <CircleStop /> Stop all
                </Button>
              ) : (
                <Button size="sm" onClick={() => void downloadAllDefaults()} disabled={anyDownloading}>
                  <Download />
                  {bulkLabel}
                </Button>
              )
            }
          />
        )}
        {whisperMissing && (
          <SettingRow
            label="Transcription engine"
            hint="Transcribes phone memos here. 8–670 MB by GPU, plus a 574 MB model."
            control={
              whisperDownloading ? (
                <Button
                  variant="ghost"
                  size="sm"
                  className="text-muted-foreground hover:text-destructive"
                  onClick={() => void api.cancelDownload("server", "whisper-server")}
                >
                  <CircleStop /> Stop
                </Button>
              ) : (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={anyDownloading}
                  onClick={() => void downloadTranscriptionEngine()}
                >
                  {engineBusy === "whisper" ? "Starting…" : "Download"}
                </Button>
              )
            }
          >
            {whisperDownloading && (
              <div className="mt-2.5">
                <ProgressBar pct={pctOf(whisperProgress)} />
              </div>
            )}
          </SettingRow>
        )}
      </SettingsGroup>

      {/* v0.31.11 (ADR-0050): one setting, two values since v0.37.2 (ADR-0061), mirrored on the phone. It
          decides what the phone does at capture; the desktop acts on the mark each
          memo carries, so a change applies to memos recorded from then on. */}
      <SettingsGroup title="Voice memos">
        {speech.data && (
          <SettingRow label="Languages you speak">
            <LanguagePicker className="mt-2" chosen={speech.data.languages} onChange={(l) => void setLanguages(l)} />
            <p className="mt-3 mb-1 text-sm text-muted-foreground">{speechModelsLine(speech.data.models)}</p>
          </SettingRow>
        )}
        {speech.data?.models.map((m) => {
          const p = progress[`${m.slot}:${m.model.id}`] ?? null;
          return (
            showsLanguageModel(m, isActiveDownload(p)) && (
              <ModelRow key={m.slot} slot={m.slot} model={m.model} progress={p} onChanged={refetchSpeech} />
            )
          );
        })}
        <SettingRow
          label="Phone memos are transcribed by"
          hint={transcriptionModeHint(transcriptionMode)}
          control={
            <Select
              value={transcriptionMode}
              onValueChange={(v) => void setTranscriptionMode(v)}
              disabled={!settings.data}
            >
              <SelectTrigger size="sm" aria-label="Phone memos are transcribed by" className="w-28">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {TRANSCRIPTION_MODE_OPTIONS.map((o) => (
                  <SelectItem key={o.value} value={o.value}>
                    {o.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          }
        />
        <SettingRow
          label="Keep incomplete transcripts after"
          hint="If nobody transcribes it again or keeps it, it is titled as it is."
          control={
            <Select
              value={partialAcceptAfter}
              onValueChange={(v) => void setPartialAcceptAfter(v)}
              disabled={!settings.data}
            >
              <SelectTrigger size="sm" aria-label="Keep incomplete transcripts after" className="w-28">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {PARTIAL_ACCEPT_AFTER_OPTIONS.map((o) => (
                  <SelectItem key={o.value} value={o.value}>
                    {o.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          }
        />
        <SettingRow
          label="Hindi transcripts in"
          hint={hindiScriptHint(hindiScript)}
          control={
            <Select value={hindiScript} onValueChange={(v) => void setHindiScript(v)} disabled={!settings.data}>
              <SelectTrigger size="sm" aria-label="Hindi transcripts in" className="w-28">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {HINDI_SCRIPT_OPTIONS.map((o) => (
                  <SelectItem key={o.value} value={o.value}>
                    {o.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          }
        />
        <SettingRow
          label={AI_LEVEL_LABEL}
          hint={`${memoCleanupHint(memoCleanup)} ${PHONE_HAS_ITS_LEVEL}`}
          control={
            <Select value={memoCleanup} onValueChange={(v) => void setMemoCleanup(v)} disabled={!settings.data}>
              <SelectTrigger size="sm" aria-label={AI_LEVEL_LABEL} className="w-28">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {MEMO_CLEANUP_OPTIONS.map((o) => (
                  <SelectItem key={o.value} value={o.value}>
                    {o.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          }
        />
        {/* v0.37.1 round 6: the spellings learned from corrections, each deletable. */}
        <LearnedSpellingsRow />
      </SettingsGroup>

      {slots.data?.map((s) => (
        <SettingsGroup key={s.slot} title={SLOT_LABEL[s.slot] ?? s.slot}>
          {s.models.map((m) => (
            <ModelRow
              key={m.id}
              slot={s.slot}
              model={m}
              progress={progress[`${s.slot}:${m.id}`] ?? null}
              onChanged={refetchSlots}
            />
          ))}
        </SettingsGroup>
      ))}

      <SettingsGroup title="Background work">
        {/* v0.19.6: recovery for a tag pass that was wrong — an Object holding two bad
            suggestions is otherwise never reconsidered (TAG_SPARSE_THRESHOLD). v0.31.23:
            you choose which Objects, and it runs as background work. */}
        <SettingRow
          label="Rebuild AI tags"
          hint="Redoes the tags Tesseract added. Your own and imported tags stay."
          control={
            retag.shown ? (
              retag.active && <RetagCancelButton onClick={() => void retag.cancel()} disabled={retag.cancelling} />
            ) : (
              <Button variant="outline" size="sm" onClick={() => setRetagDialog(true)}>
                Rebuild…
              </Button>
            )
          }
        >
          {retag.shown && <RetagBar progress={retag.shown} className="mt-2.5" />}
        </SettingRow>
        <RetagDialog open={retagDialog} onOpenChange={setRetagDialog} />
        <SettingRow
          label="Memo timings"
          hint="Lets you click a line of an older memo to play from there."
          control={
            timings.shown ? (
              timings.active && (
                <MemoTimingsCancelButton onClick={() => void timings.cancel()} disabled={timings.cancelling} />
              )
            ) : (
              <Button variant="outline" size="sm" onClick={() => setTimingsDialog(true)}>
                Find timings…
              </Button>
            )
          }
        >
          {timings.shown && <MemoTimingsBar progress={timings.shown} className="mt-2.5" />}
        </SettingRow>
        <MemoTimingsDialog open={timingsDialog} onOpenChange={setTimingsDialog} />
        {/* A system notification when a job gives up for good — only while the
            window is hidden; a visible window gets a toast instead, never both
            (ADR-0030). The Insights badge shows either way. */}
        <SettingRow
          label="Notify when background work fails"
          hint="Only while the window is hidden."
          htmlFor="settings-notify-failures"
          control={
            <Switch
              id="settings-notify-failures"
              checked={settings.data?.notifyJobFailures ?? true}
              disabled={!settings.data}
              onCheckedChange={(on) =>
                void api
                  .updateSettings({ notifyJobFailures: on })
                  .then(() => qc.invalidateQueries({ queryKey: ["settings"] }))
              }
            />
          }
        />
      </SettingsGroup>
    </>
  );
}

// --- Phone sync ------------------------------------------------------------------

// A phone reports its OS as a lowercase platform string; the row shows it as a name.
const PLATFORM_LABEL: Record<string, string> = { android: "Android", ios: "iOS" };
const platformLabel = (p: string) => PLATFORM_LABEL[p] ?? p;

// Tailscale is the primary sync transport (ADR-0009), but the app only *detects* it —
// it can't install or sign you in. The row states the live detection result and
// offers the two install links only while it is missing.
function TailscaleRow({ tsAddr, checking }: { tsAddr: string | null; checking: boolean }) {
  const connected = !!tsAddr;
  const [open, setOpen] = useState(false);

  return (
    <SettingRow
      label="Tailscale"
      hint={
        connected ? (
          <span className="text-success">
            Connected · <span className="font-mono">{tsAddr}</span>
          </span>
        ) : checking ? (
          "Checking…"
        ) : (
          "Not detected. Needed to sync away from home."
        )
      }
      control={
        !connected &&
        !checking && (
          <Button variant="outline" size="sm" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
            {open ? "Hide steps" : "Set up"}
          </Button>
        )
      }
    >
      {!connected && open && (
        <ol className="m-0 mt-4 flex list-none flex-col gap-3 p-0 text-base">
          {[
            {
              text: "Install Tailscale on this computer and sign in.",
              action: isMacOS
                ? { label: "Download for Mac", url: "https://tailscale.com/download/mac" }
                : { label: "Download for Windows", url: "https://tailscale.com/download/windows" },
            },
            {
              text: "Install it on your phone with the same account.",
              action: { label: "Get the mobile app", url: "https://tailscale.com/download" },
            },
          ].map((s, i) => (
            <li key={s.text} className="flex items-center gap-2.5">
              <span className="grid size-6 shrink-0 place-items-center rounded-full bg-secondary text-sm font-semibold">
                {i + 1}
              </span>
              <span className="flex-1">{s.text}</span>
              <Button variant="outline" size="sm" onClick={() => void openUrl(s.action.url)}>
                {s.action.label} <ExternalLink />
              </Button>
            </li>
          ))}
        </ol>
      )}
    </SettingRow>
  );
}

// v0.21 (ADR-0032): one paired phone. Disconnected rows stay listed while there is
// room — the list's job is to explain what happened to a device that stopped
// syncing, and a row that vanishes on disconnect explains nothing.
function DeviceRow({
  device,
  onChanged,
  divider,
}: {
  device: api.Device;
  onChanged: () => void;
  /** v0.30.3: the list owns dividers now — rows that have faded out still sit in the
   *  DOM, so `last:` can no longer find the last *visible* one. */
  divider: boolean;
}) {
  const [busy, setBusy] = useState(false);
  // A phone reports whatever name its OS gives it, which is often a model code —
  // "Pixel 8" tells you nothing when there are two. Renaming is the only way the list
  // answers "which of these is mine?", which is the question it exists for.
  const [editing, setEditing] = useState(false);
  const [nameDraft, setNameDraft] = useState(device.name);
  const revoked = device.revokedAt !== null;
  // v0.27: one derivation for the pill and this row, and one clock read for both
  // halves of it — two `Date.now()` calls would describe one row at two instants.
  // Reading the clock at render is fine here where it is not on the pill: the row is
  // re-rendered by the 30s `["devices"]` poll it shares with the pill, and this pane
  // is read rather than watched.
  const now = Date.now();
  const link = deviceLink(device, now);
  const tone = toneFor(link);

  const commitRename = async () => {
    const next = nameDraft.trim();
    // An empty name is ignored server-side too; bail here so the row doesn't flash
    // back to the old value as if the edit had been rejected for some other reason.
    if (next === "" || next === device.name) {
      setEditing(false);
      setNameDraft(device.name);
      return;
    }
    setBusy(true);
    try {
      await api.renameDevice(device.id, next);
      onChanged();
    } finally {
      setBusy(false);
      setEditing(false);
    }
  };

  // v0.30.3: the UI verb is Disconnect; underneath it is still a revoke (CONTEXT.md
  // **Device**). It unpairs; it is not the opposite of the "· connected" beside it.
  // v0.31.15: while the phone is mid-run, or its last report left items unsent, the
  // confirm says so instead (`lib/disconnect-warning.ts`). Otherwise it is unchanged.
  const disconnect = async () => {
    const warning = disconnectWarning(device, Date.now());
    if (
      !(await confirmAction({
        title: `Disconnect “${device.name}”?`,
        description:
          warning?.description ??
          "It stops syncing and needs a new pairing code to come back. Its notes stay on the phone.",
        okLabel: warning?.okLabel ?? "Disconnect",
        cancelLabel: warning?.cancelLabel,
        danger: true,
      }))
    )
      return;
    setBusy(true);
    try {
      await api.revokeDevice(device.id);
      toast.success(`${device.name} was disconnected.`);
      onChanged();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={cn("group/row flex items-center gap-3 py-3", divider && "border-b border-border")}>
      {/* v0.27: the same glyph, in the same colour, as the Inbox pill's — the two
          surfaces answer one question and must not answer it differently.
          Disconnected rows stay grey: the state below is history, not a link. */}
      <Smartphone
        className="size-4 shrink-0"
        style={{ color: revoked ? "var(--muted-foreground)" : `var(--${tone})` }}
      />
      <div className="min-w-0 flex-1">
        {editing ? (
          <Input
            autoFocus
            value={nameDraft}
            disabled={busy}
            onChange={(e) => setNameDraft(e.target.value)}
            onBlur={() => void commitRename()}
            onKeyDown={(e) => {
              if (e.key === "Enter") void commitRename();
              // Esc abandons the edit rather than committing it — the same contract
              // the Inspector's TitleField uses.
              if (e.key === "Escape") {
                setNameDraft(device.name);
                setEditing(false);
              }
            }}
            className="h-7 text-base"
          />
        ) : (
          <div
            className={cn("truncate text-base font-medium", revoked && "font-normal text-muted-foreground line-through")}
            onDoubleClick={() => !revoked && setEditing(true)}
            title={revoked ? undefined : "Double-click to rename"}
          >
            {device.name}
          </div>
        )}
        <div className="text-sm text-muted-foreground">
          {platformLabel(device.platform)} ·{" "}
          {revoked ? `disconnected ${fmtDay(device.revokedAt, now)}` : deviceStatusLine(link, device, now)}
          {!revoked && device.connected ? " · connected" : ""}
        </div>
      </div>
      {!revoked && !editing && (
        <div className="flex shrink-0 items-center gap-2">
          {/* Rename stays hover-only, exactly as before (the user asked to keep it).
              Disconnect is always visible (v0.30.3 D5): a control that appears only
              on hover is one most people never find, and this is the one they come
              to Settings looking for. */}
          <div className="opacity-0 transition-opacity group-hover/row:opacity-100 focus-within:opacity-100">
            <Button variant="outline" size="sm" disabled={busy} onClick={() => setEditing(true)}>
              Rename
            </Button>
          </div>
          <Button variant="outline" size="sm" disabled={busy} onClick={() => void disconnect()}>
            Disconnect
          </Button>
        </div>
      )}
    </div>
  );
}

const fmtCountdown = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;

function PhoneSyncSection() {
  const qc = useQueryClient();
  const settings = useSettings();
  const serverEnabled = !!settings.data?.serverEnabled;
  // v0.27: the same hook the Inbox pill uses, so this pane inherits its 30s poll and
  // the two cannot sit on different snapshots of who is paired and connected.
  const devices = useDevices(serverEnabled);
  const serverStatus = useServerStatus(serverEnabled);
  // Settings declutter: the Tailscale row used to read its address off the pairing
  // response, so it said "Not detected" on a connected machine until a code was shown.
  const tailscale = useQuery({
    queryKey: ["tailscale-addr"],
    queryFn: api.getTailscaleAddr,
    enabled: serverEnabled,
    refetchInterval: 30_000,
  });
  // v0.21 D1: NOT a query. Every call mints a fresh Pairing Code and discards the
  // last, so a `useQuery` here would silently reissue on every refocus and remount —
  // and a QR permanently on screen is exactly what this release removes. It is
  // requested by an explicit click, and it expires.
  const [pairing, setPairing] = useState<api.PairingInfo | null>(null);
  const [now, setNow] = useState(() => Date.now());
  // `null` = untouched: the field shows the saved value and Apply stays hidden.
  const [portDraft, setPortDraft] = useState<string | null>(null);
  const [devicesDraft, setDevicesDraft] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // v0.19.7 D2b: asked at most once, on the *transition* into Phone sync being on.
  const [trayPromptOpen, setTrayPromptOpen] = useState(false);

  // Drives the countdown, and drops the QR the moment it stops being claimable.
  // Only ticks while a code is on screen — no idle timer in Settings.
  useEffect(() => {
    if (!pairing) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [pairing]);

  const secondsLeft = pairing ? Math.max(0, Math.ceil((pairing.expiresAt - now) / 1000)) : 0;
  useEffect(() => {
    if (pairing && secondsLeft === 0) setPairing(null);
  }, [pairing, secondsLeft]);

  const showCode = async () => {
    setBusy(true);
    try {
      const info = await api.pairingInfo();
      setNow(Date.now());
      setPairing(info);
    } catch (e) {
      toast.error(String(e));
    } finally {
      setBusy(false);
    }
  };

  const enable = async (enabled: boolean) => {
    setBusy(true);
    try {
      // `updateSettings` returns the written config, so the decision below reads the
      // post-write state rather than racing the query invalidation underneath it.
      const cfg = await api.updateSettings({ serverEnabled: enabled });
      await qc.invalidateQueries({ queryKey: ["settings"] });
      // D2b: the moment "keep running so your phone can sync" becomes a true
      // sentence. Only on the way ON, only where the switch exists (D17), only if
      // the behaviour isn't already on, and only if nobody has asked before.
      if (
        enabled &&
        supportsCloseToTray &&
        !cfg.closeToTray &&
        !cfg.closeToTrayPromptShown
      ) {
        setTrayPromptOpen(true);
      }
    } catch (e) {
      // v0.30.2: `update_settings` writes `serverEnabled` *before* it starts the
      // listener, so a failed start still leaves Phone sync on — and Rust keeps
      // retrying. With no catch here the rejection went nowhere and the settings
      // query was never refetched, so the switch snapped back to off while
      // config.json said on: the next launch "turned it back on" by itself.
      toast.error(`Phone sync is on but couldn't start yet: ${withStop(String(e))}`);
      await qc.invalidateQueries({ queryKey: ["settings"] });
    } finally {
      setBusy(false);
    }
  };

  // v0.30.3 D5/D6: every live phone at once, in one Rust statement.
  const disconnectAll = async (count: number) => {
    if (
      !(await confirmAction({
        title: `Disconnect all ${count} phones?`,
        description: "Each needs a new pairing code to sync again. Their notes stay on the phones.",
        okLabel: "Disconnect all",
        danger: true,
      }))
    )
      return;
    setBusy(true);
    try {
      const n = await api.revokeAllDevices();
      toast.success(`Disconnected ${n} ${n === 1 ? "phone" : "phones"}.`);
    } catch (e) {
      toast.error(`Couldn't disconnect the phones: ${String(e)}`);
    } finally {
      await qc.invalidateQueries({ queryKey: ["devices"] });
      setBusy(false);
    }
  };

  const applyPort = async () => {
    const port = Number(portDraft);
    if (!Number.isInteger(port) || port < 1 || port > 65535) return;
    setBusy(true);
    try {
      await api.updateSettings({ serverPort: port });
      await qc.invalidateQueries({ queryKey: ["settings"] });
      // The code embeds the port, so a port change invalidates the QR on screen.
      setPairing(null);
      setPortDraft(null);
    } finally {
      setBusy(false);
    }
  };

  const applyMaxDevices = async () => {
    const n = Number(devicesDraft);
    if (!Number.isInteger(n) || n < 1) return;
    setBusy(true);
    try {
      await api.updateSettings({ maxDevices: n });
      await qc.invalidateQueries({ queryKey: ["settings"] });
      setDevicesDraft(null);
    } finally {
      setBusy(false);
    }
  };

  // v0.21 D14/D15: this rebinds the server, and turning it off with Tailscale down is
  // a refusal to start — surfaced here rather than swallowed, because the user is
  // owed the reason the switch they just flipped stopped their sync.
  const setLanFallback = async (allow: boolean) => {
    setBusy(true);
    try {
      await api.updateSettings({ allowLanFallback: allow });
      await qc.invalidateQueries({ queryKey: ["settings"] });
      setPairing(null); // the QR carries lanAddr; it just changed
    } catch (e) {
      toast.error(String(e));
      await qc.invalidateQueries({ queryKey: ["settings"] });
    } finally {
      setBusy(false);
    }
  };

  const cfg = settings.data;
  const liveDevices = (devices.data ?? []).filter((d) => d.revokedAt === null);
  const atCap = !!cfg && liveDevices.length >= cfg.maxDevices;
  // v0.31.1: a code on screen once the limit is reached (the maximum lowered, or the
  // last free slot just taken) can only lead to a refused pairing, so it goes.
  useEffect(() => {
    if (atCap) setPairing(null);
  }, [atCap]);
  const visibleIds = visibleDeviceIds(devices.data ?? []);
  const lastShownId = (devices.data ?? []).filter((d) => visibleIds.has(d.id)).at(-1)?.id;
  const listenError =
    cfg?.serverEnabled && serverStatus.data && !serverStatus.data.running ? serverStatus.data.error : null;
  const tsAddr = tailscale.data ?? pairing?.tsAddr ?? null;

  return (
    <>
      <PageHeader title="Phone sync" />

      <SettingsGroup>
        <SettingRow
          label="Phone sync"
          hint={
            listenError ? (
              <span className="text-destructive">Couldn't start: {withStop(listenError)} Retrying.</span>
            ) : !serverEnabled ? (
              // The only line on the pane while it is off, so the switch says what it
              // is for. Once on, the device list says it instead.
              "Lets the Tesseract phone app sync with this computer."
            ) : undefined
          }
          htmlFor="settings-phone-sync"
          control={
            <Switch
              id="settings-phone-sync"
              checked={serverEnabled}
              disabled={busy || !cfg}
              onCheckedChange={(checked) => void enable(checked)}
            />
          }
        />
      </SettingsGroup>

      {cfg?.serverEnabled && (
        <>
          <SettingsGroup
            title="Devices"
            aside={
              <span className="rounded-full bg-secondary px-1.5 py-0.5 text-xs font-normal text-muted-foreground">
                {liveDevices.length} / {cfg.maxDevices}
              </span>
            }
          >
            {devices.data && liveDevices.length > 0 ? (
              <div className="px-4 py-1">
                {/* Only connected phones show (`visibleDeviceIds`, the user's rule
                    2026-11-22); a disconnected one fades out. A row that loses its slot collapses
                    in place (height and opacity, 300ms) rather than vanishing, so the
                    list visibly makes room instead of jumping. Faded rows stay mounted,
                    `inert`, which is what lets CSS animate the change with no timers. */}
                {devices.data.map((d) => {
                  const shown = visibleIds.has(d.id);
                  return (
                    <div
                      key={d.id}
                      aria-hidden={!shown}
                      inert={!shown}
                      className={cn(
                        "grid transition-[grid-template-rows,opacity] duration-300 ease-out motion-reduce:transition-none",
                        shown ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0",
                      )}
                    >
                      <div className="min-h-0 overflow-hidden">
                        <DeviceRow
                          device={d}
                          divider={shown && d.id !== lastShownId}
                          onChanged={() => void qc.invalidateQueries({ queryKey: ["devices"] })}
                        />
                      </div>
                    </div>
                  );
                })}
                {/* v0.30.3 D5: only with 2+ live phones. With one, it would be a second
                    copy of that row's own Disconnect. */}
                {liveDevices.length >= 2 && (
                  <div className="flex justify-end pt-1 pb-2.5">
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={busy}
                      onClick={() => void disconnectAll(liveDevices.length)}
                    >
                      Disconnect all phones
                    </Button>
                  </div>
                )}
              </div>
            ) : (
              <p className="m-0 px-4 py-3 text-base text-muted-foreground">No phones connected.</p>
            )}

            <SettingRow
              label="Maximum devices"
              htmlFor="settings-max-devices"
              control={
                <>
                  <ApplyButton
                    changed={draftChanged(devicesDraft, String(cfg.maxDevices))}
                    busy={busy}
                    onApply={() => void applyMaxDevices()}
                  />
                  <Input
                    id="settings-max-devices"
                    type="number"
                    min={1}
                    placeholder={String(cfg.maxDevices)}
                    value={devicesDraft ?? String(cfg.maxDevices)}
                    onChange={(e) => setDevicesDraft(e.target.value)}
                    className="h-8 w-20"
                  />
                </>
              }
            />
          </SettingsGroup>

          <SettingsGroup title="Pair a phone">
            <SettingRow
              label="Pairing code"
              hint={
                atCap && !pairing ? (
                  <span className="text-warn">Device limit reached. Disconnect a phone or raise the maximum.</span>
                ) : (
                  "You'll approve the phone here after it scans."
                )
              }
              control={
                pairing ? (
                  <Button variant="outline" size="sm" onClick={() => setPairing(null)}>
                    Hide
                  </Button>
                ) : (
                  <Button variant="outline" size="sm" onClick={() => void showCode()} disabled={busy || atCap}>
                    <QrCode /> Show pairing code
                  </Button>
                )
              }
            >
              {pairing && (
                <div className="mt-4 flex flex-wrap items-start gap-6">
                  <div
                    className="size-[180px] shrink-0 overflow-hidden rounded-lg border border-border"
                    // qrcode renders the SVG at a fixed 240px (min_dimensions); force it
                    // to fill this 180px box — CSS width beats the width="240" attribute,
                    // and the SVG's viewBox keeps it square + crisp instead of clipping.
                    dangerouslySetInnerHTML={{
                      __html: pairing.qrSvg.replace("<svg", '<svg style="display:block;width:100%;height:100%"'),
                    }}
                  />
                  <div className="min-w-[220px] flex-1 text-sm">
                    <div className="text-base font-medium">Expires in {fmtCountdown(secondsLeft)}</div>
                    <div className="mt-1 text-muted-foreground">Scan it with the Tesseract phone app.</div>
                    <details className="mt-3">
                      <summary className="cursor-pointer text-muted-foreground select-none">
                        Connection details
                      </summary>
                      <div className="mt-1.5 font-mono leading-[1.7]">
                        {/* The code in plain text costs nothing: it is the same value, on
                            the same screen, for the same two minutes, and single-use
                            either way. It exists so `scripts/api-smoke.ps1` can pair
                            without a phone. */}
                        <div className="break-all select-all text-muted-foreground">{pairing.code}</div>
                        <div>
                          <span className="text-muted-foreground">Tailscale </span>
                          {pairing.tsAddr ?? "not detected"}
                        </div>
                        <div>
                          <span className="text-muted-foreground">Local network </span>
                          {pairing.lanAddr ?? (cfg.allowLanFallback ? "not detected" : "off")}
                        </div>
                        <div>
                          <span className="text-muted-foreground">Port </span>
                          {pairing.port}
                        </div>
                      </div>
                      {cfg.allowLanFallback && (
                        <p className="mt-1.5 mb-0 text-muted-foreground">
                          {isMacOS
                            ? "If macOS asks to find devices on your local network, allow it."
                            : "If Windows asks about firewall access, allow it."}
                        </p>
                      )}
                    </details>
                  </div>
                </div>
              )}
            </SettingRow>
          </SettingsGroup>

          <SettingsGroup title="Network">
            <TailscaleRow tsAddr={tsAddr} checking={tailscale.isLoading} />
            <SettingRow
              label="Allow sync over local Wi-Fi"
              hint={
                <>
                  <span className="text-warn">Not encrypted.</span> Off means Tailscale only.
                </>
              }
              htmlFor="settings-lan-fallback"
              control={
                <Switch
                  id="settings-lan-fallback"
                  checked={cfg.allowLanFallback}
                  disabled={busy}
                  onCheckedChange={(checked) => void setLanFallback(checked)}
                />
              }
            />
            <SettingRow
              label="Port"
              htmlFor="settings-port"
              control={
                <>
                  <ApplyButton
                    changed={draftChanged(portDraft, String(cfg.serverPort))}
                    busy={busy}
                    onApply={() => void applyPort()}
                  />
                  <Input
                    id="settings-port"
                    type="number"
                    placeholder={String(cfg.serverPort)}
                    value={portDraft ?? String(cfg.serverPort)}
                    onChange={(e) => setPortDraft(e.target.value)}
                    className="h-8 w-24"
                  />
                </>
              }
            />
          </SettingsGroup>
        </>
      )}

      <CloseToTrayPrompt open={trayPromptOpen} onOpenChange={setTrayPromptOpen} />
    </>
  );
}

// --- Backup ---------------------------------------------------------------------

function BackupSection() {
  const drives = useQuery({ queryKey: ["removableDrives"], queryFn: api.listRemovableDrives, refetchInterval: 5000 });
  const settings = useQuery({ queryKey: ["settings"], queryFn: api.getSettings });
  const qc = useQueryClient();
  const [selectedDrive, setSelectedDrive] = useState<string>("");
  const [busy, setBusy] = useState(false);
  const [retentionDraft, setRetentionDraft] = useState<string | null>(null);

  // v0.30.11: a drive on the Vault's own disk is never offered. The selection falls
  // back to the first drive when the chosen one is unplugged.
  const usable = drives.data?.filter((d) => !d.holdsVault) ?? [];
  const drive = (usable.find((d) => d.mountPoint === selectedDrive) ?? usable[0])?.mountPoint ?? "";
  const snapshots = useQuery({
    queryKey: ["snapshots", drive],
    queryFn: () => api.listSnapshots(drive),
    enabled: !!drive,
  });

  useEffect(() => {
    const un = listen("removable-drive-detected", () => {
      void qc.invalidateQueries({ queryKey: ["removableDrives"] });
    });
    return () => {
      void un.then((f) => f());
    };
  }, [qc]);

  const runBackup = async () => {
    if (!drive) return;
    setBusy(true);
    try {
      await api.backupNow(drive);
      toast.success(`Backed up to ${drive}.`);
      await qc.invalidateQueries({ queryKey: ["snapshots", drive] });
    } catch (e) {
      toast.error(`Backup failed: ${String(e)}`);
    } finally {
      setBusy(false);
    }
  };

  const applyRetention = async () => {
    const n = Number(retentionDraft);
    if (!Number.isInteger(n) || n < 1) return;
    await api.updateSettings({ backupRetention: n });
    await qc.invalidateQueries({ queryKey: ["settings"] });
    setRetentionDraft(null);
  };

  return (
    <>
      <PageHeader title="Backup" />
      <SettingsGroup>
        {!usable.length ? (
          <SettingRow
            label="Drive"
            hint={
              drives.data?.length
                ? "Only the drive holding your Vault is connected."
                : "No external drive connected."
            }
          />
        ) : (
          <SettingRow
            label="Drive"
            control={
              <>
                <Select value={drive} onValueChange={setSelectedDrive}>
                  <SelectTrigger size="sm" aria-label="Backup drive">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {usable.map((d) => (
                      <SelectItem key={d.mountPoint} value={d.mountPoint}>
                        {d.name || d.mountPoint} ({d.mountPoint})
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Button variant="outline" size="sm" onClick={() => void runBackup()} disabled={busy}>
                  {busy ? "Backing up…" : "Back up now"}
                </Button>
              </>
            }
          >
            {!!snapshots.data?.length && (
              <table className="mt-3 w-full border-collapse text-sm">
                <thead>
                  <tr className="text-left text-muted-foreground">
                    <th className="pb-1 font-medium">Snapshot</th>
                    <th className="pb-1 text-right font-medium">Size</th>
                  </tr>
                </thead>
                <tbody>
                  {snapshots.data.map((s) => (
                    <tr key={s.path} className="border-t" title={s.name}>
                      <td className="py-1.5">{fmtSnapshot(s.name)}</td>
                      <td className="py-1.5 text-right tabular-nums">{fmtMb(s.sizeBytes / (1024 * 1024))}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </SettingRow>
        )}
        <SettingRow
          label="Snapshots to keep"
          htmlFor="settings-retention"
          control={
            <>
              <ApplyButton
                changed={draftChanged(retentionDraft, String(settings.data?.backupRetention ?? 3))}
                onApply={() => void applyRetention()}
              />
              <Input
                id="settings-retention"
                type="number"
                placeholder={String(settings.data?.backupRetention ?? 3)}
                value={retentionDraft ?? String(settings.data?.backupRetention ?? 3)}
                onChange={(e) => setRetentionDraft(e.target.value)}
                className="h-8 w-16"
              />
            </>
          }
        />
      </SettingsGroup>
    </>
  );
}

// --- Obsidian import (v0.13 D7/D10) ------------------------------------------

const IMPORT_PHASE_LABEL: Record<ImportProgress["phase"], string> = {
  scanning: "Scanning vault…",
  notes: "Importing notes…",
  links: "Resolving links…",
  attachments: "Copying attachments…",
  done: "Done",
};

function ImportSection({ onNavigateToInsights }: { onNavigateToInsights?: () => void }) {
  const qc = useQueryClient();
  const settings = useQuery({ queryKey: ["settings"], queryFn: api.getSettings });
  const [progress, setProgress] = useState<ImportProgress | null>(null);
  const [summary, setSummary] = useState<ImportSummary | null>(null);
  const [busy, setBusy] = useState(false);
  const [tagKeysDraft, setTagKeysDraft] = useState<string | null>(null);
  const [tagKeysBusy, setTagKeysBusy] = useState(false);

  useEffect(() => {
    const un = listen<ImportProgress>("obsidian-import-progress", (e) => setProgress(e.payload));
    return () => {
      void un.then((f) => f());
    };
  }, []);

  // v0.14 D2: frontmatter keys mapped to tags on import — comma-separated,
  // parsed on Apply (trim/lowercase/drop-empty), same pattern as BackupSection's
  // retentionDraft / PhoneSyncSection's portDraft.
  const applyTagKeys = async () => {
    if (tagKeysDraft === null) return;
    const keys = tagKeysDraft
      .split(",")
      .map((k) => k.trim().toLowerCase())
      .filter((k) => k.length > 0);
    setTagKeysBusy(true);
    try {
      await api.updateSettings({ importTagKeys: keys });
      await qc.invalidateQueries({ queryKey: ["settings"] });
      setTagKeysDraft(null);
    } finally {
      setTagKeysBusy(false);
    }
  };

  const pickAndImport = async () => {
    const selected = await openDialog({ directory: true, multiple: false });
    if (!selected || typeof selected !== "string") return;
    setBusy(true);
    setProgress(null);
    try {
      const result = await api.importObsidianVault(selected);
      setSummary(result);
    } catch (e) {
      toast.error(`Import failed: ${String(e)}`);
    } finally {
      setBusy(false);
      setProgress(null);
    }
  };

  const pct =
    progress && progress.total > 0 ? Math.min(100, Math.round((progress.done / progress.total) * 100)) : null;

  return (
    <>
      <PageHeader title="Import" />
      <SettingsGroup>
        {/* Imported notes land unpinned for review in Insights; the summary dialog
            links there, so this row doesn't have to say it. */}
        <SettingRow
          label="Obsidian vault"
          hint="Your original files aren't changed."
          control={
            <Button size="sm" onClick={() => void pickAndImport()} disabled={busy}>
              <FolderInput /> {busy ? "Importing…" : "Choose Obsidian vault…"}
            </Button>
          }
        >
          {busy && (
            <div className="mt-3">
              <ProgressBar pct={pct} />
              <div className="mt-1.5 text-sm text-muted-foreground">
                {progress ? IMPORT_PHASE_LABEL[progress.phase] : "Starting…"}
                {progress && progress.total > 0 ? ` — ${progress.done} / ${progress.total}` : ""}
                {progress?.currentFile ? ` · ${progress.currentFile}` : ""}
              </div>
            </div>
          )}
        </SettingRow>
        <SettingRow
          label="Turn these frontmatter fields into tags"
          htmlFor="settings-import-tag-keys"
          control={
            <>
              <ApplyButton
                changed={draftChanged(tagKeysDraft, (settings.data?.importTagKeys ?? []).join(", "), { allowEmpty: true })}
                busy={tagKeysBusy}
                onApply={() => void applyTagKeys()}
              />
              <Input
                id="settings-import-tag-keys"
                type="text"
                placeholder={(settings.data?.importTagKeys ?? []).join(", ")}
                value={tagKeysDraft ?? (settings.data?.importTagKeys ?? []).join(", ")}
                onChange={(e) => setTagKeysDraft(e.target.value)}
                className="h-8 w-64"
              />
            </>
          }
        />
      </SettingsGroup>

      <Dialog open={summary !== null} onOpenChange={(o) => !o && setSummary(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Import complete</DialogTitle>
            <DialogDescription>
              {summary && (
                <>
                  {summary.notesImported} note{summary.notesImported === 1 ? "" : "s"} imported into{" "}
                  {summary.collectionsCreated} collection{summary.collectionsCreated === 1 ? "" : "s"}.{" "}
                  {summary.tagsApplied} tag{summary.tagsApplied === 1 ? "" : "s"} applied,{" "}
                  {summary.attachmentsCopied} attachment{summary.attachmentsCopied === 1 ? "" : "s"} copied,{" "}
                  {summary.imagesImported} image{summary.imagesImported === 1 ? "" : "s"} imported,{" "}
                  {summary.linksResolved} link{summary.linksResolved === 1 ? "" : "s"} resolved
                  {summary.linksUnresolved > 0 ? ` (${summary.linksUnresolved} unresolved)` : ""}
                  {summary.filesSkipped > 0
                    ? `, ${summary.filesSkipped} file${summary.filesSkipped === 1 ? "" : "s"} skipped`
                    : ""}
                  .
                </>
              )}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setSummary(null)}>
              Close
            </Button>
            <Button
              onClick={() => {
                setSummary(null);
                onNavigateToInsights?.();
              }}
            >
              Review placements in Insights
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

// --- About / Updates (ADR-0018) ---------------------------------------------

function AboutSection() {
  const [version, setVersion] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  // v0.36.1: the licence list replaces the pane while open; its file is read only then.
  const [licences, setLicences] = useState(false);
  const [tour, setTour] = useState(false);
  useEffect(() => {
    void getVersion().then(setVersion);
  }, []);

  if (licences) return <ThirdPartyLicences onBack={() => setLicences(false)} />;

  return (
    <>
      <PageHeader title="About" />
      <SettingsGroup>
        <SettingRow
          label={`Tesseract${version ? ` ${version}` : ""}`}
          control={
            <Button
              variant="outline"
              size="sm"
              disabled={checking}
              onClick={async () => {
                setChecking(true);
                try {
                  await checkForUpdatesManual();
                } finally {
                  setChecking(false);
                }
              }}
            >
              <Download />
              {checking ? "Checking…" : "Check for updates"}
            </Button>
          }
        />
        <SettingRow
          label="Take the tour again"
          control={
            <Button variant="outline" size="sm" onClick={() => setTour(true)}>
              <Play />
              Start the tour
            </Button>
          }
        />
        <SettingRow
          label="Third-party licences"
          hint="Every third-party component Tesseract ships, with its licence texts."
          control={
            <Button variant="outline" size="sm" onClick={() => setLicences(true)} aria-label="View third-party licences">
              <ScrollText />
              View
            </Button>
          }
        />
      </SettingsGroup>
      <TourDialog open={tour} onOpenChange={setTour} />
    </>
  );
}

// --- Settings shell: left nav rail + a routed content pane ------------------

export type SettingsPage =
  | "general"
  | "keyboard"
  | "models"
  | "sync"
  | "backup"
  | "import"
  | "about";

export default function Settings({
  onNavigateToInsights,
  // v0.27: the Inbox pill links straight to Phone sync. Landing on General and
  // asking the user to find the right pane is the trip to Settings the pill exists
  // to remove, not a shorter version of it.
  initialPage = "general",
}: {
  onNavigateToInsights?: () => void;
  initialPage?: SettingsPage;
}) {
  const [page, setPage] = useState<SettingsPage>(initialPage);
  const NAV: { id: SettingsPage; label: string; icon: typeof SlidersHorizontal; render: () => ReactNode }[] = [
    { id: "general", label: "General", icon: SlidersHorizontal, render: () => <GeneralSection /> },
    { id: "keyboard", label: "Keyboard", icon: Keyboard, render: () => <KeyboardSection /> },
    { id: "models", label: "AI models", icon: Boxes, render: () => <ModelsSection /> },
    { id: "sync", label: "Phone sync", icon: Smartphone, render: () => <PhoneSyncSection /> },
    { id: "backup", label: "Backup", icon: Archive, render: () => <BackupSection /> },
    {
      id: "import",
      label: "Import",
      icon: FolderInput,
      render: () => <ImportSection onNavigateToInsights={onNavigateToInsights} />,
    },
    { id: "about", label: "About", icon: Info, render: () => <AboutSection /> },
  ];
  const active = NAV.find((n) => n.id === page) ?? NAV[0];

  return (
    <div className="flex h-screen min-w-0">
      {/* Settings-local sidebar — distinct from the app's icon rail. */}
      <nav className="flex w-52 shrink-0 flex-col gap-1 overflow-y-auto border-r border-border px-2 pt-8 pb-4">
        <h2 className="mx-2.5 mt-0 mb-2 text-sm font-medium text-muted-foreground">
          Settings
        </h2>
        {NAV.map((n) => {
          const Icon = n.icon;
          const isActive = n.id === page;
          return (
            <button
              key={n.id}
              onClick={() => setPage(n.id)}
              // The hover was a pair of onMouseEnter/onMouseLeave handlers writing
              // `style.background` directly; `hover:` on the inactive branch is the
              // same effect without React holding the mouse state.
              className={cn(
                "flex h-8 w-full cursor-pointer items-center gap-2 rounded-md border-none px-2.5 text-left text-base transition-colors duration-100",
                isActive
                  ? "bg-accent-subtle font-medium text-foreground"
                  : "bg-transparent text-muted-foreground hover:bg-accent hover:text-foreground",
              )}
            >
              <Icon size={16} className="shrink-0" />
              {n.label}
            </button>
          );
        })}
      </nav>

      {/* Content pane owns its own scroll so the sidebar stays fixed. The column is
          centred in the pane (mx-auto), so a wide window doesn't leave it hugging
          the sidebar with empty space on the right. */}
      <div className="min-w-0 flex-1 overflow-y-auto">
        <main className="mx-auto max-w-192 px-6 pt-7 pb-12">
          {active.render()}
        </main>
      </div>
    </div>
  );
}

/** v0.37.1 round 6 (ADR-0060, 2026-12-13): the spellings the user said yes to, newest first,
 *  each deletable. A delete syncs to the phone and changes no memo already written. */
function LearnedSpellingsRow() {
  const qc = useQueryClient();
  const spellings = useQuery({ queryKey: ["learned-spellings"], queryFn: api.listLearnedSpellings });
  const forget = async (word: string) => {
    try {
      await api.forgetSpelling(word);
      await qc.invalidateQueries({ queryKey: ["learned-spellings"] });
    } catch (e) {
      toast.error(`Couldn't delete that: ${String(e)}`);
    }
  };
  const rows = spellings.data ?? [];
  return (
    <SettingRow label={LEARNED_SPELLINGS_LABEL} hint={LEARNED_SPELLINGS_HINT}>
      <div className="mt-3 flex flex-col gap-2" data-testid="learned-spellings">
        {rows.length === 0 ? (
          <div className="text-sm text-muted-foreground">{LEARNED_SPELLINGS_EMPTY}</div>
        ) : (
          rows.map((s) => (
            <div key={s.word} className="flex items-center justify-between gap-2 text-base">
              <span>
                {s.word} → {s.latin}
              </span>
              <Button variant="ghost" size="sm" onClick={() => void forget(s.word)}>
                {FORGET_SPELLING_ACTION}
              </Button>
            </div>
          ))
        )}
      </div>
    </SettingRow>
  );
}
