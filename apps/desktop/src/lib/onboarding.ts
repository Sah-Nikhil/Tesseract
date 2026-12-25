/**
 * v0.43: first run's answers, and what is done with them. Pure apart from `runSetup`, which is handed
 * everything it calls, so the rules about existing Vaults and failures have tests.
 */
import { DEFAULT_MEMO_CLEANUP, DEFAULT_SPEECH_LANGUAGES, type MemoCleanup } from "@tesseract/shared";
import type { ExistingVault, MainView, SettingsPatch, SetupEstimate } from "./api";

export type AiPlace = "vault" | "app" | "own";
/** The questions that have a default, so that answering one can be told from leaving it. */
export type Question = "languages" | "level" | "keepRunning" | "aiFolder";

export interface Answers {
  /** Board is the Inbox, Map the Graph. Nothing is preselected, so it is asked of everyone. */
  mainView: MainView | null;
  languages: string[];
  level: MemoCleanup;
  keepRunning: boolean;
  aiPlace: AiPlace;
  /** The folder picked for `own`. */
  ownAiDir: string | null;
  download: boolean;
  given: readonly Question[];
}

export const DEFAULT_ANSWERS: Answers = {
  mainView: null,
  languages: [...DEFAULT_SPEECH_LANGUAGES],
  level: DEFAULT_MEMO_CLEANUP,
  keepRunning: false,
  aiPlace: "vault",
  ownAiDir: null,
  download: true,
  given: [],
};

export function answer(a: Answers, question: Question, change: Partial<Answers>): Answers {
  return { ...a, ...change, given: a.given.includes(question) ? a.given : [...a.given, question] };
}

const inside = (folder: string, name: string) => {
  const sep = folder.includes("\\") ? "\\" : "/";
  return `${folder.replace(/[\\/]+$/, "")}${sep}${name}`;
};
const sameFolder = (a: string, b: string) => {
  const plain = (p: string) => p.replace(/[\\/]+/g, "/").replace(/\/$/, "").toLowerCase();
  return plain(a) === plain(b);
};

/** The answers as they will hold: on an existing Vault, a question nobody answered keeps what the
 *  Vault already has (ADR-0046, amended). */
export function effective(a: Answers, vaultPath: string, existing: ExistingVault | null): Answers {
  if (!existing) return a;
  const out = { ...a };
  if (!a.given.includes("languages")) out.languages = existing.speechLanguages ?? a.languages;
  if (!a.given.includes("level")) out.level = existing.memoCleanup;
  if (!a.given.includes("keepRunning")) out.keepRunning = existing.keepRunning;
  if (!a.given.includes("aiFolder")) {
    out.aiPlace =
      existing.aiDir === null ? "app" : sameFolder(existing.aiDir, inside(vaultPath, "ai")) ? "vault" : "own";
    out.ownAiDir = out.aiPlace === "own" ? existing.aiDir : null;
  }
  return out;
}

/** The AI folder on screen. `null` is an unpicked one of the user's own. */
export function aiFolder(a: Answers, vaultPath: string, appData: string): string | null {
  return a.aiPlace === "vault" ? inside(vaultPath, "ai") : a.aiPlace === "app" ? appData : a.ownAiDir;
}

/** What `choose_vault` is told. `null` leaves it to Rust: the app data folder for a new Vault, and
 *  the Vault's own for an existing one, so a deliberate "app data" there has to be named. */
export function aiDirArgument(a: Answers, vaultPath: string, existing: ExistingVault | null, appData: string): string | null {
  if (existing && !a.given.includes("aiFolder")) return null;
  if (!existing && a.aiPlace === "app") return null;
  return aiFolder(a, vaultPath, appData);
}

