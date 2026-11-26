export const SIDEPANEL_FOLDER_HEIGHT_MIN = 120
export const SIDEPANEL_FOLDER_HEIGHT_MAX = 640
export const SIDEPANEL_FOLDER_HEIGHT_MAX_VIEWPORT_RATIO = 0.58

export interface PopupPreferences {
  animatedCaret: boolean
  naturalSearchEnabled: boolean
  sidepanelFolderCollapsed: boolean
  sidepanelFolderHeight: number | null
}

export const DEFAULT_POPUP_PREFERENCES: PopupPreferences = {
  animatedCaret: true,
  naturalSearchEnabled: false,
  sidepanelFolderCollapsed: false,
  sidepanelFolderHeight: null
}

export function getSidepanelFolderMaxHeight(viewportHeight?: number): number {
  if (typeof viewportHeight === 'number' && Number.isFinite(viewportHeight) && viewportHeight > 0) {
    return Math.max(
      SIDEPANEL_FOLDER_HEIGHT_MIN,
      Math.min(SIDEPANEL_FOLDER_HEIGHT_MAX, Math.floor(viewportHeight * SIDEPANEL_FOLDER_HEIGHT_MAX_VIEWPORT_RATIO))
    )
  }
  return SIDEPANEL_FOLDER_HEIGHT_MAX
}

export function clampSidepanelFolderHeight(value: unknown, viewportHeight?: number): number | null {
  if (value === null || value === undefined || value === '') {
    return null
  }
  const numeric = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(numeric)) {
    return null
  }
  const maxHeight = getSidepanelFolderMaxHeight(viewportHeight)
  return Math.max(SIDEPANEL_FOLDER_HEIGHT_MIN, Math.min(maxHeight, Math.round(numeric)))
}

export function normalizePopupPreferences(value: unknown): PopupPreferences {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return { ...DEFAULT_POPUP_PREFERENCES }
  }

  const source = value as Record<string, unknown>
  return {
    animatedCaret: typeof source.animatedCaret === 'boolean'
      ? source.animatedCaret
      : typeof source.animatedSearchCaret === 'boolean'
        ? source.animatedSearchCaret
        : DEFAULT_POPUP_PREFERENCES.animatedCaret,
    naturalSearchEnabled: source.naturalSearchEnabled === true,
    sidepanelFolderCollapsed: source.sidepanelFolderCollapsed === true,
    sidepanelFolderHeight: clampSidepanelFolderHeight(source.sidepanelFolderHeight)
  }
}
