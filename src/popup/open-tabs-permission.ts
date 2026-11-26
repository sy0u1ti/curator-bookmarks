import {
  areOpenTabMapsEqual,
  buildOpenTabsByNormalizedUrl,
  type PopupOpenTabCandidate,
  type PopupOpenTabInfo
} from './popup-row-presentation.js'

export interface PopupPermissionsLike {
  contains?: (
    permissions: chrome.permissions.Permissions,
    callback?: (result: boolean) => void
  ) => boolean | Promise<boolean> | void
  request?: (
    permissions: chrome.permissions.Permissions,
    callback?: (granted: boolean) => void
  ) => boolean | Promise<boolean> | void
  onAdded?: {
    addListener?: (listener: (permissions: chrome.permissions.Permissions) => void) => void
    removeListener?: (listener: (permissions: chrome.permissions.Permissions) => void) => void
  }
  onRemoved?: {
    addListener?: (listener: (permissions: chrome.permissions.Permissions) => void) => void
    removeListener?: (listener: (permissions: chrome.permissions.Permissions) => void) => void
  }
}

export interface PopupTabsLike {
  query?: (
    queryInfo: chrome.tabs.QueryInfo,
    callback?: (result: PopupOpenTabCandidate[]) => void
  ) => PopupOpenTabCandidate[] | Promise<PopupOpenTabCandidate[]> | void
  onCreated?: {
    addListener?: (listener: () => void) => void
    removeListener?: (listener: () => void) => void
  }
  onUpdated?: {
    addListener?: (listener: (tabId: number, changeInfo?: chrome.tabs.OnUpdatedInfo) => void) => void
    removeListener?: (listener: (tabId: number, changeInfo?: chrome.tabs.OnUpdatedInfo) => void) => void
  }
  onRemoved?: {
    addListener?: (listener: () => void) => void
    removeListener?: (listener: () => void) => void
  }
}

export interface PopupRuntimeChromeLike {
  permissions?: PopupPermissionsLike
  tabs?: PopupTabsLike
  runtime?: {
    lastError?: { message?: string }
  }
}

export function includesTabsPermission(
  permissions: chrome.permissions.Permissions | null | undefined
): boolean {
  return Boolean(
    Array.isArray(permissions?.permissions) &&
      permissions.permissions.includes('tabs')
  )
}

function invokeBooleanPermissionApi(
  method: ((permissions: chrome.permissions.Permissions, callback?: (result: boolean) => void) => boolean | Promise<boolean> | void) | undefined,
  chromeApi: PopupRuntimeChromeLike | undefined
): Promise<boolean> {
  if (typeof method !== 'function') {
    return Promise.resolve(false)
  }
  return new Promise((resolve) => {
    let settled = false
    const finish = (value: unknown) => {
      if (settled) return
      settled = true
      resolve(value === true)
    }
    try {
      const maybePromise: unknown = method({ permissions: ['tabs'] }, (result) => {
        if (chromeApi?.runtime?.lastError) {
          finish(false)
          return
        }
        finish(result)
      })
      if (typeof maybePromise === 'boolean') {
        finish(maybePromise)
      } else if (
        typeof maybePromise === 'object' &&
        maybePromise !== null &&
        'then' in maybePromise &&
        typeof (maybePromise as PromiseLike<boolean>).then === 'function'
      ) {
        void Promise.resolve(maybePromise as PromiseLike<boolean>)
          .then((result) => finish(result))
          .catch(() => finish(false))
      }
    } catch {
      finish(false)
    }
  })
}

export function hasOpenTabsPermission(
  chromeApi: PopupRuntimeChromeLike | undefined = typeof chrome !== 'undefined' ? chrome : undefined
): Promise<boolean> {
  const permissionsApi = chromeApi?.permissions
  const containsMethod = permissionsApi?.contains
    ? permissionsApi.contains.bind(permissionsApi)
    : undefined
  return invokeBooleanPermissionApi(containsMethod, chromeApi)
}

