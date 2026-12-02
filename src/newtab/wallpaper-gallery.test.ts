import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { afterEach, describe, test } from 'node:test'
import {
  DEFAULT_WALLPAPER_DAILY_SETTINGS,
  FEATURED_WALLPAPERS,
  MAX_FAVORITE_WALLPAPERS,
  WALLPAPER_CATEGORY_HOST_PERMISSIONS,
  WALLPAPER_DAILY_CLAIM_STORAGE_KEY,
  WALLPAPER_DAILY_STORAGE_KEY,
  WALLPAPER_FAVORITES_STORAGE_KEY,
  WALLPAPER_GALLERY_CATEGORIES,
  clearWallpaperGallerySessionCache,
  fetchWallpaperGalleryCategory,
  getLocalDateStamp,
  getWallpaperCategoryHostPermissions,
  hasWallpaperCategoryHostPermission,
  isFavoriteWallpaper,
  isSafeWallpaperUrl,
  isWallpaperHostPermissionError,
  loadWallpaperDailySettings,
  loadWallpaperDailySettingsDetailed,
  loadWallpaperFavorites,
  loadWallpaperFavoritesDetailed,
  normalizeWallpaperDailySettings,
  normalizeWallpaperFavorites,
  parseAlcyUrlLines,
  parseBingBiturlItems,
  parsePeapixFeedItems,
  parseWikimediaFeaturedPages,
  pickNextWallpaper,
  requestWallpaperCategoryHostPermission,
  runDailyWallpaperRotationIfDue,
  saveWallpaperDailySettings,
  saveWallpaperFavorites,
  shouldRotateDailyWallpaper,
  toggleFavoriteWallpaper,
  toggleWallpaperFavorite,
  wallpaperCategoryRequiresHostPermission,
  type WallpaperHostPermissionsApi,
  type WallpaperGalleryItem
} from './wallpaper-gallery.js'
import {
  closeWallpaperGalleryModal,
  getWallpaperGalleryModalView,
  openWallpaperGalleryModal
} from './wallpaper-gallery-store.js'
import {
  computeThumbnailTargetDimensions,
  createWallpaperThumbnailCache,
  createWallpaperThumbnailRevealTracker,
  parseImageHeaderDimensions,
  resolveWallpaperThumbnailMountDecision,
  resolveWallpaperThumbnailSettledState,
  shouldDownsampleGalleryThumbnail
} from './wallpaper-thumbnail-cache.js'

const originalChromeDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'chrome')

function restoreChromeGlobal(): void {
  if (originalChromeDescriptor) {
    Object.defineProperty(globalThis, 'chrome', originalChromeDescriptor)
  } else {
    Reflect.deleteProperty(globalThis, 'chrome')
  }
}

function installMockChromeStorage(
  initialStore: Record<string, unknown> = {},
  options: { failGet?: boolean } = {}
): Record<string, unknown> {
  const store: Record<string, unknown> = { ...initialStore }
  const runtime = {
    lastError: undefined as { message?: string } | undefined
  }
  Object.defineProperty(globalThis, 'chrome', {
    configurable: true,
    value: {
      runtime,
      storage: {
        local: {
          get: (
            keys: string | string[] | Record<string, unknown> | null,
            callback: (items: Record<string, unknown>) => void
          ) => {
            if (options.failGet) {
              runtime.lastError = { message: 'storage get failed' }
              callback({})
              runtime.lastError = undefined
              return
            }
            if (typeof keys === 'string') {
              callback(Object.hasOwn(store, keys) ? { [keys]: structuredClone(store[keys]) } : {})
              return
            }
            if (Array.isArray(keys)) {
              const result: Record<string, unknown> = {}
              for (const storageKey of keys) {
                if (Object.hasOwn(store, storageKey)) {
                  result[storageKey] = structuredClone(store[storageKey])
                }
              }
              callback(result)
              return
            }
            callback(structuredClone(store))
          },
          set: (payload: Record<string, unknown>, callback: () => void) => {
            for (const [entryKey, entryValue] of Object.entries(payload)) {
              store[entryKey] = structuredClone(entryValue)
            }
            callback()
          },
          remove: (keys: string | string[], callback: () => void) => {
            const keyList = Array.isArray(keys) ? keys : [keys]
            for (const entryKey of keyList) {
              delete store[entryKey]
            }
            callback()
          }
        }
      }
    }
  })
  return store
}

function createJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' }
  })
}

function createTextResponse(body: string, status = 200): Response {
  return new Response(body, {
    status,
    headers: { 'content-type': 'text/plain' }
  })
}

function createSampleWallpaper(index: number): WallpaperGalleryItem {
  return {
    id: `sample:${index}`,
    title: `Sample Wallpaper ${index}`,
    credit: 'Sample Studio',
    category: 'featured',
    thumbUrl: `https://images.example.com/thumb-${index}.jpg`,
    fullUrl: `https://images.example.com/full-${index}.jpg`,
    resolutionLabel: '4K'
  }
}

afterEach(() => {
  clearWallpaperGallerySessionCache()
  closeWallpaperGalleryModal()
  restoreChromeGlobal()
})

describe('isSafeWallpaperUrl', () => {
  test('accepts safe https URLs and rejects unsafe schemes and oversized values', () => {
    assert.equal(isSafeWallpaperUrl('https://images.unsplash.com/photo-1?w=2560'), true)
    assert.equal(isSafeWallpaperUrl('https://upload.wikimedia.org/a/b.jpg?utm_source=api'), true)

    assert.equal(isSafeWallpaperUrl('http://example.com/wallpaper.jpg'), false)
    assert.equal(isSafeWallpaperUrl('javascript:alert(1)'), false)
    assert.equal(isSafeWallpaperUrl('data:image/png;base64,AAAA'), false)
    assert.equal(isSafeWallpaperUrl('file:///etc/passwd'), false)
    assert.equal(isSafeWallpaperUrl(''), false)
    assert.equal(isSafeWallpaperUrl('https://example.com/has space.jpg'), false)
    assert.equal(isSafeWallpaperUrl(null), false)
    assert.equal(isSafeWallpaperUrl(42), false)
    assert.equal(isSafeWallpaperUrl(`https://example.com/${'a'.repeat(1020)}`), false)
  })
})

describe('FEATURED_WALLPAPERS and categories', () => {
  test('contains 16 unique valid curated wallpapers and all 8 category definitions', () => {
    assert.equal(FEATURED_WALLPAPERS.length, 16)
    assert.equal(WALLPAPER_GALLERY_CATEGORIES.length, 8)

    const seenIds = new Set<string>()
    const seenFullUrls = new Set<string>()

    for (const item of FEATURED_WALLPAPERS) {
      assert.equal(item.category, 'featured')
      assert.equal(item.resolutionLabel, '2.5K')
      assert.equal(isSafeWallpaperUrl(item.thumbUrl), true)
      assert.equal(isSafeWallpaperUrl(item.fullUrl), true)
      assert.ok(item.thumbUrl.includes('w=640&q=75'))
      assert.ok(item.fullUrl.includes('w=2560&q=85'))
      assert.equal(seenIds.has(item.id), false)
      assert.equal(seenFullUrls.has(item.fullUrl), false)
      seenIds.add(item.id)
      seenFullUrls.add(item.fullUrl)
    }

    const favoritesMeta = WALLPAPER_GALLERY_CATEGORIES.find((entry) => entry.id === 'favorites')
    assert.ok(favoritesMeta)
    if (favoritesMeta) {
      assert.equal(favoritesMeta.refreshable, false)
      assert.equal(favoritesMeta.supportsDailyRotate, false)
    }
  })
})

