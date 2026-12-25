// v0.42.1: the Graph's half of what `board-actions.ts` is for the Inbox. The create bar and paste
// live in App.tsx; when the Graph is the live screen they hand it what was just made, and it moves
// there once its snapshot holds them. The search popup hands it the result that was picked.

export interface GraphActions {
  /** Graph keys (`lib/graphIndex.ts`): one is selected, several are lit up together. */
  arrive: (keys: string[]) => void;
}

let current: GraphActions | null = null;

/** Returns an unregister fn — call it from the registering effect's cleanup. */
export function registerGraphActions(actions: GraphActions): () => void {
  current = actions;
  return () => {
    if (current === actions) current = null;
  };
}

export function graphActions(): GraphActions | null {
  return current;
}
