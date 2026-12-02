import { useSyncExternalStore } from 'react'
import { flushSync } from 'react-dom'
import { STORAGE_KEYS } from './constants'

export type ThemeMode = 'system' | 'dark' | 'light'
export type ResolvedTheme = 'dark' | 'light'

export interface ThemeTransitionOrigin {
  x: number
  y: number
}

export interface ThemeSnapshot {
  mode: ThemeMode
  resolved: ResolvedTheme
}

export const DEFAULT_THEME_MODE: ThemeMode = 'dark'
export const LOCAL_THEME_MODE_KEY = 'curatorThemeMode'
export const LOCAL_THEME_RESOLVED_KEY = 'curatorThemeResolved'
export const DARK_THEME_COLOR = '#131313'
export const LIGHT_THEME_COLOR = '#DAD6CD'

const THEME_TRANSITION_DURATION_MS = 380
const THEME_TRANSITION_EASING = 'cubic-bezier(0.22, 1, 0.36, 1)'

export function normalizeThemeMode(value: unknown): ThemeMode {
  return value === 'light' || value === 'dark' || value === 'system' ? value : DEFAULT_THEME_MODE
}

export function getSystemTheme(): ResolvedTheme {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return 'dark'
  }
  return window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark'
}

export function resolveTheme(mode: ThemeMode): ResolvedTheme {
  return mode === 'system' ? getSystemTheme() : mode
}

// New Tab draws its glass material over the wallpaper in every theme, so its
// document keeps the dark token set. The saved preference still drives the
// other extension pages. Keep in sync with theme-preboot.ts.
const THEME_LOCKED_SURFACES: Readonly<Record<string, ResolvedTheme>> = { newtab: 'dark' }

export function getDocumentThemeLock(): ResolvedTheme | null {
  if (typeof document === 'undefined') {
    return null
  }
  const surface = document.documentElement?.dataset.curatorSurface || ''
  return Object.hasOwn(THEME_LOCKED_SURFACES, surface) ? THEME_LOCKED_SURFACES[surface] : null
}

export function resolveDocumentTheme(resolved: ResolvedTheme): ResolvedTheme {
  return getDocumentThemeLock() ?? resolved
}

function readLocalThemeMode(): ThemeMode {
  try {
    return normalizeThemeMode(window.localStorage.getItem(LOCAL_THEME_MODE_KEY))
  } catch {
    return DEFAULT_THEME_MODE
  }
}

function persistLocalTheme(mode: ThemeMode, resolved: ResolvedTheme): void {
  try {
    window.localStorage.setItem(LOCAL_THEME_MODE_KEY, mode)
    window.localStorage.setItem(LOCAL_THEME_RESOLVED_KEY, resolved)
  } catch {
    // Ignore storage quota or sandbox restrictions.
  }
}

let currentSnapshot: ThemeSnapshot = (() => {
  const mode = typeof window !== 'undefined' ? readLocalThemeMode() : DEFAULT_THEME_MODE
  return { mode, resolved: resolveTheme(mode) }
})()

const listeners = new Set<() => void>()
let activeTransition: ViewTransition | null = null

function emitChange(): void {
  listeners.forEach((listener) => listener())
}

function updateSnapshot(mode: ThemeMode, resolved: ResolvedTheme): boolean {
  if (currentSnapshot.mode === mode && currentSnapshot.resolved === resolved) {
    return false
  }
  currentSnapshot = { mode, resolved }
  emitChange()
  return true
}

export function applyThemeToDocument(mode: ThemeMode, preferredTheme: ResolvedTheme): void {
  if (typeof document === 'undefined') {
    return
  }
  const resolved = resolveDocumentTheme(preferredTheme)
  const root = document.documentElement
  root.dataset.theme = resolved
  root.dataset.themeMode = mode
  root.style.colorScheme = resolved
  root.classList.toggle('dark', resolved === 'dark')
  root.classList.toggle('light', resolved === 'light')

  const colorSchemeMeta = document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]')
  if (colorSchemeMeta) {
    colorSchemeMeta.content = resolved
  }
  const themeColorMeta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')
  if (themeColorMeta) {
    themeColorMeta.content = resolved === 'light' ? LIGHT_THEME_COLOR : DARK_THEME_COLOR
  }
}

