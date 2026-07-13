import { useEffect, useState, type CSSProperties } from "react";
import { listen } from "@tauri-apps/api/event";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Moon, Sun, Monitor, TriangleAlert, Check } from "lucide-react";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Switch } from "@/components/ui/switch";
import { applyThemePref, useThemePrefValue, type ThemePref } from "../lib/theme";
import * as api from "../lib/api";
import type { DownloadProgress, SlotModelInfo } from "../lib/api";

const SLOT_LABEL: Record<string, string> = {
  text: "Text embedding",
  generative: "Generative (naming · titles · tags)",
  captioning: "Image captioning",
  image: "Image embedding (SigLIP2 — image↔image similarity)",
};

// Shared card chrome (t3-style rounded surface, hairline border).
const cardStyle: CSSProperties = {
  border: "1px solid var(--border)",
  borderRadius: 14,
  padding: "12px 16px",
  background: "var(--card)",
};

const h2Style: CSSProperties = { fontSize: 15, margin: "24px 0 4px" };
const descStyle: CSSProperties = { color: "var(--muted-foreground)", fontSize: 13 };

function fmtMb(mb: number): string {
  return mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${mb} MB`;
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

  const downloading = busy && progress && !progress.done;
  const pct =
    progress && progress.total > 0
      ? Math.min(100, Math.round((progress.downloaded / progress.total) * 100))
      : null;

  const download = async () => {
    setBusy(true);
    setErr(null);
    try {
      await api.downloadModel(slot, model.id);
    } catch (e) {
      setErr(String(e));
    } finally {
      setBusy(false);
      onChanged();
    }
  };

  const remove = async () => {
    if (!window.confirm(`Delete ${model.label}?`)) return;
    await api.deleteModel(slot, model.id);
    onChanged();
  };

  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        gap: 10,
        padding: "6px 0",
        fontSize: 13,
      }}
    >
      <span style={{ flex: 1 }}>
        {model.label}
        <span style={{ color: "var(--muted-foreground)" }}> · {fmtMb(model.sizeMb)}</span>
        {err && <div style={{ color: "var(--destructive)", fontSize: 12 }}>{err}</div>}
      </span>
      {model.installed ? (
        <>
          <span style={{ color: "var(--success)", display: "inline-flex", alignItems: "center", gap: 4 }}>
            Ready <Check size={13} />
          </span>
          <button onClick={remove}>Delete</button>
        </>
      ) : downloading ? (
        <span style={{ color: "var(--muted-foreground)" }}>
          Downloading{pct != null ? ` ${pct}%` : "…"}
          <span> ({progress?.file})</span>
        </span>
      ) : (
        <button onClick={download} disabled={busy}>
          {busy ? "Starting…" : "Download"}
        </button>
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
    <section>
      <h2 style={h2Style}>Appearance</h2>
      <p style={descStyle}>System follows the Windows light/dark setting.</p>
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
    </section>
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

  const enable = async (enabled: boolean) => {
    setBusy(true);
    try {
      await api.updateSettings({ serverEnabled: enabled });
      await qc.invalidateQueries({ queryKey: ["settings"] });
      await qc.invalidateQueries({ queryKey: ["pairingInfo"] });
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
    <section>
      <h2 style={h2Style}>Phone sync</h2>
      <p style={descStyle}>
        Lets a phone (v0.11+) pull changes from this Vault over Tailscale, or the local
        network as a fallback. Off by default — no exposure until you turn it on.
      </p>

      <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13, marginBottom: 12 }}>
        <Switch
          checked={!!cfg?.serverEnabled}
          disabled={busy || !cfg}
          onCheckedChange={(checked) => void enable(checked)}
        />
        Enable Phone sync
      </label>

      {cfg?.serverEnabled && (
        <div style={cardStyle}>
          <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 12, fontSize: 13 }}>
            <span>Port</span>
            <input
              type="number"
              placeholder={String(cfg.serverPort)}
              value={portDraft}
              onChange={(e) => setPortDraft(e.target.value)}
              style={{ width: 90 }}
            />
            <button onClick={applyPort} disabled={busy || !portDraft}>Apply</button>
          </div>

          {pairing.data && (
            <div style={{ display: "flex", gap: 16, alignItems: "flex-start", flexWrap: "wrap" }}>
              <div
                style={{ width: 200, height: 200, flexShrink: 0 }}
                dangerouslySetInnerHTML={{ __html: pairing.data.qrSvg }}
              />
              <div style={{ fontSize: 12, fontFamily: "var(--font-mono)", lineHeight: 1.6, minWidth: 220 }}>
                <div>Tailscale: {pairing.data.tsAddr ?? "(not detected — is Tailscale running?)"}</div>
                <div>LAN: {pairing.data.lanAddr ?? "(not detected)"}</div>
                <div>Port: {pairing.data.port}</div>
                <div>Vault: {pairing.data.vaultId}</div>
                <div style={{ marginTop: 8, color: "var(--muted-foreground)" }}>
                  Scan from the phone app's pairing screen. If Windows prompts for
                  Firewall access when you enable this, allow it — otherwise the
                  local-network fallback won't reach the app.
                </div>
                <button onClick={() => void rePair()} style={{ marginTop: 8 }}>
                  Re-pair (rotates the token)
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </section>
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
    <section>
      <h2 style={h2Style}>Backup</h2>
      <p style={descStyle}>
        Manual, one-click, offered whenever an external drive is plugged in — never
        automatic. Snapshots are timestamped folders you can copy anywhere.
      </p>

      {!drives.data?.length ? (
        <p style={{ fontSize: 13, color: "var(--muted-foreground)" }}>No removable drive detected.</p>
      ) : (
        <div style={cardStyle}>
          <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 8, fontSize: 13 }}>
            <span>Drive</span>
            <select value={drive} onChange={(e) => setSelectedDrive(e.target.value)}>
              {drives.data.map((d) => (
                <option key={d.mountPoint} value={d.mountPoint}>
                  {d.name || d.mountPoint} ({d.mountPoint})
                </option>
              ))}
            </select>
            <button onClick={() => void runBackup()} disabled={busy}>
              {busy ? "Backing up…" : "Back up now"}
            </button>
          </div>
          {result && <div style={{ fontSize: 12, marginBottom: 8 }}>{result}</div>}

          {!!snapshots.data?.length && (
            <table style={{ fontSize: 12, width: "100%", borderCollapse: "collapse" }}>
              <thead>
                <tr style={{ textAlign: "left", color: "var(--muted-foreground)" }}>
                  <th>Snapshot</th>
                  <th>Size</th>
                </tr>
              </thead>
              <tbody>
                {snapshots.data.map((s) => (
                  <tr key={s.path}>
                    <td>{s.name}</td>
                    <td>{fmtMb(s.sizeBytes / (1024 * 1024))}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}

      <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 8, fontSize: 13 }}>
        <span>Keep last</span>
        <input
          type="number"
          placeholder={String(settings.data?.backupRetention ?? 3)}
          value={retentionDraft}
          onChange={(e) => setRetentionDraft(e.target.value)}
          style={{ width: 60 }}
        />
        <span>snapshots</span>
        <button onClick={() => void applyRetention()} disabled={!retentionDraft}>Apply</button>
      </div>
    </section>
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

  const hasFailed = summary.data?.some((r) => r.status === "failed" && r.count > 0);

  return (
    <section>
      <h2 style={h2Style}>Job queue</h2>
      {!summary.data?.length ? (
        <p style={{ fontSize: 13, color: "var(--muted-foreground)" }}>Nothing queued.</p>
      ) : (
        <table style={{ fontSize: 12, width: "100%", borderCollapse: "collapse", marginBottom: 8 }}>
          <thead>
            <tr style={{ textAlign: "left", color: "var(--muted-foreground)" }}>
              <th>Job type</th>
              <th>Status</th>
              <th>Count</th>
            </tr>
          </thead>
          <tbody>
            {summary.data.map((r) => (
              <tr key={`${r.jobType}:${r.status}`}>
                <td>{r.jobType}</td>
                <td>{r.status}</td>
                <td>{r.count}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {hasFailed && (
        <button onClick={() => void retry()} disabled={busy}>
          {busy ? "Retrying…" : "Retry failed jobs"}
        </button>
      )}
    </section>
  );
}

export default function Settings() {
  const qc = useQueryClient();
  const slots = useQuery({ queryKey: ["slots"], queryFn: api.listSlots });
  const status = useQuery({ queryKey: ["modelStatus"], queryFn: api.modelStatus });
  const jobs = useQuery({
    queryKey: ["pendingJobs"],
    queryFn: api.pendingJobsCount,
    refetchInterval: 3000,
  });
  const [progress, setProgress] = useState<Record<string, DownloadProgress>>({});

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

  return (
    <main style={{ maxWidth: 720, margin: "0 auto", padding: 24, overflowY: "auto", height: "100vh", boxSizing: "border-box" }}>
      <h1>Settings</h1>

      <AppearanceSection />

      <section>
        <h2 style={h2Style}>Model slots</h2>
        <p style={descStyle}>
          All AI runs locally. Models are multi-GB files — downloads are manual,
          per-slot, and land in the app's data folder (never inside your Vault).
          {typeof jobs.data === "number" && jobs.data > 0 && (
            <>
              {" "}
              <strong>{jobs.data} enrichment job{jobs.data === 1 ? "" : "s"} pending</strong>{" "}
              (processed in the background while the app runs).
            </>
          )}
        </p>

        {status.data && !status.data.llamaServerInstalled && (
          <p style={{ color: "var(--destructive)", fontSize: 13, display: "flex", alignItems: "center", gap: 6 }}>
            <TriangleAlert size={14} style={{ flexShrink: 0 }} />
            <span>
              Bundled <code>{status.data.serverFilename}</code> not found — run{" "}
              <code>pwsh scripts/fetch-llama-server.ps1</code> first (all slots need it).
            </span>
          </p>
        )}

        {slots.data?.map((s) => (
          <div key={s.slot} style={{ ...cardStyle, marginBottom: 12 }}>
            <h3 style={{ fontSize: 14, margin: "0 0 6px" }}>{SLOT_LABEL[s.slot] ?? s.slot}</h3>
            {s.models.map((m) => (
              <ModelRow
                key={m.id}
                slot={s.slot}
                model={m}
                progress={progress[`${s.slot}:${m.id}`] ?? null}
                onChanged={refetchSlots}
              />
            ))}
            <div style={{ fontSize: 11, color: "var(--muted-foreground)", marginTop: 6 }}>{s.dir}</div>
          </div>
        ))}

        <div style={{ ...cardStyle, opacity: 0.5 }}>
          <h3 style={{ fontSize: 14, margin: "0 0 6px" }}>Transcription (Whisper)</h3>
          <div style={{ fontSize: 13 }}>Coming in v0.12 with the mobile voice-memo pipeline.</div>
        </div>
      </section>

      <PhoneSyncSection />
      <BackupSection />
      <QueueInspectorSection />
    </main>
  );
}
