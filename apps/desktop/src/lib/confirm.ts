/**
 * v0.30.3 — the only way to ask "are you sure?" in this app.
 *
 * **Never `window.confirm`.** `tauri-plugin-dialog` replaces it in the WebView with an
 * *async* function, so it returns a Promise, and `if (!window.confirm(msg)) return;`
 * tests a Promise, which is always truthy. The guard never stopped anything: the
 * action ran at once, and the OS dialog appeared afterwards with a Cancel that did
 * nothing. Nine call sites had that shape, including Trash's "Permanently delete…? This
 * cannot be undone." Found 2026-09-24 while verifying v0.30.3's Disconnect on an
 * installed build: the confirm event never fired and the phone was cut off anyway.
 * It never showed in the browser mock, where `window.confirm` is the real synchronous one.
 *
 * **Never the dialog plugin's `confirm`/`ask`/`message` either** (2026-09-25). Those
 * are Windows' own grey message box: system font, yellow warning triangle, light theme
 * in dark mode. This file only queues the question; `components/ConfirmDialog.tsx`,
 * mounted once in `main.tsx`, draws it with the app's own AlertDialog. The plugin's
 * `open` (the folder picker) stays native on purpose.
 *
 * `scripts/lib/no-window-dialogs.test.ts` fails the suite if `window.confirm`,
 * `window.alert`, `window.prompt`, or the plugin's message boxes come back anywhere under
 * `apps/desktop/src`.
 */

export type ConfirmRequest = {
  /** The question, e.g. `Move “Groceries” to Trash?` */
  title: string;
  /** What happens next, when the title doesn't say it. One or two sentences. */
  description?: string;
  /** Names the action: "Move to Trash", never "OK". */
  okLabel: string;
  /** v0.31.15: the button that answers "no". Defaults to "Cancel"; "Wait" when the
   *  honest alternative is to let something finish first. */
  cancelLabel?: string;
  /**
   * Can't be taken back (permanent delete, disconnecting a phone). The button turns
   * red and Cancel holds the focus, so a stray Enter can't do it.
   */
  danger?: boolean;
};

/** v0.39: a question with a second, gentler action between Cancel and the main one (the
 *  Drawing editor's "Replace this drawing?" offers "Add as photo"). Cancel holds the focus. */
export type ChoiceRequest = ConfirmRequest & { altLabel: string };

/** `true` = the main action, `"alt"` = the second action, `false` = Cancel / Escape / close. */
export type ConfirmAnswer = boolean | "alt";

export type PendingConfirm = ConfirmRequest & { altLabel?: string; resolve: (answer: ConfirmAnswer) => void };

let queue: PendingConfirm[] = [];
const listeners = new Set<() => void>();

function emit() {
  for (const fn of listeners) fn();
}

/** Resolves true only when the user picks the action; Cancel, Escape and close give false. */
export function confirmAction(request: ConfirmRequest): Promise<boolean> {
  if (listeners.size === 0) {
    // No ConfirmDialog mounted: "no" is the only safe answer. Waiting would hang the
    // caller forever, and "yes" would run the action unasked.
    console.error("confirmAction: no ConfirmDialog is mounted", request.title);
    return Promise.resolve(false);
  }
  return new Promise((resolve) => {
    queue = [...queue, { ...request, resolve: (answer) => resolve(answer === true) }];
    emit();
  });
}

/** Like `confirmAction`, with a second action: resolves `"ok"`, `"alt"` or `"cancel"`. With no
 *  ConfirmDialog mounted it answers `"cancel"`, for the same reason. */
export function chooseAction(request: ChoiceRequest): Promise<"ok" | "alt" | "cancel"> {
  if (listeners.size === 0) {
    console.error("chooseAction: no ConfirmDialog is mounted", request.title);
    return Promise.resolve("cancel");
  }
  return new Promise((resolve) => {
    queue = [...queue, { ...request, resolve: (answer) => resolve(answer === "alt" ? "alt" : answer ? "ok" : "cancel") }];
    emit();
  });
}

/** For `ConfirmDialog`, through useSyncExternalStore. */
export function subscribeConfirm(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** The question on screen now; later ones wait their turn. */
export function currentConfirm(): PendingConfirm | null {
  return queue[0] ?? null;
}

/**
 * Answers `request` if it is still the one on screen. Keyed by identity because
 * Radix fires its close after the action's click: without the check, that close would
 * answer the *next* queued question with "no".
 */
export function settleConfirm(request: PendingConfirm, answer: ConfirmAnswer): void {
  if (queue[0] !== request) return;
  queue = queue.slice(1);
  request.resolve(answer);
  emit();
}
