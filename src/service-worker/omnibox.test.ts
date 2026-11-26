import assert from 'node:assert/strict'
import test from 'node:test'
import {
  buildOmniboxDefaultSuggestion,
  escapeOmniboxXml,
  formatOmniboxHighlightedText,
  prepareOmniboxCandidates,
  registerOmniboxHandlers,
  resolveOmniboxEnteredTarget,
  searchBookmarksForOmnibox,
  searchBookmarksForOmniboxWithCount,
  type OmniboxBookmarkCandidate
} from './omnibox.js'
import { buildBookmarkManagerHash, parseBookmarkManagerAnchor } from '../shared/extension-surfaces.js'

function assertValidOmniboxXml(xmlFragment: string): void {
  assert.equal(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(xmlFragment), false)
  assert.equal(/[\r\n]/.test(xmlFragment), false)

  const allowedTags = new Set(['match', 'dim', 'url'])
  const openTags: string[] = []
  let cursor = 0

  while (cursor < xmlFragment.length) {
    const char = xmlFragment[cursor]
    if (char === '<') {
      const closeAngle = xmlFragment.indexOf('>', cursor + 1)
      assert.ok(closeAngle > cursor, `Unclosed angle bracket in XML: ${xmlFragment}`)
      const token = xmlFragment.slice(cursor + 1, closeAngle)
      if (token.startsWith('/')) {
        const tagName = token.slice(1)
        assert.ok(allowedTags.has(tagName), `Disallowed closing tag </${tagName}>`)
        const expectedTag = openTags.pop()
        assert.equal(expectedTag, tagName, `Mismatched closing tag </${tagName}>`)
      } else {
        assert.ok(allowedTags.has(token), `Disallowed opening tag <${token}>`)
        openTags.push(token)
      }
      cursor = closeAngle + 1
      continue
    }
    assert.notEqual(char, '>', `Stray closing angle bracket in XML: ${xmlFragment}`)
    if (char === '&') {
      const entityMatch = /^&(amp|lt|gt|quot|apos);/.exec(xmlFragment.slice(cursor))
      assert.ok(entityMatch, `Unescaped ampersand in XML: ${xmlFragment.slice(cursor)}`)
      cursor += entityMatch[0].length
      continue
    }
    cursor += 1
  }

  assert.deepEqual(openTags, [], `Unclosed tags remain in XML: ${xmlFragment}`)
}

interface Deferred<Value> {
  promise: Promise<Value>
  resolve: (value: Value) => void
  reject: (reason?: unknown) => void
}

function createDeferred<Value>(): Deferred<Value> {
  let resolveFn!: (value: Value) => void
  let rejectFn!: (reason?: unknown) => void
  const promise = new Promise<Value>((resolve, reject) => {
    resolveFn = resolve
    rejectFn = reject
  })
  return { promise, resolve: resolveFn, reject: rejectFn }
}

async function flushMicrotasks(): Promise<void> {
  for (let step = 0; step < 6; step += 1) {
    await Promise.resolve()
  }
}

test('escapeOmniboxXml escapes all XML entities and removes control characters and newlines', () => {
  const raw = 'A & B <script>"quote"\'single\'\r\n\tLine2\u0000\u0007\u001F\u007F!'
  const escaped = escapeOmniboxXml(raw)
  assert.equal(
    escaped,
    'A &amp; B &lt;script&gt;&quot;quote&quot;&apos;single&apos; Line2!'
  )
  assertValidOmniboxXml(escaped)
})

test('formatOmniboxHighlightedText merges overlapping ranges and keeps XML safe under injection inputs', () => {
  const overlapped = formatOmniboxHighlightedText('React Hooks Guide', ['react', 'act hooks', 'hooks'])
  assert.equal(overlapped, '<match>React Hooks</match> Guide')
  assertValidOmniboxXml(overlapped)

  const injectedText = 'Docs <match> & "Q&A" \'tip\'\nNext'
  const injectedTerms = ['<match>', '& "q&a"', '\'tip\'']
  const highlighted = formatOmniboxHighlightedText(injectedText, injectedTerms)
  assertValidOmniboxXml(highlighted)
  assert.ok(highlighted.includes('<match>&lt;match&gt;</match>'))
  assert.ok(highlighted.includes('<match>&amp; &quot;Q&amp;A&quot;</match>'))
  assert.ok(highlighted.includes('<match>&apos;tip&apos;</match>'))

  const noTerms = formatOmniboxHighlightedText('A < B & C', ['', '   '])
  assert.equal(noTerms, 'A &lt; B &amp; C')
  assertValidOmniboxXml(noTerms)
})