describe('source parsers', () => {
  test('parseAlcyUrlLines strips blanks, rejects invalid lines, and dedupes URLs', () => {
    const rawLines = [
      '',
      '  https://cdn.example.com/scenery-1.webp  ',
      'http://insecure.example.com/bad.jpg',
      'javascript:void(0)',
      'https://cdn.example.com/scenery-1.webp',
      'not-a-url',
      'https://cdn.example.com/scenery-2.jpg'
    ].join('\r\n')

    assert.deepEqual(parseAlcyUrlLines(rawLines), [
      'https://cdn.example.com/scenery-1.webp',
      'https://cdn.example.com/scenery-2.jpg'
    ])
  })

  test('parseBingBiturlItems parses title/credit, derives thumbnail, and dedupes across regions', () => {
    const parsed = parseBingBiturlItems([
      {
        url: 'https://www.bing.com/th?id=OHR.AlpineDawn_ZH-CN1234567890_UHD.jpg',
        copyright: '阿尔卑斯山晨曦 (© Jane Doe/Getty Images)'
      },
      {
        url: 'https://www.bing.com/th?id=OHR.AlpineDawn_EN-US9876543210_UHD.jpg',
        copyright: 'Alpine dawn (© Jane Doe/Getty Images)'
      },
      {
        url: 'https://www.bing.com/th?id=OHR.KyotoLanterns_JA-JP5555555555_UHD.jpg',
        copyright: '京都夜灯 (日本) (© Taro Yamada)'
      },
      {
        url: 'http://www.bing.com/th?id=OHR.Insecure_ZH-CN111_UHD.jpg',
        copyright: 'Invalid scheme'
      }
    ])

    assert.equal(parsed.length, 2)
    assert.equal(parsed[0].title, '阿尔卑斯山晨曦')
    assert.equal(parsed[0].credit, '© Jane Doe/Getty Images')
    assert.equal(
      parsed[0].thumbUrl,
      'https://www.bing.com/th?id=OHR.AlpineDawn_ZH-CN1234567890_800x480.jpg'
    )
    assert.equal(parsed[0].resolutionLabel, '4K')
    assert.equal(parsed[1].title, '京都夜灯 (日本)')
    assert.equal(parsed[1].credit, '© Taro Yamada')
  })

  test('parsePeapixFeedItems maps fields, falls back to imageUrl, and dedupes by fullUrl', () => {
    const spotlightItems = parsePeapixFeedItems(
      [
        {
          title: 'Lake Bled',
          copyright: '© Photographer A',
          thumbUrl: 'https://img.peapix.com/thumb-1.jpg',
          fullUrl: 'https://img.peapix.com/full-1.jpg'
        },
        {
          title: 'Lake Bled Duplicate',
          copyright: '© Photographer A',
          thumbUrl: 'https://img.peapix.com/thumb-1-alt.jpg',
          fullUrl: 'https://img.peapix.com/full-1.jpg'
        },
        {
          title: 'Fjord Mist',
          copyright: '© Photographer B',
          thumbUrl: 'https://img.peapix.com/thumb-2.jpg',
          imageUrl: 'https://img.peapix.com/image-2.jpg'
        }
      ],
      'spotlight'
    )

    assert.equal(spotlightItems.length, 2)
    assert.equal(spotlightItems[0].title, 'Lake Bled')
    assert.equal(spotlightItems[0].credit, '© Photographer A')
    assert.equal(spotlightItems[0].thumbUrl, 'https://img.peapix.com/thumb-1.jpg')
    assert.equal(spotlightItems[0].fullUrl, 'https://img.peapix.com/full-1.jpg')
    assert.equal(spotlightItems[0].resolutionLabel, '2K')
    assert.equal(spotlightItems[1].fullUrl, 'https://img.peapix.com/image-2.jpg')

    const bingFallbackItems = parsePeapixFeedItems(
      [
        {
          title: 'Fallback Shot',
          copyright: '© Bing',
          thumbUrl: 'https://img.peapix.com/bing-thumb.jpg',
          fullUrl: 'https://img.peapix.com/bing-full.jpg'
        }
      ],
      'bing'
    )
    assert.equal(bingFallbackItems[0].resolutionLabel, 'HD')
    assert.equal(bingFallbackItems[0].category, 'bing')
  })

  test('parseWikimediaFeaturedPages handles query strings, filters ratios, and reads gcmcontinue', () => {
    const payload = {
      continue: {
        gcmcontinue: 'file|50414745|99999'
      },
      query: {
        pages: {
          '101': {
            pageid: 101,
            title: 'File:Milky_Way_Over_Alps.jpg',
            imageinfo: [
              {
                width: 4000,
                height: 2250,
                url: 'https://upload.wikimedia.org/wikipedia/commons/a/ab/Milky_Way_Over_Alps.jpg?utm_source=api',
                thumburl: 'https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/Milky_Way_Over_Alps.jpg/1920px-Milky_Way_Over_Alps.jpg'
              }
            ]
          },
          '102': {
            pageid: 102,
            title: 'File:Portrait_Tower.jpg',
            imageinfo: [
              {
                width: 2400,
                height: 3600,
                url: 'https://upload.wikimedia.org/wikipedia/commons/b/bc/Portrait_Tower.jpg?utm_source=api',
                thumburl: 'https://upload.wikimedia.org/wikipedia/commons/thumb/b/bc/Portrait_Tower.jpg/1920px-Portrait_Tower.jpg'
              }
            ]
          },
          '103': {
            pageid: 103,
            title: 'File:Extreme_Panorama.jpg',
            imageinfo: [
              {
                width: 6000,
                height: 1800,
                url: 'https://upload.wikimedia.org/wikipedia/commons/c/cd/Extreme_Panorama.jpg?utm_source=api',
                thumburl: 'https://upload.wikimedia.org/wikipedia/commons/thumb/c/cd/Extreme_Panorama.jpg/1920px-Extreme_Panorama.jpg'
              }
            ]
          },
          '104': {
            pageid: 104,
            title: 'File:Vector_Diagram.svg',
            imageinfo: [
              {
                width: 2400,
                height: 1500,
                url: 'https://upload.wikimedia.org/wikipedia/commons/d/de/Vector_Diagram.svg?utm_source=api',
                thumburl: 'https://upload.wikimedia.org/wikipedia/commons/thumb/d/de/Vector_Diagram.svg/1920px-Vector_Diagram.svg.png'
              }
            ]
          },
          '105': {
            pageid: 105,
            title: 'File:Small_Photo.jpg',
            imageinfo: [
              {
                width: 1600,
                height: 900,
                url: 'https://upload.wikimedia.org/wikipedia/commons/e/ef/Small_Photo.jpg?utm_source=api',
                thumburl: 'https://upload.wikimedia.org/wikipedia/commons/thumb/e/ef/Small_Photo.jpg/1600px-Small_Photo.jpg'
              }
            ]
          }
        }
      }
    }

    const parsed = parseWikimediaFeaturedPages(payload)
    assert.equal(parsed.nextCursor, 'file|50414745|99999')
    assert.equal(parsed.items.length, 1)
    assert.equal(parsed.items[0].title, 'Milky Way Over Alps')
    assert.equal(parsed.items[0].resolutionLabel, '4K')
    assert.equal(
      parsed.items[0].fullUrl,
      'https://upload.wikimedia.org/wikipedia/commons/a/ab/Milky_Way_Over_Alps.jpg?utm_source=api'
    )
    assert.equal(
      parsed.items[0].thumbUrl,
      'https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/Milky_Way_Over_Alps.jpg/1920px-Milky_Way_Over_Alps.jpg'
    )
  })

  test('parseWikimediaFeaturedPages keeps high-res fullUrl distinct from compact thumbUrl and falls back for oversized originals', () => {
    const payload = {
      query: {
        pages: {
          '201': {
            pageid: 201,
            title: 'File:Normal_4K_Peak.webp',
            imageinfo: [
              {
                width: 4096,
                height: 2160,
                size: 4 * 1024 * 1024,
                url: 'https://upload.wikimedia.org/wikipedia/commons/1/11/Normal_4K_Peak.webp',
                thumburl: 'https://upload.wikimedia.org/wikipedia/commons/thumb/1/11/Normal_4K_Peak.webp/1920px-Normal_4K_Peak.webp',
                thumbwidth: 1920,
                responsiveUrls: {
                  '1': 'https://upload.wikimedia.org/wikipedia/commons/thumb/1/11/Normal_4K_Peak.webp/960px-Normal_4K_Peak.webp',
                  '2': 'https://upload.wikimedia.org/wikipedia/commons/thumb/1/11/Normal_4K_Peak.webp/3840px-Normal_4K_Peak.webp'
                }
              }
            ]
          },
          '202': {
            pageid: 202,
            title: 'File:Huge_Original_Nebula.jpg',
            imageinfo: [
              {
                width: 6000,
                height: 3375,
                size: 28 * 1024 * 1024,
                url: 'https://upload.wikimedia.org/wikipedia/commons/2/22/Huge_Original_Nebula.jpg',
                thumburl: 'https://upload.wikimedia.org/wikipedia/commons/thumb/2/22/Huge_Original_Nebula.jpg/1920px-Huge_Original_Nebula.jpg',
                thumbwidth: 1920,
                responsiveUrls: {
                  '1.5': 'https://upload.wikimedia.org/wikipedia/commons/thumb/2/22/Huge_Original_Nebula.jpg/2880px-Huge_Original_Nebula.jpg',
                  '2': 'https://upload.wikimedia.org/wikipedia/commons/thumb/2/22/Huge_Original_Nebula.jpg/3840px-Huge_Original_Nebula.jpg'
                }
              }
            ]
          },
          '203': {
            pageid: 203,
            title: 'File:Huge_Original_Canyon.png',
            imageinfo: [
              {
                width: 5000,
                height: 2812,
                size: 24 * 1024 * 1024,
                url: 'https://upload.wikimedia.org/wikipedia/commons/3/33/Huge_Original_Canyon.png',
                thumburl: 'https://upload.wikimedia.org/wikipedia/commons/thumb/3/33/Huge_Original_Canyon.png/1920px-Huge_Original_Canyon.png',
                thumbwidth: 1920
              }
            ]
          },
          '204': {
            pageid: 204,
            title: 'File:Raw_Scan.tiff',
            imageinfo: [
              {
                width: 4000,
                height: 2250,
                url: 'https://upload.wikimedia.org/wikipedia/commons/4/44/Raw_Scan.tiff',
                thumburl: 'https://upload.wikimedia.org/wikipedia/commons/thumb/4/44/Raw_Scan.tiff/1920px-Raw_Scan.tiff.jpg'
              }
            ]
          }
        }
      }
    }

    const parsed = parseWikimediaFeaturedPages(payload)
    assert.equal(parsed.items.length, 3)

    const normalItem = parsed.items.find((entry) => entry.id === 'cosmos-nature:201')
    assert.ok(normalItem)
    assert.equal(
      normalItem.fullUrl,
      'https://upload.wikimedia.org/wikipedia/commons/1/11/Normal_4K_Peak.webp'
    )
    assert.equal(
      normalItem.thumbUrl,
      'https://upload.wikimedia.org/wikipedia/commons/thumb/1/11/Normal_4K_Peak.webp/960px-Normal_4K_Peak.webp'
    )
    assert.equal(normalItem.resolutionLabel, '4K')

    const oversizedWith2x = parsed.items.find((entry) => entry.id === 'cosmos-nature:202')
    assert.ok(oversizedWith2x)
    assert.equal(
      oversizedWith2x.fullUrl,
      'https://upload.wikimedia.org/wikipedia/commons/thumb/2/22/Huge_Original_Nebula.jpg/3840px-Huge_Original_Nebula.jpg'
    )
    assert.equal(
      oversizedWith2x.thumbUrl,
      'https://upload.wikimedia.org/wikipedia/commons/thumb/2/22/Huge_Original_Nebula.jpg/1920px-Huge_Original_Nebula.jpg'
    )
    assert.equal(oversizedWith2x.resolutionLabel, '4K')

    const oversizedThumbOnly = parsed.items.find((entry) => entry.id === 'cosmos-nature:203')
    assert.ok(oversizedThumbOnly)
    assert.equal(
      oversizedThumbOnly.fullUrl,
      'https://upload.wikimedia.org/wikipedia/commons/thumb/3/33/Huge_Original_Canyon.png/1920px-Huge_Original_Canyon.png'
    )
    assert.equal(oversizedThumbOnly.resolutionLabel, '2K')
  })
})

describe('favorites and daily rotation helpers', () => {
  test('normalizes favorites, toggles add/remove, and enforces MAX_FAVORITE_WALLPAPERS cap', () => {
    const oversized = Array.from({ length: MAX_FAVORITE_WALLPAPERS + 8 }, (unusedEntry, index) =>
      createSampleWallpaper(index)
    )
    const normalized = normalizeWallpaperFavorites([
      { fullUrl: 'javascript:alert(1)' },
      ...oversized,
      oversized[0]
    ])

    assert.equal(normalized.length, MAX_FAVORITE_WALLPAPERS)
    assert.equal(isFavoriteWallpaper(normalized, oversized[0].fullUrl), true)

    const extraWallpaper = createSampleWallpaper(999)
    const afterAdd = toggleFavoriteWallpaper(normalized, extraWallpaper)
    assert.equal(afterAdd.length, MAX_FAVORITE_WALLPAPERS)
    assert.equal(afterAdd[0].fullUrl, extraWallpaper.fullUrl)
    assert.ok(typeof afterAdd[0].addedAt === 'number' && afterAdd[0].addedAt > 0)

    const afterRemove = toggleFavoriteWallpaper(afterAdd, extraWallpaper)
    assert.equal(afterRemove.length, MAX_FAVORITE_WALLPAPERS - 1)
    assert.equal(isFavoriteWallpaper(afterRemove, extraWallpaper.fullUrl), false)
  })

  test('normalizes daily settings, formats local dates, and picks distinct next wallpapers', () => {
    assert.deepEqual(normalizeWallpaperDailySettings(null), DEFAULT_WALLPAPER_DAILY_SETTINGS)
    assert.deepEqual(
      normalizeWallpaperDailySettings({
        enabled: true,
        category: 'favorites',
        lastRotatedDate: 'bad-date',
        lastWallpaperUrl: 'http://insecure.example.com/a.jpg'
      }),
      {
        enabled: true,
        category: 'bing',
        lastRotatedDate: '',
        lastWallpaperUrl: ''
      }
    )

    const dateStamp = getLocalDateStamp(new Date(2026, 3, 5, 14, 30, 0))
    assert.equal(dateStamp, '2026-04-05')
    assert.equal(
      shouldRotateDailyWallpaper(
        { enabled: true, category: 'bing', lastRotatedDate: '2026-04-04', lastWallpaperUrl: '' },
        dateStamp
      ),
      true
    )
    assert.equal(
      shouldRotateDailyWallpaper(
        { enabled: true, category: 'bing', lastRotatedDate: '2026-04-05', lastWallpaperUrl: '' },
        dateStamp
      ),
      false
    )
    assert.equal(
      shouldRotateDailyWallpaper(
        { enabled: false, category: 'bing', lastRotatedDate: '', lastWallpaperUrl: '' },
        dateStamp
      ),
      false
    )

    const sampleA = createSampleWallpaper(1)
    const sampleB = createSampleWallpaper(2)
    assert.equal(pickNextWallpaper([sampleA, sampleB], sampleA.fullUrl, () => 0)?.fullUrl, sampleB.fullUrl)
    assert.equal(pickNextWallpaper([sampleA, sampleB], sampleA.fullUrl, () => 0.99)?.fullUrl, sampleB.fullUrl)
    assert.equal(pickNextWallpaper([sampleA], sampleA.fullUrl, () => 0)?.fullUrl, sampleA.fullUrl)
    assert.equal(pickNextWallpaper([], sampleA.fullUrl), null)
  })
})