function switchTheme(mode: ThemeMode, resolved: ResolvedTheme): void {
  const root = typeof document === 'undefined' ? null : document.documentElement
  const repaints = root !== null && root.dataset.theme !== resolveDocumentTheme(resolved)
  if (repaints) root.dataset.themeSwitching = 'true'
  try {
    flushSync(() => {
      applyThemeToDocument(mode, resolved)
      updateSnapshot(mode, resolved)
    })
    if (repaints) void root.offsetWidth
  } finally {
    if (repaints) delete root.dataset.themeSwitching
  }
}

function revealClip(x: number, y: number, radius: number): string {
  const top = y - radius
  const right = window.innerWidth - x - radius
  const bottom = window.innerHeight - y - radius
  const left = x - radius
  return 'inset(' + top + 'px ' + right + 'px ' + bottom + 'px ' + left + 'px round ' + radius + 'px)'
}

function shouldRunViewTransition(resolvedChanged: boolean): boolean {
  if (!resolvedChanged || typeof document === 'undefined' || typeof window === 'undefined') {
    return false
  }
  if (typeof document.startViewTransition !== 'function') {
    return false
  }
  if (document.visibilityState !== 'visible') {
    return false
  }
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
    return false
  }
  return true
}

export function getEventTransitionOrigin(
  eventOrElement?: { clientX?: number; clientY?: number; currentTarget?: EventTarget | null } | HTMLElement | null
): ThemeTransitionOrigin | undefined {
  if (typeof window === 'undefined' || !eventOrElement) {
    return undefined
  }
  if ('clientX' in eventOrElement && typeof eventOrElement.clientX === 'number' && typeof eventOrElement.clientY === 'number') {
    if (eventOrElement.clientX > 0 || eventOrElement.clientY > 0) {
      return { x: eventOrElement.clientX, y: eventOrElement.clientY }
    }
    const target = eventOrElement.currentTarget
    if (target instanceof HTMLElement) {
      const rect = target.getBoundingClientRect()
      if (rect.width > 0 || rect.height > 0) {
        return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
      }
    }
    return undefined
  }
  if (eventOrElement instanceof HTMLElement) {
    const rect = eventOrElement.getBoundingClientRect()
    if (rect.width > 0 || rect.height > 0) {
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
    }
  }
  return undefined
}

function commitThemeWithOptionalTransition(
  nextMode: ThemeMode,
  nextResolved: ResolvedTheme,
  origin?: ThemeTransitionOrigin
): void {
  // A locked surface does not repaint, so it never needs the reveal transition.
  const resolvedChanged =
    resolveDocumentTheme(currentSnapshot.resolved) !== resolveDocumentTheme(nextResolved)
  persistLocalTheme(nextMode, nextResolved)

  if (!shouldRunViewTransition(resolvedChanged)) {
    switchTheme(nextMode, nextResolved)
    return
  }

  const x = origin ? Math.max(0, Math.min(window.innerWidth, origin.x)) : window.innerWidth / 2
  const y = origin ? Math.max(0, Math.min(window.innerHeight, origin.y)) : window.innerHeight / 2
  const maxRadius = Math.hypot(
    Math.max(x, window.innerWidth - x),
    Math.max(y, window.innerHeight - y)
  )

  if (activeTransition) {
    try {
      activeTransition.skipTransition()
    } catch {
      // Ignore already finished transition.
    }
    activeTransition = null
  }

  const root = document.documentElement
  root.dataset.themeTransitioning = 'true'

  try {
    const transition = document.startViewTransition(() => {
      switchTheme(nextMode, nextResolved)
    })
    activeTransition = transition

    void transition.ready
      .then(() => {
        if (activeTransition !== transition) {
          return
        }
        root.animate(
          { clipPath: [revealClip(x, y, 0), revealClip(x, y, Math.ceil(maxRadius))] },
          {
            duration: THEME_TRANSITION_DURATION_MS,
            easing: THEME_TRANSITION_EASING,
            pseudoElement: '::view-transition-new(root)'
          }
        )
      })
      .catch(() => {
        // Fallback silently when browser skips view transition.
      })

    void transition.finished.finally(() => {
      if (activeTransition === transition) {
        activeTransition = null
        delete root.dataset.themeTransitioning
      }
    })
  } catch {
    delete root.dataset.themeTransitioning
    switchTheme(nextMode, nextResolved)
  }
}

