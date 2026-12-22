import { getBookmarkInitialStyle } from './favicon-cache.js'
import { rememberForReload } from './reload-state.js'

const SVG_NAMESPACE = 'http://www.w3.org/2000/svg'

// Only the appearance of the resting surfaces travels across a reload.
// Never restore HTML, links, input values, event handlers or remote image URLs.
const htmlTags = new Set([
  'div', 'main', 'section', 'nav', 'span', 'p', 'time', 'a', 'button', 'form', 'input', 'img',
  'article', 'aside', 'header', 'footer', 'label', 'small', 'strong', 'em', 'b', 'kbd', 'output',
  'h1', 'h2', 'h3', 'h4', 'ul', 'ol', 'li', 'dl', 'dt', 'dd', 'code', 'mark', 'br', 'hr'
])
const svgTags = new Set(['svg', 'path', 'circle', 'rect', 'line', 'polyline', 'polygon', 'g'])
const visualAttributes = new Set([
  'class', 'hidden', 'disabled', 'placeholder', 'width', 'height', 'data-glass-tone', 'data-glass-renderer',
  'data-icon-layout-mode', 'data-icon-show-titles', 'data-browse-mode', 'data-icon-contrast', 'data-favicon-ready',
  'data-folder-preview-grid', 'data-folder-preview-fallback', 'data-folder-card-id',
  'data-icon-vertical-center', 'data-effective-icon-vertical-center', 'data-content-state',
  'data-search-auto-vertical-center', 'data-search-layout-ready', 'data-panel-open', 'data-closed',
  'role', 'aria-hidden', 'aria-checked', 'aria-expanded', 'aria-current', 'aria-pressed', 'aria-selected', 'aria-level',
  'aria-disabled', 'aria-haspopup', 'data-control-size', 'data-variant', 'data-tone', 'data-glyph',
  'data-orientation', 'data-state', 'data-icon', 'data-open', 'data-active', 'data-checked',
  'data-unchecked', 'data-disabled', 'data-selected', 'data-visible', 'data-hidden', 'data-ready',
  'data-pressed', 'data-empty', 'data-folder-index-status', 'data-feedback-state',
  'data-theme', 'data-theme-option', 'data-reserve', 'data-options-section', 'data-nav-level',
  'data-options-nav-group', 'data-section-key', 'data-scrolled', 'data-text', 'data-list-empty',
  'data-popup-embedded', 'data-keyboard-pane', 'data-folder-root', 'data-folder-motion', 'data-has-value',
  'data-slot-leading', 'data-slot-open', 'data-align', 'data-collapsed', 'data-scroll-ready', 'data-pinned',
  'data-settings-group', 'data-module-row', 'data-glass-preset', 'data-swipe-direction',
  'viewBox', 'd', 'points', 'cx', 'cy', 'r', 'rx', 'ry', 'x', 'y', 'x1', 'x2', 'y1', 'y2',
  'stroke-width', 'stroke-linecap', 'stroke-linejoin'
])
const layoutProperty = /^--(?:primary-collision-offset-y|search-(?:min-width|width|height|offset-y)|icon-(?:page-width|column-gap|row-gap|folder-gap|tile-width|shell-size|fixed-grid-width|columns|title-lines)|active-tab-(?:left|right|top|bottom|width|height)|segment-(?:count|index|visible)|collapsible-panel-(?:height|width)|nav-item-index|status-message-lines|depth|popup-bookmark-row-height)$/
const sizes = new Set([
  'width', 'height', 'top', 'left', 'bottom', 'inset-inline-start', 'opacity', 'row-gap', 'column-gap',
  '--scroll-progress', '--scroll-top-lift',
  'padding-left', 'padding-right', 'padding-top', 'padding-bottom'
])

function isLayoutStyle(name: string, value: string): boolean {
  if (name === 'grid-template-columns') return /^repeat\(\d{1,2}, 1fr\)$/.test(value)
  if (layoutProperty.test(name) || sizes.has(name)) return /^-?[\d.]+(px|vw|%)?$/.test(value)
  if (name === 'position') return value === 'absolute'
  if (name === 'translate') return /^[-\d.px% ]+$/.test(value)
  if (name === 'transform') return /^(?:(?:translate(?:3d|X|Y)?|scale(?:X|Y)?)\([-\d.px%, ]+\)\s*)+$/.test(value)
  return false
}

