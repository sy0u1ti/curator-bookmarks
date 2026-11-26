import assert from 'node:assert/strict'
import test from 'node:test'
import {
  BOOKMARK_TAG_TAGS_LIMIT,
  normalizeBookmarkTags
} from './bookmark-tags.js'
import {
  BOOKMARK_ROUTING_RULES_STORAGE_KEY,
  createBookmarkRoutingRule,
  loadBookmarkRoutingRules,
  matchFirstBookmarkRoutingRule,
  matchesBookmarkRoutingRule,
  mutateBookmarkRoutingRules,
  normalizeBookmarkRoutingRules,
  planBookmarkRoutingMatches,
  saveBookmarkRoutingRules
} from './domain-rules.js'

test('createBookmarkRoutingRule validates input and normalizes fields', () => {
  const rule = createBookmarkRoutingRule({
    enabled: true,
    name: '  ',
    field: 'domain',
    operator: 'equals',
    pattern: '  github.com  ',
    targetFolderPath: '  Dev / GitHub  ',
    addTags: [' Dev ', 'github', 'dev', ''],
    createdAt: 1700000000000
  })

  assert.ok(rule.id.length > 0)
  assert.equal(rule.enabled, true)
  assert.equal(rule.name, 'github.com')
  assert.equal(rule.pattern, 'github.com')
  assert.equal(rule.targetFolderPath, 'Dev / GitHub')
  assert.deepEqual(rule.addTags, ['Dev', 'github'])
  assert.equal(rule.createdAt, 1700000000000)

  assert.throws(
    () =>
      createBookmarkRoutingRule({
        enabled: true,
        name: 'Empty pattern',
        field: 'domain',
        operator: 'equals',
        pattern: '   ',
        targetFolderPath: 'Dev',
        addTags: []
      }),
    /pattern/i
  )

  assert.throws(
    () =>
      createBookmarkRoutingRule({
        enabled: true,
        name: 'No action',
        field: 'domain',
        operator: 'contains',
        pattern: 'example.com',
        targetFolderPath: '   ',
        addTags: ['   ']
      }),
    /targetFolderPath|tag/i
  )
})

test('normalizeBookmarkRoutingRules filters invalid items and deduplicates IDs', () => {
  assert.deepEqual(normalizeBookmarkRoutingRules(null), [])
  assert.deepEqual(normalizeBookmarkRoutingRules('not-an-array'), [])

  const normalized = normalizeBookmarkRoutingRules([
    null,
    { field: 'invalid', operator: 'equals', pattern: 'a', targetFolderPath: 'Folder' },
    { field: 'domain', operator: 'regex', pattern: 'a', targetFolderPath: 'Folder' },
    { field: 'domain', operator: 'equals', pattern: '', targetFolderPath: 'Folder' },
    { field: 'domain', operator: 'equals', pattern: 'example.com', targetFolderPath: '', addTags: [] },
    {
      id: 'same-id',
      field: 'domain',
      operator: 'equals',
      pattern: 'github.com',
      targetFolderPath: 'Dev / GitHub',
      addTags: ['code', 'Code']
    },
    {
      id: 'same-id',
      enabled: false,
      name: 'Docs',
      field: 'title',
      operator: 'contains',
      pattern: 'RFC',
      targetFolderPath: '',
      addTags: ['spec'],
      createdAt: 42
    }
  ])

  assert.equal(normalized.length, 2)
  assert.equal(normalized[0].id, 'same-id')
  assert.equal(normalized[0].enabled, true)
  assert.equal(normalized[0].name, 'github.com')
  assert.deepEqual(normalized[0].addTags, ['code'])

  assert.notEqual(normalized[1].id, 'same-id')
  assert.equal(normalized[1].enabled, false)
  assert.equal(normalized[1].name, 'Docs')
  assert.equal(normalized[1].createdAt, 42)
})