test('searchBookmarksForOmnibox returns recent http/https bookmarks when query is empty and respects limit', () => {
  const candidates: OmniboxBookmarkCandidate[] = [
    { id: 'invalid-js', title: 'Evil', url: 'javascript:alert(1)', dateAdded: 9999 },
    { id: 'invalid-chrome', title: 'Extensions', url: 'chrome://extensions', dateAdded: 9998 },
    { id: 'invalid-file', title: 'Local File', url: 'file:///etc/hosts', dateAdded: 9997 },
    { id: 'bm-1', title: 'Oldest', url: 'https://example.com/1', dateAdded: 100 },
    { id: 'bm-2', title: 'Second', url: 'https://example.com/2', dateAdded: 200 },
    { id: 'bm-3', title: 'Third', url: 'https://example.com/3', dateAdded: 300 },
    { id: 'bm-4', title: 'Fourth', url: 'https://example.com/4', dateAdded: 400 },
    { id: 'bm-5', title: 'Fifth', url: 'https://example.com/5', dateAdded: 500 },
    { id: 'bm-6', title: 'Sixth', url: 'https://example.com/6', dateAdded: 600 },
    { id: 'bm-7', title: 'Newest', url: 'https://example.com/7', dateAdded: 700 }
  ]

  const defaultResults = searchBookmarksForOmnibox('   ', candidates)
  assert.deepEqual(
    defaultResults.map(item => item.bookmarkId),
    ['bm-7', 'bm-6', 'bm-5', 'bm-4', 'bm-3', 'bm-2']
  )
  for (const item of defaultResults) {
    assertValidOmniboxXml(item.description)
  }

  const limitedResults = searchBookmarksForOmnibox('', candidates, 2)
  assert.deepEqual(
    limitedResults.map(item => item.bookmarkId),
    ['bm-7', 'bm-6']
  )
})

test('searchBookmarksForOmnibox ranks title exact/prefix > title substring/pinyin > tag/alias > url/folder > summary with recency tie-breaker', () => {
  const candidates: OmniboxBookmarkCandidate[] = [
    {
      id: 'summary-only',
      title: 'General Reference',
      url: 'https://notes.example.com/ref',
      summary: 'Deep dive into curator architecture',
      dateAdded: 900
    },
    {
      id: 'folder-only',
      title: 'Workspace Guide',
      url: 'https://docs.example.com/workspace',
      folderPath: 'Tools / Curator',
      dateAdded: 800
    },
    {
      id: 'url-only',
      title: 'Landing Page',
      url: 'https://curator.example.com/home',
      dateAdded: 700
    },
    {
      id: 'tag-only',
      title: 'Bookmark Hub',
      url: 'https://hub.example.com/app',
      tags: ['curator'],
      dateAdded: 600
    },
    {
      id: 'title-substring-older',
      title: 'Local Curator Toolkit',
      url: 'https://toolkit-old.example.com',
      dateAdded: 100
    },
    {
      id: 'title-substring-newer',
      title: 'Local Curator Toolkit',
      url: 'https://toolkit-new.example.com',
      dateAdded: 500
    },
    {
      id: 'title-prefix',
      title: 'Curator Extension',
      url: 'https://ext.example.com',
      dateAdded: 50
    },
    {
      id: 'title-exact',
      title: 'Curator',
      url: 'https://exact.example.com',
      dateAdded: 10
    }
  ]

  const results = searchBookmarksForOmnibox('curator', candidates, 10)
  assert.deepEqual(
    results.map(item => item.bookmarkId),
    [
      'title-exact',
      'title-prefix',
      'title-substring-newer',
      'title-substring-older',
      'tag-only',
      'url-only',
      'folder-only',
      'summary-only'
    ]
  )
})