export type VisualNode = string | {
  tag: string
  attributes: Record<string, string>
  styles?: Record<string, string>
  children: VisualNode[]
  icon?: string
}

function isVisualAttribute(name: string, value: string): boolean {
  if (name === 'fill' || name === 'stroke') return /^(none|currentColor|#[\da-f]{3,8})$/i.test(value)
  if (name === 'type') return /^(checkbox|radio|hidden|text|search|button|range|url|number|password)$/.test(value)
  return visualAttributes.has(name)
}

function captureIcon(image: HTMLImageElement): string | undefined {
  if (!image.complete || !image.naturalWidth || image.hidden) return
  if (image.classList.contains('bookmark-favicon') && image.dataset.faviconReady !== 'true') return
  // Rasterize SVGs at their displayed resolution to keep thin strokes sharp.
  const displayScale = image.currentSrc.endsWith('.svg') && image.width
    ? image.width * devicePixelRatio / image.naturalWidth
    : 1
  const scale = Math.min(displayScale, 64 / Math.max(image.naturalWidth, image.naturalHeight))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(image.naturalWidth * scale))
  canvas.height = Math.max(1, Math.round(image.naturalHeight * scale))
  try {
    const context = canvas.getContext('2d')
    if (!context) return
    context.drawImage(image, 0, 0, canvas.width, canvas.height)
    return canvas.toDataURL('image/png')
  } catch {
    // A cross-origin image may be displayed but cannot be read back.
    return
  }
}

export function captureNode(node: Node): VisualNode[] {
  if (node.nodeType === Node.TEXT_NODE) return [node.textContent || '']
  if (!(node instanceof Element) || (!htmlTags.has(node.localName) && !svgTags.has(node.localName))) return []
  if (node.id === 'newtab-search-suggestions-panel' || node.hasAttribute('data-search-chip-kind')) return []
  if (node.matches('[contenteditable], [data-base-ui-focus-guard], [role="dialog"]:not(.settings-drawer-panel), [role="menu"]')) return []
  const attributes: Record<string, string> = {}
  for (const { name, value } of node.attributes) {
    if (isVisualAttribute(name, value)) attributes[name] = value
  }
  let styles: Record<string, string> | undefined
  if (node instanceof HTMLElement && node.hasAttribute('style')) {
    for (const name of node.style) {
      const value = node.style.getPropertyValue(name)
      if (isLayoutStyle(name, value)) {
        styles ??= {}
        styles[name] = value
      }
    }
    // Shorthands with var() leave the inline longhands empty. Keep only the
    // resolved dimensions so the view does not depend on the row's CSS tokens.
    if (node.style.padding.includes('var(')) {
      const computed = getComputedStyle(node)
      styles ??= {}
      for (const name of ['padding-left', 'padding-right', 'padding-top', 'padding-bottom']) {
        const value = computed.getPropertyValue(name)
        if (isLayoutStyle(name, value)) styles[name] = value
      }
    }
  }
  // Base UI uses visually hidden native inputs for form submission.
  if (node instanceof HTMLInputElement && node.style.clipPath) attributes.hidden = ''
  if (node instanceof HTMLInputElement && node.id === 'ai-base-url' && node.value === node.placeholder) {
    attributes['data-show-placeholder-as-value'] = ''
  }
  return [{
    tag: node.localName,
    attributes,
    styles,
    children: Array.from(node.childNodes).flatMap(captureNode),
    icon: node instanceof HTMLImageElement ? captureIcon(node) : undefined
  }]
}