describe('fetchWallpaperGalleryCategory', () => {
  test('caches results, bypasses cache on forceRefresh, and prioritizes unseen anime URLs', async () => {
    let callCount = 0
    const mockFetch: typeof fetch = async () => {
      callCount += 1
      if (callCount === 1) {
        return createTextResponse(
          [
            'https://cdn.example.com/anime-1.webp',
            'https://cdn.example.com/anime-2.webp'
          ].join('\n')
        )
      }
      return createTextResponse(
        [
          'https://cdn.example.com/anime-1.webp',
          'https://cdn.example.com/anime-3.webp'
        ].join('\n')
      )
    }

    const firstBatch = await fetchWallpaperGalleryCategory('anime-scenery', { fetchImpl: mockFetch })
    assert.equal(callCount, 1)
    assert.equal(firstBatch.length, 2)

    const cachedBatch = await fetchWallpaperGalleryCategory('anime-scenery', { fetchImpl: mockFetch })
    assert.equal(callCount, 1)
    assert.deepEqual(cachedBatch, firstBatch)

    const refreshedBatch = await fetchWallpaperGalleryCategory('anime-scenery', {
      forceRefresh: true,
      fetchImpl: mockFetch
    })
    assert.equal(callCount, 2)
    assert.equal(refreshedBatch[0].fullUrl, 'https://cdn.example.com/anime-3.webp')
    assert.equal(refreshedBatch[1].fullUrl, 'https://cdn.example.com/anime-1.webp')
  })

  test('falls back to Peapix when Bing Biturl fails', async () => {
    const requestedUrls: string[] = []
    const mockFetch: typeof fetch = async (input) => {
      const urlText = String(input)
      requestedUrls.push(urlText)
      if (urlText.startsWith('https://bing.biturl.top/')) {
        return createJsonResponse({ error: 'unavailable' }, 503)
      }
      if (urlText.includes('country=cn')) {
        return createJsonResponse([
          {
            title: 'Peapix CN 1',
            copyright: '© Photographer CN',
            thumbUrl: 'https://img.peapix.com/cn-1-thumb.jpg',
            fullUrl: 'https://img.peapix.com/cn-1-full.jpg'
          }
        ])
      }
      if (urlText.includes('country=us')) {
        return createJsonResponse([
          {
            title: 'Peapix US 1',
            copyright: '© Photographer US',
            thumbUrl: 'https://img.peapix.com/us-1-thumb.jpg',
            fullUrl: 'https://img.peapix.com/us-1-full.jpg'
          }
        ])
      }
      return createJsonResponse([], 404)
    }

    const items = await fetchWallpaperGalleryCategory('bing', { fetchImpl: mockFetch })
    assert.ok(requestedUrls.some((url) => url.startsWith('https://bing.biturl.top/')))
    assert.ok(requestedUrls.includes('https://peapix.com/bing/feed?country=cn'))
    assert.ok(requestedUrls.includes('https://peapix.com/bing/feed?country=us'))
    assert.equal(items.length, 2)
    assert.equal(items[0].resolutionLabel, 'HD')
    assert.equal(items[0].fullUrl, 'https://img.peapix.com/cn-1-full.jpg')
    assert.equal(items[1].fullUrl, 'https://img.peapix.com/us-1-full.jpg')
  })

  test('passes Wikimedia gcmcontinue cursor across forceRefresh calls', async () => {
    const requestedUrls: string[] = []
    const mockFetch: typeof fetch = async (input) => {
      const urlText = String(input)
      requestedUrls.push(urlText)
      const parsedUrl = new URL(urlText)
      const categoryName = parsedUrl.searchParams.get('gcmtitle') || ''
      const hasCursor = parsedUrl.searchParams.has('gcmcontinue')

      if (categoryName === 'Category:Featured_pictures_of_landscapes') {
        return createJsonResponse({
          continue: hasCursor ? undefined : { gcmcontinue: 'cursor-landscapes-page-2' },
          query: {
            pages: {
              [hasCursor ? '202' : '201']: {
                pageid: hasCursor ? 202 : 201,
                title: hasCursor ? 'File:Landscape_Page_2.jpg' : 'File:Landscape_Page_1.jpg',
                imageinfo: [
                  {
                    width: 3840,
                    height: 2160,
                    url: hasCursor
                      ? 'https://upload.wikimedia.org/l2.jpg?utm_source=api'
                      : 'https://upload.wikimedia.org/l1.jpg?utm_source=api',
                    thumburl: hasCursor
                      ? 'https://upload.wikimedia.org/thumb/l2-1920.jpg'
                      : 'https://upload.wikimedia.org/thumb/l1-1920.jpg'
                  }
                ]
              }
            }
          }
        })
      }

      return createJsonResponse({ query: { pages: {} } })
    }

    const pageOne = await fetchWallpaperGalleryCategory('cosmos-nature', { fetchImpl: mockFetch })
    assert.equal(pageOne.length, 1)
    assert.equal(pageOne[0].title, 'Landscape Page 1')

    const pageTwo = await fetchWallpaperGalleryCategory('cosmos-nature', {
      forceRefresh: true,
      fetchImpl: mockFetch
    })
    assert.equal(pageTwo.length, 1)
    assert.equal(pageTwo[0].title, 'Landscape Page 2')
    assert.ok(
      requestedUrls.some((url) => url.includes('gcmcontinue=cursor-landscapes-page-2'))
    )
    assert.ok(
      requestedUrls.every((url) => new URL(url).searchParams.get('iiurlwidth') === '960')
    )
  })

  test('fetches spotlight, anime-art, anime-fantasy, and rotates featured on forceRefresh', async () => {
    const requestedUrls: string[] = []
    const mockFetch: typeof fetch = async (input) => {
      const urlText = String(input)
      requestedUrls.push(urlText)
      if (urlText.includes('peapix.com/spotlight/feed')) {
        return createJsonResponse([
          {
            title: 'Spotlight 1',
            copyright: '© Microsoft',
            thumbUrl: 'https://img.peapix.com/sp-thumb-1.jpg',
            imageUrl: 'https://img.peapix.com/sp-full-1.jpg'
          }
        ])
      }
      if (urlText.includes('peapix.com/bing/feed')) {
        const parsedUrl = new URL(urlText)
        const country = parsedUrl.searchParams.get('country') || 'gb'
        return createJsonResponse([
          {
            title: `Country ${country}`,
            copyright: '© Bing',
            thumbUrl: `https://img.peapix.com/${country}-thumb.jpg`,
            fullUrl: `https://img.peapix.com/${country}-full.jpg`
          }
        ])
      }
      if (urlText.includes('t.alcy.cc/ycy')) {
        return createTextResponse('https://cdn.example.com/art-1.webp\nhttps://cdn.example.com/art-2.webp')
      }
      if (urlText.includes('t.alcy.cc/moe')) {
        return createTextResponse('https://cdn.example.com/art-2.webp\nhttps://cdn.example.com/art-3.webp')
      }
      if (urlText.includes('t.alcy.cc/ys')) {
        return createTextResponse('https://cdn.example.com/fantasy-1.webp')
      }
      return createJsonResponse([], 404)
    }

    const spotlightFirst = await fetchWallpaperGalleryCategory('spotlight', { fetchImpl: mockFetch })
    assert.equal(spotlightFirst.length, 3)
    assert.equal(spotlightFirst[0].resolutionLabel, '2K')

    const spotlightRefreshed = await fetchWallpaperGalleryCategory('spotlight', {
      forceRefresh: true,
      fetchImpl: mockFetch
    })
    assert.equal(spotlightRefreshed.length, 5)
    assert.ok(requestedUrls.includes('https://peapix.com/bing/feed?country=au'))
    assert.ok(requestedUrls.includes('https://peapix.com/bing/feed?country=ca'))

    const animeArtItems = await fetchWallpaperGalleryCategory('anime-art', { fetchImpl: mockFetch })
    assert.equal(animeArtItems.length, 3)
    assert.equal(animeArtItems[0].resolutionLabel, '2K+')

    const animeFantasyItems = await fetchWallpaperGalleryCategory('anime-fantasy', { fetchImpl: mockFetch })
    assert.equal(animeFantasyItems.length, 1)
    assert.equal(animeFantasyItems[0].resolutionLabel, '4K')

    const featuredInitial = await fetchWallpaperGalleryCategory('featured')
    const featuredRefreshed = await fetchWallpaperGalleryCategory('featured', { forceRefresh: true })
    assert.equal(featuredInitial.length, 16)
    assert.equal(featuredRefreshed.length, 16)
    assert.notEqual(featuredInitial[0].id, featuredRefreshed[0].id)
  })
})