test('searchBookmarksForOmnibox supports Chinese pinyin full, initials, multi-term queries, and syllable boundaries', () => {
  const candidates: OmniboxBookmarkCandidate[] = [
    {
      id: 'cn-title',
      title: '书签管理工具',
      url: 'https://bookmarks.example.com/manager',
      folderPath: '效率 / 前端',
      tags: ['收藏夹'],
      aliases: ['bookmark'],
      dateAdded: 300
    },
    {
      id: 'cn-tag',
      title: 'Web Clipper',
      url: 'https://clipper.example.com',
      tags: ['书签同步'],
      dateAdded: 400
    },
    {
      id: 'cn-boundary',
      title: '菜谱大全',
      url: 'https://recipes.example.com',
      dateAdded: 500
    }
  ]

  const fullPinyin = searchBookmarksForOmnibox('shuqian', candidates)
  assert.deepEqual(
    fullPinyin.map(item => item.bookmarkId),
    ['cn-title', 'cn-tag']
  )
  assertValidOmniboxXml(fullPinyin[0].description)
  assert.ok(fullPinyin[0].description.includes('<match>书签</match>管理工具'))

  const initialsPinyin = searchBookmarksForOmnibox('sqgl', candidates)
  assert.deepEqual(
    initialsPinyin.map(item => item.bookmarkId),
    ['cn-title']
  )
  assertValidOmniboxXml(initialsPinyin[0].description)
  assert.ok(initialsPinyin[0].description.includes('<match>书签管理</match>工具'))

  const multiTerm = searchBookmarksForOmnibox('sqgl qianduan', candidates)
  assert.deepEqual(
    multiTerm.map(item => item.bookmarkId),
    ['cn-title']
  )

  const falseSyllable = searchBookmarksForOmnibox('ai', candidates)
  assert.deepEqual(falseSyllable, [])

  const aliasMatch = searchBookmarksForOmnibox('bookmark', candidates)
  assert.deepEqual(
    aliasMatch.map(item => item.bookmarkId),
    ['cn-title']
  )

  assert.ok(fullPinyin[0].score > fullPinyin[1].score)
})

test('searchBookmarksForOmnibox deduplicates URLs keeping the best-scoring entry and produces valid truncated XML', () => {
  const longTitle = `${'React <Hook> & Docs '.repeat(8)}End`
  const longFolder = `${'Engineering & Frontend / <Core> / '.repeat(4)}Sub`
  const longUrl = `https://example.com/search?query=${'alpha&beta='.repeat(15)}`

  const candidates: OmniboxBookmarkCandidate[] = [
    {
      id: 'dup-low',
      title: 'Reference Page',
      url: 'https://shared.example.com/docs',
      folderPath: 'Archive / React',
      dateAdded: 900
    },
    {
      id: 'dup-high',
      title: 'React',
      url: 'https://shared.example.com/docs',
      folderPath: 'Docs',
      dateAdded: 100
    },
    {
      id: 'long-entry',
      title: longTitle,
      url: longUrl,
      folderPath: longFolder,
      dateAdded: 200
    }
  ]

  const results = searchBookmarksForOmnibox('react', candidates, 5)
  assert.deepEqual(
    results.map(item => item.bookmarkId),
    ['dup-high', 'long-entry']
  )
  assert.equal(new Set(results.map(item => item.content)).size, results.length)

  const longResult = results[1]
  assertValidOmniboxXml(longResult.description)
  assert.ok(longResult.description.includes('<dim> · '))
  assert.ok(longResult.description.includes(' — <url>'))
  assert.ok(longResult.description.includes('…'))
})

