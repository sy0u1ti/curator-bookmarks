import assert from 'node:assert/strict'
import { getBookmarkInitial, matchesChromeDefaultFaviconSync } from '../shared/favicon-cache.js'
import {
  ACTIVE_FAVICON_MISS_TTL_MS,
  ACTIVE_FAVICON_POSITIVE_TTL_MS,
  buildActiveFaviconCandidates,
  getActiveFaviconOrigin,
  getActiveFaviconSource,
  getChromeFaviconSourcePageUrl,
  getChromeFaviconSourceSize,
  isActiveFaviconEntryFresh,
  isActiveFaviconKnownMissing,
  isChromeFaviconSource,
  loadActiveFaviconStore,
  mergeActiveFaviconStorePayload,
  normalizeActiveFaviconStore
} from './active-favicon.js'

assert.deepEqual(
  buildActiveFaviconCandidates('https://www.bilibili.com/video/BV1xx'),
  ['https://www.bilibili.com/favicon.ico', 'https://www.bilibili.com/apple-touch-icon.png'],
  'active candidates should target the bookmark origin root'
)
assert.deepEqual(buildActiveFaviconCandidates('chrome://extensions'), [], 'non-http bookmarks keep the browser icon source')
assert.deepEqual(buildActiveFaviconCandidates('not a url'), [])
assert.deepEqual(buildActiveFaviconCandidates(''), [])

assert.equal(getActiveFaviconOrigin('https://example.com/a?b=1#c'), 'https://example.com')
assert.equal(getActiveFaviconOrigin('http://example.com:8080/x'), 'http://example.com:8080')
assert.equal(getActiveFaviconOrigin('ftp://example.com/'), '')
assert.equal(getActiveFaviconOrigin('chrome-extension://abc/page.html'), '')

const chromeSource = 'chrome-extension://extension-id/_favicon/?pageUrl=https%3A%2F%2Fexample.com%2Fdocs%3Fq%3D1&size=64&cache=1'
assert.equal(isChromeFaviconSource(chromeSource), true)
assert.equal(isChromeFaviconSource('https://example.com/favicon.ico'), false)
assert.equal(isChromeFaviconSource('data:image/png;base64,AAAA'), false)
assert.equal(getChromeFaviconSourcePageUrl(chromeSource), 'https://example.com/docs?q=1')
assert.equal(getChromeFaviconSourcePageUrl('https://example.com/'), '')
assert.equal(getChromeFaviconSourceSize(chromeSource), 64)
assert.equal(getChromeFaviconSourceSize('chrome-extension://id/_favicon/?pageUrl=x'), 32)
assert.equal(getChromeFaviconSourceSize('chrome-extension://id/_favicon/?pageUrl=x&size=999'), 32)

const now = 1_700_000_000_000
assert.equal(
  isActiveFaviconEntryFresh({ src: 'https://example.com/favicon.ico', at: now - ACTIVE_FAVICON_POSITIVE_TTL_MS + 1000 }, now),
  true
)
assert.equal(
  isActiveFaviconEntryFresh({ src: 'https://example.com/favicon.ico', at: now - ACTIVE_FAVICON_POSITIVE_TTL_MS - 1000 }, now),
  false
)
assert.equal(isActiveFaviconEntryFresh({ src: '', at: now - ACTIVE_FAVICON_MISS_TTL_MS + 1000 }, now), true)
assert.equal(isActiveFaviconEntryFresh({ src: '', at: now - ACTIVE_FAVICON_MISS_TTL_MS - 1000 }, now), false)

const normalized = normalizeActiveFaviconStore({
  entries: {
    'https://a.example': { src: 'https://a.example/favicon.ico', at: 30 },
    'https://b.example': { src: '', at: 20 },
    'bad-origin': { src: 'https://c.example/favicon.ico', at: 10 },
    'https://c.example': { src: 'file:///tmp/icon.png', at: 25 },
    'https://d.example': { src: 'https://d.example/icon.png' }
  }
})
assert.deepEqual(Object.keys(normalized.entries).sort(), ['https://a.example', 'https://b.example'])
assert.equal(normalized.entries['https://a.example'].src, 'https://a.example/favicon.ico')
assert.equal(normalized.entries['https://b.example'].src, '')

const merged = mergeActiveFaviconStorePayload(
  { entries: { 'https://a.example': { src: 'https://a.example/favicon.ico', at: 30 } } },
  {
    entries: {
      'https://a.example': { src: '', at: 40 },
      'https://b.example': { src: 'https://b.example/apple-touch-icon.png', at: 20 }
    }
  }
)
assert.equal(merged.entries['https://a.example'].src, '', 'the newer negative result should win the merge')
assert.equal(merged.entries['https://b.example'].src, 'https://b.example/apple-touch-icon.png')

