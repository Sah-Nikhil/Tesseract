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
  RefreshCw,
  Trash2,
  HardDrive,
  QrCode,
  Palette,
  Boxes,
  Smartphone,
  Archive,
  Download,
  ShieldCheck,
  ExternalLink,
  ChevronDown,
  CircleStop,
  FolderInput,
  Info,
  Keyboard,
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
  fmtWhen,
  linkPhrase,
  toneFor,
  visibleDeviceIds,
  withStop,
} from "../lib/device-link";
// v0.16: PageHeader/settingsCard live in their own module so KeyboardSection (and any
// future section big enough to warrant its own file) can use them without a cycle.
import { PageHeader, SectionHeading, settingsCard } from "../components/settings-ui";
import { cn } from "../lib/utils";
import KeyboardSection from "../components/KeyboardSection";
import StartupSection from "../components/StartupSection";
import CloseToTrayPrompt from "../components/CloseToTrayPrompt";
import { supportsCloseToTray } from "../lib/platform";
import * as api from "../lib/api";
import { confirmAction } from "../lib/confirm";
import type { DownloadProgress, SlotModelInfo } from "../lib/api";
import type { ImportProgress, ImportSummary } from "@tesseract/shared";

const SLOT_LABEL: Record<string, string> = {
  text: "Text embedding",
  generative: "Generative (naming · titles · tags)",
  captioning: "Image captioning",
  image: "Image embedding (SigLIP2 — image↔image similarity)",
  // v0.28 (ADR-0043): says what it is *for*, because this slot is the one whose
  // purpose is not guessable from its name — the phone transcribes what it records,
  // and this is what picks up the memos the phone can no longer reach.
  audio: "Transcription (voice memos the phone can't transcribe)",
};

