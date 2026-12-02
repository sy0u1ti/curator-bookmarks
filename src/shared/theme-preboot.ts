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
