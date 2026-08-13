import { useColorScheme } from 'react-native';

/** Is the app currently rendering its dark theme?
 *
 *  Mirrors `useTokens`' own resolution exactly (`'dark'` wins, everything else —
 *  including `null` — is light), and exists so a component needing the *boolean*
 *  doesn't re-derive that rule and drift from the palette it's reading.
 *
 *  Note this is the effective scheme, not the user's preference: the three-way
 *  preference in `lib/theme-preference.tsx` forces the device scheme through
 *  `Appearance.setColorScheme`, so by the time it reaches here it is already
 *  resolved to light or dark. Read `useThemePreference()` if you need to know
 *  which of the three the user actually picked. */
export function useIsDark(): boolean {
  return useColorScheme() === 'dark';
}
