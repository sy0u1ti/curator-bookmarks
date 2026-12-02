const SIDEPANEL_FOLDER_LAYOUT_CACHE_KEY = 'curatorSidepanelFolderLayout'

export interface SidepanelFolderLayoutCache {
  rows: number | null
  collapsed: boolean
  height: number | null
}

type SidepanelFolderLayoutStorage = Pick<Storage, 'getItem' | 'setItem'>

function getLayoutStorage(): SidepanelFolderLayoutStorage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

export function readSidepanelFolderLayoutCache(
  storage: SidepanelFolderLayoutStorage | null = getLayoutStorage()
): SidepanelFolderLayoutCache | null {
  if (!storage) return null
  try {
    const raw = JSON.parse(storage.getItem(SIDEPANEL_FOLDER_LAYOUT_CACHE_KEY) || 'null')
    if (!raw || typeof raw !== 'object') return null
    return {
      rows: Number.isSafeInteger(raw.rows) && raw.rows >= 0 ? raw.rows : null,
      collapsed: raw.collapsed === true,
      height: typeof raw.height === 'number' && Number.isFinite(raw.height) && raw.height > 0 ? Math.round(raw.height) : null
    }
  } catch {
    return null
  }
}

export function writeSidepanelFolderLayoutCache(
  patch: Partial<SidepanelFolderLayoutCache>,
  storage: SidepanelFolderLayoutStorage | null = getLayoutStorage()
): void {
  if (!storage) return
  const current = readSidepanelFolderLayoutCache(storage)
  const next: SidepanelFolderLayoutCache = { rows: null, collapsed: false, height: null, ...current, ...patch }
  if (current && current.rows === next.rows && current.collapsed === next.collapsed && current.height === next.height) return
  try {
    storage.setItem(SIDEPANEL_FOLDER_LAYOUT_CACHE_KEY, JSON.stringify(next))
  } catch {}
}