export function requestOpenTabsPermissionGrant(
  chromeApi: PopupRuntimeChromeLike | undefined = typeof chrome !== 'undefined' ? chrome : undefined
): Promise<boolean> {
  const permissionsApi = chromeApi?.permissions
  const requestMethod = permissionsApi?.request
    ? permissionsApi.request.bind(permissionsApi)
    : undefined
  return invokeBooleanPermissionApi(requestMethod, chromeApi)
}

export function queryOpenTabsIfPermitted(
  chromeApi: PopupRuntimeChromeLike | undefined = typeof chrome !== 'undefined' ? chrome : undefined
): Promise<PopupOpenTabCandidate[]> {
  const tabsApi = chromeApi?.tabs
  if (!tabsApi || typeof tabsApi.query !== 'function') {
    return Promise.resolve([])
  }
  return new Promise((resolve) => {
    let settled = false
    const finish = (tabs: PopupOpenTabCandidate[] | undefined) => {
      if (settled) return
      settled = true
      resolve(Array.isArray(tabs) ? tabs : [])
    }
    try {
      const maybePromise: unknown = tabsApi.query({}, (tabs) => {
        if (chromeApi?.runtime?.lastError) {
          finish([])
          return
        }
        finish(tabs)
      })
      if (Array.isArray(maybePromise)) {
        finish(maybePromise)
      } else if (
        typeof maybePromise === 'object' &&
        maybePromise !== null &&
        'then' in maybePromise &&
        typeof (maybePromise as PromiseLike<PopupOpenTabCandidate[]>).then === 'function'
      ) {
        void Promise.resolve(maybePromise as PromiseLike<PopupOpenTabCandidate[]>)
          .then((tabs) => finish(tabs))
          .catch(() => finish([]))
      }
    } catch {
      finish([])
    }
  })
}

export interface OpenTabsTracker {
  start: () => Promise<boolean>
  stop: () => void
  refresh: () => Promise<void>
  requestPermission: () => Promise<boolean>
  getOpenTabs: () => Map<string, PopupOpenTabInfo>
  isPermissionGranted: () => boolean
}

