import { withLocalStorageTransaction } from '../shared/storage.js'

export type WallpaperGalleryCategoryId =
  | 'featured'
  | 'bing'
  | 'spotlight'
  | 'anime-scenery'
  | 'anime-art'
  | 'anime-fantasy'
  | 'cosmos-nature'
  | 'favorites'

export type WallpaperGalleryLiveCategoryId = Exclude<WallpaperGalleryCategoryId, 'favorites'>

export interface WallpaperGalleryCategoryMeta {
  id: WallpaperGalleryCategoryId
  label: string
  description: string
  refreshable: boolean
  supportsDailyRotate: boolean
}

export interface WallpaperGalleryItem {
  id: string
  title: string
  credit: string
  category: WallpaperGalleryLiveCategoryId
  thumbUrl: string
  fullUrl: string
  resolutionLabel: string
  addedAt?: number
}

export interface WallpaperDailySettings {
  enabled: boolean
  category: WallpaperGalleryLiveCategoryId
  lastRotatedDate: string
  lastWallpaperUrl: string
}

export const WALLPAPER_FAVORITES_STORAGE_KEY = 'curatorNewtabWallpaperFavorites'
export const WALLPAPER_DAILY_STORAGE_KEY = 'curatorNewtabWallpaperDaily'
export const WALLPAPER_DAILY_CLAIM_STORAGE_KEY = 'curatorNewtabWallpaperDailyClaim'
export const MAX_FAVORITE_WALLPAPERS = 60
const DAILY_ROTATION_CLAIM_TTL_MS = 45_000

interface WallpaperDailyRotationClaim {
  dateStamp: string
  claimId: string
  claimUntil: number
}

export interface LoadWallpaperDailySettingsResult {
  ok: boolean
  settings: WallpaperDailySettings
  error?: string
}

export interface LoadWallpaperFavoritesResult {
  ok: boolean
  items: WallpaperGalleryItem[]
  error?: string
}

export interface ToggleWallpaperFavoriteResult {
  favorites: WallpaperGalleryItem[]
  isFavorite: boolean
}

export const WALLPAPER_GALLERY_CATEGORIES: readonly WallpaperGalleryCategoryMeta[] = [
  { id: 'featured', label: '编辑精选', description: '2.5K 暗调质感与自然光影', refreshable: true, supportsDailyRotate: true },
  { id: 'bing', label: '必应 4K', description: '必应全球每日超清摄影', refreshable: true, supportsDailyRotate: true },
  { id: 'spotlight', label: 'Windows 聚焦', description: '微软精选风光与人文摄影', refreshable: true, supportsDailyRotate: true },
  { id: 'anime-scenery', label: '二次元风景', description: '2K~4K 治愈系动漫场景', refreshable: true, supportsDailyRotate: true },
  { id: 'anime-art', label: '二次元插画', description: '2K~4K 宽屏动漫插画', refreshable: true, supportsDailyRotate: true },
  { id: 'anime-fantasy', label: '二次元奇幻', description: '4K~8K 幻想与游戏世界', refreshable: true, supportsDailyRotate: true },
  { id: 'cosmos-nature', label: '摄影与星空', description: '维基精选 4K 风景、星空与建筑', refreshable: true, supportsDailyRotate: true },
  { id: 'favorites', label: '我的收藏', description: '已收藏的高清壁纸', refreshable: false, supportsDailyRotate: false }
]

export const WALLPAPER_CATEGORY_HOST_PERMISSIONS: Readonly<
  Record<WallpaperGalleryCategoryId, readonly string[]>
> = {
  featured: [],
  bing: ['https://bing.biturl.top/*', 'https://peapix.com/*'],
  spotlight: ['https://peapix.com/*'],
  'anime-scenery': ['https://t.alcy.cc/*'],
  'anime-art': ['https://t.alcy.cc/*'],
  'anime-fantasy': ['https://t.alcy.cc/*'],
  'cosmos-nature': ['https://commons.wikimedia.org/*'],
  favorites: []
}

export const WALLPAPER_CATEGORY_DATA_SOURCES: Readonly<
  Record<WallpaperGalleryCategoryId, string>
> = {
  featured: '',
  bing: 'bing.biturl.top、peapix.com',
  spotlight: 'peapix.com',
  'anime-scenery': 't.alcy.cc',
  'anime-art': 't.alcy.cc',
  'anime-fantasy': 't.alcy.cc',
  'cosmos-nature': 'commons.wikimedia.org',
  favorites: ''
}

export interface WallpaperHostPermissionsApi {
  contains?: (
    permissions: chrome.permissions.Permissions,
    callback?: (result: boolean) => void
  ) => unknown
  request?: (
    permissions: chrome.permissions.Permissions,
    callback?: (granted: boolean) => void
  ) => unknown
}

export interface WallpaperPermissionOptions {
  permissionsApi?: WallpaperHostPermissionsApi | null
  runtime?: { lastError?: { message?: string } } | null
}

export class WallpaperHostPermissionError extends Error {
  readonly code = 'HOST_PERMISSION_REQUIRED' as const
  readonly category: WallpaperGalleryCategoryId
  readonly origins: readonly string[]

  constructor(category: WallpaperGalleryCategoryId, origins: readonly string[]) {
    const sourceLabel = WALLPAPER_CATEGORY_DATA_SOURCES[category] || origins.join('、')
    super(sourceLabel ? `未授予访问 ${sourceLabel} 的网络权限` : '未授予外部壁纸源网络权限')
    this.name = 'WallpaperHostPermissionError'
    this.category = category
    this.origins = [...origins]
  }
}

export function isWallpaperHostPermissionError(error: unknown): error is WallpaperHostPermissionError {
  return (
    error instanceof WallpaperHostPermissionError ||
    (typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      (error as { code?: unknown }).code === 'HOST_PERMISSION_REQUIRED')
  )
}

export function getWallpaperCategoryHostPermissions(
  category: WallpaperGalleryCategoryId
): readonly string[] {
  return WALLPAPER_CATEGORY_HOST_PERMISSIONS[category] ?? []
}

export function getWallpaperCategoryDataSourceLabel(
  category: WallpaperGalleryCategoryId
): string {
  return WALLPAPER_CATEGORY_DATA_SOURCES[category] ?? ''
}

export function wallpaperCategoryRequiresHostPermission(
  category: WallpaperGalleryCategoryId
): boolean {
  return getWallpaperCategoryHostPermissions(category).length > 0
}

export const DEFAULT_WALLPAPER_DAILY_SETTINGS: WallpaperDailySettings = {
  enabled: false,
  category: 'bing',
  lastRotatedDate: '',
  lastWallpaperUrl: ''
}

interface FeaturedWallpaperSeed {
  photoId: string
  title: string
  credit: string
}

const FEATURED_WALLPAPER_SEEDS: readonly FeaturedWallpaperSeed[] = [
  { photoId: 'photo-1519681393784-d120267933ba', title: '星河山脊', credit: 'Unsplash · 自然星空' },
  { photoId: 'photo-1506744038136-46273834b3fb', title: '阿尔卑斯晨雾', credit: 'Unsplash · 自然风景' },
  { photoId: 'photo-1531366936337-7c912a4589a7', title: '极光夜空', credit: 'Unsplash · 星空宇宙' },
  { photoId: 'photo-1462331940025-496dfbfc7564', title: '深海星云', credit: 'Unsplash · 星空宇宙' },
  { photoId: 'photo-1540959733332-eab4deabeeaf', title: '暗夜霓虹东京', credit: 'Unsplash · 赛博城市' },
  { photoId: 'photo-1519608487953-e999c86e7455', title: '赛博雨夜街头', credit: 'Unsplash · 赛博城市' },
  { photoId: 'photo-1448375240586-882707db888b', title: '雾霭森林松影', credit: 'Unsplash · 极简暗调' },
  { photoId: 'photo-1470071459604-3b5ec3a7fe05', title: '云海山巅微光', credit: 'Unsplash · 极简暗调' },
  { photoId: 'photo-1464822759023-fed622ff2c3b', title: '雪山镜湖日落', credit: 'Unsplash · 自然风景' },
  { photoId: 'photo-1507525428034-b723cf961d3e', title: '静谧海浪微光', credit: 'Unsplash · 极简暗调' },
  { photoId: 'photo-1476514525535-07fb3b4ae5f1', title: '秋日湖畔山谷', credit: 'Unsplash · 自然风景' },
  { photoId: 'photo-1486406146926-c627a92ad1ab', title: '暗调几何建筑', credit: 'Unsplash · 建筑光影' },
  { photoId: 'photo-1490806843957-31f4c9a91c65', title: '富士山暮色', credit: 'Unsplash · 自然风景' },
  { photoId: 'photo-1419242902214-272b3f66ee7a', title: '沙漠星空银河', credit: 'Unsplash · 星空宇宙' },
  { photoId: 'photo-1493976040374-85c8e12f0c0e', title: '雨后京都古巷', credit: 'Unsplash · 城市人文' },
  { photoId: 'photo-1518837695005-2083093ee35b', title: '深邃海洋俯拍', credit: 'Unsplash · 极简暗调' }
]

