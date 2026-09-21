import React from "react";
import ReactDOM from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import App from "./App";
import "./styles/global.css";
import { applyThemePref, getThemePref } from "./lib/theme";
import { suppressNativeContextMenu } from "./lib/native-menu";
import { installTauriMock } from "./mock/tauri";

// Outside Tauri — `bun run dev` in a plain browser, which is where the visual specs
// run — stand the whole bridge up against the fixture Vault. First statement in the
// file: `invoke` is called from module scope in places and from the first effect
// everywhere else, so anything later is a race.
//
// A RUNTIME check, not a build flag. A flag would mean the browser build and the
// Tauri build are different bundles, and a visual test could then pass against code
// that never ships. The cost is that the mock is in the shipped bundle; it is a few
// KB of data that nothing can reach, and it buys a test that exercises the real one.
if (!("__TAURI_INTERNALS__" in window)) installTauriMock();

// Re-apply the boot theme (index.html already set the class pre-bundle) so the
// matchMedia listener + subscriber state are wired.
applyThemePref(getThemePref());

// App-wide, before the first render: only our own context menus ever open.
suppressNativeContextMenu();

const queryClient = new QueryClient();

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <QueryClientProvider client={queryClient}>
      <App />
    </QueryClientProvider>
  </React.StrictMode>,
);