assert.equal(getBookmarkInitial('https://www.example.com/docs'), 'E')
assert.equal(getBookmarkInitial('【设计】配色手册'), '设')
assert.equal(getBookmarkInitial('📚 书单'), '书')
assert.equal(getBookmarkInitial('𠮷野家'), '𠮷')
assert.equal(getBookmarkInitial('🌙'), '🌙')
assert.equal(getBookmarkInitial(''), '*')

async function runAsyncChecks(): Promise<void> {
  // Verify synchronous Chrome default-globe signature matching from persisted localStorage.
  const makePixelHash = (pixels: Uint8ClampedArray): number => {
    let hash = 2166136261
    for (let i = 0; i < pixels.length; i += 1) {
      hash = Math.imul(hash ^ pixels[i], 16777619)
    }
    return hash >>> 0
  }
  const globePixels = new Uint8ClampedArray([120, 120, 120, 255, 130, 130, 130, 255])
  const realSitePixels = new Uint8ClampedArray([24, 160, 88, 255, 24, 160, 88, 255])
  const globeHash = makePixelHash(globePixels)

  const originalDocument = globalThis.document
  const originalLocalStorage = globalThis.localStorage
  const originalChrome = globalThis.chrome
  try {
    let activePixels = globePixels
    const storageMap = new Map<string, string>([
      [
        'curatorChromeDefaultFaviconSignatures',
        JSON.stringify({
          '64': { width: 2, height: 1, signature: globeHash, updatedAt: Date.now() }
        })
      ]
    ])
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: (key: string) => storageMap.get(key) ?? null,
        setItem: (key: string, value: string) => { storageMap.set(key, value) },
        removeItem: (key: string) => { storageMap.delete(key) }
      }
    })
    Object.defineProperty(globalThis, 'document', {
      configurable: true,
      value: {
        createElement: () => ({
          width: 0,
          height: 0,
          getContext: () => ({
            clearRect: () => {},
            drawImage: () => {},
            getImageData: () => ({ data: activePixels })
          })
        })
      }
    })

    const chromeImage = {
      src: chromeSource,
      naturalWidth: 2,
      naturalHeight: 1
    } as unknown as HTMLImageElement

    assert.equal(matchesChromeDefaultFaviconSync('https://example.com/favicon.ico', chromeImage), false)
    assert.equal(
      matchesChromeDefaultFaviconSync(chromeSource, { src: chromeSource, naturalWidth: 0, naturalHeight: 0 } as unknown as HTMLImageElement),
      null
    )
    assert.equal(
      matchesChromeDefaultFaviconSync(chromeSource, chromeImage),
      true,
      'persisted default-globe signature should match synchronously on a fresh tab'
    )
    activePixels = realSitePixels
    assert.equal(
      matchesChromeDefaultFaviconSync(chromeSource, chromeImage),
      false,
      'real site favicon pixels should pass synchronous check immediately without async probing'
    )

    // Verify isActiveFaviconKnownMissing against hydrated store entries.
    const freshNow = Date.now()
    Object.defineProperty(globalThis, 'chrome', {
      configurable: true,
      value: {
        runtime: {},
        storage: {
          local: {
            get: (_keys: unknown, callback: (items: Record<string, unknown>) => void) => {
              callback({
                curatorBookmarkNewTabActiveFavicons: {
                  version: 1,
                  entries: {
                    'https://missing.example': { src: '', at: freshNow - 1000 },
                    'https://expired.example': { src: '', at: freshNow - ACTIVE_FAVICON_MISS_TTL_MS - 1000 },
                    'https://found.example': { src: 'https://found.example/favicon.ico', at: freshNow - 1000 }
                  }
                }
              })
            }
          }
        }
      }
    })
    await loadActiveFaviconStore()
    assert.equal(isActiveFaviconKnownMissing('https://missing.example/docs', freshNow), true)
    assert.equal(isActiveFaviconKnownMissing('https://expired.example/docs', freshNow), false)
    assert.equal(isActiveFaviconKnownMissing('https://found.example/docs', freshNow), false)
    assert.equal(isActiveFaviconKnownMissing('https://unknown.example/docs', freshNow), false)
    assert.equal(getActiveFaviconSource('https://found.example/docs'), 'https://found.example/favicon.ico')
  } finally {
    if (originalDocument === undefined) delete (globalThis as Record<string, unknown>).document
    else Object.defineProperty(globalThis, 'document', { configurable: true, value: originalDocument })
    if (originalLocalStorage === undefined) delete (globalThis as Record<string, unknown>).localStorage
    else Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: originalLocalStorage })
    if (originalChrome === undefined) delete (globalThis as Record<string, unknown>).chrome
    else Object.defineProperty(globalThis, 'chrome', { configurable: true, value: originalChrome })
  }
}

await runAsyncChecks()
console.log('Active favicon tests passed.')