export const FEATURED_WALLPAPERS: readonly WallpaperGalleryItem[] = FEATURED_WALLPAPER_SEEDS.map((seed) => ({
  id: `featured:${seed.photoId}`,
  title: seed.title,
  credit: seed.credit,
  category: 'featured',
  thumbUrl: `https://images.unsplash.com/${seed.photoId}?auto=format&fit=crop&w=640&q=75`,
  fullUrl: `https://images.unsplash.com/${seed.photoId}?auto=format&fit=crop&w=2560&q=85`,
  resolutionLabel: '2.5K'
}))

const MAX_WALLPAPER_URL_LENGTH = 1024
const FETCH_TIMEOUT_MS = 12000
const MIN_BING_PRIMARY_ITEMS = 4
const BING_PRIMARY_FETCH_CONCURRENCY = 4
const WIKIMEDIA_MIN_WIDTH = 1920
const WIKIMEDIA_THUMB_WIDTH = '960'
const WIKIMEDIA_CATEGORY_LIMIT = '16'
const WIKIMEDIA_MIN_RATIO = 1.32
const WIKIMEDIA_MAX_RATIO = 2.2
const WIKIMEDIA_IMAGE_EXTENSION_PATTERN = /\.(?:jpe?g|png|webp)$/i
const WIKIMEDIA_MAX_ORIGINAL_BYTES = 16 * 1024 * 1024
const DATE_STAMP_PATTERN = /^\d{4}-\d{2}-\d{2}$/
const CONTROL_OR_SPACE_PATTERN = /[\s\u0000-\u001f\u007f]/

const LIVE_CATEGORY_ID_SET = new Set<WallpaperGalleryLiveCategoryId>([
  'featured',
  'bing',
  'spotlight',
  'anime-scenery',
  'anime-art',
  'anime-fantasy',
  'cosmos-nature'
])

const WIKIMEDIA_FEATURED_CATEGORIES = [
  'Category:Featured_pictures_of_landscapes',
  'Category:Featured_pictures_of_astronomy',
  'Category:Featured_pictures_of_architecture'
] as const

const sessionCache = new Map<WallpaperGalleryLiveCategoryId, WallpaperGalleryItem[]>()
const wikimediaCategoryCursors = new Map<string, string>()
const seenAnimeCategoryUrls = new Map<WallpaperGalleryLiveCategoryId, Set<string>>()
let featuredRefreshOffset = 0
let wikimediaRotationOffset = 0
let spotlightRefreshCount = 0

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isLiveCategoryId(value: unknown): value is WallpaperGalleryLiveCategoryId {
  return typeof value === 'string' && LIVE_CATEGORY_ID_SET.has(value as WallpaperGalleryLiveCategoryId)
}

interface ChromeStorageLocalApi {
  get: (keys: string, callback: (items: Record<string, unknown>) => void) => void
  set: (payload: Record<string, unknown>, callback: () => void) => void
  remove?: (keys: string | string[], callback: () => void) => void
}

interface ChromeRuntimeLike {
  runtime?: {
    lastError?: { message?: string }
  }
  storage?: {
    local?: ChromeStorageLocalApi
  }
  permissions?: WallpaperHostPermissionsApi
}

function resolveWallpaperPermissionsContext(options?: WallpaperPermissionOptions): {
  permissionsApi: WallpaperHostPermissionsApi | null
  runtime: { lastError?: { message?: string } } | null
} {
  const globalChrome = (globalThis as { chrome?: ChromeRuntimeLike }).chrome
  const permissionsApi =
    options && 'permissionsApi' in options
      ? (options.permissionsApi ?? null)
      : (globalChrome?.permissions ?? null)
  const runtime =
    options && 'runtime' in options
      ? (options.runtime ?? null)
      : (globalChrome?.runtime ?? null)
  return { permissionsApi, runtime }
}

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    'then' in value &&
    typeof (value as { then?: unknown }).then === 'function'
  )
}

export function hasWallpaperCategoryHostPermission(
  category: WallpaperGalleryCategoryId,
  options?: WallpaperPermissionOptions
): Promise<boolean> {
  const origins = [...getWallpaperCategoryHostPermissions(category)]
  if (origins.length === 0) {
    return Promise.resolve(true)
  }

  const { permissionsApi, runtime } = resolveWallpaperPermissionsContext(options)
  if (!permissionsApi || typeof permissionsApi.contains !== 'function') {
    return Promise.resolve(true)
  }

  return new Promise<boolean>((resolve) => {
    let settled = false
    const finish = (granted: boolean) => {
      if (settled) {
        return
      }
      settled = true
      resolve(granted)
    }

    try {
      const maybeResult = permissionsApi.contains!({ origins }, (granted) => {
        if (runtime?.lastError) {
          finish(false)
          return
        }
        finish(Boolean(granted))
      })
      if (typeof maybeResult === 'boolean') {
        finish(!runtime?.lastError && maybeResult)
      } else if (isPromiseLike(maybeResult)) {
        maybeResult.then(
          (granted) => finish(!runtime?.lastError && Boolean(granted)),
          () => finish(false)
        )
      }
    } catch {
      finish(false)
    }
  })
}

export function requestWallpaperCategoryHostPermission(
  category: WallpaperGalleryCategoryId,
  options?: WallpaperPermissionOptions
): Promise<boolean> {
  const origins = [...getWallpaperCategoryHostPermissions(category)]
  if (origins.length === 0) {
    return Promise.resolve(true)
  }

  const { permissionsApi, runtime } = resolveWallpaperPermissionsContext(options)
  if (!permissionsApi || typeof permissionsApi.request !== 'function') {
    if (permissionsApi && typeof permissionsApi.contains === 'function') {
      return hasWallpaperCategoryHostPermission(category, options)
    }
    return Promise.resolve(true)
  }

  return new Promise<boolean>((resolve) => {
    let settled = false
    const finish = (granted: boolean) => {
      if (settled) {
        return
      }
      settled = true
      resolve(granted)
    }

    try {
      const maybeResult = permissionsApi.request!({ origins }, (granted) => {
        if (runtime?.lastError) {
          finish(false)
          return
        }
        finish(Boolean(granted))
      })
      if (typeof maybeResult === 'boolean') {
        finish(!runtime?.lastError && maybeResult)
      } else if (isPromiseLike(maybeResult)) {
        maybeResult.then(
          (granted) => finish(!runtime?.lastError && Boolean(granted)),
          () => finish(false)
        )
      }
    } catch {
      finish(false)
    }
  })
}

function getChromeRuntime(): ChromeRuntimeLike | null {
  const candidate = (globalThis as { chrome?: ChromeRuntimeLike }).chrome
  if (
    candidate &&
    typeof candidate.storage?.local?.get === 'function' &&
    typeof candidate.storage?.local?.set === 'function'
  ) {
    return candidate
  }
  return null
}

function readChromeLocalStorageValue(storageKey: string): Promise<unknown> {
  const chromeRuntime = getChromeRuntime()
  const localArea = chromeRuntime?.storage?.local
  if (!chromeRuntime || !localArea) {
    return Promise.resolve(undefined)
  }

  return new Promise((resolve, reject) => {
    localArea.get(storageKey, (items) => {
      const lastError = chromeRuntime.runtime?.lastError
      if (lastError) {
        reject(new Error(lastError.message || 'Failed to read chrome.storage.local'))
        return
      }
      resolve(items ? items[storageKey] : undefined)
    })
  })
}