test('matchesBookmarkRoutingRule supports domain, url, and title across all operators case-insensitively', () => {
  const domainEquals = createBookmarkRoutingRule({
    id: 'rule-domain-eq',
    enabled: true,
    name: 'GitHub',
    field: 'domain',
    operator: 'equals',
    pattern: 'WWW.GitHub.com',
    targetFolderPath: 'Dev',
    addTags: []
  })
  assert.equal(
    matchesBookmarkRoutingRule(domainEquals, { url: 'https://www.github.com/openai/codex' }),
    true
  )
  assert.equal(
    matchesBookmarkRoutingRule(domainEquals, { domain: 'github.com' }),
    true
  )
  assert.equal(
    matchesBookmarkRoutingRule(domainEquals, { url: 'https://gist.github.com/user' }),
    false
  )

  const domainEndsWith = createBookmarkRoutingRule({
    id: 'rule-domain-end',
    enabled: true,
    name: 'All GitHub',
    field: 'domain',
    operator: 'endsWith',
    pattern: 'github.com',
    targetFolderPath: 'Dev',
    addTags: []
  })
  assert.equal(
    matchesBookmarkRoutingRule(domainEndsWith, { url: 'https://docs.github.com/en' }),
    true
  )

  const urlStartsWith = createBookmarkRoutingRule({
    id: 'rule-url-start',
    enabled: true,
    name: 'Docs path',
    field: 'url',
    operator: 'startsWith',
    pattern: 'https://react.dev/reference',
    targetFolderPath: 'Frontend / React',
    addTags: []
  })
  assert.equal(
    matchesBookmarkRoutingRule(urlStartsWith, {
      url: 'HTTPS://REACT.DEV/REFERENCE/REACT/USEEFFECT'
    }),
    true
  )

  const titleContains = createBookmarkRoutingRule({
    id: 'rule-title-contains',
    enabled: true,
    name: 'RFC titles',
    field: 'title',
    operator: 'contains',
    pattern: 'design doc',
    targetFolderPath: '',
    addTags: ['design']
  })
  assert.equal(
    matchesBookmarkRoutingRule(titleContains, { title: 'Q4 Storage Design Doc' }),
    true
  )

  const disabledRule = { ...titleContains, enabled: false }
  assert.equal(
    matchesBookmarkRoutingRule(disabledRule, { title: 'Q4 Storage Design Doc' }),
    false
  )
})

test('matchesBookmarkRoutingRule enforces dot-boundary matching for domain rules', () => {
  const patterns = ['x.com', '.x.com', '*.x.com']
  const operators: Array<'endsWith' | 'contains'> = ['endsWith', 'contains']

  for (const operator of operators) {
    for (const pattern of patterns) {
      const rule = createBookmarkRoutingRule({
        enabled: true,
        name: `X (${operator} ${pattern})`,
        field: 'domain',
        operator,
        pattern,
        targetFolderPath: 'Social / X',
        addTags: []
      })

      assert.equal(
        matchesBookmarkRoutingRule(rule, { url: 'https://x.com/curator' }),
        true,
        `${operator} ${pattern} should match x.com`
      )
      assert.equal(
        matchesBookmarkRoutingRule(rule, { url: 'https://mobile.x.com/curator' }),
        true,
        `${operator} ${pattern} should match mobile.x.com`
      )
      assert.equal(
        matchesBookmarkRoutingRule(rule, { url: 'https://www.x.com/curator' }),
        true,
        `${operator} ${pattern} should match www.x.com`
      )
      assert.equal(
        matchesBookmarkRoutingRule(rule, { url: 'https://dropbox.com/home' }),
        false,
        `${operator} ${pattern} must not match dropbox.com`
      )
      assert.equal(
        matchesBookmarkRoutingRule(rule, { url: 'https://box.com/files' }),
        false,
        `${operator} ${pattern} must not match box.com`
      )
      assert.equal(
        matchesBookmarkRoutingRule(rule, { url: 'https://myx.com/post' }),
        false,
        `${operator} ${pattern} must not match myx.com`
      )
      assert.equal(
        matchesBookmarkRoutingRule(rule, { url: 'https://x.com.evil.example/phish' }),
        false,
        `${operator} ${pattern} must not match spoofed subdomain prefix`
      )
    }
  }
})

