import { SECTION_META } from './shared-options/constants.js'

export type OptionsSectionKey = keyof typeof SECTION_META

export interface OptionsSectionNavigationOptions {
  revealTarget?: boolean
}

export interface OptionsSectionChangeEvent {
  revealTarget: boolean
}

type OptionsSectionChangeListener = (event: OptionsSectionChangeEvent) => void

const optionsSectionChangeListeners = new Set<OptionsSectionChangeListener>()

export function normalizeOptionsSectionKey(key: string): OptionsSectionKey {
  if (key === 'ai-tag-data') {
    return 'backup'
  }
  if (key === 'insights') {
    return 'tags'
  }
  if (key === 'bookmark-history') {
    return 'ai'
  }

  return key in SECTION_META ? (key as OptionsSectionKey) : 'general'
}

export function readOptionsSectionKeyFromHash(hash: string): OptionsSectionKey {
  if (hash === '#general:ai-provider') return 'ai-settings'
  const rawKey = hash.replace(/^#/, '').split(':')[0] || 'general'
  return normalizeOptionsSectionKey(rawKey)
}

export function readOptionsSectionKey(): OptionsSectionKey {
  return readOptionsSectionKeyFromHash(window.location.hash)
}

export function readOptionsSectionAnchor(): string {
  const raw = window.location.hash.replace(/^#/, '')
  const separatorIndex = raw.indexOf(':')
  if (separatorIndex >= 0) {
    return raw.slice(separatorIndex + 1)
  }
  if (raw === 'bookmark-history') {
    return 'history'
  }
  return ''
}

export function getOptionsSectionNavigationFromLink(
  link: HTMLAnchorElement
): { hash: string; key: OptionsSectionKey } | null {
  const targetUrl = new URL(link.href, window.location.href)
  if (targetUrl.origin !== window.location.origin || targetUrl.pathname !== window.location.pathname) {
    return null
  }

  const hash = targetUrl.hash || ''
  const rawKey = hash.replace(/^#/, '').split(':')[0] || ''
  const key = normalizeOptionsSectionKey(rawKey)
  if (!rawKey || key !== rawKey) {
    return null
  }

  return { hash, key }
}

export function navigateToOptionsSectionHash(
  hash: string,
  options?: OptionsSectionNavigationOptions
): void {
  if (window.location.hash !== hash) {
    window.history.pushState(null, '', hash)
  }
  notifyOptionsSectionChanged({ revealTarget: options?.revealTarget ?? true })
}

const OPTIONS_EMPTY_STATE_CTA_NAVIGATION: Record<string, string> = {
  'run-availability': '#availability',
  'open-auto-analyze': '#general',
  'configure-ai': '#ai-settings',
  'redirect-info': '#redirects',
  'availability-info': '#availability',
  'recycle-info': '#recycle',
  'open-tags': '#tags',
  'open-insights': '#tags',
  'open-url-cleaner': '#url-cleaner',
  'open-rules': '#rules'
}

export function navigateToOptionsEmptyStateAction(action: string): void {
  const targetHash = OPTIONS_EMPTY_STATE_CTA_NAVIGATION[action]
  if (!targetHash) {
    return
  }

  navigateToOptionsSectionHash(targetHash)
}

function notifyOptionsSectionChanged(event: OptionsSectionChangeEvent): void {
  optionsSectionChangeListeners.forEach((listener) => listener(event))
}

export function subscribeToOptionsSectionChanges(listener: OptionsSectionChangeListener): () => void {
  optionsSectionChangeListeners.add(listener)
  return () => {
    optionsSectionChangeListeners.delete(listener)
  }
}