function writeChromeLocalStorageValue(storageKey: string, value: unknown): Promise<void> {
  const chromeRuntime = getChromeRuntime()
  const localArea = chromeRuntime?.storage?.local
  if (!chromeRuntime || !localArea) {
    return Promise.resolve()
  }

  return new Promise((resolve, reject) => {
    localArea.set({ [storageKey]: value }, () => {
      const lastError = chromeRuntime.runtime?.lastError
      if (lastError) {
        reject(new Error(lastError.message || 'Failed to write chrome.storage.local'))
        return
      }
      resolve()
    })
  })
}

function hasBrowserLocalStorage(): boolean {
  return (
    typeof globalThis.localStorage !== 'undefined' &&
    typeof globalThis.localStorage?.getItem === 'function' &&
    typeof globalThis.localStorage?.setItem === 'function'
  )
}

function padTwoDigits(value: number): string {
  return String(value).padStart(2, '0')
}

function createAbortError(): Error {
  const error = new Error('Wallpaper request aborted')
  error.name = 'AbortError'
  return error
}

export function isSafeWallpaperUrl(value: unknown): boolean {
  if (typeof value !== 'string') {
    return false
  }
  const trimmed = value.trim()
  if (trimmed.length === 0 || trimmed.length > MAX_WALLPAPER_URL_LENGTH || value.length > MAX_WALLPAPER_URL_LENGTH) {
    return false
  }
  if (CONTROL_OR_SPACE_PATTERN.test(trimmed)) {
    return false
  }
  try {
    const parsedUrl = new URL(trimmed)
    return parsedUrl.protocol === 'https:' && parsedUrl.hostname.length > 0
  } catch {
    return false
  }
}

export function parseAlcyUrlLines(text: string): string[] {
  if (typeof text !== 'string' || text.length === 0) {
    return []
  }

  const seenUrls = new Set<string>()
  const parsedUrls: string[] = []
  const lines = text.split(/\r?\n/)

  for (const rawLine of lines) {
    const candidate = rawLine.trim()
    if (!candidate || !isSafeWallpaperUrl(candidate) || seenUrls.has(candidate)) {
      continue
    }
    seenUrls.add(candidate)
    parsedUrls.push(candidate)
  }

  return parsedUrls
}

function extractBingDedupeKey(fullUrl: string): string {
  const regionalMatch = fullUrl.match(/OHR\.(.+?)_(?:[A-Za-z]{2}-[A-Za-z]{2}|ROW)\d+/i)
  if (regionalMatch?.[1]) {
    return `ohr:${regionalMatch[1].toLowerCase()}`
  }

  const genericOhrMatch = fullUrl.match(/OHR\.([^&_]+?)(?:_UHD|_1920x1080|_800x480)?\.(?:jpe?g|png|webp)/i)
  if (genericOhrMatch?.[1]) {
    return `ohr:${genericOhrMatch[1].toLowerCase()}`
  }

  try {
    const parsedUrl = new URL(fullUrl)
    parsedUrl.hash = ''
    return parsedUrl.toString()
  } catch {
    return fullUrl
  }
}

function parseBingCopyrightParts(
  copyrightValue: unknown,
  fallbackTitleValue: unknown
): { title: string; credit: string } {
  const rawCopyright = typeof copyrightValue === 'string' ? copyrightValue.trim() : ''
  const fallbackTitle = typeof fallbackTitleValue === 'string' ? fallbackTitleValue.trim() : ''

  if (rawCopyright.length > 0) {
    const splitIndex = rawCopyright.lastIndexOf(' (')
    if (splitIndex > 0) {
      const titlePart = rawCopyright.slice(0, splitIndex).trim()
      const creditRaw = rawCopyright.slice(splitIndex + 2).trim()
      const creditPart = creditRaw.endsWith(')') ? creditRaw.slice(0, -1).trim() : creditRaw
      return {
        title: titlePart || fallbackTitle || '必应每日壁纸',
        credit: creditPart || 'Bing 每日壁纸'
      }
    }

    return {
      title: rawCopyright,
      credit: 'Bing 每日壁纸'
    }
  }

  return {
    title: fallbackTitle || '必应每日壁纸',
    credit: 'Bing 每日壁纸'
  }
}

export function parseBingBiturlItems(records: unknown[]): WallpaperGalleryItem[] {
  if (!Array.isArray(records) || records.length === 0) {
    return []
  }

  const seenKeys = new Set<string>()
  const parsedItems: WallpaperGalleryItem[] = []

  for (const rawRecord of records) {
    if (!isPlainRecord(rawRecord)) {
      continue
    }

    const rawUrl = typeof rawRecord.url === 'string' ? rawRecord.url.trim() : ''
    if (!isSafeWallpaperUrl(rawUrl)) {
      continue
    }

    const dedupeKey = extractBingDedupeKey(rawUrl)
    if (seenKeys.has(dedupeKey)) {
      continue
    }
    seenKeys.add(dedupeKey)

    const thumbCandidate = /_UHD\.jpg/i.test(rawUrl)
      ? rawUrl.replace(/_UHD\.jpg/i, '_800x480.jpg')
      : rawUrl
    const safeThumbUrl = isSafeWallpaperUrl(thumbCandidate) ? thumbCandidate : rawUrl
    const { title, credit } = parseBingCopyrightParts(rawRecord.copyright, rawRecord.title)

    parsedItems.push({
      id: `bing:${dedupeKey}`,
      title,
      credit,
      category: 'bing',
      thumbUrl: safeThumbUrl,
      fullUrl: rawUrl,
      resolutionLabel: '4K'
    })
  }

  return parsedItems
}

export function parsePeapixFeedItems(
  records: unknown[],
  category: 'bing' | 'spotlight'
): WallpaperGalleryItem[] {
  if (!Array.isArray(records) || records.length === 0) {
    return []
  }

  const seenUrls = new Set<string>()
  const parsedItems: WallpaperGalleryItem[] = []
  const defaultTitle = category === 'spotlight' ? 'Windows 聚焦壁纸' : '必应每日壁纸'
  const defaultCredit = category === 'spotlight' ? 'Windows 聚焦' : 'Bing 每日壁纸'
  const resolutionLabel = category === 'spotlight' ? '2K' : 'HD'

  for (const rawRecord of records) {
    if (!isPlainRecord(rawRecord)) {
      continue
    }

    const rawFullUrl = typeof rawRecord.fullUrl === 'string' ? rawRecord.fullUrl.trim() : ''
    const rawImageUrl = typeof rawRecord.imageUrl === 'string' ? rawRecord.imageUrl.trim() : ''
    const resolvedFullUrl = isSafeWallpaperUrl(rawFullUrl)
      ? rawFullUrl
      : isSafeWallpaperUrl(rawImageUrl)
        ? rawImageUrl
        : ''

    if (!resolvedFullUrl || seenUrls.has(resolvedFullUrl)) {
      continue
    }
    seenUrls.add(resolvedFullUrl)

    const rawThumbUrl = typeof rawRecord.thumbUrl === 'string' ? rawRecord.thumbUrl.trim() : ''
    const resolvedThumbUrl = isSafeWallpaperUrl(rawThumbUrl) ? rawThumbUrl : resolvedFullUrl
    const rawTitle = typeof rawRecord.title === 'string' ? rawRecord.title.trim() : ''
    const rawCopyright = typeof rawRecord.copyright === 'string' ? rawRecord.copyright.trim() : ''

    parsedItems.push({
      id: `${category}:${resolvedFullUrl}`,
      title: rawTitle || defaultTitle,
      credit: rawCopyright || defaultCredit,
      category,
      thumbUrl: resolvedThumbUrl,
      fullUrl: resolvedFullUrl,
      resolutionLabel
    })
  }

  return parsedItems
}

