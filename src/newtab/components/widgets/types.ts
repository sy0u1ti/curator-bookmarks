import type { MouseEvent as ReactMouseEvent } from 'react'
import { isSafeHttpUrl } from '../../../shared/safe-url'
import { buildChromeFaviconUrl } from '../../../shared/favicon-cache'
import { getSpeedDialFaviconLoadAttributes } from '../../speed-dial-load-attributes'
import type { BookmarkIconShellFavicon } from '../BookmarkIconShell'

export interface NewTabBookmarkItem {
  id: string
  title?: string
  url?: string
  dateAdded?: number
  parentId?: string
  folderPath?: string
}

export interface NewTabRecordOpenPayload {
  id: string
  url?: string
  title?: string
}

export type NewTabRecordOpenHandler = (bookmark: NewTabRecordOpenPayload) => void

export function stopModuleContextMenu(event: ReactMouseEvent<HTMLElement>): void {
  event.stopPropagation()
}

function getExtensionFaviconUrl(pageUrl: string, size = 32): string {
  if (typeof chrome === 'undefined' || typeof chrome.runtime?.getURL !== 'function') {
    return ''
  }
  try {
    const endpoint = chrome.runtime.getURL('/_favicon/')
    return buildChromeFaviconUrl(endpoint, pageUrl, { size })
  } catch {
    return ''
  }
}

/** @esbuild-test */
export function buildWidgetBookmarkFavicon(
  pageUrl: string,
  renderIndex: number
): BookmarkIconShellFavicon {
  const loadAttrs = getSpeedDialFaviconLoadAttributes(renderIndex)
  return {
    src: getExtensionFaviconUrl(pageUrl, 32),
    pageUrl,
    loading: loadAttrs.loading,
    fetchpriority: loadAttrs.fetchpriority
  }
}

function isSafeWidgetTabUrl(targetUrl: string): boolean {
  if (isSafeHttpUrl(targetUrl)) {
    return true
  }
  if (typeof chrome !== 'undefined' && typeof chrome.runtime?.getURL === 'function') {
    const extensionBase = chrome.runtime.getURL('')
    if (extensionBase && targetUrl.startsWith(extensionBase)) {
      return true
    }
  }
  return false
}

export function createChromeTab(
  options: chrome.tabs.CreateProperties
): Promise<chrome.tabs.Tab | undefined> {
  const targetUrl = String(options.url || '').trim()
  if (!targetUrl || !isSafeWidgetTabUrl(targetUrl)) {
    return Promise.resolve(undefined)
  }
  if (typeof chrome !== 'undefined' && typeof chrome.tabs?.create === 'function') {
    return new Promise((resolve, reject) => {
      chrome.tabs.create({ url: targetUrl, active: options.active ?? false }, (createdTab) => {
        const runtimeError = chrome.runtime?.lastError
        if (runtimeError) {
          reject(new Error(runtimeError.message))
          return
        }
        resolve(createdTab)
      })
    })
  }
  window.open(targetUrl, '_blank', 'noopener,noreferrer')
  return Promise.resolve(undefined)
}

export function openHttpLinkFromWidget(
  event: ReactMouseEvent<HTMLAnchorElement>,
  rawUrl: string,
  options: {
    openInNewTab?: boolean
    recordPayload?: NewTabRecordOpenPayload
    onRecordOpen?: NewTabRecordOpenHandler
    onError?: (message: string) => void
  } = {}
): void {
  const trimmedUrl = rawUrl.trim()
  if (!isSafeHttpUrl(trimmedUrl)) {
    event.preventDefault()
    options.onError?.('仅支持打开 http 或 https 链接')
    return
  }
  if (options.recordPayload) {
    options.onRecordOpen?.(options.recordPayload)
  }
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) {
    return
  }
  event.preventDefault()
  if (options.openInNewTab) {
    if (typeof chrome !== 'undefined' && typeof chrome.tabs?.create === 'function') {
      try {
        chrome.tabs.create({ url: trimmedUrl, active: true }, () => {
          if (chrome.runtime?.lastError) {
            options.onError?.('打开链接失败，请重试')
          }
        })
      } catch {
        options.onError?.('打开链接失败，请重试')
      }
      return
    }
    try {
      window.open(trimmedUrl, '_blank', 'noopener,noreferrer')
    } catch {
      options.onError?.('打开链接失败，请重试')
    }
    return
  }
  try {
    window.location.assign(trimmedUrl)
  } catch {
    options.onError?.('打开链接失败，请重试')
  }
}
