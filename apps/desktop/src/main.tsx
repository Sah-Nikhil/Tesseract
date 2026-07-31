import React from "react";
import ReactDOM from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import App from "./App";
import "./styles/global.css";
import { applyThemePref, getThemePref } from "./lib/theme";
import { suppressNativeContextMenu } from "./lib/native-menu";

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
