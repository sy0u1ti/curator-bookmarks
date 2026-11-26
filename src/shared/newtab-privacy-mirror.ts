export const NEWTAB_PRIVACY_MODE_LOCAL_MIRROR_KEY = 'curatorNewTabPrivacyModeMirror'
export const NEWTAB_BOOKMARK_PREBOOT_LOCAL_KEY = 'curatorNewTabBookmarkPreboot'
export const NEWTAB_GLASS_SETTINGS_LOCAL_CACHE_KEY = 'curator-newtab-glass-v1'

type ReadableMirrorStorage = Pick<Storage, 'getItem'>
type WritableMirrorStorage = Pick<Storage, 'setItem' | 'removeItem'>

function resolveMirrorStorage(): Storage | null {
  try {
    if (typeof globalThis !== 'undefined' && 'localStorage' in globalThis && globalThis.localStorage) {
      return globalThis.localStorage
    }
  } catch {
    return null
  }
  return null
}

export function readNewtabPrivacyLocalMirror(
  storage?: ReadableMirrorStorage | null
): boolean {
  const target = storage ?? resolveMirrorStorage()
  if (!target) {
    return false
  }
  try {
    const rawValue = target.getItem(NEWTAB_PRIVACY_MODE_LOCAL_MIRROR_KEY)
    return rawValue === '1' || rawValue === 'true'
  } catch {
    return false
  }
}

export function writeNewtabPrivacyLocalMirror(
  enabled: boolean,
  storage?: WritableMirrorStorage | null
): void {
  const target = storage ?? resolveMirrorStorage()
  if (!target) {
    return
  }
  try {
    if (enabled) {
      target.setItem(NEWTAB_PRIVACY_MODE_LOCAL_MIRROR_KEY, '1')
      target.removeItem(NEWTAB_BOOKMARK_PREBOOT_LOCAL_KEY)
    } else {
      target.removeItem(NEWTAB_PRIVACY_MODE_LOCAL_MIRROR_KEY)
    }
  } catch (error) {
    console.warn('[Curator] 写入隐私模式本地镜像失败', error)
  }
}
