import { createContext } from "react";

/**
 * v0.42: opens the Graph already focused on one Object. A context rather than a prop, because
 * the Inspector is mounted by seven screens and only `App.tsx` can push the route. Null (the
 * default) hides the Inspector's button.
 */
export const ShowInGraphContext = createContext<((objectId: string) => void) | null>(null);