function cleanWikimediaTitle(rawTitle: unknown): string {
  if (typeof rawTitle !== 'string') {
    return '维基精选摄影'
  }
  const stripped = rawTitle
    .trim()
    .replace(/^File:/i, '')
    .replace(/\.[^.]+$/, '')
    .replace(/_/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return stripped || '维基精选摄影'
}

export function parseWikimediaFeaturedPages(payload: unknown): {
  items: WallpaperGalleryItem[]
  nextCursor: string
} {
  if (!isPlainRecord(payload)) {
    return { items: [], nextCursor: '' }
  }

  const continueRecord = isPlainRecord(payload.continue) ? payload.continue : null
  const nextCursor =
    typeof continueRecord?.gcmcontinue === 'string' ? continueRecord.gcmcontinue.trim() : ''

  const queryRecord = isPlainRecord(payload.query) ? payload.query : null
  const rawPages = queryRecord?.pages
  const pageList: unknown[] = Array.isArray(rawPages)
    ? rawPages
    : isPlainRecord(rawPages)
      ? Object.values(rawPages)
      : []

  const seenUrls = new Set<string>()
  const parsedItems: WallpaperGalleryItem[] = []

  for (const rawPage of pageList) {
    if (!isPlainRecord(rawPage) || !Array.isArray(rawPage.imageinfo) || rawPage.imageinfo.length === 0) {
      continue
    }

    const imageInfo = rawPage.imageinfo[0]
    if (!isPlainRecord(imageInfo)) {
      continue
    }

    const width = typeof imageInfo.width === 'number' ? imageInfo.width : 0
    const height = typeof imageInfo.height === 'number' ? imageInfo.height : 0
    if (!Number.isFinite(width) || !Number.isFinite(height) || width < WIKIMEDIA_MIN_WIDTH || height <= 0) {
      continue
    }

    const aspectRatio = width / height
    if (aspectRatio < WIKIMEDIA_MIN_RATIO || aspectRatio > WIKIMEDIA_MAX_RATIO) {
      continue
    }

    const originalUrl = typeof imageInfo.url === 'string' ? imageInfo.url.trim() : ''
    if (!isSafeWallpaperUrl(originalUrl)) {
      continue
    }

    let originalPathname = ''
    try {
      originalPathname = new URL(originalUrl).pathname
    } catch {
      continue
    }

    if (!WIKIMEDIA_IMAGE_EXTENSION_PATTERN.test(originalPathname)) {
      continue
    }

    const responsiveUrls = isPlainRecord(imageInfo.responsiveUrls) ? imageInfo.responsiveUrls : null
    const responsiveTwoUrl = typeof responsiveUrls?.['2'] === 'string' ? responsiveUrls['2'].trim() : ''
    const responsiveOnePointFiveUrl =
      typeof responsiveUrls?.['1.5'] === 'string' ? responsiveUrls['1.5'].trim() : ''
    const responsiveOneUrl = typeof responsiveUrls?.['1'] === 'string' ? responsiveUrls['1'].trim() : ''
    const rawThumbUrl = typeof imageInfo.thumburl === 'string' ? imageInfo.thumburl.trim() : ''
    const originalSizeBytes =
      typeof imageInfo.size === 'number' && Number.isFinite(imageInfo.size) ? imageInfo.size : 0
    const thumbWidth =
      typeof imageInfo.thumbwidth === 'number' && Number.isFinite(imageInfo.thumbwidth) ? imageInfo.thumbwidth : 0
    const preferOriginalUrl = originalSizeBytes <= 0 || originalSizeBytes <= WIKIMEDIA_MAX_ORIGINAL_BYTES

    const resolvedFullUrl = preferOriginalUrl
      ? originalUrl
      : isSafeWallpaperUrl(responsiveTwoUrl)
        ? responsiveTwoUrl
        : isSafeWallpaperUrl(responsiveOnePointFiveUrl)
          ? responsiveOnePointFiveUrl
          : isSafeWallpaperUrl(rawThumbUrl)
            ? rawThumbUrl
            : originalUrl
    const resolvedThumbUrl = isSafeWallpaperUrl(responsiveOneUrl)
      ? responsiveOneUrl
      : isSafeWallpaperUrl(rawThumbUrl)
        ? rawThumbUrl
        : originalUrl
    const effectiveFullWidth =
      resolvedFullUrl === originalUrl
        ? width
        : resolvedFullUrl === responsiveTwoUrl
          ? Math.min(width, thumbWidth > 0 ? thumbWidth * 2 : width)
          : resolvedFullUrl === responsiveOnePointFiveUrl
            ? Math.min(width, thumbWidth > 0 ? Math.round(thumbWidth * 1.5) : width)
            : Math.min(width, thumbWidth > 0 ? thumbWidth : WIKIMEDIA_MIN_WIDTH)

    if (seenUrls.has(resolvedFullUrl)) {
      continue
    }
    seenUrls.add(resolvedFullUrl)

    const pageIdText =
      typeof rawPage.pageid === 'number' && Number.isFinite(rawPage.pageid)
        ? String(rawPage.pageid)
        : resolvedFullUrl

    parsedItems.push({
      id: `cosmos-nature:${pageIdText}`,
      title: cleanWikimediaTitle(rawPage.title),
      credit: 'Wikimedia Commons · 精选摄影',
      category: 'cosmos-nature',
      thumbUrl: resolvedThumbUrl,
      fullUrl: resolvedFullUrl,
      resolutionLabel: effectiveFullWidth >= 3840 ? '4K' : '2K'
    })
  }

  return {
    items: parsedItems,
    nextCursor
  }
}

function normalizeWallpaperItemRecord(rawItem: unknown): WallpaperGalleryItem | null {
  if (!isPlainRecord(rawItem)) {
    return null
  }

  const fullUrl = typeof rawItem.fullUrl === 'string' ? rawItem.fullUrl.trim() : ''
  if (!isSafeWallpaperUrl(fullUrl)) {
    return null
  }

  const rawThumbUrl = typeof rawItem.thumbUrl === 'string' ? rawItem.thumbUrl.trim() : ''
  const thumbUrl = isSafeWallpaperUrl(rawThumbUrl) ? rawThumbUrl : fullUrl
  const category: WallpaperGalleryLiveCategoryId = isLiveCategoryId(rawItem.category)
    ? rawItem.category
    : 'featured'
  const rawTitle = typeof rawItem.title === 'string' ? rawItem.title.trim().slice(0, 160) : ''
  const rawCredit = typeof rawItem.credit === 'string' ? rawItem.credit.trim().slice(0, 160) : ''
  const rawResolution =
    typeof rawItem.resolutionLabel === 'string' ? rawItem.resolutionLabel.trim().slice(0, 24) : ''
  const rawId = typeof rawItem.id === 'string' ? rawItem.id.trim().slice(0, 256) : ''

  const normalizedItem: WallpaperGalleryItem = {
    id: rawId || `favorite:${fullUrl}`,
    title: rawTitle || '收藏壁纸',
    credit: rawCredit,
    category,
    thumbUrl,
    fullUrl,
    resolutionLabel: rawResolution || 'HD'
  }

  if (typeof rawItem.addedAt === 'number' && Number.isFinite(rawItem.addedAt) && rawItem.addedAt > 0) {
    normalizedItem.addedAt = Math.floor(rawItem.addedAt)
  }

  return normalizedItem
}

export function normalizeWallpaperFavorites(raw: unknown): WallpaperGalleryItem[] {
  if (!Array.isArray(raw)) {
    return []
  }

  const seenUrls = new Set<string>()
  const normalizedList: WallpaperGalleryItem[] = []

  for (const rawEntry of raw) {
    const normalizedItem = normalizeWallpaperItemRecord(rawEntry)
    if (!normalizedItem || seenUrls.has(normalizedItem.fullUrl)) {
      continue
    }
    seenUrls.add(normalizedItem.fullUrl)
    normalizedList.push(normalizedItem)
    if (normalizedList.length >= MAX_FAVORITE_WALLPAPERS) {
      break
    }
  }

  return normalizedList
}

export function isFavoriteWallpaper(
  list: readonly WallpaperGalleryItem[],
  fullUrl: string
): boolean {
  if (!isSafeWallpaperUrl(fullUrl)) {
    return false
  }
  const targetUrl = fullUrl.trim()
  return list.some((entry) => entry.fullUrl === targetUrl)
}

export function toggleFavoriteWallpaper(
  list: readonly WallpaperGalleryItem[],
  item: WallpaperGalleryItem
): WallpaperGalleryItem[] {
  const existingFavorites = normalizeWallpaperFavorites(list)
  const normalizedTarget = normalizeWallpaperItemRecord(item)
  if (!normalizedTarget) {
    return existingFavorites
  }

  if (existingFavorites.some((entry) => entry.fullUrl === normalizedTarget.fullUrl)) {
    return existingFavorites.filter((entry) => entry.fullUrl !== normalizedTarget.fullUrl)
  }

  const addedItem: WallpaperGalleryItem = {
    ...normalizedTarget,
    addedAt: normalizedTarget.addedAt ?? Date.now()
  }

  return [addedItem, ...existingFavorites].slice(0, MAX_FAVORITE_WALLPAPERS)
}

export function normalizeWallpaperDailySettings(raw: unknown): WallpaperDailySettings {
  if (!isPlainRecord(raw)) {
    return { ...DEFAULT_WALLPAPER_DAILY_SETTINGS }
  }

  const enabled =
    typeof raw.enabled === 'boolean' ? raw.enabled : DEFAULT_WALLPAPER_DAILY_SETTINGS.enabled
  const category: WallpaperGalleryLiveCategoryId = isLiveCategoryId(raw.category)
    ? raw.category
    : DEFAULT_WALLPAPER_DAILY_SETTINGS.category
  const rawDate = typeof raw.lastRotatedDate === 'string' ? raw.lastRotatedDate.trim() : ''
  const lastRotatedDate = DATE_STAMP_PATTERN.test(rawDate) ? rawDate : ''
  const rawUrl = typeof raw.lastWallpaperUrl === 'string' ? raw.lastWallpaperUrl.trim() : ''
  const lastWallpaperUrl = isSafeWallpaperUrl(rawUrl) ? rawUrl : ''

  return {
    enabled,
    category,
    lastRotatedDate,
    lastWallpaperUrl
  }
}

export function getLocalDateStamp(date: Date = new Date()): string {
  const resolvedDate =
    date instanceof Date && !Number.isNaN(date.getTime()) ? date : new Date()
  const year = String(resolvedDate.getFullYear()).padStart(4, '0')
  const month = padTwoDigits(resolvedDate.getMonth() + 1)
  const day = padTwoDigits(resolvedDate.getDate())
  return `${year}-${month}-${day}`
}

export function shouldRotateDailyWallpaper(
  settings: WallpaperDailySettings,
  today: string = getLocalDateStamp()
): boolean {
  return Boolean(settings.enabled) && settings.lastRotatedDate !== today
}

export function pickNextWallpaper(
  items: readonly WallpaperGalleryItem[],
  currentUrl: string,
  randomFn: () => number = Math.random
): WallpaperGalleryItem | null {
  const validItems = items.filter((entry) => isSafeWallpaperUrl(entry?.fullUrl))
  if (validItems.length === 0) {
    return null
  }

  const normalizedCurrent = typeof currentUrl === 'string' ? currentUrl.trim() : ''
  const alternatives = normalizedCurrent
    ? validItems.filter((entry) => entry.fullUrl !== normalizedCurrent)
    : validItems
  const candidatePool = alternatives.length > 0 ? alternatives : validItems

  const rawRandom = randomFn()
  const boundedRandom = Number.isFinite(rawRandom)
    ? Math.min(0.999999999999, Math.max(0, rawRandom))
    : 0
  const selectedIndex = Math.floor(boundedRandom * candidatePool.length)

  return candidatePool[selectedIndex] ?? candidatePool[0]
}

async function fetchEndpointPayload<T>(
  endpointUrl: string,
  fetchImpl: typeof fetch,
  parseBody: (response: Response) => Promise<T>,
  signal?: AbortSignal
): Promise<T> {
  if (signal?.aborted) {
    throw createAbortError()
  }

  const controller = new AbortController()
  let timedOut = false
  const timeoutHandle = globalThis.setTimeout(() => {
    timedOut = true
    controller.abort()
  }, FETCH_TIMEOUT_MS)

  const handleExternalAbort = (): void => {
    controller.abort()
  }

  if (signal) {
    signal.addEventListener('abort', handleExternalAbort, { once: true })
  }

  try {
    const response = await fetchImpl(endpointUrl, {
      method: 'GET',
      cache: 'no-store',
      signal: controller.signal
    })
    if (!response.ok) {
      throw new Error(`HTTP ${response.status} for ${endpointUrl}`)
    }
    return await parseBody(response)
  } catch (error) {
    if (signal?.aborted) {
      throw createAbortError()
    }
    if (timedOut) {
      throw new Error(`Request timeout for ${endpointUrl}`)
    }
    throw error
  } finally {
    globalThis.clearTimeout(timeoutHandle)
    if (signal) {
      signal.removeEventListener('abort', handleExternalAbort)
    }
  }
}

async function fetchJsonEndpoint(
  endpointUrl: string,
  fetchImpl: typeof fetch,
  signal?: AbortSignal
): Promise<unknown> {
  return fetchEndpointPayload(
    endpointUrl,
    fetchImpl,
    (response) => response.json(),
    signal
  )
}

async function fetchTextEndpoint(
  endpointUrl: string,
  fetchImpl: typeof fetch,
  signal?: AbortSignal
): Promise<string> {
  return fetchEndpointPayload(
    endpointUrl,
    fetchImpl,
    (response) => response.text(),
    signal
  )
}

function dedupeGalleryItemsByFullUrl(
  items: readonly WallpaperGalleryItem[]
): WallpaperGalleryItem[] {
  const seenUrls = new Set<string>()
  const uniqueItems: WallpaperGalleryItem[] = []
  for (const entry of items) {
    if (!isSafeWallpaperUrl(entry.fullUrl) || seenUrls.has(entry.fullUrl)) {
      continue
    }
    seenUrls.add(entry.fullUrl)
    uniqueItems.push(entry)
  }
  return uniqueItems
}

function rotateArray<Entry>(items: readonly Entry[], offset: number): Entry[] {
  if (items.length <= 1) {
    return [...items]
  }
  const normalizedOffset = ((offset % items.length) + items.length) % items.length
  if (normalizedOffset === 0) {
    return [...items]
  }
  return [...items.slice(normalizedOffset), ...items.slice(0, normalizedOffset)]
}

function prioritizeUnseenUrls(
  category: WallpaperGalleryLiveCategoryId,
  urls: readonly string[],
  forceRefresh: boolean
): string[] {
  const existingSeen = seenAnimeCategoryUrls.get(category) ?? new Set<string>()
  let orderedUrls: string[]

  if (forceRefresh && existingSeen.size > 0) {
    const unseenUrls: string[] = []
    const previouslySeenUrls: string[] = []
    for (const candidateUrl of urls) {
      if (existingSeen.has(candidateUrl)) {
        previouslySeenUrls.push(candidateUrl)
      } else {
        unseenUrls.push(candidateUrl)
      }
    }
    orderedUrls = [...unseenUrls, ...previouslySeenUrls]
  } else {
    orderedUrls = [...urls]
  }

  for (const candidateUrl of orderedUrls) {
    existingSeen.add(candidateUrl)
  }
  seenAnimeCategoryUrls.set(category, existingSeen)

  return orderedUrls
}

async function settleWithConcurrency<Input, Output>(
  inputs: readonly Input[],
  concurrency: number,
  worker: (input: Input, index: number) => Promise<Output>,
  signal?: AbortSignal
): Promise<Array<PromiseSettledResult<Output>>> {
  const results: Array<PromiseSettledResult<Output>> = new Array(inputs.length)
  if (inputs.length === 0) {
    return results
  }
  let nextIndex = 0
  const workerCount = Math.min(Math.max(1, Math.floor(concurrency)), inputs.length)

  async function runWorker(): Promise<void> {
    while (nextIndex < inputs.length) {
      if (signal?.aborted) {
        return
      }
      const currentIndex = nextIndex
      nextIndex += 1
      try {
        const value = await worker(inputs[currentIndex], currentIndex)
        results[currentIndex] = { status: 'fulfilled', value }
      } catch (reason) {
        results[currentIndex] = { status: 'rejected', reason }
      }
    }
  }

  await Promise.all(Array.from({ length: workerCount }, () => runWorker()))
  return results
}

async function fetchBingWallpapers(
  fetchImpl: typeof fetch,
  signal?: AbortSignal
): Promise<WallpaperGalleryItem[]> {
  const marketRequests: Array<{ market: string; count: number }> = [
    { market: 'zh-CN', count: 8 },
    { market: 'en-US', count: 4 },
    { market: 'ja-JP', count: 4 }
  ]

  const primaryUrls: string[] = []
  for (const marketEntry of marketRequests) {
    for (let dayIndex = 0; dayIndex < marketEntry.count; dayIndex += 1) {
      primaryUrls.push(
        `https://bing.biturl.top/?resolution=UHD&format=json&index=${dayIndex}&mkt=${marketEntry.market}`
      )
    }
  }

  const primarySettled = await settleWithConcurrency(
    primaryUrls,
    BING_PRIMARY_FETCH_CONCURRENCY,
    (endpointUrl) => fetchJsonEndpoint(endpointUrl, fetchImpl, signal),
    signal
  )

  if (signal?.aborted) {
    throw createAbortError()
  }

  const primaryRecords: unknown[] = []
  for (const outcome of primarySettled) {
    if (outcome && outcome.status === 'fulfilled') {
      primaryRecords.push(outcome.value)
    }
  }

  const primaryItems = parseBingBiturlItems(primaryRecords)
  if (primaryItems.length >= MIN_BING_PRIMARY_ITEMS) {
    return primaryItems
  }

  const fallbackUrls = [
    'https://peapix.com/bing/feed?country=cn',
    'https://peapix.com/bing/feed?country=us'
  ]
  const fallbackSettled = await Promise.allSettled(
    fallbackUrls.map((endpointUrl) => fetchJsonEndpoint(endpointUrl, fetchImpl, signal))
  )

  if (signal?.aborted) {
    throw createAbortError()
  }

  const fallbackRecords: unknown[] = []
  for (const outcome of fallbackSettled) {
    if (outcome.status === 'fulfilled' && Array.isArray(outcome.value)) {
      fallbackRecords.push(...outcome.value)
    }
  }

  const fallbackItems = parsePeapixFeedItems(fallbackRecords, 'bing')
  return dedupeGalleryItemsByFullUrl([...primaryItems, ...fallbackItems])
}

async function fetchSpotlightWallpapers(
  forceRefresh: boolean,
  fetchImpl: typeof fetch,
  signal?: AbortSignal
): Promise<WallpaperGalleryItem[]> {
  const endpointUrls = [
    'https://peapix.com/spotlight/feed?n=7',
    'https://peapix.com/bing/feed?country=gb',
    'https://peapix.com/bing/feed?country=de'
  ]

  if (forceRefresh) {
    endpointUrls.push(
      'https://peapix.com/bing/feed?country=au',
      'https://peapix.com/bing/feed?country=ca'
    )
    spotlightRefreshCount += 1
  }

  const settledResponses = await Promise.allSettled(
    endpointUrls.map((endpointUrl) => fetchJsonEndpoint(endpointUrl, fetchImpl, signal))
  )

  if (signal?.aborted) {
    throw createAbortError()
  }

  const feedRecords: unknown[] = []
  for (const outcome of settledResponses) {
    if (outcome.status === 'fulfilled' && Array.isArray(outcome.value)) {
      feedRecords.push(...outcome.value)
    }
  }

  const parsedItems = parsePeapixFeedItems(feedRecords, 'spotlight')
  if (forceRefresh && parsedItems.length > 1) {
    return rotateArray(parsedItems, spotlightRefreshCount * 3)
  }
  return parsedItems
}

async function fetchAlcyCategoryWallpapers(
  category: 'anime-scenery' | 'anime-art' | 'anime-fantasy',
  endpoints: readonly string[],
  titlePrefix: string,
  credit: string,
  resolutionLabel: string,
  forceRefresh: boolean,
  fetchImpl: typeof fetch,
  signal?: AbortSignal
): Promise<WallpaperGalleryItem[]> {
  const settledResponses = await Promise.allSettled(
    endpoints.map((endpointUrl) => fetchTextEndpoint(endpointUrl, fetchImpl, signal))
  )

  if (signal?.aborted) {
    throw createAbortError()
  }

  const collectedLines: string[] = []
  for (const outcome of settledResponses) {
    if (outcome.status === 'fulfilled') {
      collectedLines.push(outcome.value)
    }
  }

  const parsedUrls = parseAlcyUrlLines(collectedLines.join('\n'))
  const orderedUrls = prioritizeUnseenUrls(category, parsedUrls, forceRefresh)

  return orderedUrls.map((wallpaperUrl, itemIndex) => ({
    id: `${category}:${wallpaperUrl}`,
    title: `${titlePrefix} #${itemIndex + 1}`,
    credit,
    category,
    thumbUrl: wallpaperUrl,
    fullUrl: wallpaperUrl,
    resolutionLabel
  }))
}

async function fetchWikimediaCosmosWallpapers(
  forceRefresh: boolean,
  fetchImpl: typeof fetch,
  signal?: AbortSignal
): Promise<WallpaperGalleryItem[]> {
  if (forceRefresh) {
    wikimediaRotationOffset = (wikimediaRotationOffset + 1) % WIKIMEDIA_FEATURED_CATEGORIES.length
  }

  const orderedCategories = rotateArray(WIKIMEDIA_FEATURED_CATEGORIES, wikimediaRotationOffset)
  const settledResponses = await Promise.allSettled(
    orderedCategories.map(async (wikiCategory) => {
      const searchParams = new URLSearchParams({
        action: 'query',
        generator: 'categorymembers',
        gcmtitle: wikiCategory,
        gcmtype: 'file',
        gcmlimit: WIKIMEDIA_CATEGORY_LIMIT,
        prop: 'imageinfo',
        iiprop: 'url|size',
        iiurlwidth: WIKIMEDIA_THUMB_WIDTH,
        format: 'json',
        origin: '*'
      })

      const storedCursor = wikimediaCategoryCursors.get(wikiCategory)
      if (storedCursor) {
        searchParams.set('gcmcontinue', storedCursor)
      }

      const endpointUrl = `https://commons.wikimedia.org/w/api.php?${searchParams.toString()}`
      const payload = await fetchJsonEndpoint(endpointUrl, fetchImpl, signal)
      return {
        wikiCategory,
        parsed: parseWikimediaFeaturedPages(payload)
      }
    })
  )

  if (signal?.aborted) {
    throw createAbortError()
  }

  const categoryBuckets: WallpaperGalleryItem[][] = []
  for (const outcome of settledResponses) {
    if (outcome.status !== 'fulfilled') {
      continue
    }
    const { wikiCategory, parsed } = outcome.value
    if (parsed.nextCursor) {
      wikimediaCategoryCursors.set(wikiCategory, parsed.nextCursor)
    } else {
      wikimediaCategoryCursors.delete(wikiCategory)
    }
    categoryBuckets.push(parsed.items)
  }

  const interleavedItems: WallpaperGalleryItem[] = []
  const maxBucketLength = categoryBuckets.reduce(
    (maxCount, bucket) => Math.max(maxCount, bucket.length),
    0
  )

  for (let rowIndex = 0; rowIndex < maxBucketLength; rowIndex += 1) {
    for (const bucket of categoryBuckets) {
      const candidateItem = bucket[rowIndex]
      if (candidateItem) {
        interleavedItems.push(candidateItem)
      }
    }
  }

  return dedupeGalleryItemsByFullUrl(interleavedItems)
}

export function clearWallpaperGallerySessionCache(): void {
  sessionCache.clear()
  wikimediaCategoryCursors.clear()
  seenAnimeCategoryUrls.clear()
  featuredRefreshOffset = 0
  wikimediaRotationOffset = 0
  spotlightRefreshCount = 0
}

export async function fetchWallpaperGalleryCategory(
  category: WallpaperGalleryLiveCategoryId,
  options: {
    forceRefresh?: boolean
    fetchImpl?: typeof fetch
    signal?: AbortSignal
    permissionsApi?: WallpaperHostPermissionsApi | null
    skipPermissionCheck?: boolean
  } = {}
): Promise<WallpaperGalleryItem[]> {
  const forceRefresh = Boolean(options.forceRefresh)
  const fetchImpl = options.fetchImpl ?? globalThis.fetch
  const signal = options.signal

  if (signal?.aborted) {
    throw createAbortError()
  }

  if (category !== 'featured' && !options.skipPermissionCheck) {
    const permissionOptions = 'permissionsApi' in options
      ? { permissionsApi: options.permissionsApi }
      : undefined
    const permitted = await hasWallpaperCategoryHostPermission(category, permissionOptions)
    if (signal?.aborted) {
      throw createAbortError()
    }
    if (!permitted) {
      throw new WallpaperHostPermissionError(
        category,
        getWallpaperCategoryHostPermissions(category)
      )
    }
  }

  if (!forceRefresh && sessionCache.has(category)) {
    return [...(sessionCache.get(category) ?? [])]
  }

  if (category === 'featured') {
    if (forceRefresh) {
      featuredRefreshOffset = (featuredRefreshOffset + 4) % FEATURED_WALLPAPERS.length
    }
    const featuredItems = rotateArray(FEATURED_WALLPAPERS, featuredRefreshOffset)
    sessionCache.set('featured', featuredItems)
    return [...featuredItems]
  }

  if (typeof fetchImpl !== 'function') {
    throw new Error('Fetch implementation is unavailable')
  }

  let fetchedItems: WallpaperGalleryItem[] = []

  switch (category) {
    case 'bing':
      fetchedItems = await fetchBingWallpapers(fetchImpl, signal)
      break
    case 'spotlight':
      fetchedItems = await fetchSpotlightWallpapers(forceRefresh, fetchImpl, signal)
      break
    case 'anime-scenery':
      fetchedItems = await fetchAlcyCategoryWallpapers(
        'anime-scenery',
        ['https://t.alcy.cc/fj?json&quantity=12'],
        '二次元风景',
        '栗次元 · 动漫场景',
        '2K+',
        forceRefresh,
        fetchImpl,
        signal
      )
      break
    case 'anime-art':
      fetchedItems = await fetchAlcyCategoryWallpapers(
        'anime-art',
        [
          'https://t.alcy.cc/ycy?json&quantity=8',
          'https://t.alcy.cc/moe?json&quantity=4'
        ],
        '二次元插画',
        '栗次元 · 宽屏插画',
        '2K+',
        forceRefresh,
        fetchImpl,
        signal
      )
      break
    case 'anime-fantasy':
      fetchedItems = await fetchAlcyCategoryWallpapers(
        'anime-fantasy',
        ['https://t.alcy.cc/ys?json&quantity=12'],
        '二次元奇幻',
        '栗次元 · 幻想世界',
        '4K',
        forceRefresh,
        fetchImpl,
        signal
      )
      break
    case 'cosmos-nature':
      fetchedItems = await fetchWikimediaCosmosWallpapers(forceRefresh, fetchImpl, signal)
      break
  }

  if (fetchedItems.length > 0) {
    sessionCache.set(category, fetchedItems)
  }

  return [...fetchedItems]
}

export async function loadWallpaperFavoritesDetailed(): Promise<LoadWallpaperFavoritesResult> {
  if (getChromeRuntime()) {
    try {
      const storedValue = await readChromeLocalStorageValue(WALLPAPER_FAVORITES_STORAGE_KEY)
      return {
        ok: true,
        items: normalizeWallpaperFavorites(storedValue)
      }
    } catch (error) {
      return {
        ok: false,
        items: [],
        error:
          error instanceof Error && error.message.trim()
            ? error.message.trim()
            : '读取壁纸收藏失败'
      }
    }
  }

  if (hasBrowserLocalStorage()) {
    let rawJson: string | null = null
    try {
      rawJson = globalThis.localStorage.getItem(WALLPAPER_FAVORITES_STORAGE_KEY)
    } catch (error) {
      return {
        ok: false,
        items: [],
        error:
          error instanceof Error && error.message.trim()
            ? error.message.trim()
            : '读取壁纸收藏失败'
      }
    }
    if (!rawJson) {
      return {
        ok: true,
        items: []
      }
    }
    try {
      return {
        ok: true,
        items: normalizeWallpaperFavorites(JSON.parse(rawJson))
      }
    } catch {
      return {
        ok: true,
        items: []
      }
    }
  }

  return {
    ok: true,
    items: []
  }
}

export async function loadWallpaperFavorites(): Promise<WallpaperGalleryItem[]> {
  const result = await loadWallpaperFavoritesDetailed()
  return result.items
}

export async function saveWallpaperFavorites(
  items: readonly WallpaperGalleryItem[]
): Promise<WallpaperGalleryItem[]> {
  const normalized = normalizeWallpaperFavorites(items)

  return withLocalStorageTransaction(async () => {
    await writeStorageValue(WALLPAPER_FAVORITES_STORAGE_KEY, normalized)
    return normalized
  })
}

export async function toggleWallpaperFavorite(
  wallpaper: WallpaperGalleryItem
): Promise<ToggleWallpaperFavoriteResult> {
  return withLocalStorageTransaction(async () => {
    const loaded = await loadWallpaperFavoritesDetailed()
    if (!loaded.ok) {
      throw new Error(loaded.error || '读取壁纸收藏失败')
    }
    const currentFavorites = loaded.items
    const normalizedTarget = normalizeWallpaperItemRecord(wallpaper)
    if (!normalizedTarget) {
      return {
        favorites: currentFavorites,
        isFavorite: false
      }
    }
    const nextFavorites = toggleFavoriteWallpaper(currentFavorites, normalizedTarget)
    await writeStorageValue(WALLPAPER_FAVORITES_STORAGE_KEY, nextFavorites)
    return {
      favorites: nextFavorites,
      isFavorite: isFavoriteWallpaper(nextFavorites, normalizedTarget.fullUrl)
    }
  })
}

function normalizeDailyRotationClaim(raw: unknown): WallpaperDailyRotationClaim | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null
  }
  const candidate = raw as Record<string, unknown>
  const dateStamp = typeof candidate.dateStamp === 'string' ? candidate.dateStamp.trim() : ''
  const claimId = typeof candidate.claimId === 'string' ? candidate.claimId.trim() : ''
  const claimUntil = typeof candidate.claimUntil === 'number' && Number.isFinite(candidate.claimUntil)
    ? candidate.claimUntil
    : 0
  if (!dateStamp || !claimId || claimUntil <= 0) {
    return null
  }
  return { dateStamp, claimId, claimUntil }
}