describe('storage persistence and daily rotation runner', () => {
  test('persists favorites and daily settings via chrome.storage.local and runs daily rotation once per day', async () => {
    const store = installMockChromeStorage()
    const sampleItem = createSampleWallpaper(7)

    await saveWallpaperFavorites([sampleItem])
    const loadedFavorites = await loadWallpaperFavorites()
    assert.equal(loadedFavorites.length, 1)
    assert.equal(loadedFavorites[0].fullUrl, sampleItem.fullUrl)
    assert.ok(Object.hasOwn(store, WALLPAPER_FAVORITES_STORAGE_KEY))

    await saveWallpaperDailySettings({
      enabled: true,
      category: 'featured',
      lastRotatedDate: '2026-11-22',
      lastWallpaperUrl: FEATURED_WALLPAPERS[0].fullUrl
    })
    const loadedSettings = await loadWallpaperDailySettings()
    assert.equal(loadedSettings.enabled, true)
    assert.equal(loadedSettings.category, 'featured')
    assert.ok(Object.hasOwn(store, WALLPAPER_DAILY_STORAGE_KEY))

    const appliedItems: WallpaperGalleryItem[] = []
    const todayDate = new Date(2026, 10, 23, 10, 0, 0)
    const rotatedItem = await runDailyWallpaperRotationIfDue({
      currentUrl: FEATURED_WALLPAPERS[0].fullUrl,
      applyWallpaper: (item) => {
        appliedItems.push(item)
        return true
      },
      now: todayDate
    })

    assert.ok(rotatedItem)
    if (rotatedItem) {
      assert.notEqual(rotatedItem.fullUrl, FEATURED_WALLPAPERS[0].fullUrl)
      assert.equal(appliedItems.length, 1)

      const updatedSettings = await loadWallpaperDailySettings()
      assert.equal(updatedSettings.lastRotatedDate, '2026-11-23')
      assert.equal(updatedSettings.lastWallpaperUrl, rotatedItem.fullUrl)

      const skippedSecondRun = await runDailyWallpaperRotationIfDue({
        currentUrl: rotatedItem.fullUrl,
        applyWallpaper: (item) => {
          appliedItems.push(item)
          return true
        },
        now: todayDate
      })
      assert.equal(skippedSecondRun, null)
      assert.equal(appliedItems.length, 1)
    }
  })

  test('loadWallpaperDailySettingsDetailed reports storage read errors without claiming success', async () => {
    installMockChromeStorage({}, { failGet: true })
    const failedResult = await loadWallpaperDailySettingsDetailed()
    assert.equal(failedResult.ok, false)
    assert.ok(failedResult.error)

    installMockChromeStorage({
      [WALLPAPER_DAILY_STORAGE_KEY]: {
        enabled: true,
        category: 'bing',
        lastRotatedDate: '2026-11-22',
        lastWallpaperUrl: 'https://images.example.com/saved.jpg'
      }
    })
    const successResult = await loadWallpaperDailySettingsDetailed()
    assert.equal(successResult.ok, true)
    assert.equal(successResult.settings.enabled, true)
    assert.equal(successResult.settings.category, 'bing')
    assert.equal(successResult.settings.lastRotatedDate, '2026-11-22')
  })

  test('loadWallpaperFavoritesDetailed reports storage read errors and returns normalized favorites on success', async () => {
    installMockChromeStorage({}, { failGet: true })
    const failedResult = await loadWallpaperFavoritesDetailed()
    assert.equal(failedResult.ok, false)
    assert.deepEqual(failedResult.items, [])
    assert.ok(failedResult.error)

    const sampleItem = createSampleWallpaper(1)
    installMockChromeStorage({
      [WALLPAPER_FAVORITES_STORAGE_KEY]: [sampleItem]
    })
    const successResult = await loadWallpaperFavoritesDetailed()
    assert.equal(successResult.ok, true)
    assert.equal(successResult.items.length, 1)
    assert.equal(successResult.items[0].fullUrl, sampleItem.fullUrl)
  })

  test('toggleWallpaperFavorite serializes concurrent toggles atomically and enforces cap without losing updates', async () => {
    const store: Record<string, unknown> = {}
    const runtime = {
      lastError: undefined as { message?: string } | undefined
    }
    let failNextGet = false

    Object.defineProperty(globalThis, 'chrome', {
      configurable: true,
      value: {
        runtime,
        storage: {
          local: {
            get: (keys: string, callback: (items: Record<string, unknown>) => void) => {
              setTimeout(() => {
                if (failNextGet) {
                  runtime.lastError = { message: 'simulated read failure' }
                  callback({})
                  runtime.lastError = undefined
                  return
                }
                callback(Object.hasOwn(store, keys) ? { [keys]: structuredClone(store[keys]) } : {})
              }, 6)
            },
            set: (payload: Record<string, unknown>, callback: () => void) => {
              setTimeout(() => {
                for (const [entryKey, entryValue] of Object.entries(payload)) {
                  store[entryKey] = structuredClone(entryValue)
                }
                callback()
              }, 6)
            }
          }
        }
      }
    })

    const firstWallpaper = createSampleWallpaper(1)
    const secondWallpaper = createSampleWallpaper(2)
    const thirdWallpaper = createSampleWallpaper(3)

    const concurrentAddResults = await Promise.all([
      toggleWallpaperFavorite(firstWallpaper),
      toggleWallpaperFavorite(secondWallpaper),
      toggleWallpaperFavorite(thirdWallpaper)
    ])
    assert.equal(concurrentAddResults.every((entry) => entry.isFavorite), true)

    const persistedAfterAdds = await loadWallpaperFavorites()
    assert.equal(persistedAfterAdds.length, 3)
    assert.deepEqual(
      persistedAfterAdds.map((entry) => entry.fullUrl),
      [thirdWallpaper.fullUrl, secondWallpaper.fullUrl, firstWallpaper.fullUrl]
    )

    const doubleToggleResults = await Promise.all([
      toggleWallpaperFavorite(secondWallpaper),
      toggleWallpaperFavorite(secondWallpaper)
    ])
    assert.equal(doubleToggleResults[0].isFavorite, false)
    assert.equal(doubleToggleResults[1].isFavorite, true)

    const removedResult = await toggleWallpaperFavorite(firstWallpaper)
    assert.equal(removedResult.isFavorite, false)
    assert.equal(removedResult.favorites.length, 2)
    assert.equal(isFavoriteWallpaper(removedResult.favorites, firstWallpaper.fullUrl), false)

    const fullFavorites = Array.from(
      { length: MAX_FAVORITE_WALLPAPERS },
      (unusedEntry, itemIndex) => createSampleWallpaper(itemIndex + 100)
    )
    await saveWallpaperFavorites(fullFavorites)
    const overflowResult = await toggleWallpaperFavorite(createSampleWallpaper(999))
    assert.equal(overflowResult.isFavorite, true)
    assert.equal(overflowResult.favorites.length, MAX_FAVORITE_WALLPAPERS)
    assert.equal(overflowResult.favorites[0].fullUrl, createSampleWallpaper(999).fullUrl)

    failNextGet = true
    await assert.rejects(() => toggleWallpaperFavorite(createSampleWallpaper(555)), /simulated read failure/)
    failNextGet = false
    const persistedAfterError = await loadWallpaperFavorites()
    assert.equal(persistedAfterError.length, MAX_FAVORITE_WALLPAPERS)
  })

  test('daily rotation aborts before applyWallpaper when another tab steals an expired claim during fetch', async () => {
    const store = installMockChromeStorage({
      [WALLPAPER_DAILY_STORAGE_KEY]: {
        enabled: true,
        category: 'bing',
        lastRotatedDate: '2026-11-22',
        lastWallpaperUrl: 'https://images.example.com/yesterday.jpg'
      }
    })

    let resolveTabAFetch!: () => void
    const tabAFetchGate = new Promise<void>((resolve) => {
      resolveTabAFetch = resolve
    })
    let resolveTabBFetch!: () => void
    const tabBFetchGate = new Promise<void>((resolve) => {
      resolveTabBFetch = resolve
    })

    const tabAApplied: WallpaperGalleryItem[] = []
    const tabBApplied: WallpaperGalleryItem[] = []

    const tabAPromise = runDailyWallpaperRotationIfDue({
      currentUrl: 'https://images.example.com/yesterday.jpg',
      applyWallpaper: (item) => {
        tabAApplied.push(item)
        return true
      },
      fetchImpl: async () => {
        await tabAFetchGate
        return createJsonResponse({
          url: 'https://www.bing.com/th?id=OHR.TabAFetch_1920x1080.jpg',
          copyright: 'Tab A Fetch (© Bing)'
        })
      },
      now: new Date(2026, 10, 23, 9, 0, 0)
    })

    await new Promise<void>((resolve) => setTimeout(resolve, 10))
    const tabAClaim = structuredClone(store[WALLPAPER_DAILY_CLAIM_STORAGE_KEY]) as { claimId: string }
    assert.ok(tabAClaim?.claimId)

    const tabBPromise = runDailyWallpaperRotationIfDue({
      currentUrl: 'https://images.example.com/yesterday.jpg',
      applyWallpaper: (item) => {
        tabBApplied.push(item)
        return true
      },
      fetchImpl: async () => {
        await tabBFetchGate
        return createJsonResponse({
          url: 'https://www.bing.com/th?id=OHR.TabBWinner_1920x1080.jpg',
          copyright: 'Tab B Winner (© Bing)'
        })
      },
      now: new Date(2026, 10, 23, 9, 1, 0)
    })

    await new Promise<void>((resolve) => setTimeout(resolve, 10))
    const tabBClaim = structuredClone(store[WALLPAPER_DAILY_CLAIM_STORAGE_KEY]) as { claimId: string }
    assert.ok(tabBClaim?.claimId)
    assert.notEqual(tabBClaim.claimId, tabAClaim.claimId)

    resolveTabAFetch()
    const tabAResult = await tabAPromise
    assert.equal(tabAResult, null)
    assert.equal(tabAApplied.length, 0)
    assert.deepEqual(store[WALLPAPER_DAILY_CLAIM_STORAGE_KEY], tabBClaim)

    resolveTabBFetch()
    const tabBResult = await tabBPromise
    assert.ok(tabBResult)
    assert.equal(tabBApplied.length, 1)
    assert.equal(Object.hasOwn(store, WALLPAPER_DAILY_CLAIM_STORAGE_KEY), false)

    const finalSettings = await loadWallpaperDailySettings()
    assert.equal(finalSettings.lastRotatedDate, '2026-11-23')
    assert.equal(finalSettings.lastWallpaperUrl, tabBResult.fullUrl)
  })

  test('daily rotation aborts before commit if claim changes during applyWallpaper', async () => {
    const store = installMockChromeStorage({
      [WALLPAPER_DAILY_STORAGE_KEY]: {
        enabled: true,
        category: 'anime-fantasy',
        lastRotatedDate: '2026-11-22',
        lastWallpaperUrl: 'https://images.example.com/yesterday.jpg'
      }
    })

    let markTabAEnteredApply!: () => void
    const tabAEnteredApply = new Promise<void>((resolve) => {
      markTabAEnteredApply = resolve
    })
    let releaseTabAApply!: () => void
    const tabAApplyGate = new Promise<void>((resolve) => {
      releaseTabAApply = resolve
    })
    let releaseTabBFetch!: () => void
    const tabBFetchGate = new Promise<void>((resolve) => {
      releaseTabBFetch = resolve
    })

    const tabAPromise = runDailyWallpaperRotationIfDue({
      currentUrl: 'https://images.example.com/yesterday.jpg',
      applyWallpaper: async () => {
        markTabAEnteredApply()
        await tabAApplyGate
        return true
      },
      fetchImpl: async () =>
        createTextResponse('https://images.example.com/tab-a-slow-apply.webp\n'),
      now: new Date(2026, 10, 23, 9, 0, 0)
    })

    await tabAEnteredApply
    const tabAClaim = structuredClone(store[WALLPAPER_DAILY_CLAIM_STORAGE_KEY]) as { claimId: string }
    assert.ok(tabAClaim?.claimId)

    clearWallpaperGallerySessionCache()
    const tabBPromise = runDailyWallpaperRotationIfDue({
      currentUrl: 'https://images.example.com/yesterday.jpg',
      applyWallpaper: () => true,
      fetchImpl: async () => {
        await tabBFetchGate
        return createTextResponse('https://images.example.com/tab-b-after-apply-steal.webp\n')
      },
      now: new Date(2026, 10, 23, 9, 1, 0)
    })

    await new Promise<void>((resolve) => setTimeout(resolve, 10))
    const tabBClaim = structuredClone(store[WALLPAPER_DAILY_CLAIM_STORAGE_KEY]) as { claimId: string }
    assert.ok(tabBClaim?.claimId)
    assert.notEqual(tabBClaim.claimId, tabAClaim.claimId)

    releaseTabAApply()
    const tabAResult = await tabAPromise
    assert.equal(tabAResult, null)
    assert.deepEqual(store[WALLPAPER_DAILY_CLAIM_STORAGE_KEY], tabBClaim)

    const settingsBeforeTabBCommit = await loadWallpaperDailySettings()
    assert.equal(settingsBeforeTabBCommit.lastRotatedDate, '2026-11-22')
    assert.equal(settingsBeforeTabBCommit.lastWallpaperUrl, 'https://images.example.com/yesterday.jpg')

    releaseTabBFetch()
    const tabBResult = await tabBPromise
    assert.ok(tabBResult)
    assert.equal(Object.hasOwn(store, WALLPAPER_DAILY_CLAIM_STORAGE_KEY), false)

    const finalSettings = await loadWallpaperDailySettings()
    assert.equal(finalSettings.lastRotatedDate, '2026-11-23')
    assert.equal(finalSettings.lastWallpaperUrl, tabBResult.fullUrl)
  })

  test('concurrent multi-tab daily rotation claims atomically so only one tab fetches and applies', async () => {
    const store = installMockChromeStorage({
      [WALLPAPER_DAILY_STORAGE_KEY]: {
        enabled: true,
        category: 'anime-fantasy',
        lastRotatedDate: '2026-11-22',
        lastWallpaperUrl: 'https://images.example.com/yesterday.jpg'
      }
    })

    let fetchCount = 0
    let resolveFetch!: () => void
    const fetchGate = new Promise<void>((resolve) => {
      resolveFetch = resolve
    })

    const mockFetch: typeof fetch = async () => {
      fetchCount += 1
      await fetchGate
      return new Response(
        'https://images.example.com/concurrent-fantasy-1.webp\nhttps://images.example.com/concurrent-fantasy-2.webp\n',
        { status: 200, headers: { 'content-type': 'text/plain' } }
      )
    }

    const appliedItems: WallpaperGalleryItem[] = []
    const todayDate = new Date(2026, 10, 23, 9, 0, 0)

    const tabOnePromise = runDailyWallpaperRotationIfDue({
      currentUrl: 'https://images.example.com/yesterday.jpg',
      applyWallpaper: async (item) => {
        appliedItems.push(item)
        return true
      },
      fetchImpl: mockFetch,
      now: todayDate
    })
    const tabTwoPromise = runDailyWallpaperRotationIfDue({
      currentUrl: 'https://images.example.com/yesterday.jpg',
      applyWallpaper: async (item) => {
        appliedItems.push(item)
        return true
      },
      fetchImpl: mockFetch,
      now: todayDate
    })
    const tabThreePromise = runDailyWallpaperRotationIfDue({
      currentUrl: 'https://images.example.com/yesterday.jpg',
      applyWallpaper: async (item) => {
        appliedItems.push(item)
        return true
      },
      fetchImpl: mockFetch,
      now: todayDate
    })

    await new Promise<void>((resolve) => setTimeout(resolve, 10))
    assert.ok(Object.hasOwn(store, WALLPAPER_DAILY_CLAIM_STORAGE_KEY))
    resolveFetch()

    const results = await Promise.all([tabOnePromise, tabTwoPromise, tabThreePromise])
    const succeeded = results.filter((item): item is WallpaperGalleryItem => item !== null)

    assert.equal(fetchCount, 1)
    assert.equal(appliedItems.length, 1)
    assert.equal(succeeded.length, 1)
    assert.equal(Object.hasOwn(store, WALLPAPER_DAILY_CLAIM_STORAGE_KEY), false)

    const latestSettings = await loadWallpaperDailySettings()
    assert.equal(latestSettings.lastRotatedDate, '2026-11-23')
    assert.equal(latestSettings.lastWallpaperUrl, succeeded[0].fullUrl)
  })

  test('daily rotation aborts cleanly if user disables or switches category mid-flight', async () => {
    const store = installMockChromeStorage({
      [WALLPAPER_DAILY_STORAGE_KEY]: {
        enabled: true,
        category: 'bing',
        lastRotatedDate: '2026-11-22',
        lastWallpaperUrl: 'https://images.example.com/yesterday.jpg'
      }
    })

    let resolveDisableFetch!: () => void
    const disableFetchGate = new Promise<void>((resolve) => {
      resolveDisableFetch = resolve
    })
    let appliedCount = 0

    const disabledRunPromise = runDailyWallpaperRotationIfDue({
      currentUrl: 'https://images.example.com/yesterday.jpg',
      applyWallpaper: () => {
        appliedCount += 1
        return true
      },
      fetchImpl: async () => {
        await disableFetchGate
        return new Response(
          JSON.stringify({
            url: 'https://www.bing.com/th?id=OHR.DisabledMidFlight_1920x1080.jpg',
            copyright: 'Disabled Mid Flight (© Bing)'
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
      },
      now: new Date(2026, 10, 23, 10, 0, 0)
    })

    await new Promise<void>((resolve) => setTimeout(resolve, 10))
    await saveWallpaperDailySettings({
      enabled: false,
      category: 'bing',
      lastRotatedDate: '2026-11-22',
      lastWallpaperUrl: 'https://images.example.com/yesterday.jpg'
    })
    resolveDisableFetch()

    const disabledResult = await disabledRunPromise
    assert.equal(disabledResult, null)
    assert.equal(appliedCount, 0)
    assert.equal(Object.hasOwn(store, WALLPAPER_DAILY_CLAIM_STORAGE_KEY), false)

    const settingsAfterDisable = await loadWallpaperDailySettings()
    assert.equal(settingsAfterDisable.enabled, false)
    assert.equal(settingsAfterDisable.lastRotatedDate, '2026-11-22')

    clearWallpaperGallerySessionCache()
    await saveWallpaperDailySettings({
      enabled: true,
      category: 'bing',
      lastRotatedDate: '2026-11-22',
      lastWallpaperUrl: 'https://images.example.com/yesterday.jpg'
    })

    let resolveCategoryFetch!: () => void
    const categoryFetchGate = new Promise<void>((resolve) => {
      resolveCategoryFetch = resolve
    })

    const categoryChangedPromise = runDailyWallpaperRotationIfDue({
      currentUrl: 'https://images.example.com/yesterday.jpg',
      applyWallpaper: () => {
        appliedCount += 1
        return true
      },
      fetchImpl: async () => {
        await categoryFetchGate
        return new Response(
          JSON.stringify({
            url: 'https://www.bing.com/th?id=OHR.SwitchedCategory_1920x1080.jpg',
            copyright: 'Switched Category (© Bing)'
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
      },
      now: new Date(2026, 10, 23, 10, 5, 0)
    })

    await new Promise<void>((resolve) => setTimeout(resolve, 10))
    await saveWallpaperDailySettings({
      enabled: true,
      category: 'anime-art',
      lastRotatedDate: '2026-11-22',
      lastWallpaperUrl: 'https://images.example.com/yesterday.jpg'
    })
    resolveCategoryFetch()

    const categoryChangedResult = await categoryChangedPromise
    assert.equal(categoryChangedResult, null)
    assert.equal(appliedCount, 0)
    const settingsAfterCategorySwitch = await loadWallpaperDailySettings()
    assert.equal(settingsAfterCategorySwitch.category, 'anime-art')
    assert.equal(settingsAfterCategorySwitch.lastRotatedDate, '2026-11-22')
  })

  test('daily rotation does not mark lastRotatedDate when applyWallpaper returns false', async () => {
    const store = installMockChromeStorage({
      [WALLPAPER_DAILY_STORAGE_KEY]: {
        enabled: true,
        category: 'featured',
        lastRotatedDate: '2026-11-22',
        lastWallpaperUrl: FEATURED_WALLPAPERS[0].fullUrl
      }
    })

    const failedApplyResult = await runDailyWallpaperRotationIfDue({
      currentUrl: FEATURED_WALLPAPERS[0].fullUrl,
      applyWallpaper: () => false,
      now: new Date(2026, 10, 23, 11, 0, 0)
    })

    assert.equal(failedApplyResult, null)
    assert.equal(Object.hasOwn(store, WALLPAPER_DAILY_CLAIM_STORAGE_KEY), false)
    const settingsAfterFailure = await loadWallpaperDailySettings()
    assert.equal(settingsAfterFailure.lastRotatedDate, '2026-11-22')

    const retryResult = await runDailyWallpaperRotationIfDue({
      currentUrl: FEATURED_WALLPAPERS[0].fullUrl,
      applyWallpaper: () => true,
      now: new Date(2026, 10, 23, 11, 1, 0)
    })
    assert.ok(retryResult)
    const settingsAfterRetry = await loadWallpaperDailySettings()
    assert.equal(settingsAfterRetry.lastRotatedDate, '2026-11-23')
  })

  test('fetchWallpaperGalleryCategory forwards external abort during response body parsing', async () => {
    const externalController = new AbortController()
    const hangingBodyFetch: typeof fetch = async (_input, init) => {
      const innerSignal = init?.signal
      return {
        ok: true,
        status: 200,
        json: () =>
          new Promise((_resolve, reject) => {
            if (innerSignal?.aborted) {
              reject(new DOMException('Aborted', 'AbortError'))
              return
            }
            innerSignal?.addEventListener(
              'abort',
              () => reject(new DOMException('Aborted', 'AbortError')),
              { once: true }
            )
          })
      } as unknown as Response
    }

    const pendingFetch = fetchWallpaperGalleryCategory('bing', {
      forceRefresh: true,
      fetchImpl: hangingBodyFetch,
      signal: externalController.signal
    })
    externalController.abort()

    await assert.rejects(
      pendingFetch,
      (error: unknown) => error instanceof Error && error.name === 'AbortError'
    )
  })
})

describe('wallpaper gallery modal store', () => {
  test('transitions open and closed states with initial category selection', () => {
    assert.deepEqual(getWallpaperGalleryModalView(), {
      open: false,
      initialCategory: 'featured'
    })

    openWallpaperGalleryModal('anime-scenery')
    assert.deepEqual(getWallpaperGalleryModalView(), {
      open: true,
      initialCategory: 'anime-scenery'
    })

    closeWallpaperGalleryModal()
    assert.deepEqual(getWallpaperGalleryModalView(), {
      open: false,
      initialCategory: 'anime-scenery'
    })

    openWallpaperGalleryModal()
    assert.deepEqual(getWallpaperGalleryModalView(), {
      open: true,
      initialCategory: 'featured'
    })

    openWallpaperGalleryModal('favorites')
    assert.deepEqual(getWallpaperGalleryModalView(), {
      open: true,
      initialCategory: 'favorites'
    })
  })
})

describe('wallpaper host permissions and offline daily fallback', () => {
  test('maps every gallery category to exact origin patterns and keeps offline categories permission-free', () => {
    for (const categoryMeta of WALLPAPER_GALLERY_CATEGORIES) {
      assert.ok(Object.hasOwn(WALLPAPER_CATEGORY_HOST_PERMISSIONS, categoryMeta.id))
    }

    assert.deepEqual(getWallpaperCategoryHostPermissions('featured'), [])
    assert.deepEqual(getWallpaperCategoryHostPermissions('favorites'), [])
    assert.equal(wallpaperCategoryRequiresHostPermission('featured'), false)
    assert.equal(wallpaperCategoryRequiresHostPermission('favorites'), false)

    assert.deepEqual(getWallpaperCategoryHostPermissions('bing'), [
      'https://bing.biturl.top/*',
      'https://peapix.com/*'
    ])
    assert.deepEqual(getWallpaperCategoryHostPermissions('spotlight'), [
      'https://peapix.com/*'
    ])
    assert.deepEqual(getWallpaperCategoryHostPermissions('anime-scenery'), [
      'https://t.alcy.cc/*'
    ])
    assert.deepEqual(getWallpaperCategoryHostPermissions('anime-art'), [
      'https://t.alcy.cc/*'
    ])
    assert.deepEqual(getWallpaperCategoryHostPermissions('anime-fantasy'), [
      'https://t.alcy.cc/*'
    ])
    assert.deepEqual(getWallpaperCategoryHostPermissions('cosmos-nature'), [
      'https://commons.wikimedia.org/*'
    ])
    assert.equal(wallpaperCategoryRequiresHostPermission('bing'), true)
    assert.equal(wallpaperCategoryRequiresHostPermission('cosmos-nature'), true)
  })

  test('handles non-extension degradation, granted/denied checks, and synchronous permission requests', async () => {
    assert.equal(await hasWallpaperCategoryHostPermission('bing'), true)
    assert.equal(await requestWallpaperCategoryHostPermission('bing'), true)

    const containsQueries: chrome.permissions.Permissions[] = []
    const requestQueries: chrome.permissions.Permissions[] = []
    let grantedOrigins = new Set<string>()
    let allowNextRequest = false
    const runtime: { lastError?: { message?: string } } = {}

    const permissionsApi: WallpaperHostPermissionsApi = {
      contains: (query, callback) => {
        containsQueries.push(query)
        const origins = query.origins ?? []
        const hasAll = origins.every((origin) => grantedOrigins.has(origin))
        callback?.(hasAll)
      },
      request: (query, callback) => {
        requestQueries.push(query)
        if (allowNextRequest) {
          for (const origin of query.origins ?? []) {
            grantedOrigins.add(origin)
          }
        }
        callback?.(allowNextRequest)
      }
    }

    assert.equal(await hasWallpaperCategoryHostPermission('featured', { permissionsApi }), true)
    assert.equal(await requestWallpaperCategoryHostPermission('favorites', { permissionsApi }), true)
    assert.equal(containsQueries.length, 0)
    assert.equal(requestQueries.length, 0)

    assert.equal(await hasWallpaperCategoryHostPermission('bing', { permissionsApi, runtime }), false)
    assert.deepEqual(containsQueries[0], {
      origins: ['https://bing.biturl.top/*', 'https://peapix.com/*']
    })

    const deniedPromise = requestWallpaperCategoryHostPermission('bing', { permissionsApi, runtime })
    assert.equal(requestQueries.length, 1)
    assert.deepEqual(requestQueries[0], {
      origins: ['https://bing.biturl.top/*', 'https://peapix.com/*']
    })
    assert.equal(await deniedPromise, false)
    assert.equal(await hasWallpaperCategoryHostPermission('bing', { permissionsApi, runtime }), false)

    allowNextRequest = true
    const grantedPromise = requestWallpaperCategoryHostPermission('bing', { permissionsApi, runtime })
    assert.equal(requestQueries.length, 2)
    assert.equal(await grantedPromise, true)
    assert.equal(await hasWallpaperCategoryHostPermission('bing', { permissionsApi, runtime }), true)

    runtime.lastError = { message: 'permissions API unavailable' }
    assert.equal(await hasWallpaperCategoryHostPermission('bing', { permissionsApi, runtime }), false)
    assert.equal(await requestWallpaperCategoryHostPermission('bing', { permissionsApi, runtime }), false)
    runtime.lastError = undefined
  })

  test('fetchWallpaperGalleryCategory refuses unauthorized online fetch and sends zero network requests', async () => {
    let fetchCount = 0
    const deniedPermissions: WallpaperHostPermissionsApi = {
      contains: (_query, callback) => callback?.(false),
      request: () => {
        throw new Error('fetchWallpaperGalleryCategory must never invoke permissions.request')
      }
    }

    await assert.rejects(
      () =>
        fetchWallpaperGalleryCategory('bing', {
          permissionsApi: deniedPermissions,
          fetchImpl: async () => {
            fetchCount += 1
            return createJsonResponse({})
          }
        }),
      (error: unknown) => isWallpaperHostPermissionError(error)
    )
    assert.equal(fetchCount, 0)

    const grantedPermissions: WallpaperHostPermissionsApi = {
      contains: (_query, callback) => callback?.(true)
    }
    const spotlightItems = await fetchWallpaperGalleryCategory('spotlight', {
      permissionsApi: grantedPermissions,
      fetchImpl: async () => {
        fetchCount += 1
        return createJsonResponse([
          {
            title: 'Authorized Spotlight',
            fullUrl: 'https://img.peapix.com/authorized-spotlight.jpg',
            thumbUrl: 'https://img.peapix.com/authorized-spotlight-thumb.jpg'
          }
        ])
      }
    })
    assert.ok(fetchCount > 0)
    assert.equal(spotlightItems.length, 1)
    assert.equal(spotlightItems[0].category, 'spotlight')
  })

  test('runDailyWallpaperRotationIfDue checks contains only and silently falls back to offline featured when unauthorized', async () => {
    installMockChromeStorage({
      [WALLPAPER_DAILY_STORAGE_KEY]: {
        enabled: true,
        category: 'bing',
        lastRotatedDate: '2026-11-22',
        lastWallpaperUrl: FEATURED_WALLPAPERS[0].fullUrl
      }
    })

    const containsCalls: chrome.permissions.Permissions[] = []
    let requestCalls = 0
    let fetchCalls = 0
    const appliedItems: WallpaperGalleryItem[] = []

    const chromeObj = globalThis.chrome as unknown as {
      permissions?: WallpaperHostPermissionsApi
    }
    chromeObj.permissions = {
      contains: (query, callback) => {
        containsCalls.push(query)
        callback?.(false)
      },
      request: (_query, callback) => {
        requestCalls += 1
        callback?.(false)
      }
    }

    const rotatedFallback = await runDailyWallpaperRotationIfDue({
      currentUrl: FEATURED_WALLPAPERS[0].fullUrl,
      applyWallpaper: (item) => {
        appliedItems.push(item)
        return true
      },
      fetchImpl: async () => {
        fetchCalls += 1
        throw new Error('Unauthorized daily rotation must not invoke fetch')
      },
      now: new Date(2026, 10, 23, 9, 30, 0)
    })

    assert.equal(containsCalls.length, 1)
    assert.deepEqual(containsCalls[0], {
      origins: ['https://bing.biturl.top/*', 'https://peapix.com/*']
    })
    assert.equal(requestCalls, 0)
    assert.equal(fetchCalls, 0)
    assert.ok(rotatedFallback)
    assert.equal(rotatedFallback?.category, 'featured')
    assert.notEqual(rotatedFallback?.fullUrl, FEATURED_WALLPAPERS[0].fullUrl)
    assert.equal(appliedItems.length, 1)

    const savedAfterFallback = await loadWallpaperDailySettings()
    assert.equal(savedAfterFallback.category, 'bing')
    assert.equal(savedAfterFallback.lastRotatedDate, '2026-11-23')
    assert.equal(savedAfterFallback.lastWallpaperUrl, rotatedFallback?.fullUrl)

    chromeObj.permissions = {
      contains: (query, callback) => {
        containsCalls.push(query)
        callback?.(true)
      },
      request: () => {
        requestCalls += 1
        throw new Error('Background daily rotation must never call permissions.request')
      }
    }

    const rotatedOnline = await runDailyWallpaperRotationIfDue({
      currentUrl: rotatedFallback!.fullUrl,
      applyWallpaper: (item) => {
        appliedItems.push(item)
        return true
      },
      fetchImpl: async () => {
        fetchCalls += 1
        return createJsonResponse({
          url: 'https://www.bing.com/th?id=OHR.AuthorizedDaily_UHD.jpg',
          copyright: 'Authorized Daily (© Bing)'
        })
      },
      now: new Date(2026, 10, 24, 9, 30, 0)
    })

    assert.equal(requestCalls, 0)
    assert.ok(fetchCalls > 0)
    assert.ok(rotatedOnline)
    assert.equal(rotatedOnline?.category, 'bing')
  })
})

function createFakePngBytes(width: number, height: number): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(24)
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0)
  const view = new DataView(bytes.buffer)
  view.setUint32(16, width, false)
  view.setUint32(20, height, false)
  return bytes
}

function createFakeWebpVp8xBytes(width: number, height: number): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(30)
  bytes.set([0x52, 0x49, 0x46, 0x46], 0)
  bytes.set([0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x58], 8)
  const wMinusOne = width - 1
  const hMinusOne = height - 1
  bytes[24] = wMinusOne & 0xff
  bytes[25] = (wMinusOne >> 8) & 0xff
  bytes[26] = (wMinusOne >> 16) & 0xff
  bytes[27] = hMinusOne & 0xff
  bytes[28] = (hMinusOne >> 8) & 0xff
  bytes[29] = (hMinusOne >> 16) & 0xff
  return bytes
}

function createFakeWebpVp8Bytes(width: number, height: number): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(30)
  bytes.set([0x52, 0x49, 0x46, 0x46], 0)
  bytes.set([0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20], 8)
  bytes[26] = width & 0xff
  bytes[27] = (width >> 8) & 0x3f
  bytes[28] = height & 0xff
  bytes[29] = (height >> 8) & 0x3f
  return bytes
}

function createFakeWebpVp8lBytes(width: number, height: number): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(30)
  bytes.set([0x52, 0x49, 0x46, 0x46], 0)
  bytes.set([0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x4c], 8)
  const packed = ((width - 1) & 0x3fff) | (((height - 1) & 0x3fff) << 14)
  bytes[21] = packed & 0xff
  bytes[22] = (packed >> 8) & 0xff
  bytes[23] = (packed >> 16) & 0xff
  bytes[24] = (packed >> 24) & 0xff
  return bytes
}

function createFakeJpegBytes(width: number, height: number): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(24)
  bytes[0] = 0xff
  bytes[1] = 0xd8
  bytes[2] = 0xff
  bytes[3] = 0xc0
  bytes[4] = 0x00
  bytes[5] = 0x11
  bytes[6] = 0x08
  bytes[7] = (height >> 8) & 0xff
  bytes[8] = height & 0xff
  bytes[9] = (width >> 8) & 0xff
  bytes[10] = width & 0xff
  return bytes
}