export function restoreNode(node: VisualNode): Node {
  if (typeof node === 'string') return document.createTextNode(node)
  const { tag, attributes, styles, children, icon } = node
  if (!htmlTags.has(tag) && !svgTags.has(tag)) throw new Error('Invalid reload surface')
  const element = svgTags.has(tag) ? document.createElementNS(SVG_NAMESPACE, tag) : document.createElement(tag)
  for (const [name, value] of Object.entries(attributes)) {
    if (isVisualAttribute(name, value)) element.setAttribute(name, value)
  }
  for (const [name, value] of Object.entries(styles ?? {})) {
    if (isLayoutStyle(name, value)) element.style.setProperty(name, value)
  }
  if (element instanceof HTMLImageElement && icon?.startsWith('data:image/png;base64,')) {
    element.decoding = 'sync'
    element.src = icon
  }
  if (element instanceof HTMLInputElement && 'data-show-placeholder-as-value' in attributes) {
    element.value = element.placeholder
  }
  element.append(...children.map(restoreNode))
  if (element.matches('.popup-bookmark-favicon') && element.firstElementChild instanceof HTMLElement) {
    Object.assign(element.firstElementChild.style, getBookmarkInitialStyle(element.firstElementChild.textContent || ''))
  }
  if (element.matches('.bookmark-fallback, [data-folder-preview-fallback]')) {
    Object.assign(element.style, getBookmarkInitialStyle(element.textContent || ''))
    if (element.classList.contains('bookmark-fallback')) {
      element.style.fontSize = 'clamp(10px, calc(var(--icon-shell-size) * 0.43), 28px)'
    }
  }
  return element
}

interface ReloadSurface<T> {
  name: 'options' | 'newtab'
  capture: () => T | undefined
  restore: (frame: T, overlay: HTMLElement) => boolean
  position: (frame: T, root: HTMLElement) => void
  prepare: (frame: T) => boolean
  cancelled: (frame: T) => boolean
}

export function installReloadSurface<T>({ name, capture, restore, position, prepare, cancelled }: ReloadSurface<T>): boolean {
  const root = document.documentElement
  const attribute = `data-${name}-reloading`
  let held: T | undefined
  const saved = rememberForReload(`curator-${name}-reload`, () => {
    // A second reload can arrive before the first one has finished mounting.
    const frame = held ?? capture()
    if (frame && !cancelled(frame)) return { width: innerWidth, height: innerHeight, theme: root.dataset.theme, frame }
  })
  if (!saved || saved.width !== innerWidth || saved.height !== innerHeight || saved.theme !== root.dataset.theme) return false
  const { frame } = saved
  const overlay = document.createElement('div')
  overlay.id = `${name}-reload-frame`
  overlay.inert = true
  overlay.setAttribute('aria-hidden', 'true')
  try {
    if (cancelled(frame) || !restore(frame, overlay)) return false
  } catch {
    return false
  }

  held = frame
  root.setAttribute(attribute, '')
  document.body.append(overlay)
  position(frame, overlay)
  let sample = 0
  let settled = false
  const finish = () => {
    clearTimeout(timeout)
    cancelAnimationFrame(sample)
    held = undefined
    overlay.remove()
    root.removeAttribute(attribute)
    window.removeEventListener('pointerdown', handleInput, true)
    window.removeEventListener('keydown', handleInput, true)
    window.removeEventListener('wheel', handleInput, true)
  }
  const handleInput = (event: Event) => {
    if (event instanceof KeyboardEvent && (event.ctrlKey || event.metaKey || event.key === 'F5')) return
    finish()
  }
  const check = () => {
    const stale = cancelled(frame)
    const ready = !stale && prepare(frame) && document.fonts.status === 'loaded'
    if (stale || (ready && settled)) {
      finish()
      return
    }
    settled = ready
    sample = requestAnimationFrame(check)
  }
  const timeout = window.setTimeout(finish, 2500)
  window.addEventListener('pointerdown', handleInput, true)
  window.addEventListener('keydown', handleInput, true)
  window.addEventListener('wheel', handleInput, { capture: true, passive: true })
  sample = requestAnimationFrame(check)
  return true
}

export function visibleImagesReady(root: HTMLElement): boolean {
  return Array.from(root.querySelectorAll<HTMLImageElement>('img:not([hidden])')).every(image => {
    if (image.complete && (!image.classList.contains('bookmark-favicon') || image.dataset.faviconReady === 'true')) return true
    // Some components hide the image until onLoad, leaving its slot visible.
    const slot = image.classList.contains('hidden') ? image.parentElement : image
    const rect = slot?.getBoundingClientRect()
    return !rect || rect.width === 0 || rect.height === 0 ||
      rect.top >= innerHeight || rect.bottom <= 0 || rect.left >= innerWidth || rect.right <= 0
  })
}