test('buildOmniboxDefaultSuggestion formats empty, matched, and zero-match states with safe XML', () => {
  const emptySuggestion = buildOmniboxDefaultSuggestion('   ', 0)
  assertValidOmniboxXml(emptySuggestion.description)
  assert.ok(emptySuggestion.description.includes('Curator'))

  const matchedSuggestion = buildOmniboxDefaultSuggestion('a < b & "c"', 3)
  assertValidOmniboxXml(matchedSuggestion.description)
  assert.ok(matchedSuggestion.description.includes('<match>a &lt; b &amp; &quot;c&quot;</match>'))
  assert.ok(matchedSuggestion.description.includes('3'))

  const zeroSuggestion = buildOmniboxDefaultSuggestion('missing <tag>', 0)
  assertValidOmniboxXml(zeroSuggestion.description)
  assert.ok(zeroSuggestion.description.includes('<match>missing &lt;tag&gt;</match>'))
})

test('resolveOmniboxEnteredTarget distinguishes valid http/https URLs from raw search queries', () => {
  const optionsUrl = 'chrome-extension://curator-id/src/options/index.html'

  assert.deepEqual(resolveOmniboxEnteredTarget('https://react.dev/learn', optionsUrl), {
    kind: 'bookmark',
    url: 'https://react.dev/learn'
  })
  assert.deepEqual(resolveOmniboxEnteredTarget('  http://localhost:8080/app?x=1  ', optionsUrl), {
    kind: 'bookmark',
    url: 'http://localhost:8080/app?x=1'
  })
  assert.deepEqual(resolveOmniboxEnteredTarget('react hooks', optionsUrl), {
    kind: 'manager-search',
    url: `${optionsUrl}${buildBookmarkManagerHash({ query: 'react hooks' })}`
  })
  const parsedReactTarget = resolveOmniboxEnteredTarget('react hooks', optionsUrl)
  assert.ok(parsedReactTarget.url.includes('#bookmarks:q='))
  assert.deepEqual(
    parseBookmarkManagerAnchor(parsedReactTarget.url.split('#bookmarks:')[1] || ''),
    { query: 'react hooks' }
  )
  assert.deepEqual(resolveOmniboxEnteredTarget('   ', optionsUrl), {
    kind: 'manager-search',
    url: `${optionsUrl}#bookmarks`
  })
  assert.deepEqual(resolveOmniboxEnteredTarget('javascript:alert(1)', optionsUrl), {
    kind: 'manager-search',
    url: `${optionsUrl}${buildBookmarkManagerHash({ query: 'javascript:alert(1)' })}`
  })
  assert.deepEqual(resolveOmniboxEnteredTarget('http://', optionsUrl), {
    kind: 'manager-search',
    url: `${optionsUrl}${buildBookmarkManagerHash({ query: 'http://' })}`
  })
  assert.deepEqual(resolveOmniboxEnteredTarget('https://example.com docs', optionsUrl), {
    kind: 'manager-search',
    url: `${optionsUrl}${buildBookmarkManagerHash({ query: 'https://example.com docs' })}`
  })
})

test('searchBookmarksForOmniboxWithCount reports true total matches above display limit and reuses prepared pinyin cache', () => {
  const candidates: OmniboxBookmarkCandidate[] = Array.from({ length: 10 }, (_unused, index) => ({
    id: `bm-${index + 1}`,
    title: `书签管理指南 ${index + 1}`,
    url: `https://example.com/guide/${index + 1}`,
    folderPath: '开发文档',
    dateAdded: 1000 + index
  }))
  candidates.push({
    id: 'bm-dup',
    title: '书签管理指南 重复',
    url: 'https://example.com/guide/1',
    dateAdded: 500
  })

  const prepared = prepareOmniboxCandidates(candidates)
  assert.equal(prepared[0].titlePinyin, null)

  const firstSearch = searchBookmarksForOmniboxWithCount('shuqian', prepared, 6)
  assert.equal(firstSearch.matches.length, 6)
  assert.equal(firstSearch.totalMatches, 10)
  const cachedTitlePinyinRef = prepared[0].titlePinyin
  assert.ok(cachedTitlePinyinRef !== null)

  const secondSearch = searchBookmarksForOmniboxWithCount('sqgl', prepared, 6)
  assert.equal(secondSearch.matches.length, 6)
  assert.equal(secondSearch.totalMatches, 10)
  assert.equal(prepared[0].titlePinyin, cachedTitlePinyinRef)
})

