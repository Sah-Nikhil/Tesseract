import AsyncStorage from '@react-native-async-storage/async-storage'
import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react'
import { Appearance } from 'react-native'

export type ThemePreference = 'system' | 'light' | 'dark'

const STORAGE_KEY = 'theme-preference'

// Capture true OS scheme at module load, before any programmatic override.
const initialOsScheme: 'light' | 'dark' =
  Appearance.getColorScheme() === 'dark' ? 'dark' : 'light'

// Guard against re-entrancy: our setColorScheme call fires the listener too.
let suppressNextChange = false

interface ThemePreferenceContext {
  preference: ThemePreference
  setPreference: (p: ThemePreference) => void
}

const Ctx = createContext<ThemePreferenceContext>({
  preference: 'system',
  setPreference: () => {},
})

export function ThemePreferenceProvider({ children }: { children: React.ReactNode }) {
  const [preference, setPreferenceState] = useState<ThemePreference>('system')
  const preferenceRef = useRef<ThemePreference>('system')
  const osSchemeRef = useRef<'light' | 'dark'>(initialOsScheme)

  // When the OS theme changes (user toggles dark mode in system settings),
  // update osScheme and re-apply if the user wants 'system'.
  useEffect(() => {
    const sub = Appearance.addChangeListener(({ colorScheme }) => {
      if (suppressNextChange) {
        suppressNextChange = false
        return
      }
      const scheme: 'light' | 'dark' = colorScheme === 'dark' ? 'dark' : 'light'
      osSchemeRef.current = scheme
      if (preferenceRef.current === 'system') {
        applyScheme('system', scheme)
      }
    })
    return () => sub.remove()
  }, [])

  // Load persisted preference on mount.
  useEffect(() => {
    AsyncStorage.getItem(STORAGE_KEY)
      .then((stored) => {
        if (stored === 'light' || stored === 'dark' || stored === 'system') {
          preferenceRef.current = stored
          setPreferenceState(stored)
          applyScheme(stored, osSchemeRef.current)
        }
      })
      // An unreadable store means we keep the 'system' default already in state —
      // the right fallback, and the only reason this can be swallowed rather than
      // surfaced. Catching it is still necessary: unhandled, it was a rejection
      // escaping an effect on every launch where AsyncStorage was unavailable.
      .catch(() => {})
  }, [])

  const setPreference = useCallback((p: ThemePreference) => {
    preferenceRef.current = p
    setPreferenceState(p)
    applyScheme(p, osSchemeRef.current)
    // Fire-and-forget by design — the theme is already applied above, so a failed
    // write costs the preference at next launch and nothing in this session. The
    // `catch` is what keeps that from being an unhandled rejection.
    void AsyncStorage.setItem(STORAGE_KEY, p).catch(() => {})
  }, [])

  return <Ctx.Provider value={{ preference, setPreference }}>{children}</Ctx.Provider>
}

export function useThemePreference() {
  return useContext(Ctx)
}

function applyScheme(p: ThemePreference, osScheme: 'light' | 'dark') {
  suppressNextChange = true
  Appearance.setColorScheme(p === 'system' ? osScheme : p)
}
