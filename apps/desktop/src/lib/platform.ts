// v0.19.7 — which OS is this webview running on?
//
// Read off the user-agent rather than pulling in `@tauri-apps/plugin-os`: the only
// question anything here asks is "macOS or not", the answer never changes for the
// life of the process, and the plugin would cost a Rust dependency, a capability
// entry and an async round trip to learn a constant. WebView2 always reports
// `Windows NT`; WKWebView always reports `Macintosh; Intel Mac OS X`.
//
// If a second platform question ever comes up — anything needing the *version*, or
// Linux vs BSD — swap this for the plugin rather than growing the sniffing.
export const isMacOS = /Macintosh|Mac OS X/.test(navigator.userAgent);

// D11: the autostart switch is inert in a dev build. Flipping it during
// `bun run dev` would write a Run key pointing at `target\debug\desktop.exe`, which
// then launches a dev build every login against whatever Vault `config.json` names —
// and uninstalling the real app wouldn't remove it. The Rust side refuses too
// (`tray::self_heal_autostart` is a no-op under `debug_assertions`); this is what
// makes the refusal legible instead of a switch that silently does nothing.
export const isDevBuild = import.meta.env.DEV;

// D17: `close_to_tray` is a Windows-only control.
//
// On macOS, ✕ leaving the app running *is* the platform default — the Dock icon
// stays and ⌘Q is the real quit — so a switch offering that behaviour would be
// explaining the operating system to its own users, and D4's "it's still running"
// notification would be noise. Phase 3 gives macOS a menu bar item instead; until
// then the row is not rendered there rather than shipping a switch whose label is
// wrong on half the platforms it appears on.
export const supportsCloseToTray = !isMacOS;

// One-tap AI setup is Windows-only: macOS has no verified runtime installer yet. Rust
// is the authority (`AiSetupStatus.supported`, `cfg!(windows)`); this constant only
// picks first run's wording before that status can be asked for.
export const supportsOneTapAiSetup = !isMacOS;