test('registerOmniboxHandlers safely no-ops when chrome.omnibox is unavailable', () => {
  const originalChrome = (globalThis as { chrome?: unknown }).chrome
  try {
    delete (globalThis as { chrome?: unknown }).chrome
    assert.doesNotThrow(() => {
      registerOmniboxHandlers({
        loadCandidates: async () => [],
        openUrl: async () => {},
        getOptionsPageUrl: () => 'chrome-extension://id/options.html'
      })
    })
  } finally {
    if (originalChrome !== undefined) {
      ;(globalThis as { chrome?: unknown }).chrome = originalChrome
    }
  }
})

test('registerOmniboxHandlers drops stale async query results and routes entered targets with disposition', async () => {
  const originalChrome = (globalThis as { chrome?: unknown }).chrome
  const defaultSuggestions: Array<{ description: string }> = []
  const listeners: {
    inputChanged?: (text: string, suggest: (results: chrome.omnibox.SuggestResult[]) => void) => void
    inputEntered?: (
      text: string,
      disposition: `${chrome.omnibox.OnInputEnteredDisposition}`
    ) => void
    inputCancelled?: () => void
  } = {}

  const mockOmnibox = {
    setDefaultSuggestion(suggestion: { description: string }) {
      defaultSuggestions.push(suggestion)
      return Promise.resolve()
    },
    onInputChanged: {
      addListener(
        listener: (text: string, suggest: (results: chrome.omnibox.SuggestResult[]) => void) => void
      ) {
        listeners.inputChanged = listener
      }
    },
    onInputEntered: {
      addListener(
        listener: (text: string, disposition: `${chrome.omnibox.OnInputEnteredDisposition}`) => void
      ) {
        listeners.inputEntered = listener
      }
    },
    onInputCancelled: {
      addListener(listener: () => void) {
        listeners.inputCancelled = listener
      }
    }
  }

  const firstDeferred = createDeferred<OmniboxBookmarkCandidate[]>()
  const secondDeferred = createDeferred<OmniboxBookmarkCandidate[]>()
  const thirdDeferred = createDeferred<OmniboxBookmarkCandidate[]>()
  const fourthDeferred = createDeferred<OmniboxBookmarkCandidate[]>()
  let loadCount = 0
  const openedCalls: Array<{ url: string; disposition: string }> = []

  try {
    ;(globalThis as { chrome?: unknown }).chrome = { omnibox: mockOmnibox }
    registerOmniboxHandlers({
      loadCandidates: () => {
        loadCount += 1
        if (loadCount === 1) return firstDeferred.promise
        if (loadCount === 2) return secondDeferred.promise
        if (loadCount === 3) return thirdDeferred.promise
        return fourthDeferred.promise
      },
      openUrl: async (url, disposition) => {
        openedCalls.push({ url, disposition })
      },
      getOptionsPageUrl: () => 'chrome-extension://curator/src/options/index.html'
    })

    assert.equal(defaultSuggestions.length, 1)
    const onInputChanged = listeners.inputChanged
    const onInputEntered = listeners.inputEntered
    const onInputCancelled = listeners.inputCancelled
    assert.ok(onInputChanged)
    assert.ok(onInputEntered)
    assert.ok(onInputCancelled)

    const firstSuggestCalls: chrome.omnibox.SuggestResult[][] = []
    const secondSuggestCalls: chrome.omnibox.SuggestResult[][] = []

    onInputChanged('alpha', results => {
      firstSuggestCalls.push(results)
    })
    onInputChanged('beta', results => {
      secondSuggestCalls.push(results)
    })

    secondDeferred.resolve([
      { id: 'beta-id', title: 'Beta Docs', url: 'https://beta.example.com', dateAdded: 200 }
    ])
    await flushMicrotasks()

    assert.equal(secondSuggestCalls.length, 1)
    assert.equal(secondSuggestCalls[0].length, 1)
    assert.equal(secondSuggestCalls[0][0].content, 'https://beta.example.com')
    assertValidOmniboxXml(secondSuggestCalls[0][0].description)
    assert.ok(defaultSuggestions[defaultSuggestions.length - 1].description.includes('beta'))

    const defaultCountAfterSecond = defaultSuggestions.length

    firstDeferred.resolve([
      { id: 'alpha-id', title: 'Alpha Docs', url: 'https://alpha.example.com', dateAdded: 100 }
    ])
    await flushMicrotasks()

    assert.equal(firstSuggestCalls.length, 0)
    assert.equal(defaultSuggestions.length, defaultCountAfterSecond)

    const thirdSuggestCalls: chrome.omnibox.SuggestResult[][] = []
    onInputChanged('gamma', results => {
      thirdSuggestCalls.push(results)
    })
    thirdDeferred.reject(new Error('storage offline'))
    await flushMicrotasks()
    assert.deepEqual(thirdSuggestCalls, [[]])

    const fourthSuggestCalls: chrome.omnibox.SuggestResult[][] = []
    onInputChanged('delta', results => {
      fourthSuggestCalls.push(results)
    })
    onInputCancelled()
    fourthDeferred.resolve([
      { id: 'delta-id', title: 'Delta Docs', url: 'https://delta.example.com', dateAdded: 300 }
    ])
    await flushMicrotasks()
    assert.equal(fourthSuggestCalls.length, 0)

    onInputEntered('https://beta.example.com', 'newForegroundTab')
    onInputEntered('中文 查询', 'currentTab')
    await flushMicrotasks()

    assert.deepEqual(openedCalls, [
      { url: 'https://beta.example.com', disposition: 'newForegroundTab' },
      {
        url: `chrome-extension://curator/src/options/index.html${buildBookmarkManagerHash({ query: '中文 查询' })}`,
        disposition: 'currentTab'
      }
    ])
  } finally {
    if (originalChrome === undefined) {
      delete (globalThis as { chrome?: unknown }).chrome
    } else {
      ;(globalThis as { chrome?: unknown }).chrome = originalChrome
    }
  }
})

