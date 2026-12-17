import { useEffect, type RefObject } from 'react'
import { shouldSkipMotion } from '../../shared/motion'
import { readBoxRect, type BoxRect } from '../../ui/motion/continuity'
import { flyIcon } from '../../ui/motion/icon-flight'

// One pointer listener for the whole windowed grid. Only the hovered card
// receives a highlight, and only while the pointer is moving.
export function useBookmarkGlint(stage: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const root = stage.current
    if (!root) return
    let frame = 0
    let active: HTMLElement | null = null
    let x = 0
    let y = 0
    const clear = () => {
      if (frame) window.cancelAnimationFrame(frame)
      frame = 0
      active?.style.removeProperty('--glint-position')
      active = null
    }
    const paint = () => {
      frame = 0
      if (!active?.isConnected) return
      const rect = active.getBoundingClientRect()
      active.style.setProperty('--glint-position', `${Math.round(x - rect.left)}px ${Math.round(y - rect.top)}px`)
    }
    const move = (event: PointerEvent) => {
      if (event.pointerType !== 'mouse' || event.buttons || shouldSkipMotion() || !(event.target instanceof Element)) return
      const tile = event.target.closest<HTMLElement>('.bookmark-tile:not(.curator-motion-disabled, .dragging)')
      if (active !== tile) clear()
      if (!tile) return
      active = tile
      x = event.clientX
      y = event.clientY
      if (!frame) frame = window.requestAnimationFrame(paint)
    }
    root.addEventListener('pointermove', move, { passive: true })
    root.addEventListener('pointerleave', clear)
    root.addEventListener('pointerdown', clear)
    root.addEventListener('pointercancel', clear)
    return () => {
      clear()
      root.removeEventListener('pointermove', move)
      root.removeEventListener('pointerleave', clear)
      root.removeEventListener('pointerdown', clear)
      root.removeEventListener('pointercancel', clear)
    }
  }, [stage])
}

type IconPosition = { id: string; rect: BoxRect; icon: HTMLElement }

// Only direct bookmarks appear in a folder preview. Matching by ID avoids
// sending an icon to the wrong slot after a reorder or a multi-level jump.
export function readFolderIcons(root: HTMLElement | null, preview: boolean): IconPosition[] {
  if (!root || shouldSkipMotion()) return []
  const selector = preview ? '[data-preview-bookmark]' : '.bookmark-tile[data-bookmark-id] .bookmark-icon-shell'
  const result: IconPosition[] = []
  for (const icon of root.querySelectorAll<HTMLElement>(selector)) {
    const id = preview ? icon.dataset.previewBookmark : icon.parentElement?.dataset.bookmarkId
    const rect = readBoxRect(icon.querySelector('.bookmark-favicon:not([hidden])')) ?? readBoxRect(icon)
    if (!rect || rect.top >= window.innerHeight) break
    if (id && rect.top + rect.height > 0) result.push({ id, rect, icon })
    if (result.length === 4) break
  }
  return result
}

export function animateFolderIcons(
  from: IconPosition[],
  to: IconPosition[],
  entering: boolean,
  duration: number
) {
  const animations: Animation[] = []
  for (const [index, dest] of to.entries()) {
    const source = from.find(item => item.id === dest.id)
    if (!source) continue
    const delay = index * 26
    // Carry the preview itself across the gap. A newly mounted tile may still
    // be decoding its favicon and showing a temporary fallback initial.
    const flight = flyIcon(entering ? source.icon : dest.icon, source.rect, dest.rect, {
      duration, delay, tilt: index % 2 ? 6 : -6
    })
    if (!flight) continue
    const handoff = dest.icon.animate(
      [{ opacity: 0 }, { opacity: 0, offset: .62 }, { opacity: 1, offset: .85 }, { opacity: 1 }],
      { duration, delay, fill: 'backwards' }
    )
    flight.addEventListener('cancel', () => handoff.cancel(), { once: true })
    animations.push(flight, handoff)
  }
  return animations
}

// The reveal travels out from the pressed folder or source chip. Bound the
// work to the first visible rows, even when the section has thousands of URLs.
export function revealBookmarkTiles(grid: HTMLElement, origin: BoxRect, skip?: HTMLElement | null) {
  if (shouldSkipMotion()) return []
  const cx = origin.left + origin.width / 2
  const cy = origin.top + origin.height / 2
  const visible = []
  for (const tile of grid.querySelectorAll<HTMLElement>('.bookmark-tile')) {
    if (tile === skip) continue
    const rect = tile.getBoundingClientRect()
    if (rect.top >= window.innerHeight) break
    if (rect.bottom <= 0) continue
    const dx = cx - rect.left - rect.width / 2
    const dy = cy - rect.top - rect.height / 2
    visible.push({ tile, dx, dy, distance: Math.hypot(dx, dy) })
    if (visible.length === 64) break
  }
  return visible.map(({ tile, dx, dy, distance }) => {
    const amount = Math.min(.15, 24 / Math.max(distance, 1))
    return tile.animate([
      { transform: `translate3d(${dx * amount}px, ${dy * amount}px, 0)`, opacity: .05 },
      { opacity: 1, offset: .64 },
      { transform: 'none', opacity: 1 }
    ], {
      duration: 350,
      delay: Math.min(165, distance * .22),
      easing: 'cubic-bezier(.2,.8,.2,1)',
      fill: 'backwards'
    })
  })
}
