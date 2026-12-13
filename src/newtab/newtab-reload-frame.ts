import { readNewtabPrivacyLocalMirror } from '../shared/newtab-privacy-mirror.js'
import { captureNode, installReloadSurface, restoreNode, visibleImagesReady, type VisualNode } from '../shared/reload-visual.js'
import { normalizeSettingsDrawerSection, type SettingsDrawerSection } from './settings-group-sync.js'
import { readInstantWallpaperTarget } from './instant-wallpaper.js'

interface ReloadFrame {
  privacy: boolean
  classes: string
  surfaces: VisualNode[]
  scrollTop: number
  drawer?: { group: SettingsDrawerSection; top: number; nodes: VisualNode[] }
}

const privateContent = '.newtab-primary-slot > *, .bookmark-tile, .newtab-content'

function capture(): ReloadFrame | undefined {
  const shell = document.getElementById('newtab-root')
  const app = shell?.parentElement
  const page = shell?.querySelector<HTMLElement>('main[aria-busy="false"]')
  const drawer = document.querySelector<HTMLElement>('#newtab-settings-drawer.open')
  if (!app || !page || (shell.inert && !drawer) || page.querySelector('[data-panel-open="true"]') ||
      document.getElementById('newtab-bookmark-preboot')) return
  const privacy = readNewtabPrivacyLocalMirror()
  if (page.dataset.privacyMode !== String(privacy) || (privacy && page.querySelector(privateContent))) return
  const surfaces = app.querySelectorAll(':scope > :is(.settings-trigger-zone, .newtab-shell, .newtab-privacy-trigger, .curator-scroll-top-slot)')
  const frame: ReloadFrame = {
    privacy,
    classes: app.className,
    surfaces: Array.from(surfaces).flatMap(captureNode),
    scrollTop: shell.scrollTop
  }
  if (drawer && !privacy) {
    const selected = drawer.querySelector('[role="tab"][aria-selected="true"]')
    frame.drawer = {
      group: normalizeSettingsDrawerSection(selected?.id.replace('settings-tab-', '')),
      top: drawer.querySelector('.settings-drawer-scroll')?.scrollTop ?? 0,
      nodes: captureNode(drawer)
    }
  }
  return frame
}

function restore(frame: ReloadFrame, overlay: HTMLElement): boolean {
  overlay.className = frame.classes
  overlay.append(...frame.surfaces.map(restoreNode))
  if (!overlay.querySelector('.newtab-shell main')) return false
  if (frame.privacy && (frame.drawer || overlay.querySelector(privateContent))) return false
  if (frame.drawer) {
    const drawer = restoreNode(frame.drawer.nodes[0])
    if (!(drawer instanceof HTMLElement)) return false
    drawer.classList.add('newtab-reload-drawer')
    const wallpaper = drawer.querySelector<HTMLInputElement>('input[placeholder="图片链接"]')
    if (wallpaper) wallpaper.value = readInstantWallpaperTarget()?.imageUrl || ''
    overlay.dataset.drawer = normalizeSettingsDrawerSection(frame.drawer.group)
    overlay.append(drawer)
  }
  return true
}

function position(frame: ReloadFrame, root: HTMLElement): void {
  const shell = root.querySelector('.newtab-shell')
  if (shell) shell.scrollTop = frame.scrollTop
  const scroll = root.querySelector('.settings-drawer-scroll')
  if (scroll && frame.drawer) scroll.scrollTop = frame.drawer.top
}

function prepare(frame: ReloadFrame): boolean {
  const shell = document.getElementById('newtab-root')
  if (!shell?.querySelector('main[aria-busy="false"]') || document.documentElement.hasAttribute('data-newtab-search-layout-pending') ||
      shell.querySelector('[data-clock-ready="false"], [data-search-layout-ready="false"]')) return false
  if (frame.drawer && !document.querySelector(`#newtab-settings-drawer.open #settings-tab-${normalizeSettingsDrawerSection(frame.drawer.group)}[aria-selected="true"]`)) return false
  shell.scrollTop = frame.scrollTop
  const scroll = document.querySelector('#newtab-settings-drawer .settings-drawer-scroll')
  if (scroll && frame.drawer) scroll.scrollTop = frame.drawer.top
  return visibleImagesReady(shell)
}

export function installNewtabReloadFrame(): boolean {
  return installReloadSurface({
    name: 'newtab', capture, restore, position, prepare,
    cancelled: frame => frame.privacy !== readNewtabPrivacyLocalMirror() || Boolean(document.querySelector('#newtab-root .newtab-state'))
  })
}
