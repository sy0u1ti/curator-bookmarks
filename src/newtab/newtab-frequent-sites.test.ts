import assert from 'node:assert/strict'
import { afterEach, describe, test } from 'node:test'
import {
  DEFAULT_FREQUENT_LIMIT,
  DEFAULT_LOOKBACK_DAYS,
  MAX_HIDDEN_FREQUENT_HOSTS,
  NEWTAB_FREQUENT_SITES_STORAGE_KEY,
  buildFrequentSiteRankings,
  canonicalizeFrequentSiteUrl,
  createDefaultNewtabFrequentSitesPrefs,
  hideFrequentSiteHost,
  isNoiseOrUnsafeHistoryUrl,
  loadNewtabFrequentSitesPrefsDetailed,
  normalizeFrequentSiteHost,
  normalizeNewtabFrequentSitesPrefs,
  restoreHiddenFrequentHosts,
  saveNewtabFrequentSitesPrefs,
  type HistoryVisitInput
} from './newtab-frequent-sites.js'

const MS_PER_DAY = 24 * 60 * 60 * 1000
const originalChromeDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'chrome')
const originalLocalStorageDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')

function restoreGlobals(): void {
  if (originalChromeDescriptor) {
    Object.defineProperty(globalThis, 'chrome', originalChromeDescriptor)
  } else {
    Reflect.deleteProperty(globalThis, 'chrome')
  }
  if (originalLocalStorageDescriptor) {
    Object.defineProperty(globalThis, 'localStorage', originalLocalStorageDescriptor)
  } else {
    Reflect.deleteProperty(globalThis, 'localStorage')
  }
}

afterEach(() => {
  restoreGlobals()
})

describe('newtab frequent sites URL filtering and canonicalization', () => {
  test('normalizes hosts by trimming, lowercasing, and stripping leading www.', () => {
    assert.equal(normalizeFrequentSiteHost('  WWW.GitHub.COM  '), 'github.com')
    assert.equal(normalizeFrequentSiteHost('docs.python.org'), 'docs.python.org')
    assert.equal(normalizeFrequentSiteHost('   '), '')
  })

  test('rejects unsafe schemes, local/private hosts, search results, and OAuth/auth URLs', () => {
    const rejectedUrls = [
      '',
      'not a url',
      'chrome://settings/passwords',
      'chrome-extension://abcdefghijklmnop/newtab.html',
      'javascript:alert(1)',
      'file:///C:/Users/demo/index.html',
      'data:text/html,<h1>Hi</h1>',
      'http://localhost:3000/dashboard',
      'http://app.localhost:5173/',
      'http://127.0.0.1:8080/api',
      'http://0.0.0.0:8000/',
      'http://[::1]:3000/',
      'http://10.0.0.15/internal',
      'http://192.168.1.100/router',
      'http://172.16.0.5/admin',
      'http://172.31.255.254/admin',
      'https://www.google.com/search?q=curator+bookmarks',
      'https://www.google.co.jp/search?q=typescript',
      'https://www.bing.com/search?q=react',
      'https://cn.bing.com/search?q=vite',
      'https://duckduckgo.com/?q=privacy+tools',
      'https://www.baidu.com/s?wd=chrome+extension',
      'https://search.yahoo.com/search?p=news',
      'https://yandex.com/search/?text=docs',
      'https://github.com/login/oauth/authorize?client_id=abc',
      'https://app.example.com/oauth/token',
      'https://app.example.com/auth/callback?code=xyz',
      'https://accounts.google.com/v3/signin',
      'https://login.microsoftonline.com/common/oauth2/v2.0/authorize'
    ]

    for (const candidateUrl of rejectedUrls) {
      assert.equal(
        isNoiseOrUnsafeHistoryUrl(candidateUrl),
        true,
        `Expected noisy/unsafe URL to be rejected: ${candidateUrl}`
      )
    }

    const allowedUrls = [
      'https://github.com/openai/codex',
      'https://docs.python.org/3/library/index.html',
      'https://www.figma.com/files/recent',
      'https://example.com/blog/javascript-callback-patterns',
      'http://172.32.0.5/public-status'
    ]

    for (const candidateUrl of allowedUrls) {
      assert.equal(
        isNoiseOrUnsafeHistoryUrl(candidateUrl),
        false,
        `Expected valid URL to be allowed: ${candidateUrl}`
      )
    }
  })

  test('canonicalizes URLs by stripping hashes, tracking params, www., and trailing slashes', () => {
    const trackedVariant = canonicalizeFrequentSiteUrl(
      'https://www.Example.com/docs/guide/?utm_source=x&utm_medium=social&fbclid=fb1&gclid=gc1&spm=100&ref=nav&msclkid=ms1&mc_cid=c1&mc_eid=e1&topic=design&page=2#intro'
    )
    const cleanVariant = canonicalizeFrequentSiteUrl(
      'https://example.com/docs/guide?page=2&topic=design'
    )

    assert.ok(trackedVariant)
    assert.ok(cleanVariant)
    assert.equal(trackedVariant.host, 'example.com')
    assert.equal(trackedVariant.key, cleanVariant.key)
    assert.equal(trackedVariant.key, 'example.com/docs/guide?page=2&topic=design')
    assert.equal(trackedVariant.cleanUrl, 'https://www.example.com/docs/guide/?topic=design&page=2')
    assert.equal(canonicalizeFrequentSiteUrl('chrome://extensions'), null)
    assert.equal(canonicalizeFrequentSiteUrl('javascript:void(0)'), null)
  })
})