async function readStorageValue(storageKey: string): Promise<unknown> {
  if (getChromeRuntime()) {
    return readChromeLocalStorageValue(storageKey)
  }
  if (hasBrowserLocalStorage()) {
    const rawJson = globalThis.localStorage.getItem(storageKey)
    return rawJson ? JSON.parse(rawJson) : undefined
  }
  return undefined
}

async function writeStorageValue(storageKey: string, value: unknown): Promise<void> {
  if (getChromeRuntime()) {
    await writeChromeLocalStorageValue(storageKey, value)
    return
  }
  if (hasBrowserLocalStorage()) {
    try {
      if (value === null || value === undefined) {
        globalThis.localStorage.removeItem(storageKey)
      } else {
        globalThis.localStorage.setItem(storageKey, JSON.stringify(value))
      }
    } catch {
    }
  }
}

async function clearStorageValue(storageKey: string): Promise<void> {
  const chromeRuntime = getChromeRuntime()
  const localArea = chromeRuntime?.storage?.local
  if (chromeRuntime && localArea) {
    const removeStorageKey = localArea.remove
    if (typeof removeStorageKey === 'function') {
      await new Promise<void>((resolve, reject) => {
        removeStorageKey.call(localArea, storageKey, () => {
          const lastError = chromeRuntime.runtime?.lastError
          if (lastError) {
            reject(new Error(lastError.message || 'Failed to remove chrome.storage.local key'))
            return
          }
          resolve()
        })
      })
      return
    }
    await writeChromeLocalStorageValue(storageKey, null)
    return
  }
  await writeStorageValue(storageKey, null)
}

