import { createContext, useContext } from 'react';

/** Opens the Views menu. The Vault's layout owns the menu; the Stream's row has the button. */
export const VaultViewsContext = createContext<() => void>(() => undefined);
export const useOpenViews = () => useContext(VaultViewsContext);

/** What a list leaves free at its end, so its last row can be scrolled clear of the Views button. */
export const VIEWS_BUTTON_CLEARANCE = 80;
