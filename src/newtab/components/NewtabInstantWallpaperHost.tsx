import { useLayoutEffect } from 'react'
import { useNewtabInstantWallpaperView } from '../newtab-instant-wallpaper-store'

const STARTUP_PREVIEW_CLASS = 'instant-wallpaper-startup-preview'

function isDefaultSolidColor(color: string): boolean {
  const normalized = String(color || '').trim().toLowerCase()
  return !normalized || normalized === '#101013' || normalized === '#131313'
}

// New Tab ignores the light theme: the default solid canvas stays charcoal under its glass.
function resolveDefaultSolidColor(color: string, hasImage: boolean): string {
  if (!hasImage && isDefaultSolidColor(color)) {
    return '#131313'
  }
  return color
}

export function NewtabInstantWallpaperHost() {
  const view = useNewtabInstantWallpaperView()
  useLayoutEffect(() => {
    const root = document.documentElement
    syncPersistentWallpaperProperties(root, view)
    syncWallpaperState(root, view)
    root.classList.toggle(
      STARTUP_PREVIEW_CLASS,
      hasUsableStartupPreview(view.previewImage) && !view.remoteReady
    )
  }, [view])

  return null
}

function hasUsableStartupPreview(previewImage: string): boolean {
  const normalizedPreviewImage = String(previewImage || '').trim()
  return Boolean(normalizedPreviewImage && normalizedPreviewImage !== 'none')
}

function syncPersistentWallpaperProperties(
  root: HTMLElement,
  view: ReturnType<typeof useNewtabInstantWallpaperView>
): void {
  const hasImage = Boolean(
    (view.image && view.image !== 'none') ||
    hasUsableStartupPreview(view.previewImage)
  )
  setOrRemoveProperty(root, '--bg', resolveDefaultSolidColor(view.backgroundColor, hasImage))
  setOrRemoveProperty(
    root,
    '--wallpaper-placeholder-bg',
    resolveDefaultSolidColor(view.placeholderColor, hasImage)
  )
  setOrRemoveProperty(root, '--instant-wallpaper-image', view.image)
  setOrRemoveProperty(root, '--instant-wallpaper-preview-image', view.previewImage)
  setOrRemoveProperty(root, '--instant-wallpaper-size', view.size)
  setOrRemoveProperty(root, '--instant-wallpaper-position', view.position)
}

function syncWallpaperState(
  root: HTMLElement,
  view: ReturnType<typeof useNewtabInstantWallpaperView>
): void {
  root.classList.toggle('loading-wallpaper', view.loading)
  root.classList.toggle('newtab-booting', view.booting)
  root.classList.toggle('instant-wallpaper-ready', view.ready)
  root.classList.toggle('instant-wallpaper-remote-ready', view.remoteReady)
  setOrDeleteDataset(root, 'instantWallpaperPending', view.pending ? 'true' : '')
  setOrDeleteDataset(root, 'instantWallpaperRemoteReady', view.remoteReady ? 'true' : '')
  setOrDeleteDataset(root, 'instantWallpaperSignature', view.signature)
}

function setOrRemoveProperty(root: HTMLElement, property: string, value: string): void {
  if (value) {
    root.style.setProperty(property, value)
  } else {
    root.style.removeProperty(property)
  }
}

function setOrDeleteDataset(root: HTMLElement, key: string, value: string): void {
  if (value) {
    root.dataset[key] = value
  } else {
    delete root.dataset[key]
  }
}
