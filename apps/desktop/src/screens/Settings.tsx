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
  ListChecks,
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
import { useSetAiDataDir } from "../lib/queries";
// v0.16: PageHeader/cardStyle live in their own module so KeyboardSection (and any
// future section big enough to warrant its own file) can use them without a cycle.
import { PageHeader, cardStyle } from "../components/settings-ui";
import KeyboardSection from "../components/KeyboardSection";
import StartupSection from "../components/StartupSection";
import CloseToTrayPrompt from "../components/CloseToTrayPrompt";
import { supportsCloseToTray } from "../lib/platform";
import * as api from "../lib/api";
import type { DownloadProgress, SlotModelInfo } from "../lib/api";
import type { ImportProgress, ImportSummary } from "@tesseract/shared";

const SLOT_LABEL: Record<string, string> = {
  text: "Text embedding",
  generative: "Generative (naming · titles · tags)",
  captioning: "Image captioning",
  image: "Image embedding (SigLIP2 — image↔image similarity)",
};

function fmtMb(mb: number): string {
  return mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${mb} MB`;
}

// Thin determinate progress bar on tokens (no shadcn primitive for this yet).
function ProgressBar({ pct }: { pct: number | null }) {
  return (
    <div
      style={{
        height: 6,
        borderRadius: 999,
        background: "var(--secondary)",
        overflow: "hidden",
      }}
    >
      <div
        // Indeterminate (unknown total): animate-pulse so it reads as "working".
        className={pct == null ? "animate-pulse" : undefined}
        style={{
          height: "100%",
          width: pct == null ? "35%" : `${pct}%`,
          borderRadius: 999,
          background: "var(--accent-text, var(--primary))",
          transition: "width 200ms ease",
        }}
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
    if (!window.confirm(`Delete ${model.label}?`)) return;
    await api.deleteModel(slot, model.id);
    onChanged();
  };

  return (
    <div style={{ padding: "8px 0", fontSize: 13, borderTop: "1px solid var(--border)" }}>
      <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
        <span style={{ flex: 1, minWidth: 0 }}>
          {model.label}
          <span style={{ color: "var(--muted-foreground)" }}> · {fmtMb(model.sizeMb)}</span>
          {err && <div style={{ color: "var(--destructive)", fontSize: 12 }}>{err}</div>}
        </span>
        {model.installed ? (
          <>
            <span style={{ color: "var(--success)", display: "inline-flex", alignItems: "center", gap: 4, fontSize: 12 }}>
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
          <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
            <span style={{ color: "var(--muted-foreground)", fontSize: 12, whiteSpace: "nowrap" }}>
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
        <div style={{ marginTop: 8 }}>
          <ProgressBar pct={pct} />
          <div
            style={{
              fontSize: 11,
              color: "var(--muted-foreground)",
              marginTop: 4,
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
          >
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

  return (
    <div style={{ ...cardStyle, marginTop: 16 }}>
      <label style={{ display: "flex", alignItems: "center", gap: 10, fontSize: 13 }}>
        <Switch
          checked={cfg?.fetchLinkPreviews ?? true}
          disabled={!cfg}
          onCheckedChange={(c) => void set(c)}
        />
        Fetch link previews automatically
      </label>
      <p style={{ margin: "8px 0 0", fontSize: 12, color: "var(--muted-foreground)" }}>
        When you paste a link, fetch that page once to store its title and thumbnail
        locally — the card then renders offline. This is a request to the site you
        pasted. Turn it off and bookmarks stay plain URLs until you right-click one
        and choose <strong>Fetch preview</strong>; turning it back on picks up
        everything pasted in the meantime.
      </p>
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
    <div style={{ ...cardStyle, marginTop: 16 }}>
      <label style={{ display: "flex", alignItems: "center", gap: 10, fontSize: 13 }}>
        <Switch
          checked={cfg?.suggestTagsForFiled ?? true}
          disabled={!cfg}
          onCheckedChange={(c) => void set(c)}
        />
        Suggest tags for objects you filed yourself
      </label>
      <p style={{ margin: "8px 0 0", fontSize: 12, color: "var(--muted-foreground)" }}>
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
      !window.confirm(
        `Move AI models to ${dir}? Any already-downloaded models are moved there — nothing needs re-downloading.`,
      )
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
    if (!window.confirm("Reset AI storage to the default app data folder? Existing models will be moved there."))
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
    <div style={{ ...cardStyle, marginBottom: 16 }}>
      <h3 style={{ fontSize: 13, fontWeight: 600, margin: "0 0 6px", display: "flex", alignItems: "center", gap: 6 }}>
        <HardDrive size={14} /> AI storage location
      </h3>
      <div
        style={{
          fontSize: 12.5,
          color: "var(--muted-foreground)",
          fontFamily: "var(--font-mono)",
          wordBreak: "break-all",
        }}
      >
        {aiRootDir ?? "…"}
      </div>
      <div style={{ display: "flex", gap: 8, marginTop: 10, flexWrap: "wrap" }}>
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

  useEffect(() => {
    const un = listen<DownloadProgress>("model-download-progress", (e) => {
      setProgress((prev) => ({
        ...prev,
        [`${e.payload.slot}:${e.payload.modelId}`]: e.payload,
      }));
      if (e.payload.done) qc.invalidateQueries({ queryKey: ["slots"] });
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
  const nothingToGet = missingDefaults.length === 0 && !serverMissing;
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
    refetchSlots();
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

      <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 16, flexWrap: "wrap" }}>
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
              : `Download all defaults (${missingDefaults.length}${serverMissing ? " + server" : ""} · ${fmtMb(missingSizeMb)})`}
        </Button>
        {!nothingToGet && !bulkBusy && (
          <span style={{ fontSize: 12, color: "var(--muted-foreground)" }}>
            One default model per slot{serverMissing ? " plus the llama-server runtime" : ""} — fallbacks excluded.
          </span>
        )}
      </div>

      {typeof jobs.data === "number" && jobs.data > 0 && (
        <p style={{ fontSize: 12.5, color: "var(--muted-foreground)", margin: "0 0 12px" }}>
          <strong style={{ color: "var(--foreground)" }}>
            {jobs.data} enrichment job{jobs.data === 1 ? "" : "s"} pending
          </strong>{" "}
          — processed in the background while the app runs.
        </p>
      )}

      {serverMissing && (
        <div
          style={{
            ...cardStyle,
            background: "var(--danger-subtle)",
            borderColor: "var(--destructive)",
            marginBottom: 12,
            fontSize: 13,
          }}
        >
          <div style={{ display: "flex", gap: 8, alignItems: "flex-start" }}>
            <TriangleAlert size={15} style={{ flexShrink: 0, color: "var(--destructive)", marginTop: 1 }} />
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
            <div style={{ marginTop: 10 }}>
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

      <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        {slots.data?.map((s) => (
          <div key={s.slot} style={cardStyle}>
            <h3 style={{ fontSize: 13, fontWeight: 600, margin: "0 0 4px" }}>
              {SLOT_LABEL[s.slot] ?? s.slot}
            </h3>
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

        {/* Transcription runs on the phone (whisper.rn), not the desktop — the
            desktop only receives finished transcripts, so there's nothing to
            download here. Informational card, not a disabled/"coming soon" one. */}
        <div style={cardStyle}>
          <h3 style={{ fontSize: 13, fontWeight: 600, margin: "0 0 6px", display: "flex", alignItems: "center", gap: 6 }}>
            <Smartphone size={14} /> Transcription (Whisper) — runs on your phone
          </h3>
          <div style={{ fontSize: 13, color: "var(--muted-foreground)", lineHeight: 1.55 }}>
            Voice memos are transcribed on-device by the mobile app (Whisper large-v3-turbo) as part
            of the voice-memo pipeline. The desktop receives finished transcripts over Phone sync, so
            there is no transcription model to download here — manage it from the phone app instead.
          </div>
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
    <div style={{ ...cardStyle, marginBottom: 14, padding: 0, overflow: "hidden" }}>
      <button
        onClick={() => setOpen((v) => !v)}
        style={{
          display: "flex",
          alignItems: "center",
          gap: 10,
          width: "100%",
          padding: "12px 14px",
          border: "none",
          background: "transparent",
          cursor: "pointer",
          textAlign: "left",
        }}
      >
        <ShieldCheck size={16} style={{ flexShrink: 0, color: connected ? "var(--success)" : "var(--muted-foreground)" }} />
        <span style={{ fontSize: 13, fontWeight: 600, flex: 1 }}>
          Tailscale <span style={{ fontWeight: 400, color: "var(--muted-foreground)" }}>— sync away from home</span>
        </span>
        <span
          style={{
            fontSize: 11.5,
            fontFamily: "var(--font-mono)",
            padding: "2px 8px",
            borderRadius: 999,
            background: "var(--secondary)",
            color: connected ? "var(--success)" : "var(--warn)",
            whiteSpace: "nowrap",
          }}
        >
          {connected ? `Connected · ${tsAddr}` : "Not detected"}
        </span>
        <ChevronDown
          size={16}
          style={{ color: "var(--muted-foreground)", transition: "transform 150ms", transform: open ? "rotate(180deg)" : "none" }}
        />
      </button>

      {open && (
        <div style={{ padding: "0 14px 14px", borderTop: "1px solid var(--border)" }}>
          <p style={{ fontSize: 12.5, color: "var(--muted-foreground)", lineHeight: 1.55, margin: "12px 0 14px" }}>
            The app can't set Tailscale up for you — it needs your Tailscale login. It's a one-time,
            two-device setup. On the same WiFi as the laptop, sync also works without it (local-network fallback).
          </p>
          <ol style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", flexDirection: "column", gap: 12 }}>
            {steps.map((s, i) => {
              // First two steps are the install/sign-in actions; a detected address proves
              // both were done, so tick them once connected.
              const doneStep = connected && i < 2;
              return (
                <li key={i} style={{ display: "flex", gap: 10 }}>
                  <span
                    style={{
                      flexShrink: 0,
                      width: 22,
                      height: 22,
                      borderRadius: 999,
                      display: "grid",
                      placeItems: "center",
                      fontSize: 11.5,
                      fontWeight: 600,
                      background: "var(--secondary)",
                      color: doneStep ? "var(--success)" : "var(--foreground)",
                    }}
                  >
                    {doneStep ? <Check size={13} /> : i + 1}
                  </span>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 13, fontWeight: 500 }}>{s.title}</div>
                    <div style={{ fontSize: 12.5, color: "var(--muted-foreground)", lineHeight: 1.5, margin: "2px 0 0" }}>{s.body}</div>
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

function PhoneSyncSection() {
  const qc = useQueryClient();
  const settings = useQuery({ queryKey: ["settings"], queryFn: api.getSettings });
  const pairing = useQuery({
    queryKey: ["pairingInfo"],
    queryFn: api.pairingInfo,
    enabled: !!settings.data?.serverEnabled,
  });
  const [portDraft, setPortDraft] = useState<string>("");
  const [busy, setBusy] = useState(false);
  // v0.19.7 D2b: asked at most once, on the *transition* into Phone sync being on.
  const [trayPromptOpen, setTrayPromptOpen] = useState(false);

  const enable = async (enabled: boolean) => {
    setBusy(true);
    try {
      // `updateSettings` returns the written config, so the decision below reads the
      // post-write state rather than racing the query invalidation underneath it.
      const cfg = await api.updateSettings({ serverEnabled: enabled });
      await qc.invalidateQueries({ queryKey: ["settings"] });
      await qc.invalidateQueries({ queryKey: ["pairingInfo"] });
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
    } finally {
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
      await qc.invalidateQueries({ queryKey: ["pairingInfo"] });
    } finally {
      setBusy(false);
    }
  };

  const rePair = async () => {
    if (!window.confirm("Rotate the pairing token? Any already-paired phone will need to scan the QR code again.")) return;
    await api.rotateToken();
    await qc.invalidateQueries({ queryKey: ["pairingInfo"] });
  };

  const cfg = settings.data;

  return (
    <>
      <PageHeader
        title="Phone sync"
        description="Lets a phone (v0.11+) pull changes from this Vault over Tailscale, or the local network as a fallback. Off by default — no exposure until you turn it on."
      />
      <label style={{ display: "flex", alignItems: "center", gap: 10, fontSize: 13 }}>
        <Switch
          checked={!!cfg?.serverEnabled}
          disabled={busy || !cfg}
          onCheckedChange={(checked) => void enable(checked)}
        />
        Enable Phone sync
      </label>

      {cfg?.serverEnabled && (
        <div style={{ ...cardStyle, marginTop: 12 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 14, fontSize: 13 }}>
            <span style={{ color: "var(--muted-foreground)" }}>Port</span>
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

          <TailscaleWalkthrough tsAddr={pairing.data?.tsAddr ?? null} />

          {pairing.data && (
            <div style={{ display: "flex", gap: 20, alignItems: "flex-start", flexWrap: "wrap" }}>
              <div
                style={{
                  width: 180,
                  height: 180,
                  flexShrink: 0,
                  borderRadius: 8,
                  overflow: "hidden",
                  border: "1px solid var(--border)",
                }}
                // qrcode renders the SVG at a fixed 240px (min_dimensions); force it
                // to fill this 180px box — CSS width beats the width="240" attribute,
                // and the SVG's viewBox keeps it square + crisp instead of clipping.
                dangerouslySetInnerHTML={{
                  __html: pairing.data.qrSvg.replace("<svg", '<svg style="display:block;width:100%;height:100%"'),
                }}
              />
              <div style={{ fontSize: 12, lineHeight: 1.7, minWidth: 220, flex: 1 }}>
                <div style={{ fontFamily: "var(--font-mono)" }}>
                  <div>
                    <span style={{ color: "var(--muted-foreground)" }}>Tailscale </span>
                    {pairing.data.tsAddr ?? "(not detected — is Tailscale running?)"}
                  </div>
                  <div>
                    <span style={{ color: "var(--muted-foreground)" }}>LAN </span>
                    {pairing.data.lanAddr ?? "(not detected)"}
                  </div>
                  <div>
                    <span style={{ color: "var(--muted-foreground)" }}>Port </span>
                    {pairing.data.port}
                  </div>
                  <div>
                    <span style={{ color: "var(--muted-foreground)" }}>Vault </span>
                    {pairing.data.vaultId}
                  </div>
                </div>
                <p style={{ margin: "10px 0 0", color: "var(--muted-foreground)" }}>
                  Scan from the phone app's pairing screen. If Windows prompts for Firewall access
                  when you enable this, allow it — otherwise the local-network fallback won't reach
                  the app.
                </p>
                <Button variant="outline" size="sm" onClick={() => void rePair()} className="mt-3">
                  <QrCode /> Re-pair (rotates the token)
                </Button>
              </div>
            </div>
          )}
        </div>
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
        <p style={{ fontSize: 13, color: "var(--muted-foreground)", margin: 0, display: "flex", alignItems: "center", gap: 6 }}>
          <HardDrive size={14} /> No removable drive detected.
        </p>
      ) : (
        <div style={cardStyle}>
          <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13 }}>
            <span style={{ color: "var(--muted-foreground)" }}>Drive</span>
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
          {result && <div style={{ fontSize: 12, marginTop: 10, color: "var(--muted-foreground)" }}>{result}</div>}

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

      <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 12, fontSize: 13 }}>
        <span style={{ color: "var(--muted-foreground)" }}>Keep last</span>
        <Input
          type="number"
          placeholder={String(settings.data?.backupRetention ?? 3)}
          value={retentionDraft}
          onChange={(e) => setRetentionDraft(e.target.value)}
          className="h-8 w-16"
        />
        <span style={{ color: "var(--muted-foreground)" }}>snapshots</span>
        <Button variant="outline" size="sm" onClick={() => void applyRetention()} disabled={!retentionDraft}>
          Apply
        </Button>
      </div>
    </>
  );
}

function QueueInspectorSection() {
  const qc = useQueryClient();
  const summary = useQuery({ queryKey: ["queueSummary"], queryFn: api.queueSummary, refetchInterval: 5000 });
  const [busy, setBusy] = useState(false);

  const retry = async () => {
    setBusy(true);
    try {
      await api.retryFailedJobs();
      await qc.invalidateQueries({ queryKey: ["queueSummary"] });
    } finally {
      setBusy(false);
    }
  };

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

  const hasFailed = summary.data?.some((r) => r.status === "failed" && r.count > 0);

  return (
    <>
      <PageHeader
        title="Job queue"
        description="Background enrichment work (embeddings, titles, captions) queued for this Vault."
      />
      {!summary.data?.length ? (
        <p style={{ fontSize: 13, color: "var(--muted-foreground)", margin: 0 }}>Nothing queued.</p>
      ) : (
        <div style={cardStyle}>
          <table className="w-full border-collapse text-xs">
            <thead>
              <tr className="text-left text-muted-foreground">
                <th className="pb-1 font-medium">Job type</th>
                <th className="pb-1 font-medium">Status</th>
                <th className="pb-1 font-medium">Count</th>
              </tr>
            </thead>
            <tbody>
              {summary.data.map((r) => (
                <tr key={`${r.jobType}:${r.status}`} className="border-t">
                  <td className="py-1.5">{r.jobType}</td>
                  <td className="py-1.5">{r.status}</td>
                  <td className="py-1.5">{r.count}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {hasFailed && (
            <Button variant="outline" size="sm" onClick={() => void retry()} disabled={busy} className="mt-3">
              <RefreshCw /> {busy ? "Retrying…" : "Retry failed jobs"}
            </Button>
          )}
        </div>
      )}

      {/* v0.19.6: recovery for the tag pass corrected in this release. Destructive to
          AI-applied tags only, so it lives behind its own confirm rather than in the
          normal Sync path. */}
      <div style={{ ...cardStyle, marginTop: 12 }}>
        <h3 style={{ fontSize: 13, fontWeight: 600, margin: "0 0 4px" }}>Rebuild AI tags</h3>
        <p style={{ fontSize: 12, color: "var(--muted-foreground)", margin: "0 0 10px" }}>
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
      <div style={cardStyle}>
        <Button size="sm" onClick={() => void pickAndImport()} disabled={busy}>
          <FolderInput /> {busy ? "Importing…" : "Import Obsidian Vault…"}
        </Button>

        {busy && (
          <div style={{ marginTop: 12 }}>
            <ProgressBar pct={pct} />
            <div style={{ fontSize: 12, color: "var(--muted-foreground)", marginTop: 6 }}>
              {progress ? IMPORT_PHASE_LABEL[progress.phase] : "Starting…"}
              {progress && progress.total > 0 ? ` — ${progress.done} / ${progress.total}` : ""}
              {progress?.currentFile ? ` · ${progress.currentFile}` : ""}
            </div>
          </div>
        )}
      </div>

      <div style={{ ...cardStyle, marginTop: 12 }}>
        <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 8 }}>Frontmatter keys mapped to tags</div>
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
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
        <p style={{ fontSize: 12, color: "var(--muted-foreground)", margin: "8px 0 0" }}>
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
      <h3 style={{ fontSize: 13, fontWeight: 600, margin: "0 0 4px" }}>About</h3>
      <p style={{ fontSize: 12.5, color: "var(--muted-foreground)", margin: "0 0 16px" }}>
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

type SettingsPage =
  | "appearance"
  | "keyboard"
  | "models"
  | "sync"
  | "backup"
  | "queue"
  | "import"
  | "about";

export default function Settings({ onNavigateToInsights }: { onNavigateToInsights?: () => void }) {
  const [page, setPage] = useState<SettingsPage>("appearance");
  const NAV: { id: SettingsPage; label: string; icon: typeof Palette; render: () => ReactNode }[] = [
    { id: "appearance", label: "Appearance", icon: Palette, render: () => <AppearanceSection /> },
    { id: "keyboard", label: "Keyboard", icon: Keyboard, render: () => <KeyboardSection /> },
    { id: "models", label: "AI models", icon: Boxes, render: () => <ModelsSection /> },
    { id: "sync", label: "Phone sync", icon: Smartphone, render: () => <PhoneSyncSection /> },
    { id: "backup", label: "Backup", icon: Archive, render: () => <BackupSection /> },
    { id: "queue", label: "Job queue", icon: ListChecks, render: () => <QueueInspectorSection /> },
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
    <div style={{ display: "flex", height: "100vh", minWidth: 0 }}>
      {/* Settings-local sidebar — distinct from the app's icon rail. */}
      <nav
        style={{
          width: 220,
          flexShrink: 0,
          borderRight: "1px solid var(--border)",
          padding: "20px 12px",
          display: "flex",
          flexDirection: "column",
          gap: 2,
          overflowY: "auto",
        }}
      >
        <h2
          style={{
            fontSize: 11,
            fontWeight: 600,
            textTransform: "uppercase",
            letterSpacing: "0.06em",
            color: "var(--muted-foreground)",
            margin: "0 8px 10px",
          }}
        >
          Settings
        </h2>
        {NAV.map((n) => {
          const Icon = n.icon;
          const isActive = n.id === page;
          return (
            <button
              key={n.id}
              onClick={() => setPage(n.id)}
              style={{
                display: "flex",
                alignItems: "center",
                gap: 10,
                width: "100%",
                textAlign: "left",
                padding: "8px 10px",
                borderRadius: "calc(var(--radius) - 2px)",
                border: "none",
                cursor: "pointer",
                fontSize: 13.5,
                fontWeight: isActive ? 600 : 500,
                background: isActive ? "var(--accent-subtle)" : "transparent",
                color: isActive ? "var(--accent-text)" : "var(--foreground)",
              }}
              onMouseEnter={(e) => {
                if (!isActive) e.currentTarget.style.background = "var(--secondary)";
              }}
              onMouseLeave={(e) => {
                if (!isActive) e.currentTarget.style.background = "transparent";
              }}
            >
              <Icon size={16} strokeWidth={1.9} />
              {n.label}
            </button>
          );
        })}
      </nav>

      {/* Content pane owns its own scroll so the sidebar stays fixed. */}
      <div style={{ flex: 1, minWidth: 0, overflowY: "auto" }}>
        <main style={{ padding: "32px 48px 64px", maxWidth: 860, boxSizing: "border-box" }}>
          {active.render()}
        </main>
      </div>
    </div>
  );
}
