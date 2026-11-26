import { createUiViewStoreSlice, useUiViewStoreSlice } from '../shared/ui-view-store.js'
import type { WallpaperGalleryCategoryId } from './wallpaper-gallery.js'

export interface WallpaperGalleryModalView {
  open: boolean
  initialCategory: WallpaperGalleryCategoryId
}

const INITIAL_WALLPAPER_GALLERY_MODAL_VIEW: WallpaperGalleryModalView = {
  open: false,
  initialCategory: 'featured'
}

const wallpaperGalleryModalStore = createUiViewStoreSlice(
  'newtab',
  'wallpaper-gallery-modal',
  INITIAL_WALLPAPER_GALLERY_MODAL_VIEW
)

export function useWallpaperGalleryModalView(): WallpaperGalleryModalView {
  return useUiViewStoreSlice(wallpaperGalleryModalStore)
}

export function getWallpaperGalleryModalView(): WallpaperGalleryModalView {
  return wallpaperGalleryModalStore.getState()
}

export function openWallpaperGalleryModal(category: WallpaperGalleryCategoryId = 'featured'): void {
  const currentView = wallpaperGalleryModalStore.getState()
  if (currentView.open && currentView.initialCategory === category) {
    return
  }

  wallpaperGalleryModalStore.setState({
    open: true,
    initialCategory: category
  })
}

export function closeWallpaperGalleryModal(): void {
  const currentView = wallpaperGalleryModalStore.getState()
  if (!currentView.open) {
    return
  }

  wallpaperGalleryModalStore.setState({
    ...currentView,
    open: false
  })
}