/** Settings to save once the Vault exists. */
export function settingsFor(a: Answers, existing: ExistingVault | null, hasTray: boolean): SettingsPatch {
  const send = (q: Question) => !existing || a.given.includes(q);
  return {
    ...(send("languages") && { speechLanguages: a.languages }),
    ...(send("level") && { memoCleanup: a.level }),
    ...(hasTray && {
      // `startMinimized` is consulted only at a login launch, so it is inert without one.
      ...(send("keepRunning") && { closeToTray: a.keepRunning, startMinimized: a.keepRunning }),
      // Asked here, whichever way it was left, so turning on Phone sync doesn't ask again (v0.19.7 D2b).
      closeToTrayPromptShown: true,
    }),
  };
}

/** What is known about the download into the chosen folder. `null` is where one-tap setup is not
 *  available, `loading` and `unknown` are no answer yet and none to be had. */
export type Estimate = SetupEstimate | null | "loading" | "unknown";

export const lacksRoom = (e: Estimate): boolean =>
  typeof e === "object" && e !== null && e.freeBytes !== null && e.freeBytes < e.neededBytes;

/** Whether there is a download to offer. Without an estimate there is: starting it checks again. */
export const canDownload = (e: Estimate): boolean => (typeof e === "string" ? true : e !== null && e.pending);

export interface SetupWork {
  /** The login entry, which belongs to the system (ADR-0026). Null where setup must not touch it. */
  autostart: { isEnabled: () => Promise<boolean>; enable: () => Promise<void>; disable: () => Promise<void> } | null;
  inspectVault: (path: string) => Promise<ExistingVault | null>;
  chooseVault: (path: string, aiDir: string | null, mainView: MainView | null) => Promise<unknown>;
  saveSettings: (patch: SettingsPatch) => Promise<unknown>;
  startDownload: (() => Promise<unknown>) | null;
}
export type SetupResult =
  | { ok: false; error: string }
  /** The Vault exists. `problems` are for a toast once the app is on screen. */
  | { ok: true; problems: string[] };

/**
 * Everything setup does, in order. Until the Vault exists a failure stops here, so that the person can
 * change an answer; after that the app opens whatever happens, because the Vault is made.
 */
export async function runSetup(
  work: SetupWork,
  answers: Answers,
  vaultPath: string,
  appData: string,
  hasTray: boolean,
): Promise<SetupResult> {
  const problems: string[] = [];
  // Looked at again, however recently the page did: a backup restored into the folder since then would
  // have its settings replaced by answers nobody gave.
  let existing: ExistingVault | null;
  try {
    existing = await work.inspectVault(vaultPath);
  } catch (e) {
    return { ok: false, error: `Couldn't read ${vaultPath}: ${String(e)}` };
  }
  // Before the Vault, so that its failure can still be answered by turning the switch off.
  let undoAutostart: (() => Promise<void>) | null = null;
  if (work.autostart && answers.given.includes("keepRunning")) {
    const { isEnabled, enable, disable } = work.autostart;
    const [change, undo] = answers.keepRunning ? [enable, disable] : [disable, enable];
    try {
      if ((await isEnabled()) !== answers.keepRunning) {
        await change();
        undoAutostart = undo;
      }
    } catch (e) {
      if (answers.keepRunning) {
        return { ok: false, error: `Couldn't set Tesseract to start when you log in: ${String(e)}. Turn the switch off to continue without it.` };
      }
      problems.push(`Couldn't stop Tesseract from starting when you log in: ${String(e)}`);
    }
  }
  try {
    await work.chooseVault(vaultPath, aiDirArgument(answers, vaultPath, existing, appData), answers.mainView);
  } catch (e) {
    // The next try may have the switch the other way.
    await undoAutostart?.().catch(() => {});
    return { ok: false, error: `Couldn't create your Vault in ${vaultPath}: ${String(e)}` };
  }
  try {
    await work.saveSettings(settingsFor(answers, existing, hasTray));
  } catch (e) {
    problems.push(`Couldn't save your setup choices: ${String(e)}`);
    // The languages decide what is downloaded, and they were not saved.
    return { ok: true, problems };
  }
  if (work.startDownload && answers.download) {
    try {
      await work.startDownload();
    } catch (e) {
      problems.push(`Couldn't start AI setup: ${String(e)}`);
    }
  }
  return { ok: true, problems };
}