describe('wallpaper thumbnail downsampling cache', () => {
  test('shouldDownsampleGalleryThumbnail targets full-res and oversized thumbs while skipping compact thumbs', () => {
    assert.equal(
      shouldDownsampleGalleryThumbnail(
        'https://t.alcy.cc/pic/pc/354.webp',
        'https://t.alcy.cc/pic/pc/354.webp'
      ),
      true
    )
    assert.equal(
      shouldDownsampleGalleryThumbnail(
        'https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/Photo.jpg/1920px-Photo.jpg',
        'https://upload.wikimedia.org/wikipedia/commons/a/ab/Photo.jpg'
      ),
      true
    )
    assert.equal(
      shouldDownsampleGalleryThumbnail(
        'https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/Photo.jpg/960px-Photo.jpg',
        'https://upload.wikimedia.org/wikipedia/commons/a/ab/Photo.jpg'
      ),
      false
    )
    assert.equal(
      shouldDownsampleGalleryThumbnail(
        'https://images.unsplash.com/photo-1?auto=format&fit=crop&w=640&q=75',
        'https://images.unsplash.com/photo-1?auto=format&fit=crop&w=2560&q=85'
      ),
      false
    )
    assert.equal(
      shouldDownsampleGalleryThumbnail(
        'https://www.bing.com/th?id=OHR.Test_800x480.jpg',
        'https://www.bing.com/th?id=OHR.Test_UHD.jpg'
      ),
      false
    )
    assert.equal(
      shouldDownsampleGalleryThumbnail('http://insecure.example/a.jpg', 'http://insecure.example/a.jpg'),
      false
    )
  })

  test('parseImageHeaderDimensions and computeThumbnailTargetDimensions handle PNG, WebP, and JPEG headers', () => {
    assert.deepEqual(parseImageHeaderDimensions(createFakePngBytes(3840, 2160)), {
      width: 3840,
      height: 2160
    })
    assert.deepEqual(parseImageHeaderDimensions(createFakeWebpVp8xBytes(7680, 4320)), {
      width: 7680,
      height: 4320
    })
    assert.deepEqual(parseImageHeaderDimensions(createFakeWebpVp8Bytes(2560, 1440)), {
      width: 2560,
      height: 1440
    })
    assert.deepEqual(parseImageHeaderDimensions(createFakeWebpVp8lBytes(1920, 1080)), {
      width: 1920,
      height: 1080
    })
    assert.deepEqual(parseImageHeaderDimensions(createFakeJpegBytes(4000, 3000)), {
      width: 4000,
      height: 3000
    })

    assert.deepEqual(computeThumbnailTargetDimensions(7680, 4320, 600), {
      width: 600,
      height: 338
    })
    assert.deepEqual(computeThumbnailTargetDimensions(2000, 4000, 600), {
      width: 300,
      height: 600
    })
    assert.equal(computeThumbnailTargetDimensions(560, 315, 600), null)
  })

  test('enforces bounded concurrency, deduplicates in-flight URLs, downsamples large images, and caches hits', async () => {
    let activeFetches = 0
    let maxObservedConcurrency = 0
    let fetchCount = 0
    let closedBitmapCount = 0
    let objectUrlCounter = 0
    const resizeCalls: Array<ImageBitmapOptions | undefined> = []
    const releaseFetchQueue: Array<() => void> = []

    const cache = createWallpaperThumbnailCache({
      maxConcurrency: 2,
      maxEntries: 8,
      targetMaxDimension: 600,
      fetchImpl: async (input) => {
        fetchCount += 1
        activeFetches += 1
        maxObservedConcurrency = Math.max(maxObservedConcurrency, activeFetches)
        await new Promise<void>((resolve) => {
          releaseFetchQueue.push(resolve)
        })
        activeFetches -= 1
        const url = String(input)
        const bytes = url.includes('small')
          ? createFakeWebpVp8xBytes(480, 270)
          : createFakeWebpVp8xBytes(7680, 4320)
        return new Response(bytes, {
          status: 200,
          headers: { 'content-type': 'image/webp' }
        })
      },
      createImageBitmapImpl: async (_blob, options) => {
        resizeCalls.push(options)
        return {
          width: options?.resizeWidth ?? 600,
          height: options?.resizeHeight ?? 338,
          close: () => {
            closedBitmapCount += 1
          }
        } as ImageBitmap
      },
      encodeBitmapToBlob: async () => new Blob([new Uint8Array([1, 2, 3])], { type: 'image/webp' }),
      createObjectUrl: () => {
        objectUrlCounter += 1
        return `blob:thumb-${objectUrlCounter}`
      },
      revokeObjectUrl: () => {}
    })

    const url1 = 'https://t.alcy.cc/pic/pc/1.webp'
    const url2 = 'https://t.alcy.cc/pic/pc/2.webp'
    const url3 = 'https://t.alcy.cc/pic/pc/small-3.webp'
    const url4 = 'https://t.alcy.cc/pic/pc/4.webp'

    const promise1a = cache.acquire(url1)
    const promise1b = cache.acquire(url1)
    const promise2 = cache.acquire(url2)
    const promise3 = cache.acquire(url3)
    const promise4 = cache.acquire(url4)

    assert.equal(activeFetches, 2)
    assert.equal(cache.getStats().queuedTasks, 2)

    while (releaseFetchQueue.length > 0) {
      const nextRelease = releaseFetchQueue.shift()
      nextRelease?.()
      await new Promise((resolve) => setTimeout(resolve, 0))
    }

    const [res1a, res1b, res2, res3, res4] = await Promise.all([
      promise1a,
      promise1b,
      promise2,
      promise3,
      promise4
    ])

    assert.equal(maxObservedConcurrency, 2)
    assert.equal(fetchCount, 4)
    assert.deepEqual(res1a, res1b)
    assert.equal(res1a.isObjectUrl, true)
    assert.equal(res2.isObjectUrl, true)
    assert.equal(res3.isObjectUrl, true)
    assert.equal(res4.isObjectUrl, true)
    assert.equal(resizeCalls.length, 3)
    assert.deepEqual(resizeCalls[0], {
      resizeWidth: 600,
      resizeHeight: 338,
      resizeQuality: 'medium'
    })
    assert.equal(closedBitmapCount, 3)

    assert.deepEqual(cache.peek(url1), res1a)
    const cachedHit = await cache.acquire(url1)
    assert.deepEqual(cachedHit, res1a)
    assert.equal(fetchCount, 4)
  })

  test('cancels queued/in-flight requests on abort while preserving shared tasks for remaining waiters', async () => {
    const abortedFetchUrls: string[] = []
    let releaseFirstFetch: (() => void) | null = null
    let fetchCalls = 0

    const cache = createWallpaperThumbnailCache({
      maxConcurrency: 1,
      fetchImpl: (input, init) => {
        fetchCalls += 1
        const url = String(input)
        return new Promise<Response>((resolve, reject) => {
          init?.signal?.addEventListener(
            'abort',
            () => {
              abortedFetchUrls.push(url)
              const abortError = new Error('aborted')
              abortError.name = 'AbortError'
              reject(abortError)
            },
            { once: true }
          )
          if (fetchCalls === 1) {
            releaseFirstFetch = () => {
              resolve(
                new Response(createFakeWebpVp8xBytes(400, 225), {
                  status: 200,
                  headers: { 'content-type': 'image/webp' }
                })
              )
            }
          }
        })
      },
      createImageBitmapImpl: async () => ({ width: 400, height: 225, close: () => {} }) as ImageBitmap,
      encodeBitmapToBlob: async () => new Blob([new Uint8Array([1])], { type: 'image/webp' }),
      createObjectUrl: () => 'blob:shared-thumb',
      revokeObjectUrl: () => {}
    })

    const sharedUrl = 'https://t.alcy.cc/pic/pc/shared.webp'
    const queuedUrl = 'https://t.alcy.cc/pic/pc/queued.webp'

    const waiter1Controller = new AbortController()
    const waiter2Controller = new AbortController()
    const queuedController = new AbortController()

    const shared1 = cache.acquire(sharedUrl, waiter1Controller.signal)
    const shared2 = cache.acquire(sharedUrl, waiter2Controller.signal)
    const queued = cache.acquire(queuedUrl, queuedController.signal)

    queuedController.abort()
    await assert.rejects(queued, { name: 'AbortError' })
    assert.equal(cache.getStats().queuedTasks, 0)

    waiter1Controller.abort()
    await assert.rejects(shared1, { name: 'AbortError' })
    assert.equal(abortedFetchUrls.length, 0)

    releaseFirstFetch?.()
    const sharedResult = await shared2
    assert.deepEqual(sharedResult, { src: 'blob:shared-thumb', isObjectUrl: true })
    assert.equal(fetchCalls, 1)
  })

  test('protects retained object URLs across LRU eviction until released', async () => {
    const revokedUrls: string[] = []
    let urlIndex = 0

    const cache = createWallpaperThumbnailCache({
      maxEntries: 2,
      maxConcurrency: 2,
      fetchImpl: async () =>
        new Response(createFakeWebpVp8xBytes(400, 225), {
          status: 200,
          headers: { 'content-type': 'image/webp' }
        }),
      createImageBitmapImpl: async () => ({ width: 400, height: 225, close: () => {} }) as ImageBitmap,
      encodeBitmapToBlob: async () => new Blob([new Uint8Array([1])], { type: 'image/webp' }),
      createObjectUrl: () => {
        urlIndex += 1
        return `blob:lru-${urlIndex}`
      },
      revokeObjectUrl: (url) => {
        revokedUrls.push(url)
      }
    })

    const url1 = 'https://t.alcy.cc/pic/pc/lru-1.webp'
    const url2 = 'https://t.alcy.cc/pic/pc/lru-2.webp'
    const url3 = 'https://t.alcy.cc/pic/pc/lru-3.webp'
    const url4 = 'https://t.alcy.cc/pic/pc/lru-4.webp'

    const thumb1 = await cache.acquire(url1)
    cache.retain(url1)
    const thumb2 = await cache.acquire(url2)
    const thumb3 = await cache.acquire(url3)
    assert.deepEqual(revokedUrls, [thumb2.src])
    assert.equal(cache.peek(url1)?.src, thumb1.src)

    cache.retain(url3)
    await cache.acquire(url4)
    assert.deepEqual(revokedUrls, [thumb2.src])
    assert.equal(cache.peek(url3)?.src, thumb3.src)
    assert.equal(cache.peek(url1), null)

    cache.release(url1)
    assert.deepEqual(revokedUrls, [thumb2.src, thumb1.src])
    cache.release(url3)
  })

  test('falls back cleanly to direct URL on CORS errors, opaque responses, and HTTP errors', async () => {
    let corsFetchAttempts = 0
    let notFoundAttempts = 0

    const cache = createWallpaperThumbnailCache({
      fetchImpl: async (input) => {
        const url = String(input)
        if (url.includes('cors')) {
          corsFetchAttempts += 1
          throw new TypeError('Failed to fetch')
        }
        if (url.includes('404')) {
          notFoundAttempts += 1
          return new Response('Not Found', { status: 404 })
        }
        return {
          ok: false,
          status: 0,
          type: 'opaque'
        } as Response
      },
      createImageBitmapImpl: async () => ({ width: 400, height: 225, close: () => {} }) as ImageBitmap,
      encodeBitmapToBlob: async () => new Blob([new Uint8Array([1])], { type: 'image/webp' }),
      createObjectUrl: () => 'blob:unused',
      revokeObjectUrl: () => {}
    })

    const corsUrl = 'https://example.com/cors.webp'
    const corsResult1 = await cache.acquire(corsUrl)
    const corsResult2 = await cache.acquire(corsUrl)
    assert.deepEqual(corsResult1, { src: corsUrl, isObjectUrl: false })
    assert.deepEqual(corsResult2, { src: corsUrl, isObjectUrl: false })
    assert.equal(corsFetchAttempts, 1)

    const notFoundUrl = 'https://example.com/404.webp'
    const notFound1 = await cache.acquire(notFoundUrl)
    const notFound2 = await cache.acquire(notFoundUrl)
    assert.deepEqual(notFound1, { src: notFoundUrl, isObjectUrl: false })
    assert.deepEqual(notFound2, { src: notFoundUrl, isObjectUrl: false })
    assert.equal(notFoundAttempts, 2)

    const opaqueUrl = 'https://example.com/opaque.webp'
    const opaqueResult = await cache.acquire(opaqueUrl)
    assert.deepEqual(opaqueResult, { src: opaqueUrl, isObjectUrl: false })
  })

  test('pauses new queued thumbnail tasks during scroll and prioritizes high-priority requests on resume', async () => {
    const startedUrls: string[] = []
    const releases: Array<() => void> = []
    let objectUrlCounter = 0

    const cache = createWallpaperThumbnailCache({
      maxConcurrency: 1,
      fetchImpl: async (input) => {
        startedUrls.push(String(input))
        await new Promise<void>((resolve) => {
          releases.push(resolve)
        })
        return new Response(createFakeWebpVp8xBytes(2560, 1440), {
          status: 200,
          headers: { 'content-type': 'image/webp' }
        })
      },
      createImageBitmapImpl: async () => ({ width: 480, height: 270, close: () => {} }) as ImageBitmap,
      encodeBitmapToBlob: async () => new Blob([new Uint8Array([1, 2])], { type: 'image/jpeg' }),
      createObjectUrl: () => {
        objectUrlCounter += 1
        return `blob:paused-${objectUrlCounter}`
      },
      revokeObjectUrl: () => {}
    })

    const normalUrl = 'https://t.alcy.cc/pic/pc/normal-queued.webp'
    const highUrl = 'https://t.alcy.cc/pic/pc/high-queued.webp'

    cache.setPaused(true)
    assert.equal(cache.getStats().paused, true)

    const normalPromise = cache.acquire(normalUrl, undefined, { priority: 'normal' })
    const highPromise = cache.acquire(highUrl, undefined, { priority: 'high' })

    assert.deepEqual(startedUrls, [])
    assert.equal(cache.getStats().activeTasks, 0)
    assert.equal(cache.getStats().queuedTasks, 2)

    cache.setPaused(false)
    assert.equal(cache.getStats().paused, false)
    assert.deepEqual(startedUrls, [highUrl])

    while (releases.length > 0) {
      releases.shift()?.()
      await new Promise((resolve) => setTimeout(resolve, 0))
    }

    const [highResult, normalResult] = await Promise.all([highPromise, normalPromise])
    assert.deepEqual(startedUrls, [highUrl, normalUrl])
    assert.equal(highResult.isObjectUrl, true)
    assert.equal(normalResult.isObjectUrl, true)

    cache.setPaused(true)
    assert.deepEqual(cache.peek(highUrl), highResult)
    cache.setPaused(false)
  })

  test('times out stalled thumbnail fetches and releases concurrency slot with direct URL fallback', async () => {
    let fetchAttempts = 0
    const cache = createWallpaperThumbnailCache({
      maxConcurrency: 1,
      fetchTimeoutMs: 100,
      fetchImpl: (_input, init) => {
        fetchAttempts += 1
        if (fetchAttempts === 1) {
          return new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener(
              'abort',
              () => {
                const abortError = new Error('Timed out')
                abortError.name = 'AbortError'
                reject(abortError)
              },
              { once: true }
            )
          })
        }
        return Promise.resolve(
          new Response(createFakeWebpVp8xBytes(400, 225), {
            status: 200,
            headers: { 'content-type': 'image/webp' }
          })
        )
      },
      createImageBitmapImpl: async () => ({ width: 400, height: 225, close: () => {} }) as ImageBitmap,
      encodeBitmapToBlob: async () => new Blob([new Uint8Array([1])], { type: 'image/jpeg' }),
      createObjectUrl: () => 'blob:recovered',
      revokeObjectUrl: () => {}
    })

    const slowUrl = 'https://t.alcy.cc/pic/pc/slow-timeout.webp'
    const fastUrl = 'https://t.alcy.cc/pic/pc/fast-after-timeout.webp'
    const slowPromise = cache.acquire(slowUrl)
    const fastPromise = cache.acquire(fastUrl)

    const [slowResult, fastResult] = await Promise.all([slowPromise, fastPromise])
    assert.deepEqual(slowResult, { src: slowUrl, isObjectUrl: false })
    assert.deepEqual(fastResult, { src: 'blob:recovered', isObjectUrl: true })
    assert.equal(cache.getStats().activeTasks, 0)
    assert.equal(cache.peek(slowUrl), null)
  })

  test('bounds Bing primary fetch concurrency and stops queued requests on abort', async () => {
    let activeFetches = 0
    let maxObservedConcurrency = 0
    let totalRequests = 0
    const controller = new AbortController()

    const mockFetch: typeof fetch = (_input, init) => {
      totalRequests += 1
      activeFetches += 1
      maxObservedConcurrency = Math.max(maxObservedConcurrency, activeFetches)
      return new Promise<Response>((resolve, reject) => {
        const finishAbort = () => {
          activeFetches -= 1
          const error = new Error('Aborted')
          error.name = 'AbortError'
          reject(error)
        }
        if (init?.signal?.aborted) {
          finishAbort()
          return
        }
        init?.signal?.addEventListener('abort', finishAbort, { once: true })
        if (totalRequests === 4) {
          queueMicrotask(() => controller.abort())
        }
      })
    }

    await assert.rejects(
      fetchWallpaperGalleryCategory('bing', {
        fetchImpl: mockFetch,
        signal: controller.signal
      }),
      { name: 'AbortError' }
    )
    assert.ok(maxObservedConcurrency <= 4)
    assert.ok(totalRequests <= 4)
  })

  test('gallery modal and CSS avoid backdrop-filter compositing storms and squircle observers', () => {
    const modalSource = readFileSync('src/newtab/components/WallpaperGalleryModal.tsx', 'utf8')
    const newtabCss = readFileSync('src/newtab/newtab.css', 'utf8')

    assert.equal(modalSource.includes('backdrop-blur'), false)
    assert.equal(modalSource.includes('group-hover:scale-'), false)
    assert.doesNotMatch(modalSource, /(?:bg-gradient-|bg-linear-|linear-gradient\()/)
    // Cards show the photo plus its resolution only: no title, credit or caption mask.
    assert.equal(modalSource.includes('wallpaper-gallery-caption'), false)
    assert.equal(newtabCss.includes('.wallpaper-gallery-caption'), false)
    assert.equal(modalSource.includes('{item.credit}'), false)
    assert.ok(modalSource.includes('data-wallpaper-resolution={item.id}'))
    assert.equal(modalSource.includes("'border-ds-accent shadow-ds-focus'"), false,
      'The active card must not borrow the keyboard focus ring')
    assert.ok(modalSource.includes('key={displayImageSrc}'))
    assert.match(newtabCss, /@media \(prefers-reduced-motion: no-preference\)\s*\{\s*\.wallpaper-gallery-thumbnail/)
    assert.ok(newtabCss.includes('filter var(--ds-motion-enter-opacity) var(--ease-out-quart)'))
    assert.ok(newtabCss.includes('.wallpaper-gallery-thumbnail[data-thumbnail-state="rehydrating"]'))
    assert.ok(modalSource.includes('createWallpaperThumbnailRevealTracker'))
    assert.ok(modalSource.includes('revealTracker.invalidateDirectUrl('))
    assert.ok(modalSource.includes('data-squircle-subtree="off"'))
    assert.ok(modalSource.includes('decoding="async"'))
    assert.ok(modalSource.includes("loading={eager ? 'eager' : 'lazy'}"))
    assert.ok(modalSource.includes('defaultWallpaperThumbnailCache.setPaused(true)'))
    assert.ok(modalSource.includes('focus-visible:-outline-offset-2'))
    assert.ok(modalSource.includes('ticketGeneration !== generation'))
    assert.ok(modalSource.includes('defaultWallpaperThumbnailCache.invalidate('))
    assert.match(newtabCss, /#wallpaper-gallery-dialog\.newtab-glass[\s\S]*?backdrop-filter:\s*none;/)
    assert.equal(newtabCss.includes('--ds-bg-surface-1'), false)
    assert.ok(newtabCss.includes('var(--ds-surface-1)'))
    assert.match(
      newtabCss,
      /@media\s*\(prefers-contrast:\s*more\)\s*and\s*\(forced-colors:\s*none\)[\s\S]*?#wallpaper-gallery-dialog\.newtab-glass/
    )
  })

  test('cancelled in-flight thumbnail task does not evict newer same-URL task or survive clear()', async () => {
    const revokedUrls: string[] = []
    let encodeCount = 0
    let resolveFirstEncode: ((blob: Blob | null) => void) | null = null
    let resolveSecondEncode: ((blob: Blob | null) => void) | null = null
    let fetchCount = 0

    const cache = createWallpaperThumbnailCache({
      maxConcurrency: 2,
      fetchImpl: async () => {
        fetchCount += 1
        return new Response(new Uint8Array([137, 80, 78, 71]), {
          status: 200,
          headers: { 'content-type': 'image/png' }
        })
      },
      createImageBitmapImpl: async () =>
        ({
          width: 1920,
          height: 1080,
          close() {}
        }) as unknown as ImageBitmap,
      encodeBitmapToBlob: () => {
        encodeCount += 1
        const current = encodeCount
        return new Promise<Blob | null>((resolve) => {
          if (current === 1) {
            resolveFirstEncode = resolve
          } else {
            resolveSecondEncode = resolve
          }
        })
      },
      createObjectUrl: () => `blob:thumb-${encodeCount}`,
      revokeObjectUrl: (url) => {
        revokedUrls.push(url)
      }
    })

    const sharedUrl = 'https://t.alcy.cc/pic/pc/reacquire-race.webp'
    const firstController = new AbortController()
    const firstPromise = cache.acquire(sharedUrl, firstController.signal)

    while (!resolveFirstEncode) {
      await new Promise((resolve) => setTimeout(resolve, 5))
    }

    firstController.abort()
    await assert.rejects(firstPromise, { name: 'AbortError' })

    const secondPromiseA = cache.acquire(sharedUrl)
    const secondPromiseB = cache.acquire(sharedUrl)

    while (!resolveSecondEncode) {
      await new Promise((resolve) => setTimeout(resolve, 5))
    }

    resolveFirstEncode(new Blob([new Uint8Array([1])], { type: 'image/jpeg' }))
    await new Promise((resolve) => setTimeout(resolve, 15))

    const secondPromiseC = cache.acquire(sharedUrl)
    assert.equal(fetchCount, 2)

    resolveSecondEncode(new Blob([new Uint8Array([2])], { type: 'image/jpeg' }))
    const [resultA, resultB, resultC] = await Promise.all([secondPromiseA, secondPromiseB, secondPromiseC])
    assert.equal(resultA.isObjectUrl, true)
    assert.equal(resultA.src, resultB.src)
    assert.equal(resultB.src, resultC.src)
    assert.equal(revokedUrls.includes(resultA.src), false)

    let resolveClearedEncode: ((blob: Blob | null) => void) | null = null
    const cache2 = createWallpaperThumbnailCache({
      maxConcurrency: 1,
      fetchImpl: async () =>
        new Response(new Uint8Array([137, 80, 78, 71]), {
          status: 200,
          headers: { 'content-type': 'image/png' }
        }),
      createImageBitmapImpl: async () =>
        ({
          width: 1920,
          height: 1080,
          close() {}
        }) as unknown as ImageBitmap,
      encodeBitmapToBlob: () =>
        new Promise<Blob | null>((resolve) => {
          resolveClearedEncode = resolve
        }),
      createObjectUrl: () => 'blob:should-revoke-after-clear',
      revokeObjectUrl: (url) => {
        revokedUrls.push(url)
      }
    })

    const clearedUrl = 'https://t.alcy.cc/pic/pc/clear-race.webp'
    const pendingAfterClear = cache2.acquire(clearedUrl)
    while (!resolveClearedEncode) {
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
    cache2.clear()
    await assert.rejects(pendingAfterClear, { name: 'AbortError' })
    resolveClearedEncode(new Blob([new Uint8Array([3])], { type: 'image/jpeg' }))
    await new Promise((resolve) => setTimeout(resolve, 15))
    assert.equal(cache2.peek(clearedUrl), null)
  })

  test('per-entry retain handles isolate object URL revocation and invalidate evicts broken entries', async () => {
    const revokedUrls: string[] = []
    let seq = 0
    const cache = createWallpaperThumbnailCache({
      maxEntries: 2,
      maxConcurrency: 2,
      fetchImpl: async () =>
        new Response(new Uint8Array([137, 80, 78, 71]), {
          status: 200,
          headers: { 'content-type': 'image/png' }
        }),
      createImageBitmapImpl: async () =>
        ({
          width: 1920,
          height: 1080,
          close() {}
        }) as unknown as ImageBitmap,
      encodeBitmapToBlob: async () => new Blob([new Uint8Array([1])], { type: 'image/jpeg' }),
      createObjectUrl: () => {
        seq += 1
        return `blob:entry-${seq}`
      },
      revokeObjectUrl: (url) => {
        revokedUrls.push(url)
      }
    })

    const urlA = 'https://t.alcy.cc/pic/pc/retain-a.webp'
    const urlB = 'https://t.alcy.cc/pic/pc/retain-b.webp'
    const urlC = 'https://t.alcy.cc/pic/pc/retain-c.webp'

    const firstA = await cache.acquire(urlA)
    const releaseFirstA = cache.retain(urlA, firstA.src)
    await cache.acquire(urlB)
    await cache.acquire(urlC)
    assert.equal(cache.peek(urlA)?.src, firstA.src)
    assert.equal(cache.peek(urlB), null)

    cache.invalidate(urlA, firstA.src)
    assert.equal(cache.peek(urlA), null)
    assert.equal(revokedUrls.includes(firstA.src), false)

    const secondA = await cache.acquire(urlA)
    assert.notEqual(secondA.src, firstA.src)
    const releaseSecondA = cache.retain(urlA, secondA.src)
    releaseSecondA()
    assert.equal(revokedUrls.includes(firstA.src), false)

    releaseFirstA()
    assert.equal(revokedUrls.includes(firstA.src), true)
  })

  test('thumbnail reveal tracker isolates mount attempts, epoch invalidation, and direct vs blob representations', async () => {
    let blobSeq = 0
    const revokedUrls: string[] = []
    const cache = createWallpaperThumbnailCache({
      maxEntries: 96,
      maxConcurrency: 4,
      fetchImpl: (async () =>
        new Response(new Uint8Array([1, 2, 3, 4]), {
          status: 200,
          headers: { 'content-type': 'image/webp' }
        })) as unknown as typeof fetch,
      createImageBitmapImpl: async () =>
        ({
          width: 1920,
          height: 1080,
          close() {}
        }) as unknown as ImageBitmap,
      encodeBitmapToBlob: async () => new Blob([new Uint8Array([1])], { type: 'image/jpeg' }),
      createObjectUrl: () => {
        blobSeq += 1
        return `blob:probe-${blobSeq}`
      },
      revokeObjectUrl: (url) => {
        revokedUrls.push(url)
      }
    })
    const tracker = createWallpaperThumbnailRevealTracker(240, cache)

    // 1. Two visible cards sharing the same thumbUrl both mount as pending with skipReveal=false
    const sharedThumb = 'https://images.unsplash.com/photo-shared?w=640'
    const mountA = tracker.resolveMountDecision({
      sourceKey: sharedThumb,
      displaySrc: sharedThumb,
      isObjectUrl: false
    })
    const mountB = tracker.resolveMountDecision({
      sourceKey: sharedThumb,
      displaySrc: sharedThumb,
      isObjectUrl: false
    })
    assert.deepEqual(mountA, { initialState: 'pending', skipReveal: false, directHit: false, capturedEpoch: 0 })
    assert.deepEqual(mountB, { initialState: 'pending', skipReveal: false, directHit: false, capturedEpoch: 0 })
    assert.equal(
      tracker.recordSettled({
        sourceKey: sharedThumb,
        displaySrc: sharedThumb,
        isObjectUrl: false,
        capturedEpoch: mountA.capturedEpoch,
        wasWarmHit: mountA.directHit
      }),
      true
    )
    assert.equal(resolveWallpaperThumbnailSettledState(mountA.skipReveal), 'revealed')
    assert.equal(resolveWallpaperThumbnailSettledState(mountB.skipReveal), 'revealed')

    // 2. Preheated shared direct URL: A.error invalidates epoch 0; stale B.load at epoch 0 MUST NOT re-insert
    const warmA = tracker.resolveMountDecision({ sourceKey: sharedThumb, displaySrc: sharedThumb, isObjectUrl: false })
    const warmB = tracker.resolveMountDecision({ sourceKey: sharedThumb, displaySrc: sharedThumb, isObjectUrl: false })
    assert.equal(warmA.initialState, 'cached')
    assert.equal(warmA.directHit, true)
    assert.equal(warmB.initialState, 'cached')
    assert.equal(warmB.capturedEpoch, 0)

    assert.equal(tracker.invalidateDirectUrl(sharedThumb, warmA.capturedEpoch, sharedThumb), true)
    assert.equal(tracker.isDirectImageLoaded(sharedThumb), false)
    assert.equal(tracker.isDirectUrlRevealed(sharedThumb), false)
    assert.equal(tracker.getDirectUrlEpoch(sharedThumb), 1)

    assert.equal(
      tracker.recordSettled({
        sourceKey: sharedThumb,
        displaySrc: sharedThumb,
        isObjectUrl: false,
        capturedEpoch: warmB.capturedEpoch,
        wasWarmHit: warmB.directHit
      }),
      false
    )
    assert.equal(tracker.isDirectImageLoaded(sharedThumb), false)
    assert.equal(tracker.isDirectUrlRevealed(sharedThumb), false)

    // New card C mounts at epoch 1 -> restores cache on success; late B.error at epoch 0 does NOT invalidate C
    const mountC = tracker.resolveMountDecision({ sourceKey: sharedThumb, displaySrc: sharedThumb, isObjectUrl: false })
    assert.deepEqual(mountC, { initialState: 'pending', skipReveal: false, directHit: false, capturedEpoch: 1 })
    assert.equal(
      tracker.recordSettled({
        sourceKey: sharedThumb,
        displaySrc: sharedThumb,
        isObjectUrl: false,
        capturedEpoch: mountC.capturedEpoch,
        wasWarmHit: mountC.directHit
      }),
      true
    )
    assert.equal(tracker.isDirectImageLoaded(sharedThumb), true)
    assert.equal(tracker.invalidateDirectUrl(sharedThumb, warmB.capturedEpoch, sharedThumb), false)
    assert.equal(tracker.isDirectImageLoaded(sharedThumb), true)

    // 3. Cross-representation isolation: B (blob for U) stays revealed even when A (direct for U) fails,
    //    AND even when 245 direct URLs or 245 other blobs flood the 240-entry LRUs while B's blob stays resident!
    const crossU = 'https://t.alcy.cc/pic/pc/cross-u.webp'
    const residentBlob = await cache.acquire(crossU)
    assert.equal(residentBlob.isObjectUrl, true)
    const releaseResident = cache.retain(crossU, residentBlob.src)

    const bFirst = tracker.resolveMountDecision({
      sourceKey: crossU,
      displaySrc: residentBlob.src,
      isObjectUrl: true
    })
    assert.equal(bFirst.initialState, 'pending')
    assert.equal(
      tracker.recordSettled({
        sourceKey: crossU,
        displaySrc: residentBlob.src,
        isObjectUrl: true,
        capturedEpoch: 0,
        wasWarmHit: false
      }),
      true
    )

    // Direct card A using the same U starts cold (blob reveal does NOT mark direct URL as loaded or revealed)
    const aDirect = tracker.resolveMountDecision({
      sourceKey: crossU,
      displaySrc: crossU,
      isObjectUrl: false
    })
    assert.equal(aDirect.initialState, 'pending')
    assert.equal(aDirect.directHit, false)
    // A direct fails -> invalidates direct U, MUST NOT disturb B's resident blob or B's blob history
    assert.equal(tracker.invalidateDirectUrl(crossU, aDirect.capturedEpoch, crossU), true)
    assert.equal(cache.peek(crossU)?.src, residentBlob.src)
    assert.equal(revokedUrls.includes(residentBlob.src), false)

    const bAfterDirectFail = tracker.resolveMountDecision({
      sourceKey: crossU,
      displaySrc: residentBlob.src,
      isObjectUrl: true
    })
    assert.equal(bAfterDirectFail.initialState, 'rehydrating')
    assert.equal(bAfterDirectFail.skipReveal, true)

    // Flood 245 distinct direct URLs AND 245 distinct other blobs (while residentBlob is retained)
    for (let index = 0; index < 245; index += 1) {
      const directUrl = `https://images.unsplash.com/photo-flood-${index}?w=640`
      tracker.recordSettled({
        sourceKey: directUrl,
        displaySrc: directUrl,
        isObjectUrl: false,
        capturedEpoch: 0,
        wasWarmHit: false
      })
      const otherBlobUrl = `https://t.alcy.cc/pic/pc/flood-${index}.webp`
      const otherEntry = await cache.acquire(otherBlobUrl)
      tracker.recordSettled({
        sourceKey: otherBlobUrl,
        displaySrc: otherEntry.src,
        isObjectUrl: true,
        capturedEpoch: 0,
        wasWarmHit: false
      })
    }
    releaseResident()
    assert.equal(cache.peek(crossU)?.src, residentBlob.src)
    assert.equal(tracker.isBlobSourceRevealed(crossU), false)
    // CacheEntry.revealed STILL protects residentBlob from replaying reveal!
    const bAfterFlood = tracker.resolveMountDecision({
      sourceKey: crossU,
      displaySrc: residentBlob.src,
      isObjectUrl: true
    })
    assert.equal(bAfterFlood.initialState, 'rehydrating')
    assert.equal(bAfterFlood.skipReveal, true)

    // 4. Normal LRU eviction of blob -> rebuilt b2 still skips reveal via revealedBlobSourceKeys (240 LRU)
    const evictU = 'https://t.alcy.cc/pic/pc/evict-u.webp'
    const evictB1 = await cache.acquire(evictU)
    tracker.recordSettled({
      sourceKey: evictU,
      displaySrc: evictB1.src,
      isObjectUrl: true,
      capturedEpoch: 0,
      wasWarmHit: false
    })
    for (let index = 0; index < 96; index += 1) {
      await cache.acquire(`https://t.alcy.cc/pic/pc/evict-fill-${index}.webp`)
    }
    assert.equal(cache.peek(evictU), null)
    const evictB2 = await cache.acquire(evictU)
    assert.notEqual(evictB2.src, evictB1.src)
    const evictRevisit = tracker.resolveMountDecision({
      sourceKey: evictU,
      displaySrc: evictB2.src,
      isObjectUrl: true
    })
    assert.equal(evictRevisit.initialState, 'rehydrating')
    assert.equal(evictRevisit.skipReveal, true)

    // 5. Invalidated b1 vs rebuilt b2: late b1 success MUST NOT record b1 or poison never-revealed source
    const brokenU = 'https://t.alcy.cc/pic/pc/broken-blob-u.webp'
    const badB1 = await cache.acquire(brokenU)
    const releaseBadB1 = cache.retain(brokenU, badB1.src)
    cache.invalidate(brokenU, badB1.src)
    const freshB2 = await cache.acquire(brokenU)
    assert.notEqual(freshB2.src, badB1.src)
    // Late decode success from invalidated badB1 returns false and does NOT mark brokenU revealed
    assert.equal(
      tracker.recordSettled({
        sourceKey: brokenU,
        displaySrc: badB1.src,
        isObjectUrl: true,
        capturedEpoch: 0,
        wasWarmHit: false
      }),
      false
    )
    assert.equal(tracker.isBlobSourceRevealed(brokenU), false)
    assert.equal(cache.isObjectUrlRevealed(brokenU, freshB2.src), false)
    // Fresh b2 mounts as pending (first reveal since badB1 never succeeded)
    const freshB2Mount = tracker.resolveMountDecision({
      sourceKey: brokenU,
      displaySrc: freshB2.src,
      isObjectUrl: true
    })
    assert.equal(freshB2Mount.initialState, 'pending')
    assert.equal(freshB2Mount.skipReveal, false)
    // Once freshB2 succeeds, late invalidate on badB1 MUST NOT disturb freshB2
    assert.equal(
      tracker.recordSettled({
        sourceKey: brokenU,
        displaySrc: freshB2.src,
        isObjectUrl: true,
        capturedEpoch: 0,
        wasWarmHit: false
      }),
      true
    )
    cache.invalidate(brokenU, badB1.src)
    releaseBadB1()
    assert.equal(cache.isObjectUrlRevealed(brokenU, freshB2.src), true)

    // 6. Warm direct hit evicted from loadedDirectUrls returns false from recordSettled and does not resurrect
    const smallTracker = createWallpaperThumbnailRevealTracker(2)
    const u0 = 'https://images.unsplash.com/photo-u0?w=640'
    const u1 = 'https://images.unsplash.com/photo-u1?w=640'
    const u2 = 'https://images.unsplash.com/photo-u2?w=640'
    smallTracker.recordSettled({ sourceKey: u0, displaySrc: u0, isObjectUrl: false, capturedEpoch: 0, wasWarmHit: false })
    const warmU0 = smallTracker.resolveMountDecision({ sourceKey: u0, displaySrc: u0, isObjectUrl: false })
    assert.equal(warmU0.directHit, true)
    smallTracker.recordSettled({ sourceKey: u1, displaySrc: u1, isObjectUrl: false, capturedEpoch: 0, wasWarmHit: false })
    smallTracker.recordSettled({ sourceKey: u2, displaySrc: u2, isObjectUrl: false, capturedEpoch: 0, wasWarmHit: false })
    assert.equal(smallTracker.isDirectImageLoaded(u0), false)
    assert.equal(
      smallTracker.recordSettled({
        sourceKey: u0,
        displaySrc: u0,
        isObjectUrl: false,
        capturedEpoch: warmU0.capturedEpoch,
        wasWarmHit: true
      }),
      false
    )
    assert.equal(smallTracker.isDirectImageLoaded(u0), false)
  })
})