test('matchFirstBookmarkRoutingRule returns first enabled matching rule in order', () => {
  const disabledFirst = createBookmarkRoutingRule({
    id: 'r-disabled',
    enabled: false,
    name: 'Disabled GitHub',
    field: 'domain',
    operator: 'contains',
    pattern: 'github',
    targetFolderPath: 'Disabled',
    addTags: []
  })
  const specificSecond = createBookmarkRoutingRule({
    id: 'r-specific',
    enabled: true,
    name: 'GitHub Issues',
    field: 'url',
    operator: 'contains',
    pattern: '/issues',
    targetFolderPath: 'Dev / Issues',
    addTags: ['issue']
  })
  const generalThird = createBookmarkRoutingRule({
    id: 'r-general',
    enabled: true,
    name: 'GitHub General',
    field: 'domain',
    operator: 'equals',
    pattern: 'github.com',
    targetFolderPath: 'Dev / GitHub',
    addTags: ['github']
  })

  const matchedIssue = matchFirstBookmarkRoutingRule(
    [disabledFirst, specificSecond, generalThird],
    { title: 'Bug', url: 'https://github.com/org/repo/issues/1' }
  )
  assert.equal(matchedIssue?.id, 'r-specific')

  const matchedRepo = matchFirstBookmarkRoutingRule(
    [disabledFirst, specificSecond, generalThird],
    { title: 'Repo', url: 'https://github.com/org/repo' }
  )
  assert.equal(matchedRepo?.id, 'r-general')

  const noMatch = matchFirstBookmarkRoutingRule(
    [disabledFirst, specificSecond, generalThird],
    { title: 'News', url: 'https://example.org' }
  )
  assert.equal(noMatch, null)
})

test('planBookmarkRoutingMatches returns only bookmarks needing a move or missing tags', () => {
  const rules = [
    createBookmarkRoutingRule({
      id: 'rule-github',
      enabled: true,
      name: 'GitHub',
      field: 'domain',
      operator: 'equals',
      pattern: 'github.com',
      targetFolderPath: 'Dev / GitHub',
      addTags: ['dev', 'github']
    }),
    createBookmarkRoutingRule({
      id: 'rule-tag-only',
      enabled: true,
      name: 'Tag RFCs',
      field: 'title',
      operator: 'contains',
      pattern: 'RFC',
      targetFolderPath: '',
      addTags: ['spec']
    })
  ]

  const matches = planBookmarkRoutingMatches(
    rules,
    [
      {
        id: 'bm-already-done',
        title: 'Already organized',
        url: 'https://github.com/org/done',
        path: 'Dev / GitHub'
      },
      {
        id: 'bm-needs-move-only',
        title: 'Needs move',
        url: 'https://github.com/org/move',
        path: 'Bookmarks Bar'
      },
      {
        id: 'bm-needs-tag-only',
        title: 'Needs tag',
        url: 'https://github.com/org/tag',
        path: 'Dev/GitHub'
      },
      {
        id: 'bm-tag-rule',
        title: 'HTTP/3 RFC',
        url: 'https://datatracker.ietf.org/doc/html/rfc9114',
        path: 'Reading'
      }
    ],
    {
      'bm-already-done': ['DEV', 'GitHub'],
      'bm-needs-move-only': ['dev', 'github'],
      'bm-needs-tag-only': ['dev']
    }
  )

  assert.equal(matches.length, 3)

  assert.deepEqual(
    matches.map((match) => ({
      bookmarkId: match.bookmarkId,
      needsMove: match.needsMove,
      needsTags: match.needsTags,
      addTags: match.addTags,
      targetFolderPath: match.targetFolderPath
    })),
    [
      {
        bookmarkId: 'bm-needs-move-only',
        needsMove: true,
        needsTags: false,
        addTags: [],
        targetFolderPath: 'Dev / GitHub'
      },
      {
        bookmarkId: 'bm-needs-tag-only',
        needsMove: false,
        needsTags: true,
        addTags: ['github'],
        targetFolderPath: 'Dev / GitHub'
      },
      {
        bookmarkId: 'bm-tag-rule',
        needsMove: false,
        needsTags: true,
        addTags: ['spec'],
        targetFolderPath: ''
      }
    ]
  )
})

test('loadBookmarkRoutingRules and saveBookmarkRoutingRules fall back cleanly without chrome.storage and persist when present', async () => {
  const previousChromeDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'chrome')

  try {
    Object.defineProperty(globalThis, 'chrome', {
      configurable: true,
      writable: true,
      value: undefined
    })

    assert.deepEqual(await loadBookmarkRoutingRules(), [])

    const sampleRule = createBookmarkRoutingRule({
      id: 'rule-persist-1',
      enabled: true,
      name: 'MDN',
      field: 'domain',
      operator: 'equals',
      pattern: 'developer.mozilla.org',
      targetFolderPath: 'Dev / Web',
      addTags: ['docs'],
      createdAt: 100
    })

    const fallbackSaved = await saveBookmarkRoutingRules([sampleRule])
    assert.deepEqual(fallbackSaved, [sampleRule])

    const backingStore: Record<string, unknown> = {}
    Object.defineProperty(globalThis, 'chrome', {
      configurable: true,
      writable: true,
      value: {
        runtime: { lastError: undefined },
        storage: {
          local: {
            get(keys: unknown, callback: (items: Record<string, unknown>) => void) {
              if (typeof keys === 'string') {
                callback({ [keys]: backingStore[keys] })
                return
              }
              callback({ ...backingStore })
            },
            set(payload: Record<string, unknown>, callback: () => void) {
              Object.assign(backingStore, payload)
              callback()
            }
          }
        }
      } as unknown as typeof chrome
    })

    await saveBookmarkRoutingRules([sampleRule])
    assert.ok(Array.isArray(backingStore[BOOKMARK_ROUTING_RULES_STORAGE_KEY]))

    const loadedRules = await loadBookmarkRoutingRules()
    assert.deepEqual(loadedRules, [sampleRule])
  } finally {
    if (previousChromeDescriptor) {
      Object.defineProperty(globalThis, 'chrome', previousChromeDescriptor)
    } else {
      delete (globalThis as { chrome?: unknown }).chrome
    }
  }
})

