const MAX_AGE = 10_000
const MAX_SIZE = 1_000_000

// A reload replaces the document but keeps its tab's session storage. Consume
// the entry once, even on a normal navigation, so a later visit starts fresh.
export function rememberForReload<T>(key: string, capture: () => T | undefined): T | undefined {
  // Same-origin frames share session storage. A hidden copy can otherwise
  // consume the entry or overwrite it with its own dimensions and scroll.
  if (window !== window.top) return
  window.addEventListener('pagehide', event => {
    if (event.persisted) return
    try {
      sessionStorage.removeItem(key)
      const value = capture()
      if (value === undefined) return
      const raw = JSON.stringify({ time: Date.now(), hash: location.hash, value })
      if (raw.length <= MAX_SIZE) sessionStorage.setItem(key, raw)
    } catch {
      // A full or disabled store must never block navigation.
    }
  }, { capture: true })

  try {
    const raw = sessionStorage.getItem(key)
    if (!raw) return
    sessionStorage.removeItem(key)
    const navigation = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined
    if (navigation?.type !== 'reload' || raw.length > MAX_SIZE) return
    const saved = JSON.parse(raw)
    const age = Date.now() - saved.time
    if (age >= 0 && age < MAX_AGE && saved.hash === location.hash) return saved.value
  } catch {
    // Treat unusable data as a cold start.
  }
}