export function setThemeMode(
  nextMode: ThemeMode,
  options?: { origin?: ThemeTransitionOrigin }
): void {
  const normalized = normalizeThemeMode(nextMode)
  const resolved = resolveTheme(normalized)
  commitThemeWithOptionalTransition(normalized, resolved, options?.origin)

  try {
    if (typeof chrome !== 'undefined' && chrome.storage?.local) {
      void chrome.storage.local.set({ [STORAGE_KEYS.themeMode]: normalized })
    }
  } catch {
    // Ignore when running in isolated test fixtures without chrome.storage.local.
  }
}

export function toggleResolvedTheme(origin?: ThemeTransitionOrigin): void {
  const nextMode: ThemeMode = currentSnapshot.resolved === 'dark' ? 'light' : 'dark'
  setThemeMode(nextMode, { origin })
}

let observerCount = 0
let cleanupObserver: (() => void) | null = null

export function observeThemePreference(): () => void {
  observerCount += 1
  if (observerCount === 1) {
    const initialMode = readLocalThemeMode()
    const initialResolved = resolveTheme(initialMode)
    applyThemeToDocument(initialMode, initialResolved)
    updateSnapshot(initialMode, initialResolved)

    let active = true
    const syncMode = (nextMode: ThemeMode) => {
      if (!active) return
      const normalized = normalizeThemeMode(nextMode)
      const nextResolved = resolveTheme(normalized)
      persistLocalTheme(normalized, nextResolved)
      if (normalized === currentSnapshot.mode && nextResolved === currentSnapshot.resolved) return
      switchTheme(normalized, nextResolved)
    }

    try {
      if (typeof chrome !== 'undefined' && chrome.storage?.local?.get) {
        void chrome.storage.local.get([STORAGE_KEYS.themeMode], (stored) => {
          if (!active || !stored) return
          if (stored[STORAGE_KEYS.themeMode] !== undefined) {
            syncMode(normalizeThemeMode(stored[STORAGE_KEYS.themeMode]))
          }
        })
      }
    } catch {
      // Ignore isolated fixtures.
    }

    const handleChromeStorage = (
      changes: Record<string, chrome.storage.StorageChange>,
      areaName: string
    ) => {
      if (areaName !== 'local' || !changes[STORAGE_KEYS.themeMode]) return
      syncMode(normalizeThemeMode(changes[STORAGE_KEYS.themeMode].newValue))
    }

    const handleWindowStorage = (event: StorageEvent) => {
      if (event.key !== LOCAL_THEME_MODE_KEY) return
      syncMode(normalizeThemeMode(event.newValue))
    }

    const mediaQuery = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-color-scheme: light)')
      : null
    const handleMediaChange = () => {
      if (currentSnapshot.mode === 'system') {
        syncMode('system')
      }
    }

    try {
      chrome.storage?.onChanged?.addListener(handleChromeStorage)
    } catch {
      // Ignore isolated fixtures.
    }
    window.addEventListener('storage', handleWindowStorage)
    mediaQuery?.addEventListener?.('change', handleMediaChange)

    cleanupObserver = () => {
      active = false
      try {
        chrome.storage?.onChanged?.removeListener(handleChromeStorage)
      } catch {
        // Ignore.
      }
      window.removeEventListener('storage', handleWindowStorage)
      mediaQuery?.removeEventListener?.('change', handleMediaChange)
    }
  }

  return () => {
    observerCount = Math.max(0, observerCount - 1)
    if (observerCount === 0 && cleanupObserver) {
      cleanupObserver()
      cleanupObserver = null
    }
  }
}

export function getThemeSnapshot(): ThemeSnapshot {
  return currentSnapshot
}

export function subscribeTheme(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function useThemePreference() {
  const snapshot = useSyncExternalStore(subscribeTheme, getThemeSnapshot, getThemeSnapshot)
  return {
    mode: snapshot.mode,
    resolved: snapshot.resolved,
    setThemeMode,
    toggleTheme: toggleResolvedTheme
  }
}