test('domain rules delegate tag normalization and 12-tag cap to normalizeBookmarkTags', () => {
  const rawTags = [
    '#React',
    'react',
    '##TypeScript',
    '标签：工具',
    ...Array.from({ length: 14 }, (_unused, index) => `#tag-${index + 1}`)
  ]
  const expectedTags = normalizeBookmarkTags(rawTags)
  assert.equal(expectedTags.length, BOOKMARK_TAG_TAGS_LIMIT)

  const createdRule = createBookmarkRoutingRule({
    id: 'rule-tag-cap',
    enabled: true,
    name: 'Tag Cap',
    field: 'domain',
    operator: 'equals',
    pattern: 'example.com',
    targetFolderPath: '',
    addTags: rawTags,
    createdAt: 123
  })
  assert.deepEqual(createdRule.addTags, expectedTags)
  assert.equal(createdRule.addTags.length, BOOKMARK_TAG_TAGS_LIMIT)

  const normalized = normalizeBookmarkRoutingRules([
    {
      id: 'rule-tag-cap-norm',
      enabled: true,
      name: 'Norm Cap',
      field: 'domain',
      operator: 'equals',
      pattern: 'example.org',
      targetFolderPath: '',
      addTags: rawTags,
      createdAt: 456
    }
  ])
  assert.equal(normalized.length, 1)
  assert.deepEqual(normalized[0]?.addTags, expectedTags)
})

test('mutateBookmarkRoutingRules serializes concurrent updates against fresh storage state', async () => {
  const previousChromeDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'chrome')

  try {
    const backingStore: Record<string, unknown> = {}
    Object.defineProperty(globalThis, 'chrome', {
      configurable: true,
      writable: true,
      value: {
        runtime: { lastError: undefined },
        storage: {
          local: {
            get(keys: unknown, callback: (items: Record<string, unknown>) => void) {
              setTimeout(() => {
                if (typeof keys === 'string') {
                  callback({ [keys]: backingStore[keys] })
                  return
                }
                callback({ ...backingStore })
              }, 10)
            },
            set(payload: Record<string, unknown>, callback: () => void) {
              setTimeout(() => {
                Object.assign(backingStore, payload)
                callback()
              }, 10)
            }
          }
        }
      } as unknown as typeof chrome
    })

    const ruleAlpha = createBookmarkRoutingRule({
      id: 'rule-alpha',
      enabled: true,
      name: 'Alpha',
      field: 'domain',
      operator: 'equals',
      pattern: 'alpha.example.com',
      targetFolderPath: 'Alpha',
      addTags: ['alpha'],
      createdAt: 10
    })
    const ruleBeta = createBookmarkRoutingRule({
      id: 'rule-beta',
      enabled: true,
      name: 'Beta',
      field: 'domain',
      operator: 'equals',
      pattern: 'beta.example.com',
      targetFolderPath: 'Beta',
      addTags: ['beta'],
      createdAt: 20
    })

    await Promise.all([
      mutateBookmarkRoutingRules((currentRules) => [...currentRules, ruleAlpha]),
      mutateBookmarkRoutingRules((currentRules) => [...currentRules, ruleBeta])
    ])

    const persisted = await loadBookmarkRoutingRules()
    assert.deepEqual(
      persisted.map((rule) => rule.id),
      ['rule-alpha', 'rule-beta']
    )
  } finally {
    if (previousChromeDescriptor) {
      Object.defineProperty(globalThis, 'chrome', previousChromeDescriptor)
    } else {
      delete (globalThis as { chrome?: unknown }).chrome
    }
  }
})