test('registerOmniboxHandlers reports true total match count when more than 6 bookmarks match', async () => {
  const originalChrome = (globalThis as { chrome?: unknown }).chrome
  const defaultSuggestions: Array<{ description: string }> = []
  let onInputChanged:
    | ((text: string, suggest: (results: chrome.omnibox.SuggestResult[]) => void) => void)
    | undefined

  ;(globalThis as { chrome?: unknown }).chrome = {
    omnibox: {
      setDefaultSuggestion(suggestion: { description: string }) {
        defaultSuggestions.push(suggestion)
        return Promise.resolve()
      },
      onInputChanged: {
        addListener(
          listener: (text: string, suggest: (results: chrome.omnibox.SuggestResult[]) => void) => void
        ) {
          onInputChanged = listener
        }
      }
    }
  }

  try {
    const tenCandidates: OmniboxBookmarkCandidate[] = Array.from({ length: 10 }, (_unused, index) => ({
      id: `react-${index + 1}`,
      title: `React Guide ${index + 1}`,
      url: `https://react.example.test/${index + 1}`,
      dateAdded: 100 + index
    }))
    const prepared = prepareOmniboxCandidates(tenCandidates)
    registerOmniboxHandlers({
      loadCandidates: async () => prepared,
      openUrl: async () => {},
      getOptionsPageUrl: () => 'chrome-extension://curator/src/options/options.html'
    })

    const suggestedBatches: chrome.omnibox.SuggestResult[][] = []
    onInputChanged!('react', (results) => {
      suggestedBatches.push(results)
    })
    await flushMicrotasks()

    assert.equal(suggestedBatches.length, 1)
    assert.equal(suggestedBatches[0].length, 6)
    assert.ok(defaultSuggestions[defaultSuggestions.length - 1].description.includes('找到 10 条匹配'))
  } finally {
    if (originalChrome === undefined) {
      delete (globalThis as { chrome?: unknown }).chrome
    } else {
      ;(globalThis as { chrome?: unknown }).chrome = originalChrome
    }
  }
})