describe('newtab frequent sites ranking, merging, and bookmark cross-matching', () => {
  test('merges canonical duplicates, sums visit counts, keeps latest visit time, and prefers readable title', () => {
    const nowMs = Date.UTC(2026, 10, 24, 12, 0, 0)
    const historyItems: HistoryVisitInput[] = [
      {
        url: 'http://www.example.com/guide/?utm_source=newsletter#top',
        title: 'https://example.com/guide/',
        visitCount: 3,
        typedCount: 1,
        lastVisitTime: nowMs - 2 * MS_PER_DAY
      },
      {
        url: 'https://example.com/guide?ref=homepage&fbclid=abc',
        title: 'Example Design Guide',
        visitCount: 4,
        typedCount: 1,
        lastVisitTime: nowMs - 1 * MS_PER_DAY
      },
      {
        url: 'https://example.com/guide/#section-2',
        title: '',
        visitCount: 2,
        typedCount: 0,
        lastVisitTime: nowMs
      }
    ]

    const rankings = buildFrequentSiteRankings(
      historyItems,
      [],
      createDefaultNewtabFrequentSitesPrefs(nowMs),
      { nowMs }
    )

    assert.equal(rankings.totalEligible, 1)
    assert.equal(rankings.top.length, 1)
    const mergedEntry = rankings.top[0]
    assert.equal(mergedEntry.key, 'example.com/guide')
    assert.equal(mergedEntry.url, 'https://example.com/guide/')
    assert.equal(mergedEntry.title, 'Example Design Guide')
    assert.equal(mergedEntry.host, 'example.com')
    assert.equal(mergedEntry.visitCount, 9)
    assert.equal(mergedEntry.lastVisitTime, nowMs)
    assert.equal(mergedEntry.score, Number((9 * 1.4 + 2 * 2.0 + 6).toFixed(4)))
  })

  test('orders entries by blended frequency, typedCount, and 14-day recency decay', () => {
    const nowMs = Date.UTC(2026, 10, 24, 12, 0, 0)
    const historyItems: HistoryVisitInput[] = [
      {
        url: 'https://stale-heavy.example.com/',
        title: 'Stale Heavy',
        visitCount: 6,
        typedCount: 0,
        lastVisitTime: nowMs - DEFAULT_LOOKBACK_DAYS * MS_PER_DAY
      },
      {
        url: 'https://fresh-moderate.example.com/',
        title: 'Fresh Moderate',
        visitCount: 5,
        typedCount: 0,
        lastVisitTime: nowMs
      },
      {
        url: 'https://typed-favorite.example.com/',
        title: 'Typed Favorite',
        visitCount: 4,
        typedCount: 3,
        lastVisitTime: nowMs - 7 * MS_PER_DAY
      }
    ]

    const rankings = buildFrequentSiteRankings(
      historyItems,
      [],
      createDefaultNewtabFrequentSitesPrefs(nowMs),
      { nowMs }
    )

    assert.deepEqual(
      rankings.top.map((entry) => entry.title),
      ['Typed Favorite', 'Fresh Moderate', 'Stale Heavy']
    )
    assert.equal(rankings.top[0].score, 14.6)
    assert.equal(rankings.top[1].score, 13)
    assert.equal(rankings.top[2].score, 8.4)
  })

  test('matches bookmarked URLs accurately despite tracking params, hashes, www., and trailing slash differences', () => {
    const nowMs = Date.UTC(2026, 10, 24, 12, 0, 0)
    const historyItems: HistoryVisitInput[] = [
      {
        url: 'https://www.linear.app/docs/?utm_campaign=launch#overview',
        title: 'Linear Docs',
        visitCount: 10,
        lastVisitTime: nowMs
      },
      {
        url: 'https://news.ycombinator.com/news',
        title: 'Hacker News',
        visitCount: 8,
        lastVisitTime: nowMs
      }
    ]
    const bookmarkedUrls = [
      'https://linear.app/docs?ref=bookmark&gclid=123',
      'chrome://bookmarks'
    ]

    const rankings = buildFrequentSiteRankings(
      historyItems,
      bookmarkedUrls,
      createDefaultNewtabFrequentSitesPrefs(nowMs),
      { nowMs }
    )

    assert.equal(rankings.top[0].host, 'linear.app')
    assert.equal(rankings.top[0].isBookmarked, true)
    assert.equal(rankings.top[1].host, 'news.ycombinator.com')
    assert.equal(rankings.top[1].isBookmarked, false)
    assert.deepEqual(
      rankings.unbookmarked.map((entry) => entry.host),
      ['news.ycombinator.com']
    )
  })

  test('filters unbookmarked view to visitCount >= 2 when at least 3 exist, otherwise falls back to visitCount >= 1', () => {
    const nowMs = Date.UTC(2026, 10, 24, 12, 0, 0)
    const prefs = createDefaultNewtabFrequentSitesPrefs(nowMs)

    const richHistory: HistoryVisitInput[] = [
      { url: 'https://saved.example.com/', title: 'Saved', visitCount: 20, lastVisitTime: nowMs },
      { url: 'https://repeat-one.example.com/', title: 'Repeat 1', visitCount: 5, lastVisitTime: nowMs },
      { url: 'https://repeat-two.example.com/', title: 'Repeat 2', visitCount: 4, lastVisitTime: nowMs },
      { url: 'https://repeat-three.example.com/', title: 'Repeat 3', visitCount: 2, lastVisitTime: nowMs },
      { url: 'https://single-visit.example.com/', title: 'Single Visit', visitCount: 1, lastVisitTime: nowMs }
    ]
    const richRankings = buildFrequentSiteRankings(
      richHistory,
      ['https://saved.example.com/'],
      prefs,
      { nowMs }
    )
    assert.deepEqual(
      richRankings.unbookmarked.map((entry) => entry.title),
      ['Repeat 1', 'Repeat 2', 'Repeat 3']
    )

    const sparseHistory: HistoryVisitInput[] = [
      { url: 'https://saved.example.com/', title: 'Saved', visitCount: 20, lastVisitTime: nowMs },
      { url: 'https://repeat-one.example.com/', title: 'Repeat 1', visitCount: 3, lastVisitTime: nowMs },
      { url: 'https://repeat-two.example.com/', title: 'Repeat 2', visitCount: 2, lastVisitTime: nowMs },
      { url: 'https://single-visit.example.com/', title: 'Single Visit', visitCount: 1, lastVisitTime: nowMs }
    ]
    const sparseRankings = buildFrequentSiteRankings(
      sparseHistory,
      ['https://saved.example.com/'],
      prefs,
      { nowMs }
    )
    assert.deepEqual(
      sparseRankings.unbookmarked.map((entry) => entry.title),
      ['Repeat 1', 'Repeat 2', 'Single Visit']
    )
    assert.equal(DEFAULT_FREQUENT_LIMIT, 8)
  })
})

