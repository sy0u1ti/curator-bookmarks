import { shouldSkipMotion } from '../../shared/motion.js'

/** Point out a restored item wherever it reappeared, without scrolling the list. */
export function highlightRestoredItem(id: string) {
  if (!id || document.hidden || shouldSkipMotion()) return
  requestAnimationFrame(() => {
    const key = CSS.escape(id)
    const item = document.querySelector<HTMLElement>(
      `:is(.popup-main-row, .bookmark-tile, .newtab-quick-link)[data-bookmark-id="${key}"], ` +
      `[data-folder-row-id="${key}"], [data-folder-card-id="${key}"]`
    )
    if (!item || item.closest('[inert], [hidden]')) return
    const highlight = 'inset 0 0 0 1px color-mix(in srgb, var(--ds-success) 56%, transparent), inset 0 0 0 120px var(--ds-success-soft)'
    item.animate([
      { boxShadow: highlight },
      { boxShadow: highlight, offset: .25, easing: 'ease-out' },
      { boxShadow: getComputedStyle(item).boxShadow }
    ], { duration: 940 })
  })
}