function createDailyClaimId(nowMs: number): string {
  const randomPart = Math.random().toString(36).slice(2, 10)
  return `claim-${nowMs}-${randomPart}`
}

export async function loadWallpaperDailySettingsDetailed(): Promise<LoadWallpaperDailySettingsResult> {
  if (getChromeRuntime()) {
    try {
      const storedValue = await readChromeLocalStorageValue(WALLPAPER_DAILY_STORAGE_KEY)
      return {
        ok: true,
        settings: normalizeWallpaperDailySettings(storedValue)
      }
    } catch (error) {
      return {
        ok: false,
        settings: { ...DEFAULT_WALLPAPER_DAILY_SETTINGS },
        error: error instanceof Error && error.message.trim()
          ? error.message.trim()
          : '读取每日换壁纸设置失败'
      }
    }
  }

  if (hasBrowserLocalStorage()) {
    try {
      const rawJson = globalThis.localStorage.getItem(WALLPAPER_DAILY_STORAGE_KEY)
      return {
        ok: true,
        settings: rawJson
          ? normalizeWallpaperDailySettings(JSON.parse(rawJson))
          : { ...DEFAULT_WALLPAPER_DAILY_SETTINGS }
      }
    } catch {
      return {
        ok: true,
        settings: { ...DEFAULT_WALLPAPER_DAILY_SETTINGS }
      }
    }
  }

  return {
    ok: true,
    settings: { ...DEFAULT_WALLPAPER_DAILY_SETTINGS }
  }
}