describe('newtab frequent sites hidden hosts and storage persistence', () => {
  test('filters hidden hosts, deduplicates, enforces MAX_HIDDEN_FREQUENT_HOSTS, and restores cleanly', () => {
    const nowMs = Date.UTC(2026, 10, 24, 12, 0, 0)
    let prefs = createDefaultNewtabFrequentSitesPrefs(nowMs)

    prefs = hideFrequentSiteHost(prefs, 'WWW.Reddit.com', nowMs + 100)
    prefs = hideFrequentSiteHost(prefs, 'reddit.com', nowMs + 200)
    assert.deepEqual(prefs.hiddenHosts, ['reddit.com'])

    const historyItems: HistoryVisitInput[] = [
      { url: 'https://www.reddit.com/r/programming', title: 'Reddit', visitCount: 15, lastVisitTime: nowMs },
      { url: 'https://react.dev/learn', title: 'React Docs', visitCount: 6, lastVisitTime: nowMs }
    ]
    const filteredRankings = buildFrequentSiteRankings(historyItems, [], prefs, { nowMs })
    assert.equal(filteredRankings.totalEligible, 1)
    assert.equal(filteredRankings.top[0].host, 'react.dev')

    for (let hostIndex = 0; hostIndex < MAX_HIDDEN_FREQUENT_HOSTS + 12; hostIndex += 1) {
      prefs = hideFrequentSiteHost(prefs, `site-${hostIndex}.example.com`, nowMs + hostIndex)
    }
    assert.equal(prefs.hiddenHosts.length, MAX_HIDDEN_FREQUENT_HOSTS)
    assert.equal(prefs.hiddenHosts[0], `site-${MAX_HIDDEN_FREQUENT_HOSTS + 11}.example.com`)

    const restoredPrefs = restoreHiddenFrequentHosts(prefs, nowMs + 999)
    assert.deepEqual(restoredPrefs.hiddenHosts, [])
    assert.equal(restoredPrefs.updatedAt, nowMs + 999)

    const restoredRankings = buildFrequentSiteRankings(historyItems, [], restoredPrefs, { nowMs })
    assert.equal(restoredRankings.totalEligible, 2)
  })

  test('normalizes malformed prefs and round-trips via chrome.storage.local and fallback localStorage', async () => {
    const oversizedHosts = Array.from(
      { length: MAX_HIDDEN_FREQUENT_HOSTS + 10 },
      (_unused, hostIndex) => `WWW.Host-${hostIndex}.example.com`
    )
    const normalized = normalizeNewtabFrequentSitesPrefs({
      version: 99,
      viewMode: 'unbookmarked',
      hiddenHosts: ['  ', 'WWW.Host-0.example.com', ...oversizedHosts, 123],
      updatedAt: 1732440000000
    })
    assert.equal(normalized.version, 1)
    assert.equal(normalized.viewMode, 'unbookmarked')
    assert.equal(normalized.hiddenHosts.length, MAX_HIDDEN_FREQUENT_HOSTS)
    assert.equal(normalized.hiddenHosts[0], 'host-0.example.com')
    assert.equal(normalized.updatedAt, 1732440000000)

    const defaultNormalized = normalizeNewtabFrequentSitesPrefs(null)
    assert.deepEqual(defaultNormalized, {
      version: 1,
      viewMode: 'top',
      hiddenHosts: [],
      updatedAt: 0
    })

    const backingStore: Record<string, unknown> = {}
    Object.defineProperty(globalThis, 'chrome', {
      configurable: true,
      value: {
        runtime: {},
        storage: {
          local: {
            get(key: string, callback: (items: Record<string, unknown>) => void) {
              callback({ [key]: backingStore[key] })
            },
            set(payload: Record<string, unknown>, callback: () => void) {
              Object.assign(backingStore, payload)
              callback()
            }
          }
        }
      }
    })

    const saveResult = await saveNewtabFrequentSitesPrefs({
      version: 1,
      viewMode: 'unbookmarked',
      hiddenHosts: ['www.noise.example.com', 'noise.example.com'],
      updatedAt: 1732440001000
    })
    assert.equal(saveResult.ok, true)
    assert.equal(saveResult.errorMessage, '')
    assert.deepEqual(saveResult.prefs.hiddenHosts, ['noise.example.com'])
    assert.ok(NEWTAB_FREQUENT_SITES_STORAGE_KEY in backingStore)

    const loadResult = await loadNewtabFrequentSitesPrefsDetailed()
    assert.equal(loadResult.ok, true)
    assert.equal(loadResult.errorMessage, '')
    assert.deepEqual(loadResult.prefs, saveResult.prefs)

    Object.defineProperty(globalThis, 'chrome', {
      configurable: true,
      value: {
        runtime: { lastError: { message: 'Quota exceeded' } },
        storage: {
          local: {
            get(_key: string, callback: (items: Record<string, unknown>) => void) {
              callback({})
            },
            set(_payload: Record<string, unknown>, callback: () => void) {
              callback()
            }
          }
        }
      }
    })

    const failedLoad = await loadNewtabFrequentSitesPrefsDetailed()
    assert.equal(failedLoad.ok, false)
    assert.equal(failedLoad.errorMessage, 'Quota exceeded')

    const failedSave = await saveNewtabFrequentSitesPrefs(saveResult.prefs)
    assert.equal(failedSave.ok, false)
    assert.equal(failedSave.errorMessage, 'Quota exceeded')

    Reflect.deleteProperty(globalThis, 'chrome')
    const fallbackMemory = new Map<string, string>()
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem(storageKey: string) {
          return fallbackMemory.get(storageKey) ?? null
        },
        setItem(storageKey: string, storageValue: string) {
          fallbackMemory.set(storageKey, storageValue)
        }
      }
    })

    const fallbackSave = await saveNewtabFrequentSitesPrefs({
      version: 1,
      viewMode: 'top',
      hiddenHosts: ['fallback.example.com'],
      updatedAt: 1732440002000
    })
    assert.equal(fallbackSave.ok, true)
    const fallbackLoad = await loadNewtabFrequentSitesPrefsDetailed()
    assert.equal(fallbackLoad.ok, true)
    assert.deepEqual(fallbackLoad.prefs, fallbackSave.prefs)
  })
})