function fmtMb(mb: number): string {
  return mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${mb} MB`;
}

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

  const downloading = busy && progress && !progress.done;
  const pct =
    progress && progress.total > 0
      ? Math.min(100, Math.round((progress.downloaded / progress.total) * 100))
      : null;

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
    if (!(await confirmAction(`Delete ${model.label}?`, { okLabel: "Delete" }))) return;
    await api.deleteModel(slot, model.id);
    onChanged();
  };

  return (
    <div className="border-t border-border py-2 text-[13px]">
      <div className="flex items-center gap-2.5">
        <span className="min-w-0 flex-1">
          {model.label}
          <span className="text-muted-foreground"> · {fmtMb(model.sizeMb)}</span>
          {err && <div className="text-xs text-destructive">{err}</div>}
        </span>
        {model.installed ? (
          <>
            <span className="inline-flex items-center gap-1 text-xs text-success">
              <Check size={13} /> Installed
            </span>
            <Button
              variant="ghost"
              size="icon-xs"
              className="text-muted-foreground hover:text-destructive"
              title={`Delete ${model.label}`}
              onClick={() => void remove()}
            >
              <Trash2 />
            </Button>
          </>
        ) : downloading ? (
          <span className="inline-flex items-center gap-1">
            <span className="text-xs whitespace-nowrap text-muted-foreground">
              {pct != null ? `${pct}%` : "…"}
            </span>
            <Button
              variant="ghost"
              size="icon-xs"
              className="text-muted-foreground hover:text-destructive"
              title={`Abort download of ${model.label}`}
              onClick={() => void abort()}
            >
              <CircleStop />
            </Button>
          </span>
        ) : (
          <Button variant="outline" size="xs" onClick={() => void download()} disabled={busy}>
            {busy ? "Starting…" : "Download"}
          </Button>
        )}
      </div>
      {downloading && (
        <div className="mt-2">
          <ProgressBar pct={pct} />
          <div className="mt-1 truncate text-[11px] text-muted-foreground">
            {progress?.file}
            {progress && progress.total > 0
              ? ` — ${fmtMb(Math.round(progress.downloaded / (1024 * 1024)))} / ${fmtMb(Math.round(progress.total / (1024 * 1024)))}`
              : ""}
          </div>
        </div>
      )}
    </div>
  );
}

function AppearanceSection() {
  const qc = useQueryClient();
  const settings = useQuery({ queryKey: ["settings"], queryFn: api.getSettings });
  const pref = useThemePrefValue();

  const set = async (v: string) => {
    if (!v) return; // ToggleGroup emits "" when re-clicking the active item
    const p = v as ThemePref;
    applyThemePref(p); // instant, no wait on the config write
    await api.updateSettings({ theme: p });
    await qc.invalidateQueries({ queryKey: ["settings"] });
  };

  return (
    <>
      <PageHeader
        title="Appearance"
        description="Theme for the whole app. System follows the Windows light/dark setting."
      />
      <ToggleGroup
        type="single"
        variant="outline"
        size="sm"
        value={pref}
        onValueChange={(v) => void set(v)}
        disabled={!settings.data}
      >
        <ToggleGroupItem value="light" aria-label="Light theme">
          <Sun size={14} /> Light
        </ToggleGroupItem>
        <ToggleGroupItem value="dark" aria-label="Dark theme">
          <Moon size={14} /> Dark
        </ToggleGroupItem>
        <ToggleGroupItem value="system" aria-label="Follow system theme">
          <Monitor size={14} /> System
        </ToggleGroupItem>
      </ToggleGroup>

      <LinkPreviewRow />
      <FiledTagSuggestionsRow />
    </>
  );
}

/**
 * v0.17.2 (ADR-0022). Lives under Appearance because that is what it changes — a
 * bookmark card with a thumbnail instead of a bare URL. The description is explicit
 * about the network because this is the app's only outbound request that isn't a
 * download you asked for, and a local-first tool should say so rather than bury it.
 */
function LinkPreviewRow() {
  const qc = useQueryClient();
  const settings = useQuery({ queryKey: ["settings"], queryFn: api.getSettings });
  const cfg = settings.data;

  const set = async (checked: boolean) => {
    await api.updateSettings({ fetchLinkPreviews: checked });
    await qc.invalidateQueries({ queryKey: ["settings"] });
  };

  const setPrivate = async (checked: boolean) => {
    await api.updateSettings({ allowPrivateLinkPreviews: checked });
    await qc.invalidateQueries({ queryKey: ["settings"] });
  };

  return (
    <div className={cn(settingsCard, "mt-4")}>
      <label className="flex items-center gap-2.5 text-[13px]">
        <Switch
          checked={cfg?.fetchLinkPreviews ?? true}
          disabled={!cfg}
          onCheckedChange={(c) => void set(c)}
        />
        Fetch link previews automatically
      </label>
      <p className="mt-2 mb-0 text-xs text-muted-foreground">
        When you paste a link, fetch that page once to store its title and thumbnail
        locally — the card then renders offline. This is a request to the site you
        pasted. Turn it off and bookmarks stay plain URLs until you right-click one
        and choose <strong>Fetch preview</strong>; turning it back on picks up
        everything pasted in the meantime.
      </p>
      {/* v0.24.11 (ADR-0039). Nested rather than a sibling card, because it is a
          qualifier on the switch above and means nothing on its own — and disabled
          with it, so it can't read as active while nothing is fetching at all. The
          copy says "your own machine or network" rather than naming address ranges:
          the ranges are what the code checks, not what the user is deciding. */}
      <label className="mt-3 flex items-start gap-2.5 border-t border-border pt-3 text-[13px]">
        <Switch
          checked={cfg?.allowPrivateLinkPreviews ?? false}
          disabled={!cfg || !cfg.fetchLinkPreviews}
          onCheckedChange={(c) => void setPrivate(c)}
          className="mt-0.5"
        />
        <span className="text-[12.5px] leading-[1.55] text-muted-foreground">
          Also preview pages on your own machine or network — a NAS, a router page, a
          local dev server, anything on your tailnet. Off by default because a bookmark
          can arrive from your phone, and{" "}
          <strong className="text-warn">
            fetching one is this computer reaching somewhere your phone can&apos;t
          </strong>
          , with the page&apos;s title stored on the card afterwards. Links to the public
          web are unaffected either way.
        </span>
      </label>
    </div>
  );
}

// v0.19.4 (ADR-0024): the global half of the tag-suggestion switch for hand-filed
// Objects. The per-Collection override lives on the Folder, not here — one noisy box
// shouldn't need a Vault-wide setting to silence.
function FiledTagSuggestionsRow() {
  const qc = useQueryClient();
  const settings = useQuery({ queryKey: ["settings"], queryFn: api.getSettings });
  const cfg = settings.data;

  const set = async (checked: boolean) => {
    await api.updateSettings({ suggestTagsForFiled: checked });
    await qc.invalidateQueries({ queryKey: ["settings"] });
  };

  return (
    <div className={cn(settingsCard, "mt-4")}>
      <label className="flex items-center gap-2.5 text-[13px]">
        <Switch
          checked={cfg?.suggestTagsForFiled ?? true}
          disabled={!cfg}
          onCheckedChange={(c) => void set(c)}
        />
        Suggest tags for objects you filed yourself
      </label>
      <p className="mt-2 mb-0 text-xs text-muted-foreground">
        Filing something into a Collection by hand stops Sync moving it, but by default
        Sync still proposes tags for it. Turn this off to leave hand-filed objects
        entirely alone. Narrower than it sounds: only objects with fewer than two tags
        are ever considered, a tag you delete is never suggested again, and pinning an
        object silences suggestions on its own. Individual Collections can opt out
        without changing this.
      </p>
    </div>
  );
}

// v0.14.5: current AI storage folder (models/ + bin/) + a control to move it.
// Dedicated command (`set_ai_data_dir`) because it shuts down every running AI
// host and moves multi-GB files — not a plain SettingsPatch field.
function AiStorageRow({
  aiRootDir,
  hasOverride,
  disabled,
}: {
  aiRootDir: string | undefined;
  hasOverride: boolean;
  disabled: boolean;
}) {
  const setAiDataDir = useSetAiDataDir();

  const moveFailedMsg = (e: unknown) =>
    `Move failed: ${String(e)} — you can also delete the models and re-download them into the new folder.`;

  const change = async () => {
    const dir = await openDialog({ directory: true, multiple: false });
    if (!dir || typeof dir !== "string") return;
    if (
      !(await confirmAction(
        `Move AI models to ${dir}? Any already-downloaded models are moved there — nothing needs re-downloading.`,
        { okLabel: "Move" },
      ))
    )
      return;
    try {
      await setAiDataDir.mutateAsync(dir);
      toast.success("AI models moved.");
    } catch (e) {
      toast.error(moveFailedMsg(e));
    }
  };

  const resetDefault = async () => {
    if (
      !(await confirmAction(
        "Reset AI storage to the default app data folder? Existing models will be moved there.",
        { okLabel: "Reset" },
      ))
    )
      return;
    try {
      await setAiDataDir.mutateAsync(null);
      toast.success("AI storage reset to default.");
    } catch (e) {
      toast.error(moveFailedMsg(e));
    }
  };

  const busy = disabled || setAiDataDir.isPending;

  return (
    <div className={cn(settingsCard, "mb-4")}>
      <SectionHeading className="mb-1.5">
        <HardDrive size={14} /> AI storage location
      </SectionHeading>
      <div className="font-mono text-[12.5px] break-all text-muted-foreground">
        {aiRootDir ?? "…"}
      </div>
      <div className="mt-2.5 flex flex-wrap gap-2">
        <Button variant="outline" size="sm" onClick={() => void change()} disabled={busy}>
          {setAiDataDir.isPending ? "Moving…" : "Change…"}
        </Button>
        {hasOverride && (
          <Button variant="ghost" size="sm" onClick={() => void resetDefault()} disabled={busy}>
            Reset to default
          </Button>
        )}
      </div>
    </div>
  );
}

function ModelsSection() {
  const qc = useQueryClient();
  const slots = useQuery({ queryKey: ["slots"], queryFn: api.listSlots });
  const status = useQuery({ queryKey: ["modelStatus"], queryFn: api.modelStatus });
  const settings = useQuery({ queryKey: ["settings"], queryFn: api.getSettings });
  const jobs = useQuery({
    queryKey: ["pendingJobs"],
    queryFn: api.pendingJobsCount,
    refetchInterval: 3000,
  });
  const [progress, setProgress] = useState<Record<string, DownloadProgress>>({});
  const [bulkBusy, setBulkBusy] = useState(false);

  // v0.30 (D4): moved here with the Job queue page's deletion. See the two cards at
  // the bottom of this section for why each one stayed in Settings.
  const [retagBusy, setRetagBusy] = useState(false);
  const doRetagVault = async () => {
    setRetagBusy(true);
    try {
      const s = await api.retagVault();
      toast.success(
        `${s.stripped} AI tags removed · ${s.tagsRemoved} left the vocabulary · ${s.tagged} objects re-tagged`,
      );
      await qc.invalidateQueries({ queryKey: ["queueSummary"] });
    } catch (e) {
      toast.error(`Re-tag failed: ${String(e)}`);
    } finally {
      setRetagBusy(false);
    }
  };

  const setNotify = async (on: boolean) => {
    await api.updateSettings({ notifyJobFailures: on });
    await qc.invalidateQueries({ queryKey: ["settings"] });
  };

  useEffect(() => {
    const un = listen<DownloadProgress>("model-download-progress", (e) => {
      setProgress((prev) => ({
        ...prev,
        [`${e.payload.slot}:${e.payload.modelId}`]: e.payload,
      }));
      if (e.payload.done) void qc.invalidateQueries({ queryKey: ["slots"] });
    });
    return () => {
      void un.then((f) => f());
    };
  }, [qc]);

  const refetchSlots = () => qc.invalidateQueries({ queryKey: ["slots"] });

  // "Default" = the first model listed per slot (registry lists defaults first,
  // and installed_model() resolves in that order). Excludes fallbacks like
  // Moondream2. Bulk button scopes to the ones not already installed.
  const missingDefaults =
    slots.data?.flatMap((s) => (s.models[0] && !s.models[0].installed ? [{ slot: s.slot, model: s.models[0] }] : [])) ?? [];
  const missingSizeMb = missingDefaults.reduce((n, d) => n + d.model.sizeMb, 0);
  const serverMissing = !!status.data && !status.data.llamaServerInstalled;
  const serverProgress = progress["server:llama-server"] ?? null;
  // v0.28: a second runtime binary, independent of the first. Both are "server"
  // slot keys so they share the progress channel, but a Vault can have either one
  // without the other and the two must be reported separately.
  const whisperMissing = !!status.data && !status.data.whisperServerInstalled;
  const whisperProgress = progress["server:whisper-server"] ?? null;
  // Derived from the llama binary's name rather than hardcoded, so the .exe suffix
  // follows the platform the same way `config::WHISPER_SERVER_BIN` does in Rust.
  const whisperServerFilename = status.data?.serverFilename?.endsWith(".exe")
    ? "whisper-server.exe"
    : "whisper-server";
  const nothingToGet = missingDefaults.length === 0 && !serverMissing && !whisperMissing;
  // v0.28.2: what this button will actually fetch, in words.
  //
  // It used to read `${missingDefaults.length}${serverMissing ? " + server" : ""} · ${fmtMb(missingSizeMb)}`,
  // which on a Vault with every model already present and only the runtimes missing
  // rendered as **"Download all defaults (0 + server · 0 MB)"** — zero things, zero
  // megabytes, on the one control the error below tells you to press. Two separate
  // misreports: `missingSizeMb` sums `missingDefaults` only, so neither runtime
  // contributes a byte to it, and whisper-server was never named at all even though
  // `downloadAllDefaults` fetches it — the comment above literally asks for the two to
  // be reported separately. A size is printed only when one is known.
  const runtimesMissing = (serverMissing ? 1 : 0) + (whisperMissing ? 1 : 0);
  const fetchParts = [
    missingDefaults.length ? `${missingDefaults.length} model${missingDefaults.length === 1 ? "" : "s"}` : null,
    runtimesMissing ? `${runtimesMissing} runtime${runtimesMissing === 1 ? "" : "s"}` : null,
  ].filter(Boolean);
  const fetchLabel = `${fetchParts.join(" + ")}${missingSizeMb > 0 ? ` · ${fmtMb(missingSizeMb)}` : ""}`;
  // Disable moving the AI folder while anything is mid-download (bulk fetch or
  // any individual model/server download) — the move would race the write.
  const anyDownloading = bulkBusy || Object.values(progress).some((p) => !p.done);

  const downloadAllDefaults = async () => {
    setBulkBusy(true);
    // The llama-server binary underpins every slot — fetch it first so the models
    // have something to run on.
    if (serverMissing) {
      try {
        await api.downloadLlamaServer();
        await qc.invalidateQueries({ queryKey: ["modelStatus"] });
      } catch (e) {
        toast.error(`llama-server failed: ${String(e)}`);
      }
    }
    // v0.28: the transcription runtime, after llama-server and before the models.
    // Its size depends on the GPU and the spread is large: the CPU build is ~8 MB,
    // but the cuBLAS one bundles the CUDA runtime DLLs and is ~674 MB (measured
    // 2026-09-21 against b5130). On an NVIDIA machine this step plus the audio
    // slot's 574 MB model is a ~1.25 GB download, so it must not be described to
    // the user as small — see the card's own copy below.
    if (whisperMissing) {
      try {
        await api.downloadWhisperServer();
        await qc.invalidateQueries({ queryKey: ["modelStatus"] });
      } catch (e) {
        toast.error(`whisper-server failed: ${String(e)}`);
      }
    }
    // Sequential, not parallel — multi-GB files back-to-back saturate bandwidth
    // and disk far less painfully than four at once.
    for (const d of missingDefaults) {
      try {
        await api.downloadModel(d.slot, d.model.id);
      } catch (e) {
        toast.error(`${d.model.label} failed: ${String(e)}`);
      }
    }
    setBulkBusy(false);
    void refetchSlots();
    toast.success("Default models downloaded.");
  };

  return (
    <>
      <PageHeader
        title="AI models"
        description="All AI runs locally. Models are multi-GB files — downloads are manual, per-slot."
      />

      <AiStorageRow
        aiRootDir={status.data?.aiRootDir}
        hasOverride={!!settings.data?.aiDataDir}
        disabled={anyDownloading}
      />

      <div className="mb-4 flex flex-wrap items-center gap-3">
        <Button
          size="sm"
          onClick={() => void downloadAllDefaults()}
          disabled={bulkBusy || nothingToGet}
        >
          <Download />
          {bulkBusy
            ? "Downloading defaults…"
            : nothingToGet
              ? "All defaults installed"
              : `Download all defaults (${fetchLabel})`}
        </Button>
        {!nothingToGet && !bulkBusy && (
          <span className="text-xs text-muted-foreground">
            One default model per slot{runtimesMissing > 0 ? ` plus the ${[serverMissing ? "llama-server" : null, whisperMissing ? "whisper-server" : null].filter(Boolean).join(" and ")} runtime${runtimesMissing === 1 ? "" : "s"}` : ""} — fallbacks excluded.
          </span>
        )}
      </div>

      {typeof jobs.data === "number" && jobs.data > 0 && (
        <p className="m-0 mb-3 text-[12.5px] text-muted-foreground">
          <strong className="text-foreground">
            {jobs.data} enrichment job{jobs.data === 1 ? "" : "s"} pending
          </strong>{" "}
          — processed in the background while the app runs.
        </p>
      )}

      {serverMissing && (
        <div className={cn(settingsCard, "mb-3 border-destructive bg-danger-subtle text-[13px]")}>
          <div className="flex items-start gap-2">
            <TriangleAlert size={15} className="mt-px shrink-0 text-destructive" />
            <span>
              <code>{status.data?.serverFilename}</code> not found — all slots need it.{" "}
              {serverProgress && !serverProgress.done
                ? "Fetching it now…"
                : "Use “Download all defaults” above to fetch it automatically (or run "}
              {!(serverProgress && !serverProgress.done) && (
                <>
                  <code>pwsh scripts/fetch-llama-server.ps1</code>).
                </>
              )}
            </span>
          </div>
          {serverProgress && !serverProgress.done && (
            <div className="mt-2.5">
              <ProgressBar
                pct={serverProgress.total > 0 ? Math.min(100, Math.round((serverProgress.downloaded / serverProgress.total) * 100)) : null}
              />
              <Button
                variant="ghost"
                size="xs"
                className="mt-2 text-muted-foreground hover:text-destructive"
                onClick={() => void api.cancelDownload("server", "llama-server")}
              >
                <CircleStop /> Abort
              </Button>
            </div>
          )}
        </div>
      )}

      {/* v0.28 (ADR-0044): the audio slot's runtime. Deliberately NOT styled as a
          destructive alert the way the llama-server row above is — that binary is
          missing means every slot is dead, whereas this one missing means one
          optional feature is unavailable. Overstating it would put a red panel in
          front of every user who never records a voice memo. */}
      {whisperMissing && (
        <div className={cn(settingsCard, "mb-3 text-[13px]")}>
          <SectionHeading>Transcription runtime</SectionHeading>
          <p className="text-muted-foreground">
            <code>{whisperServerFilename}</code> is not installed. It is only needed to
            transcribe voice memos this desktop picked up from the phone — the phone
            transcribes what it records itself.
          </p>
          {/* The size range is stated because it is enormous and GPU-dependent: the
              CPU zip is ~8 MB, the cuBLAS one ~670 MB because it carries the CUDA
              runtime DLLs (measured against b5130, 2026-09-21). A user on an NVIDIA
              machine clicking this unprompted was starting a ~670 MB download with
              nothing on screen saying so, and then a 574 MB model after it. */}
          <p className="mt-1.5 text-muted-foreground">
            Roughly 670&nbsp;MB with an NVIDIA GPU, since that build includes the CUDA
            runtime; about 8&nbsp;MB without one. The transcription model is a further
            574&nbsp;MB.
          </p>
          {whisperProgress && !whisperProgress.done ? (
            <div className="mt-2.5">
              <ProgressBar
                pct={
                  whisperProgress.total > 0
                    ? Math.min(100, Math.round((whisperProgress.downloaded / whisperProgress.total) * 100))
                    : null
                }
              />
              <Button
                variant="ghost"
                size="xs"
                className="mt-2 text-muted-foreground hover:text-destructive"
                onClick={() => void api.cancelDownload("server", "whisper-server")}
              >
                <CircleStop /> Abort
              </Button>
            </div>
          ) : (
            <Button
              size="sm"
              className="mt-2.5"
              disabled={anyDownloading}
              onClick={() => {
                void (async () => {
                  try {
                    await api.downloadWhisperServer();
                    await qc.invalidateQueries({ queryKey: ["modelStatus"] });
                    toast.success("Transcription runtime installed.");
                  } catch (e) {
                    toast.error(`whisper-server failed: ${String(e)}`);
                  }
                })();
              }}
            >
              Download runtime
            </Button>
          )}
        </div>
      )}

      <div className="flex flex-col gap-3">
        {slots.data?.map((s) => (
          <div key={s.slot} className={settingsCard}>
            <SectionHeading>{SLOT_LABEL[s.slot] ?? s.slot}</SectionHeading>
            {s.models.map((m) => (
              <ModelRow
                key={m.id}
                slot={s.slot}
                model={m}
                progress={progress[`${s.slot}:${m.id}`] ?? null}
                onChanged={refetchSlots}
              />
            ))}
          </div>
        ))}

        {/* v0.30: the two controls that came with the Job queue page when it was
            deleted (D3). Both belong here rather than there: one is a preference,
            one is a destructive operation over the tag vocabulary. Neither is a
            readout, which is the whole test for what moved to Insights. */}

        {/* v0.30 (D4): explicitly NOT moved to the Background work panel. It is not a
            queue readout — it deletes every AI-applied tag and re-suggests them, so
            it sits beside the model configuration that produced those tags.
            v0.19.6: recovery for the tag pass corrected in that release. */}
        <div className={settingsCard}>
          <SectionHeading>Rebuild AI tags</SectionHeading>
          <p className="m-0 mb-2.5 text-xs text-muted-foreground">
            Deletes every tag Tesseract applied itself and suggests them again with the current
            model. Tags you typed by hand, and tags from an Obsidian import, are kept. Worth doing
            once after upgrading to v0.19.6 — an Object left holding two bad suggestions is
            otherwise never reconsidered.
          </p>
          <Button
            variant="outline"
            size="sm"
            disabled={retagBusy}
            onClick={() => void doRetagVault()}
          >
            <RefreshCw /> {retagBusy ? "Rebuilding…" : "Strip and rebuild AI tags"}
          </Button>
        </div>

        {/* A preference about an interruption, so Settings is the right home for it
            even though the thing it describes now lives on Insights. */}
        <div className={settingsCard}>
          <SectionHeading>Notify me when a job fails</SectionHeading>
          <p className="m-0 mb-2.5 text-xs text-muted-foreground">
            A system notification when background work gives up for good. Only fires when the window
            isn't showing — otherwise you get a toast instead, never both. Turning this off stops the
            interruption; the Insights badge stays either way, and Insights → Background work always
            has the reason.
          </p>
          <label className="flex items-center gap-2.5 text-[13px]">
            <Switch
              checked={settings.data?.notifyJobFailures ?? true}
              disabled={!settings.data}
              onCheckedChange={(checked) => void setNotify(checked)}
            />
            Notify on job failure
          </label>
        </div>
      </div>
    </>
  );
}

// Tailscale is the primary sync transport (ADR-0009), but the app only *detects* it —
// it can't install or sign you in (that needs your Tailscale account + an admin install).
// This walkthrough spells out that manual, one-time prerequisite and reflects the live
// detection state (tsAddr) so a connected user sees "done" instead of a to-do list.
function TailscaleWalkthrough({ tsAddr }: { tsAddr: string | null }) {
  const connected = !!tsAddr;
  const [open, setOpen] = useState(!connected); // collapsed once it's working

  const steps: { title: string; body: string; action?: { label: string; url: string } }[] = [
    {
      title: "Install Tailscale on this laptop",
      body: "It's a free personal VPN. Installing and signing in gives this laptop a stable 100.x address your phone can reach from any network.",
      action: { label: "Download for Windows", url: "https://tailscale.com/download/windows" },
    },
    {
      title: "Install it on your phone — same account",
      body: "Sign in with the SAME Tailscale account you used on the laptop. Both devices must be on one tailnet, or they can't see each other.",
      action: { label: "Get the mobile app", url: "https://tailscale.com/download" },
    },
    {
      title: "That's it",
      body: "Once both are signed in, this pane shows the laptop's Tailscale address and your phone can sync from anywhere — no firewall changes needed.",
    },
  ];

  return (
    <div className={cn(settingsCard, "mb-3.5 overflow-hidden p-0")}>
      <button
        onClick={() => setOpen((v) => !v)}
        className="flex w-full cursor-pointer items-center gap-2.5 border-none bg-transparent px-3.5 py-3 text-left"
      >
        <ShieldCheck size={16} className={cn("shrink-0", connected ? "text-success" : "text-muted-foreground")} />
        <span className="flex-1 text-[13px] font-semibold">
          Tailscale <span className="font-normal text-muted-foreground">— sync away from home</span>
        </span>
        <span
          className={cn(
            "rounded-full bg-secondary px-2 py-0.5 font-mono text-[11.5px] whitespace-nowrap",
            connected ? "text-success" : "text-warn",
          )}
        >
          {connected ? `Connected · ${tsAddr}` : "Not detected"}
        </span>
        <ChevronDown
          size={16}
          // Arbitrary `transition` rather than `transition-transform duration-150`:
          // Tailwind's default timing function is cubic-bezier(.4,0,.2,1), CSS's bare
          // `transition: transform 150ms` is `ease`. Same duration, different curve.
          className={cn("text-muted-foreground [transition:transform_150ms]", open && "rotate-180")}
        />
      </button>

      {open && (
        <div className="border-t border-border px-3.5 pt-0 pb-3.5">
          <p className="mt-3 mb-3.5 text-[12.5px] leading-[1.55] text-muted-foreground">
            The app can't set Tailscale up for you — it needs your Tailscale login. It's a one-time,
            two-device setup. On the same WiFi as the laptop, sync also works without it (local-network fallback).
          </p>
          <ol className="m-0 flex list-none flex-col gap-3 p-0">
            {steps.map((s, i) => {
              // First two steps are the install/sign-in actions; a detected address proves
              // both were done, so tick them once connected.
              const doneStep = connected && i < 2;
              return (
                <li key={i} className="flex gap-2.5">
                  <span
                    className={cn(
                      "grid size-[22px] shrink-0 place-items-center rounded-full bg-secondary text-[11.5px] font-semibold",
                      doneStep ? "text-success" : "text-foreground",
                    )}
                  >
                    {doneStep ? <Check size={13} /> : i + 1}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="text-[13px] font-medium">{s.title}</div>
                    <div className="mt-0.5 text-[12.5px] leading-[1.5] text-muted-foreground">{s.body}</div>
                    {s.action && (
                      <Button variant="outline" size="xs" className="mt-2" onClick={() => void openUrl(s.action!.url)}>
                        {s.action.label} <ExternalLink />
                      </Button>
                    )}
                  </div>
                </li>
              );
            })}
          </ol>
        </div>
      )}
    </div>
  );
}

// v0.21 (ADR-0032): one paired phone. Revoked rows stay listed on purpose — the
// list's job is to explain what happened to a device that stopped syncing, and a row
// that vanishes on revoke explains nothing.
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
  const disconnect = async () => {
    if (
      !(await confirmAction(
        `Disconnect “${device.name}”? It stops syncing immediately and has to scan a new pairing code to come back. Its notes stay on the phone.`,
        { okLabel: "Disconnect" },
      ))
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
    <div className={cn("group/row flex items-center gap-3 py-2", divider && "border-b border-border")}>
      {/* v0.27: the same glyph, in the same colour, as the Inbox pill's — the two
          surfaces answer one question and must not answer it differently. Revoked
          rows stay grey: the state below is history, not a link. */}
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
            className="h-7 text-[13px]"
          />
        ) : (
          <div
            className={cn("truncate text-[13px]", revoked && "text-muted-foreground line-through")}
            onDoubleClick={() => !revoked && setEditing(true)}
            title={revoked ? undefined : "Double-click to rename"}
          >
            {device.name}
          </div>
        )}
        <div className="text-[12px] text-muted-foreground">
          {device.platform} ·{" "}
          {revoked ? `revoked ${fmtWhen(device.revokedAt)}` : linkPhrase(link, device, now)}
          {!revoked && device.connected ? " · connected" : ""}
        </div>
      </div>
      {!revoked && !editing && (
        <div className="flex shrink-0 items-center gap-1.5">
          {/* Rename stays hover-only, exactly as before (the user asked to keep it).
              Disconnect is always visible (v0.30.3 D5): a control that appears only
              on hover is one most people never find, and this is the one they come
              to Settings looking for. */}
          <div className="opacity-0 transition-opacity group-hover/row:opacity-100 focus-within:opacity-100">
            <Button variant="outline" size="xs" disabled={busy} onClick={() => setEditing(true)}>
              Rename
            </Button>
          </div>
          <Button variant="outline" size="xs" disabled={busy} onClick={() => void disconnect()}>
            Disconnect
          </Button>
        </div>
      )}
    </div>
  );
}

function PhoneSyncSection() {
  const qc = useQueryClient();
  const settings = useSettings();
  // v0.27: the same hook the Inbox pill uses, so this pane inherits its 30s poll and
  // the two cannot sit on different snapshots of who is paired and connected.
  const devices = useDevices(!!settings.data?.serverEnabled);
  const serverStatus = useServerStatus(!!settings.data?.serverEnabled);
  // v0.21 D1: NOT a query. Every call mints a fresh Pairing Code and discards the
  // last, so a `useQuery` here would silently reissue on every refocus and remount —
  // and a QR permanently on screen is exactly what this release removes. It is
  // requested by an explicit click, and it expires.
  const [pairing, setPairing] = useState<api.PairingInfo | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [portDraft, setPortDraft] = useState<string>("");
  const [devicesDraft, setDevicesDraft] = useState<string>("");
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
      !(await confirmAction(
        `Disconnect all ${count} phones? They stop syncing immediately, and each has to scan a new pairing code to come back. Their notes stay on the phones.`,
        { okLabel: "Disconnect all" },
      ))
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
      setDevicesDraft("");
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
  const visibleIds = visibleDeviceIds(devices.data ?? [], cfg?.maxDevices ?? 0);
  const lastShownId = (devices.data ?? []).filter((d) => visibleIds.has(d.id)).at(-1)?.id;

  return (
    <>
      <PageHeader
        title="Phone sync"
        description="Lets a phone (v0.11+) pull changes from this Vault over Tailscale, or the local network as a fallback. Off by default — no exposure until you turn it on."
      />
      <label className="flex items-center gap-2.5 text-[13px]">
        <Switch
          checked={!!cfg?.serverEnabled}
          disabled={busy || !cfg}
          onCheckedChange={(checked) => void enable(checked)}
        />
        Enable Phone sync
      </label>
      {cfg?.serverEnabled && serverStatus.data && !serverStatus.data.running && serverStatus.data.error && (
        <p className="mt-1.5 mb-0 ml-11 text-[12px] text-destructive">
          Not listening yet: {withStop(serverStatus.data.error)} Retrying automatically; paired phones
          reconnect once it starts.
        </p>
      )}

      {cfg?.serverEnabled && (
        <>
          <div className={cn(settingsCard, "mt-3")}>
            <SectionHeading>
              Paired devices
              <span className="ml-2 rounded-full bg-secondary px-1.5 py-0.5 text-[11px] font-normal text-muted-foreground">
                {liveDevices.length} / {cfg.maxDevices}
              </span>
            </SectionHeading>

            {devices.data && devices.data.length > 0 ? (
              <div className="mt-1">
                {/* v0.30.3: at most `maxDevices` rows. Live phones always show;
                    disconnected ones fill what room is left, newest first, and the rest
                    fade out (`visibleDeviceIds`). A row that loses its slot collapses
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
                  <div className="mt-2.5 flex justify-end">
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
              <p className="mb-0 mt-1 text-[13px] text-muted-foreground">
                No devices yet. Show a pairing code below and scan it from the phone app.
              </p>
            )}

            <div className="mt-3.5 flex items-center gap-2 text-[13px]">
              <span className="text-muted-foreground">Maximum devices</span>
              <Input
                type="number"
                min={1}
                placeholder={String(cfg.maxDevices)}
                value={devicesDraft}
                onChange={(e) => setDevicesDraft(e.target.value)}
                className="h-8 w-20"
              />
              <Button
                variant="outline"
                size="sm"
                onClick={() => void applyMaxDevices()}
                disabled={busy || !devicesDraft}
              >
                Apply
              </Button>
              <span className="text-[12px] text-muted-foreground">
                Lowering this revokes nothing — it only refuses the next device.
              </span>
            </div>
          </div>

          <div className={cn(settingsCard, "mt-3")}>
            <SectionHeading>Pairing code</SectionHeading>
            <p className="mb-3 mt-1 text-[12.5px] leading-[1.55] text-muted-foreground">
              A code lasts two minutes and works once. Scanning it doesn&apos;t pair anything on
              its own — you&apos;ll be asked to approve the device here first.
            </p>

            {!pairing ? (
              <Button variant="outline" size="sm" onClick={() => void showCode()} disabled={busy || atCap}>
                <QrCode /> Show pairing code
              </Button>
            ) : (
              <div className="flex flex-wrap items-start gap-5">
                <div
                  className="size-[180px] shrink-0 overflow-hidden rounded-lg border border-border"
                  // qrcode renders the SVG at a fixed 240px (min_dimensions); force it
                  // to fill this 180px box — CSS width beats the width="240" attribute,
                  // and the SVG's viewBox keeps it square + crisp instead of clipping.
                  dangerouslySetInnerHTML={{
                    __html: pairing.qrSvg.replace("<svg", '<svg style="display:block;width:100%;height:100%"'),
                  }}
                />
                <div className="min-w-[220px] flex-1 text-xs leading-[1.7]">
                  <div className="text-[13px] font-medium">Expires in {secondsLeft}s</div>
                  {/* The code in plain text costs nothing: it is the same value, on the
                      same screen, for the same two minutes, and single-use either way —
                      anyone who can read this can already photograph the QR beside it.
                      It exists so `scripts/api-smoke.ps1` can pair without a phone. */}
                  <div className="mt-1 font-mono text-[11px] break-all select-all text-muted-foreground">
                    {pairing.code}
                  </div>
                  <div className="mt-1.5 font-mono">
                    <div>
                      <span className="text-muted-foreground">Tailscale </span>
                      {pairing.tsAddr ?? "(not detected — is Tailscale running?)"}
                    </div>
                    <div>
                      <span className="text-muted-foreground">Local network </span>
                      {pairing.lanAddr ?? (cfg.allowLanFallback ? "(not detected)" : "(turned off)")}
                    </div>
                    <div>
                      <span className="text-muted-foreground">Port </span>
                      {pairing.port}
                    </div>
                  </div>
                  <p className="mb-0 mt-2.5 text-muted-foreground">
                    Scan from the phone app&apos;s pairing screen. If Windows prompts for Firewall
                    access, allow it — otherwise the local-network fallback won&apos;t reach the app.
                  </p>
                  <Button variant="outline" size="sm" onClick={() => setPairing(null)} className="mt-3">
                    Hide
                  </Button>
                </div>
              </div>
            )}

            {atCap && !pairing && (
              <p className="mb-0 mt-2 text-[12.5px] text-warn">
                You&apos;re at the device limit. Disconnect a device above, or raise the maximum, before
                pairing another.
              </p>
            )}
          </div>

          <div className={cn(settingsCard, "mt-3")}>
            <SectionHeading>Local network fallback</SectionHeading>
            <label className="mt-1 flex items-start gap-2.5 text-[13px]">
              <Switch
                checked={cfg.allowLanFallback}
                disabled={busy}
                onCheckedChange={(checked) => void setLanFallback(checked)}
                className="mt-0.5"
              />
              <span className="text-[12.5px] leading-[1.55] text-muted-foreground">
                Lets your phone reach this Vault over your local Wi-Fi when Tailscale isn&apos;t
                running. <strong className="text-warn">That path is not encrypted</strong> — anyone
                who can intercept traffic on the same network can read what syncs and take a copy of
                the device&apos;s access token. Turning it off makes Tesseract listen on Tailscale
                only, so the port isn&apos;t present on your Wi-Fi at all.
              </span>
            </label>
            {!cfg.allowLanFallback && (
              <p className="mb-0 mt-2.5 text-[12.5px] text-muted-foreground">
                Tailscale must be running for phone sync to work at all while this is off.
              </p>
            )}
          </div>

          <div className={cn(settingsCard, "mt-3")}>
            <div className="mb-1 flex items-center gap-2 text-[13px]">
              <span className="text-muted-foreground">Port</span>
              <Input
                type="number"
                placeholder={String(cfg.serverPort)}
                value={portDraft}
                onChange={(e) => setPortDraft(e.target.value)}
                className="h-8 w-24"
              />
              <Button variant="outline" size="sm" onClick={() => void applyPort()} disabled={busy || !portDraft}>
                Apply
              </Button>
            </div>
            <TailscaleWalkthrough tsAddr={pairing?.tsAddr ?? null} />
          </div>
        </>
      )}

      {/* v0.19.7: the app has to be running for anything above to work at all. */}
      <StartupSection />
      <CloseToTrayPrompt open={trayPromptOpen} onOpenChange={setTrayPromptOpen} />
    </>
  );
}

function BackupSection() {
  const drives = useQuery({ queryKey: ["removableDrives"], queryFn: api.listRemovableDrives, refetchInterval: 5000 });
  const settings = useQuery({ queryKey: ["settings"], queryFn: api.getSettings });
  const qc = useQueryClient();
  const [selectedDrive, setSelectedDrive] = useState<string>("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<string | null>(null);
  const [retentionDraft, setRetentionDraft] = useState<string>("");

  const drive = selectedDrive || drives.data?.[0]?.mountPoint || "";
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
    setResult(null);
    try {
      const summary = await api.backupNow(drive);
      setResult(`Backed up to ${summary.path} (${summary.attachmentsCopied} attachment file(s), ${summary.pruned} old snapshot(s) pruned).`);
      await qc.invalidateQueries({ queryKey: ["snapshots", drive] });
    } catch (e) {
      setResult(`Backup failed: ${String(e)}`);
    } finally {
      setBusy(false);
    }
  };

  const applyRetention = async () => {
    const n = Number(retentionDraft);
    if (!Number.isInteger(n) || n < 1) return;
    await api.updateSettings({ backupRetention: n });
    await qc.invalidateQueries({ queryKey: ["settings"] });
  };

  return (
    <>
      <PageHeader
        title="Backup"
        description="Manual, one-click, offered whenever an external drive is plugged in — never automatic. Snapshots are timestamped folders you can copy anywhere."
      />
      {!drives.data?.length ? (
        <p className="m-0 flex items-center gap-1.5 text-[13px] text-muted-foreground">
          <HardDrive size={14} /> No removable drive detected.
        </p>
      ) : (
        <div className={settingsCard}>
          <div className="flex items-center gap-2 text-[13px]">
            <span className="text-muted-foreground">Drive</span>
            <Select value={drive} onValueChange={setSelectedDrive}>
              <SelectTrigger size="sm" aria-label="Backup drive">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {drives.data.map((d) => (
                  <SelectItem key={d.mountPoint} value={d.mountPoint}>
                    {d.name || d.mountPoint} ({d.mountPoint})
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Button variant="outline" size="sm" onClick={() => void runBackup()} disabled={busy}>
              {busy ? "Backing up…" : "Back up now"}
            </Button>
          </div>
          {result && <div className="mt-2.5 text-xs text-muted-foreground">{result}</div>}

          {!!snapshots.data?.length && (
            <table className="mt-3 w-full border-collapse text-xs">
              <thead>
                <tr className="text-left text-muted-foreground">
                  <th className="pb-1 font-medium">Snapshot</th>
                  <th className="pb-1 font-medium">Size</th>
                </tr>
              </thead>
              <tbody>
                {snapshots.data.map((s) => (
                  <tr key={s.path} className="border-t">
                    <td className="py-1.5">{s.name}</td>
                    <td className="py-1.5">{fmtMb(s.sizeBytes / (1024 * 1024))}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}

      <div className="mt-3 flex items-center gap-2 text-[13px]">
        <span className="text-muted-foreground">Keep last</span>
        <Input
          type="number"
          placeholder={String(settings.data?.backupRetention ?? 3)}
          value={retentionDraft}
          onChange={(e) => setRetentionDraft(e.target.value)}
          className="h-8 w-16"
        />
        <span className="text-muted-foreground">snapshots</span>
        <Button variant="outline" size="sm" onClick={() => void applyRetention()} disabled={!retentionDraft}>
          Apply
        </Button>
      </div>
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
      <PageHeader
        title="Import"
        description="Bring an existing Obsidian vault in — notes, folders (as Collections), tags, wikilinks, and image embeds. Your original vault is never modified; imported notes land unpinned for review in Insights."
      />
      <div className={settingsCard}>
        <Button size="sm" onClick={() => void pickAndImport()} disabled={busy}>
          <FolderInput /> {busy ? "Importing…" : "Import Obsidian Vault…"}
        </Button>

        {busy && (
          <div className="mt-3">
            <ProgressBar pct={pct} />
            <div className="mt-1.5 text-xs text-muted-foreground">
              {progress ? IMPORT_PHASE_LABEL[progress.phase] : "Starting…"}
              {progress && progress.total > 0 ? ` — ${progress.done} / ${progress.total}` : ""}
              {progress?.currentFile ? ` · ${progress.currentFile}` : ""}
            </div>
          </div>
        )}
      </div>

      <div className={cn(settingsCard, "mt-3")}>
        <SectionHeading className="mb-2">Frontmatter keys mapped to tags</SectionHeading>
        <div className="flex items-center gap-2">
          <Input
            type="text"
            placeholder={(settings.data?.importTagKeys ?? []).join(", ")}
            value={tagKeysDraft ?? (settings.data?.importTagKeys ?? []).join(", ")}
            onChange={(e) => setTagKeysDraft(e.target.value)}
            className="h-8 flex-1"
          />
          <Button
            variant="outline"
            size="sm"
            onClick={() => void applyTagKeys()}
            disabled={tagKeysBusy || tagKeysDraft === null}
          >
            Apply
          </Button>
        </div>
        <p className="mt-2 mb-0 text-xs text-muted-foreground">
          Frontmatter values under these keys become tags at import (e.g. group: [[hackerhut]]).
        </p>
      </div>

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
                  {summary.filesSkipped > 0 ? `, ${summary.filesSkipped} file(s) skipped` : ""}.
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
  useEffect(() => {
    void getVersion().then(setVersion);
  }, []);

  return (
    <div>
      <SectionHeading>About</SectionHeading>
      <p className="m-0 mb-4 text-[12.5px] text-muted-foreground">
        Tesseract{version ? ` v${version}` : ""} · desktop. Updates install in place — no
        need to uninstall the old version.
      </p>
      <Button
        variant="outline"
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
        <Download size={15} />
        {checking ? "Checking…" : "Check for updates"}
      </Button>
    </div>
  );
}

// --- Settings shell: left nav rail + a routed content pane ------------------

export type SettingsPage =
  | "appearance"
  | "keyboard"
  | "models"
  | "sync"
  | "backup"
  | "import"
  | "about";

export default function Settings({
  onNavigateToInsights,
  // v0.27: the Inbox pill links straight to Phone sync. Landing on Appearance and
  // asking the user to find the right pane is the trip to Settings the pill exists
  // to remove, not a shorter version of it.
  initialPage = "appearance",
}: {
  onNavigateToInsights?: () => void;
  initialPage?: SettingsPage;
}) {
  const [page, setPage] = useState<SettingsPage>(initialPage);
  const NAV: { id: SettingsPage; label: string; icon: typeof Palette; render: () => ReactNode }[] = [
    { id: "appearance", label: "Appearance", icon: Palette, render: () => <AppearanceSection /> },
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
      <nav className="flex w-[220px] shrink-0 flex-col gap-0.5 overflow-y-auto border-r border-border px-3 py-5">
        <h2 className="mx-2 mt-0 mb-2.5 text-[11px] font-semibold tracking-[0.06em] text-muted-foreground uppercase">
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
                "flex w-full cursor-pointer items-center gap-2.5 rounded-md border-none px-2.5 py-2 text-left text-[13.5px]",
                isActive
                  ? "bg-accent-subtle font-semibold text-accent-text"
                  : "bg-transparent font-medium text-foreground hover:bg-secondary",
              )}
            >
              <Icon size={16} strokeWidth={1.9} />
              {n.label}
            </button>
          );
        })}
      </nav>

      {/* Content pane owns its own scroll so the sidebar stays fixed. */}
      <div className="min-w-0 flex-1 overflow-y-auto">
        <main className="max-w-[860px] px-12 pt-8 pb-16">
          {active.render()}
        </main>
      </div>
    </div>
  );
}