export async function loadWallpaperDailySettings(): Promise<WallpaperDailySettings> {
  const result = await loadWallpaperDailySettingsDetailed()
  return result.settings
}

export async function saveWallpaperDailySettings(
  settings: WallpaperDailySettings
): Promise<WallpaperDailySettings> {
  const normalized = normalizeWallpaperDailySettings(settings)

  return withLocalStorageTransaction(async () => {
    await writeStorageValue(WALLPAPER_DAILY_STORAGE_KEY, normalized)
    return normalized
  })
}

export async function runDailyWallpaperRotationIfDue(options: {
  currentUrl: string
  applyWallpaper: (item: WallpaperGalleryItem) => boolean | Promise<boolean>
  fetchImpl?: typeof fetch
  now?: Date
  permissionsApi?: WallpaperHostPermissionsApi | null
}): Promise<WallpaperGalleryItem | null> {
  const todayStamp = getLocalDateStamp(options.now)
  const nowMs = options.now ? options.now.getTime() : Date.now()
  const claimId = createDailyClaimId(nowMs)

  const claimOutcome = await withLocalStorageTransaction(async () => {
    const rawSettings = await readStorageValue(WALLPAPER_DAILY_STORAGE_KEY)
    const settings = normalizeWallpaperDailySettings(rawSettings)
    if (!shouldRotateDailyWallpaper(settings, todayStamp)) {
      return { claimed: false as const }
    }

    const existingClaim = normalizeDailyRotationClaim(
      await readStorageValue(WALLPAPER_DAILY_CLAIM_STORAGE_KEY)
    )
    if (
      existingClaim &&
      existingClaim.dateStamp === todayStamp &&
      existingClaim.claimUntil > nowMs
    ) {
      return { claimed: false as const }
    }

    const nextClaim: WallpaperDailyRotationClaim = {
      dateStamp: todayStamp,
      claimId,
      claimUntil: nowMs + DAILY_ROTATION_CLAIM_TTL_MS
    }
    await writeStorageValue(WALLPAPER_DAILY_CLAIM_STORAGE_KEY, nextClaim)
    return {
      claimed: true as const,
      settings
    }
  })

  if (!claimOutcome.claimed) {
    return null
  }

  const claimedSettings = claimOutcome.settings
  let claimCleared = false

  try {
    let categoryItems: WallpaperGalleryItem[] = []
    if (wallpaperCategoryRequiresHostPermission(claimedSettings.category)) {
      const permissionOptions = 'permissionsApi' in options
        ? { permissionsApi: options.permissionsApi }
        : undefined
      const hasPermission = await hasWallpaperCategoryHostPermission(
        claimedSettings.category,
        permissionOptions
      )
      if (!hasPermission) {
        categoryItems = [...FEATURED_WALLPAPERS]
      } else {
        try {
          categoryItems = await fetchWallpaperGalleryCategory(claimedSettings.category, {
            fetchImpl: options.fetchImpl,
            skipPermissionCheck: true
          })
        } catch {
          return null
        }
      }
    } else {
      try {
        categoryItems = await fetchWallpaperGalleryCategory(claimedSettings.category, {
          fetchImpl: options.fetchImpl
        })
      } catch {
        return null
      }
    }

    if (categoryItems.length === 0) {
      return null
    }

    const latestBeforeApply = normalizeWallpaperDailySettings(
      await readStorageValue(WALLPAPER_DAILY_STORAGE_KEY)
    )
    if (
      !latestBeforeApply.enabled ||
      latestBeforeApply.category !== claimedSettings.category ||
      !shouldRotateDailyWallpaper(latestBeforeApply, todayStamp)
    ) {
      return null
    }

    const trimmedCurrentUrl = typeof options.currentUrl === 'string' ? options.currentUrl.trim() : ''
    const excludedUrls = new Set<string>()
    if (trimmedCurrentUrl) {
      excludedUrls.add(trimmedCurrentUrl)
    }
    if (latestBeforeApply.lastWallpaperUrl) {
      excludedUrls.add(latestBeforeApply.lastWallpaperUrl)
    }

    const distinctCandidates = categoryItems.filter((entry) => !excludedUrls.has(entry.fullUrl))
    const chosenItem =
      distinctCandidates.length > 0
        ? pickNextWallpaper(distinctCandidates, trimmedCurrentUrl)
        : pickNextWallpaper(categoryItems, trimmedCurrentUrl || latestBeforeApply.lastWallpaperUrl)

    if (!chosenItem) {
      return null
    }

    const claimStillValid = await withLocalStorageTransaction(async () => {
      const latestSettings = normalizeWallpaperDailySettings(
        await readStorageValue(WALLPAPER_DAILY_STORAGE_KEY)
      )
      const currentClaim = normalizeDailyRotationClaim(
        await readStorageValue(WALLPAPER_DAILY_CLAIM_STORAGE_KEY)
      )

      if (
        !latestSettings.enabled ||
        latestSettings.category !== claimedSettings.category ||
        latestSettings.lastRotatedDate === todayStamp ||
        !currentClaim ||
        currentClaim.claimId !== claimId ||
        currentClaim.dateStamp !== todayStamp
      ) {
        return false
      }

      const renewNowMs = options.now ? options.now.getTime() : Date.now()
      const renewedClaim: WallpaperDailyRotationClaim = {
        dateStamp: todayStamp,
        claimId,
        claimUntil: renewNowMs + DAILY_ROTATION_CLAIM_TTL_MS
      }
      await writeStorageValue(WALLPAPER_DAILY_CLAIM_STORAGE_KEY, renewedClaim)
      return true
    })

    if (!claimStillValid) {
      return null
    }

    let applied = false
    try {
      applied = (await options.applyWallpaper(chosenItem)) === true
    } catch {
      applied = false
    }

    if (!applied) {
      return null
    }

    const committed = await withLocalStorageTransaction(async () => {
      const latestSettings = normalizeWallpaperDailySettings(
        await readStorageValue(WALLPAPER_DAILY_STORAGE_KEY)
      )
      const currentClaim = normalizeDailyRotationClaim(
        await readStorageValue(WALLPAPER_DAILY_CLAIM_STORAGE_KEY)
      )

      const clearOwnClaim = async () => {
        if (currentClaim && currentClaim.claimId === claimId) {
          await clearStorageValue(WALLPAPER_DAILY_CLAIM_STORAGE_KEY)
          claimCleared = true
        }
      }

      if (
        !latestSettings.enabled ||
        latestSettings.category !== claimedSettings.category ||
        !shouldRotateDailyWallpaper(latestSettings, todayStamp) ||
        !currentClaim ||
        currentClaim.claimId !== claimId ||
        currentClaim.dateStamp !== todayStamp
      ) {
        await clearOwnClaim()
        return false
      }

      await writeStorageValue(WALLPAPER_DAILY_STORAGE_KEY, {
        ...latestSettings,
        lastRotatedDate: todayStamp,
        lastWallpaperUrl: chosenItem.fullUrl
      })
      await clearOwnClaim()
      return true
    })

    return committed ? chosenItem : null
  } finally {
    if (!claimCleared) {
      await withLocalStorageTransaction(async () => {
        const currentClaim = normalizeDailyRotationClaim(
          await readStorageValue(WALLPAPER_DAILY_CLAIM_STORAGE_KEY)
        )
        if (currentClaim && currentClaim.claimId === claimId) {
          await clearStorageValue(WALLPAPER_DAILY_CLAIM_STORAGE_KEY)
        }
      }).catch(() => undefined)
    }
  }
}