describe('newtab-frequent-sites security & scan bounds', () => {
  test('discards embedded credential URLs and filters dotless intranet, .local, and CGNAT hosts', () => {
    assert.equal(canonicalizeFrequentSiteUrl('https://user:secret@docs.example.com/page'), null)
    assert.equal(canonicalizeFrequentSiteUrl('https://token@docs.example.com/page'), null)

    const rankings = buildFrequentSiteRankings(
      [
        { url: 'http://jenkins:8080/job/build', title: 'Jenkins', visitCount: 20, lastVisitTime: 1000 },
        { url: 'http://printer.local/status', title: 'Printer', visitCount: 15, lastVisitTime: 1000 },
        { url: 'http://100.100.10.5/dashboard', title: 'Tailscale', visitCount: 12, lastVisitTime: 1000 },
        { url: 'https://user:pass@private.example.com/app', title: 'Creds', visitCount: 18, lastVisitTime: 1000 },
        { url: 'https://docs.public.example/guide', title: 'Public Guide', visitCount: 5, lastVisitTime: 1000 }
      ],
      [],
      createDefaultNewtabFrequentSitesPrefs(0),
      { nowMs: 2000 }
    )

    assert.deepEqual(
      rankings.top.map((item) => item.host),
      ['docs.public.example']
    )
  })

  test('bounds invalid hiddenHosts array scan window', () => {
    const noisyHosts = Array.from({ length: 400 }, (_, index) =>
      index < 260 ? '   ' : `late${index}.example.com`
    )
    const normalized = normalizeNewtabFrequentSitesPrefs({
      version: 1,
      viewMode: 'top',
      hiddenHosts: noisyHosts,
      updatedAt: 1000
    })
    assert.deepEqual(normalized.hiddenHosts, [])
  })
})
