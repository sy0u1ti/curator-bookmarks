import { rememberForReload } from './reload-state.js'

(() => {
  try {
    const rawMode = window.localStorage.getItem('curatorThemeMode')
    const mode = rawMode === 'light' || rawMode === 'dark' || rawMode === 'system' ? rawMode : 'dark'
    const root = document.documentElement
    // New Tab keeps its glass material in every theme (see THEME_LOCKED_SURFACES in theme.ts).
    const resolved = root.dataset.curatorSurface === 'newtab'
      ? 'dark'
      : mode === 'system'
        ? (window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark')
        : mode
    root.dataset.theme = resolved
    root.dataset.themeMode = mode
    root.style.colorScheme = resolved
    root.classList.toggle('dark', resolved === 'dark')
    root.classList.toggle('light', resolved === 'light')
    const schemeMeta = document.querySelector('meta[name="color-scheme"]')
    if (schemeMeta) schemeMeta.setAttribute('content', resolved)
    const themeMeta = document.querySelector('meta[name="theme-color"]')
    if (themeMeta) themeMeta.setAttribute('content', resolved === 'light' ? '#DAD6CD' : '#131313')
  } catch {
    // Never block page startup.
  }
})()

// Start only the local CJK subsets used by the previous document. Waiting
// for layout to discover uncommon characters can cause a second font swap.
const surface = document.documentElement.dataset.curatorSurface
if (surface === 'options' || surface === 'newtab' || surface === 'popup') {
  const isSubset = (path: string) =>
    /^\/(?:src\/assets\/fonts|assets)\/maple-mono-cjk-(?:han-[1-4]|hangul-[12]|kana)(?:-[\w-]+)?\.woff2$/.test(path)
  const paths = rememberForReload(`curator-${surface}-fonts`, () => {
    const subsets = performance.getEntriesByType('resource')
      .filter(entry => entry.name.startsWith(location.origin + '/'))
      .map(entry => entry.name.slice(location.origin.length))
      .filter(isSubset)
    if (subsets.length) return [...new Set(subsets)]
  })
  if (Array.isArray(paths)) {
    for (const path of paths) {
      if (typeof path !== 'string' || !isSubset(path)) continue
      // Warm up decoding as well as fetching. The stylesheet still owns
      // the actual face, including its unicode ranges and size adjustments.
      void new FontFace('Maple Mono CJK', `url("${path}")`).load().catch(() => {})
    }
  }
}