export function createOpenTabsTracker({
  getChrome = () => (typeof chrome !== 'undefined' ? (chrome as PopupRuntimeChromeLike) : undefined),
  debounceMs = 40,
  onOpenTabsChange,
  onPermissionChange
}: {
  getChrome?: () => PopupRuntimeChromeLike | undefined
  debounceMs?: number
  onOpenTabsChange: (openTabs: Map<string, PopupOpenTabInfo>) => void
  onPermissionChange: (granted: boolean) => void
}): OpenTabsTracker {
  let active = false
  let sessionVersion = 0
  let permissionGranted = false
  let tabListenersBound = false
  let permissionListenersBound = false
  let refreshTimer: ReturnType<typeof setTimeout> | undefined
  let openTabsByNormalizedUrl = new Map<string, PopupOpenTabInfo>()

  const clearPendingTimer = () => {
    if (refreshTimer !== undefined) {
      clearTimeout(refreshTimer)
      refreshTimer = undefined
    }
  }

  const publishPermission = (granted: boolean) => {
    if (permissionGranted === granted) {
      return
    }
    permissionGranted = granted
    onPermissionChange(granted)
  }

  const clearOpenTabs = () => {
    if (openTabsByNormalizedUrl.size === 0) {
      return
    }
    openTabsByNormalizedUrl = new Map()
    onOpenTabsChange(openTabsByNormalizedUrl)
  }

  const refresh = async (expectedSession = sessionVersion): Promise<void> => {
    if (!active || !permissionGranted || expectedSession !== sessionVersion) {
      return
    }
    const tabs = await queryOpenTabsIfPermitted(getChrome())
    if (!active || !permissionGranted || expectedSession !== sessionVersion) {
      return
    }
    const nextMap = buildOpenTabsByNormalizedUrl(tabs)
    if (areOpenTabMapsEqual(openTabsByNormalizedUrl, nextMap)) {
      return
    }
    openTabsByNormalizedUrl = nextMap
    onOpenTabsChange(openTabsByNormalizedUrl)
  }

  const scheduleRefresh = () => {
    if (!active || !permissionGranted) {
      return
    }
    clearPendingTimer()
    const expectedSession = sessionVersion
    refreshTimer = setTimeout(() => {
      refreshTimer = undefined
      void refresh(expectedSession)
    }, debounceMs)
  }

  const handleTabCreated = () => {
    scheduleRefresh()
  }

  const handleTabUpdated = (_tabId: number, changeInfo?: chrome.tabs.OnUpdatedInfo) => {
    if (!changeInfo || changeInfo.url !== undefined || changeInfo.status === 'complete') {
      scheduleRefresh()
    }
  }

  const handleTabRemoved = () => {
    scheduleRefresh()
  }

  const bindTabListeners = () => {
    const tabsApi = getChrome()?.tabs
    if (tabListenersBound || !tabsApi) {
      return
    }
    tabsApi.onCreated?.addListener?.(handleTabCreated)
    tabsApi.onUpdated?.addListener?.(handleTabUpdated)
    tabsApi.onRemoved?.addListener?.(handleTabRemoved)
    tabListenersBound = true
  }

  const unbindTabListeners = () => {
    if (!tabListenersBound) {
      return
    }
    tabListenersBound = false
    const tabsApi = getChrome()?.tabs
    if (!tabsApi) {
      return
    }
    tabsApi.onCreated?.removeListener?.(handleTabCreated)
    tabsApi.onUpdated?.removeListener?.(handleTabUpdated)
    tabsApi.onRemoved?.removeListener?.(handleTabRemoved)
  }

  const activateTracking = (expectedSession = sessionVersion) => {
    publishPermission(true)
    bindTabListeners()
    void refresh(expectedSession)
  }

  const deactivateTracking = () => {
    clearPendingTimer()
    unbindTabListeners()
    publishPermission(false)
    clearOpenTabs()
  }

  const handlePermissionsAdded = (permissions: chrome.permissions.Permissions) => {
    if (!active || !includesTabsPermission(permissions)) {
      return
    }
    activateTracking(sessionVersion)
  }

  const handlePermissionsRemoved = (permissions: chrome.permissions.Permissions) => {
    if (!active || !includesTabsPermission(permissions)) {
      return
    }
    deactivateTracking()
  }

  const bindPermissionListeners = () => {
    const permissionsApi = getChrome()?.permissions
    if (permissionListenersBound || !permissionsApi) {
      return
    }
    permissionsApi.onAdded?.addListener?.(handlePermissionsAdded)
    permissionsApi.onRemoved?.addListener?.(handlePermissionsRemoved)
    permissionListenersBound = true
  }

  const unbindPermissionListeners = () => {
    if (!permissionListenersBound) {
      return
    }
    permissionListenersBound = false
    const permissionsApi = getChrome()?.permissions
    if (!permissionsApi) {
      return
    }
    permissionsApi.onAdded?.removeListener?.(handlePermissionsAdded)
    permissionsApi.onRemoved?.removeListener?.(handlePermissionsRemoved)
  }

  return {
    async start(): Promise<boolean> {
      active = true
      const expectedSession = ++sessionVersion
      bindPermissionListeners()
      const granted = await hasOpenTabsPermission(getChrome())
      if (!active || expectedSession !== sessionVersion) {
        return false
      }
      if (granted) {
        publishPermission(true)
        bindTabListeners()
        await refresh(expectedSession)
        return true
      }
      deactivateTracking()
      onPermissionChange(false)
      return false
    },
    stop(): void {
      active = false
      sessionVersion += 1
      clearPendingTimer()
      unbindTabListeners()
      unbindPermissionListeners()
      permissionGranted = false
      openTabsByNormalizedUrl = new Map()
    },
    async refresh(): Promise<void> {
      await refresh(sessionVersion)
    },
    async requestPermission(): Promise<boolean> {
      const expectedSession = sessionVersion
      const granted = await requestOpenTabsPermissionGrant(getChrome())
      if (!active || expectedSession !== sessionVersion) {
        return granted
      }
      if (granted) {
        publishPermission(true)
        bindTabListeners()
        await refresh(expectedSession)
        return true
      }
      deactivateTracking()
      onPermissionChange(false)
      return false
    },
    getOpenTabs(): Map<string, PopupOpenTabInfo> {
      return openTabsByNormalizedUrl
    },
    isPermissionGranted(): boolean {
      return permissionGranted
    }
  }
}
