import type { MainView, VaultConfig } from "./api";

/** The main view while settings load, and for a value this version doesn't know: the Inbox. */
export const mainViewOf = (cfg: Pick<VaultConfig, "mainView"> | null | undefined): MainView =>
  cfg?.mainView === "graph" ? "graph" : "inbox";
