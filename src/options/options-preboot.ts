import { captureNode, installReloadSurface, restoreNode, visibleImagesReady, type VisualNode } from '../shared/reload-visual'
import { fillBookmarkPreview, installBookmarkReload } from '../popup/popup-reload'

const scrollSelectors = [
  '.options-shell', '.options-sidebar', '.options-main-scroll',
  '.t-skel-content .popup-main-list', '.t-skel-content .popup-folder-tree'
]

interface OptionsFrame {
  section: string
  shell: VisualNode[]
  scroll: number[]
}

function capture(): OptionsFrame | undefined {
  const root = document.getElementById('options-root')
  const main = document.getElementById('options-main')
  const shell = root?.querySelector('.options-shell')
  const section = main?.dataset.sectionKey
  if (!root || !shell || !section || main.firstElementChild?.id !== section || !root.dataset.optionsHydrated) return
  const scrollButton = document.querySelector('body > .options-scroll-top-slot:has([data-visible="true"])')
  return {
    section,
    shell: scrollButton ? [...captureNode(shell), ...captureNode(scrollButton)] : captureNode(shell),
    scroll: scrollSelectors.map(selector => root.querySelector(selector)?.scrollTop ?? 0)
  }
}

function position(frame: OptionsFrame, root: HTMLElement): void {
  scrollSelectors.forEach((selector, index) => {
    const target = root.querySelector(selector)
    if (target && target.scrollTop !== frame.scroll[index]) target.scrollTop = frame.scroll[index]
  })
}

function prepare(frame: OptionsFrame): boolean {
  const root = document.getElementById('options-root')
  const main = document.getElementById('options-main')
  if (!root?.dataset.optionsHydrated || main?.firstElementChild?.id !== frame.section) return false
  if (frame.section === 'bookmarks' && !main.querySelector('.popup-workspace-reveal.is-revealed')) return false
  position(frame, root)
  if (main.querySelector('[aria-busy="true"], [data-folder-index-status="loading"], .curator-skeleton-shimmer')) return false
  if (main.dataset.scrolled !== String(main.scrollTop > 12)) return false
  // Let incoming labels settle behind the saved view. Restoring a zeroed
  // animation duration at handoff would replay the label's fade-in.
  if (frame.section !== 'bookmarks' && root.getAnimations({ subtree: true }).some(animation =>
    animation.playState === 'running' && animation.effect?.getComputedTiming().iterations !== Infinity
  )) return false
  return visibleImagesReady(root)
}

function install(): void {
  if (!document.getElementById('options-root')) return
  observer.disconnect()
  installBookmarkReload()
  installReloadSurface({
    name: 'options', capture, position, prepare,
    restore: (frame, overlay) => {
      overlay.className = `curator-react-root ${document.documentElement.dataset.theme}`
      overlay.append(...frame.shell.map(restoreNode))
      if (frame.section === 'bookmarks') fillBookmarkPreview(overlay)
      return Boolean(overlay.querySelector('.options-main-scroll')) && Array.isArray(frame.scroll)
    },
    cancelled: frame => {
      const section = document.getElementById('options-main')?.dataset.sectionKey
      return Boolean(section && section !== frame.section)
    }
  })
}

const observer = new MutationObserver(install)
observer.observe(document.documentElement, { childList: true, subtree: true })
install()
