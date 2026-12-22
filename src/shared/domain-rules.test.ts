import assert from 'node:assert/strict'
import test from 'node:test'
import { getLocalStorage } from './storage.js'
import {
  BOOKMARK_TAG_TAGS_LIMIT,
  normalizeBookmarkTags
} from './bookmark-tags.js'
import {
  areAllRoutingRulesEqual,
  areEnabledRoutingRulesEqual,
  BOOKMARK_ROUTING_RULES_STORAGE_KEY,
  BOOKMARK_TAG_GOVERNANCE_EPOCH_STORAGE_KEY,
  bumpTagGovernanceEpoch,
  collectRoutingRuleTagCounts,
  createBookmarkRoutingRule,
  loadBookmarkRoutingRules,
  matchFirstBookmarkRoutingRule,
  matchesBookmarkRoutingRule,
  mutateBookmarkRoutingRules,
  normalizeBookmarkRoutingRules,
  planBookmarkRoutingMatches,
  planBookmarkRoutingRulesTagDelete,
  planBookmarkRoutingRulesTagMerge,
  planBookmarkRoutingRulesTagRename,
  readTagGovernanceEpoch,
  saveBookmarkRoutingRules,
  syncBookmarkRoutingRulesForTagDelete,
  syncBookmarkRoutingRulesForTagMerge,
  syncBookmarkRoutingRulesForTagRename,
  undoBookmarkRoutingRulesTagPatch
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

test('matchesBookmarkRoutingRule strips pasted URLs in domain rules and supports linear wildcards and diacritics', () => {
  // Pasted full URL, path, or port in a domain rule still normalizes cleanly to the host
  const pastedUrlDomain = createBookmarkRoutingRule({
    enabled: true,
    name: 'Pasted GitHub Docs',
    field: 'domain',
    operator: 'equals',
    pattern: 'https://www.docs.github.com:443/en/actions?tab=1#top',
    targetFolderPath: 'Dev / Docs',
    addTags: []
  })
  assert.equal(
    matchesBookmarkRoutingRule(pastedUrlDomain, { url: 'https://docs.github.com/zh/get-started' }),
    true
  )
  assert.equal(
    matchesBookmarkRoutingRule(pastedUrlDomain, { url: 'https://evil-docs.github.com/' }),
    false
  )

  const pastedPathDomain = createBookmarkRoutingRule({
    enabled: true,
    name: 'Pasted Path',
    field: 'domain',
    operator: 'endsWith',
    pattern: 'github.com/openai/codex',
    targetFolderPath: 'Dev / GitHub',
    addTags: []
  })
  assert.equal(
    matchesBookmarkRoutingRule(pastedPathDomain, { url: 'https://gist.github.com/user' }),
    true
  )

  // Linear '*' wildcard matching across URL and title operators
  const urlWildcardStartsWith = createBookmarkRoutingRule({
    enabled: true,
    name: 'GitHub Issues Wildcard',
    field: 'url',
    operator: 'startsWith',
    pattern: 'https://github.com/*/issues',
    targetFolderPath: 'Dev / Issues',
    addTags: ['issue']
  })
  assert.equal(
    matchesBookmarkRoutingRule(urlWildcardStartsWith, { url: 'https://github.com/openai/codex/issues/42' }),
    true
  )
  assert.equal(
    matchesBookmarkRoutingRule(urlWildcardStartsWith, { url: 'https://github.com/openai/codex/pulls/42' }),
    false
  )

  const urlWildcardEquals = createBookmarkRoutingRule({
    enabled: true,
    name: 'Exact Docs Wildcard',
    field: 'url',
    operator: 'equals',
    pattern: 'https://*.example.com/docs',
    targetFolderPath: 'Docs',
    addTags: []
  })
  assert.equal(
    matchesBookmarkRoutingRule(urlWildcardEquals, { url: 'https://api.example.com/docs' }),
    true
  )
  assert.equal(
    matchesBookmarkRoutingRule(urlWildcardEquals, { url: 'https://api.example.com/docs/v2' }),
    false
  )

  const titleWildcardAndDiacritic = createBookmarkRoutingRule({
    enabled: true,
    name: 'RFC Draft Title',
    field: 'title',
    operator: 'contains',
    pattern: 'cafe*draft',
    targetFolderPath: 'Design',
    addTags: []
  })
  assert.equal(
    matchesBookmarkRoutingRule(titleWildcardAndDiacritic, { title: 'Q4 Café Architecture Draft v2' }),
    true
  )

  // Pathological repeated '*' pattern stays linear without ReDoS stall
  const adversarialRule = createBookmarkRoutingRule({
    enabled: true,
    name: 'Adversarial Wildcard',
    field: 'url',
    operator: 'equals',
    pattern: 'a*a*a*a*a*a*a*a*a*a*b',
    targetFolderPath: 'Test',
    addTags: []
  })
  assert.equal(
    matchesBookmarkRoutingRule(adversarialRule, { url: `${'a'.repeat(5000)}c` }),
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

function installDomainRulesChromeStorageMock(initialStore: Record<string, unknown> = {}) {
  const store: Record<string, unknown> = { ...initialStore }
  let setCallCount = 0
  let failNextSetError: Error | null = null
  const previousChromeDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'chrome')

  Object.defineProperty(globalThis, 'chrome', {
    configurable: true,
    writable: true,
    value: {
      runtime: { lastError: null },
      storage: {
        local: {
          get(keys: unknown, callback?: (items: Record<string, unknown>) => void) {
            const read = () => {
              const result: Record<string, unknown> = {}
              if (typeof keys === 'string') {
                if (keys in store) result[keys] = structuredClone(store[keys])
              } else if (Array.isArray(keys)) {
                for (const key of keys) {
                  if (key in store) result[key] = structuredClone(store[key])
                }
              } else {
                for (const [key, value] of Object.entries(store)) {
                  result[key] = structuredClone(value)
                }
              }
              return result
            }
            if (typeof callback === 'function') {
              callback(read())
              return
            }
            return Promise.resolve(read())
          },
          set(items: Record<string, unknown>, callback?: () => void) {
            setCallCount += 1
            const pendingError = failNextSetError
            if (pendingError) {
              failNextSetError = null
              if (typeof callback === 'function') {
                ;(globalThis as { chrome: { runtime: { lastError: { message: string } | null } } }).chrome.runtime.lastError = {
                  message: pendingError.message
                }
                callback()
                ;(globalThis as { chrome: { runtime: { lastError: null } } }).chrome.runtime.lastError = null
                return
              }
              return Promise.reject(pendingError)
            }
            Object.assign(store, structuredClone(items))
            if (typeof callback === 'function') {
              callback()
              return
            }
            return Promise.resolve()
          }
        }
      }
    }
  })

  return {
    getSetCallCount: () => setCallCount,
    failNextSet: (error: Error) => {
      failNextSetError = error
    },
    restore: () => {
      if (previousChromeDescriptor) {
        Object.defineProperty(globalThis, 'chrome', previousChromeDescriptor)
      } else {
        delete (globalThis as { chrome?: unknown }).chrome
      }
    }
  }
}

test('planBookmarkRoutingRulesTagRename and Merge rewrite addTags case-insensitively with deduplication', () => {
  const ruleFolder = createBookmarkRoutingRule({
    id: 'rule-folder',
    enabled: true,
    name: 'GitHub',
    field: 'domain',
    operator: 'equals',
    pattern: 'github.com',
    targetFolderPath: '书签栏 / 开发',
    addTags: ['Old', 'keep', 'New'],
    createdAt: 100
  })
  const ruleDisabled = createBookmarkRoutingRule({
    id: 'rule-disabled',
    enabled: false,
    name: 'Disabled',
    field: 'domain',
    operator: 'equals',
    pattern: 'gitlab.com',
    targetFolderPath: '',
    addTags: ['legacy', 'OLD'],
    createdAt: 200
  })
  const ruleUntouched = createBookmarkRoutingRule({
    id: 'rule-untouched',
    enabled: true,
    name: 'Docs',
    field: 'domain',
    operator: 'equals',
    pattern: 'docs.example.com',
    targetFolderPath: '',
    addTags: ['new'],
    createdAt: 300
  })

  const renamed = planBookmarkRoutingRulesTagRename(
    [ruleFolder, ruleDisabled, ruleUntouched],
    'old',
    'new'
  )
  assert.equal(renamed.updatedRuleCount, 2)
  assert.equal(renamed.removedRuleCount, 0)
  assert.deepEqual(renamed.updatedRuleIds, ['rule-folder', 'rule-disabled'])
  assert.deepEqual(renamed.rules[0].addTags, ['new', 'keep'])
  assert.deepEqual(renamed.rules[1].addTags, ['legacy', 'new'])
  assert.deepEqual(renamed.rules[2].addTags, ['new'])

  const caseOnly = planBookmarkRoutingRulesTagRename([ruleUntouched], 'new', 'New')
  assert.equal(caseOnly.updatedRuleCount, 1)
  assert.deepEqual(caseOnly.rules[0].addTags, ['New'])

  const merged = planBookmarkRoutingRulesTagMerge(
    [ruleFolder, ruleDisabled, ruleUntouched],
    ['old', 'legacy'],
    'Unified'
  )
  assert.equal(merged.updatedRuleCount, 2)
  assert.deepEqual(merged.rules[0].addTags, ['Unified', 'keep', 'New'])
  assert.deepEqual(merged.rules[1].addTags, ['Unified'])
  assert.deepEqual(merged.rules[2].addTags, ['new'])
})

test('syncBookmarkRoutingRulesForTagRename/Delete and undoBookmarkRoutingRulesTagPatch preserve new rules and skip externally modified rules', async () => {
  const mock = installDomainRulesChromeStorageMock()
  try {
    const folderRule = createBookmarkRoutingRule({
      id: 'rule-folder',
      enabled: true,
      name: 'GitHub',
      field: 'domain',
      operator: 'equals',
      pattern: 'github.com',
      targetFolderPath: '书签栏 / 开发',
      addTags: ['old'],
      createdAt: 100
    })
    const pureTagRule = createBookmarkRoutingRule({
      id: 'rule-only-tag',
      enabled: true,
      name: 'OnlyTag',
      field: 'domain',
      operator: 'equals',
      pattern: 'only.example.com',
      targetFolderPath: '',
      addTags: ['only-tag'],
      createdAt: 200
    })
    const mixedPureTagRule = createBookmarkRoutingRule({
      id: 'rule-mixed-tag',
      enabled: true,
      name: 'Mixed',
      field: 'domain',
      operator: 'equals',
      pattern: 'mixed.example.com',
      targetFolderPath: '',
      addTags: ['Only-Tag', 'keep'],
      createdAt: 300
    })

    await saveBookmarkRoutingRules([folderRule, pureTagRule, mixedPureTagRule])
    const setsBeforeNoOp = mock.getSetCallCount()

    // No-op rename or generic target must perform zero storage writes.
    const noOpResult = await syncBookmarkRoutingRulesForTagRename('missing', 'new')
    assert.equal(noOpResult.affectedRuleCount, 0)
    assert.equal(mock.getSetCallCount(), setsBeforeNoOp)

    const genericTargetResult = await syncBookmarkRoutingRulesForTagRename('old', '网站')
    assert.equal(genericTargetResult.affectedRuleCount, 0)
    assert.equal(mock.getSetCallCount(), setsBeforeNoOp)

    // Rename 'old' -> 'new'
    const renameSync = await syncBookmarkRoutingRulesForTagRename('old', 'new')
    assert.equal(renameSync.updatedRuleCount, 1)
    assert.equal(renameSync.removedRuleCount, 0)
    assert.deepEqual((await loadBookmarkRoutingRules())[0].addTags, ['new'])

    // Delete 'only-tag': removes empty pure-tag rule, updates mixed pure-tag rule.
    const deleteSync = await syncBookmarkRoutingRulesForTagDelete('only-tag')
    assert.equal(deleteSync.updatedRuleCount, 1)
    assert.equal(deleteSync.removedRuleCount, 1)
    assert.deepEqual(deleteSync.removedRuleIds, ['rule-only-tag'])
    assert.deepEqual(deleteSync.updatedRuleIds, ['rule-mixed-tag'])
    assert.deepEqual(
      (await loadBookmarkRoutingRules()).map((rule) => ({ id: rule.id, addTags: rule.addTags })),
      [
        { id: 'rule-folder', addTags: ['new'] },
        { id: 'rule-mixed-tag', addTags: ['keep'] }
      ]
    )

    // User creates a new rule before clicking Undo.
    const addedLater = createBookmarkRoutingRule({
      id: 'rule-added-later',
      enabled: true,
      name: 'Added Later',
      field: 'domain',
      operator: 'equals',
      pattern: 'later.example.com',
      targetFolderPath: '书签栏 / 稍后',
      addTags: ['later'],
      createdAt: 400
    })
    await mutateBookmarkRoutingRules((current) => [...current, addedLater])

    // Undo delete: restores both removed pure-tag rule at original index and mixed rule, preserving addedLater.
    const undoDelete = await undoBookmarkRoutingRulesTagPatch(deleteSync.undoPatch)
    assert.equal(undoDelete.restoredRuleCount, 2)
    assert.equal(undoDelete.skippedRuleCount, 0)
    assert.deepEqual(
      (await loadBookmarkRoutingRules()).map((rule) => ({ id: rule.id, addTags: rule.addTags })),
      [
        { id: 'rule-folder', addTags: ['new'] },
        { id: 'rule-only-tag', addTags: ['only-tag'] },
        { id: 'rule-mixed-tag', addTags: ['Only-Tag', 'keep'] },
        { id: 'rule-added-later', addTags: ['later'] }
      ]
    )

    // Second undo of same patch skips both entries with zero writes.
    const setsBeforeDupUndo = mock.getSetCallCount()
    const dupUndo = await undoBookmarkRoutingRulesTagPatch(deleteSync.undoPatch)
    assert.equal(dupUndo.restoredRuleCount, 0)
    assert.equal(dupUndo.skippedRuleCount, 2)
    assert.equal(mock.getSetCallCount(), setsBeforeDupUndo)

    // Externally edit rule-folder before undoing renameSync: undo must skip without clobbering external edit.
    await mutateBookmarkRoutingRules((current) =>
      current.map((rule) =>
        rule.id === 'rule-folder' ? { ...rule, addTags: ['new', 'manual-extra'] } : rule
      )
    )
    const skippedRenameUndo = await undoBookmarkRoutingRulesTagPatch(renameSync.undoPatch)
    assert.equal(skippedRenameUndo.restoredRuleCount, 0)
    assert.equal(skippedRenameUndo.skippedRuleCount, 1)
    assert.deepEqual(
      (await loadBookmarkRoutingRules()).find((rule) => rule.id === 'rule-folder')?.addTags,
      ['new', 'manual-extra']
    )

    // Simulated storage write failure propagates error cleanly.
    mock.failNextSet(new Error('模拟规则存储写满'))
    await assert.rejects(
      () => syncBookmarkRoutingRulesForTagMerge(['only-tag'], 'merged'),
      /模拟规则存储写满/
    )

    const purePlanDelete = planBookmarkRoutingRulesTagDelete(
      [folderRule],
      'old'
    )
    assert.equal(purePlanDelete.updatedRuleCount, 1)
    assert.equal(purePlanDelete.removedRuleCount, 0)
    assert.deepEqual(purePlanDelete.rules[0].addTags, [])
  } finally {
    mock.restore()
  }
})

test('undoBookmarkRoutingRulesTagPatch preserves rule priority when new rules are prepended and rejects unavailable storage', async () => {
  const mock = installDomainRulesChromeStorageMock()
  try {
    const ruleA = createBookmarkRoutingRule({
      id: 'rule-a',
      enabled: true,
      name: 'Higher Priority A',
      field: 'domain',
      operator: 'equals',
      pattern: 'same.example.com',
      targetFolderPath: '书签栏 / A',
      addTags: ['keep-a'],
      createdAt: 100
    })
    const ruleB = createBookmarkRoutingRule({
      id: 'rule-b',
      enabled: true,
      name: 'Lower Priority B',
      field: 'domain',
      operator: 'equals',
      pattern: 'same.example.com',
      targetFolderPath: '',
      addTags: ['only-tag'],
      createdAt: 200
    })
    const ruleC = createBookmarkRoutingRule({
      id: 'rule-c',
      enabled: true,
      name: 'Prepended Unrelated C',
      field: 'domain',
      operator: 'equals',
      pattern: 'other.example.com',
      targetFolderPath: '书签栏 / C',
      addTags: ['other'],
      createdAt: 300
    })

    await saveBookmarkRoutingRules([ruleA, ruleB])
    assert.deepEqual(
      collectRoutingRuleTagCounts([ruleA, ruleB]).map((item) => item.tag),
      ['keep-a', 'only-tag']
    )

    // Delete B, then prepend C at index 0 (DomainRulesSection real insertion order).
    const deleteB = await syncBookmarkRoutingRulesForTagDelete('only-tag')
    assert.equal(deleteB.removedRuleCount, 1)
    await mutateBookmarkRoutingRules((current) => [ruleC, ...current])

    // Undo B must restore [C, A, B] so A still outranks B for same.example.com.
    const undoB = await undoBookmarkRoutingRulesTagPatch(deleteB.undoPatch)
    assert.equal(undoB.restoredRuleCount, 1)
    const afterUndoB = await loadBookmarkRoutingRules()
    assert.deepEqual(
      afterUndoB.map((rule) => rule.id),
      ['rule-c', 'rule-a', 'rule-b']
    )
    assert.equal(
      matchFirstBookmarkRoutingRule(afterUndoB, { url: 'https://same.example.com/page' })?.id,
      'rule-a'
    )

    // Also test deleting head rule when another rule is prepended later.
    await saveBookmarkRoutingRules([ruleB, ruleA])
    const deleteHead = await syncBookmarkRoutingRulesForTagDelete('only-tag')
    await mutateBookmarkRoutingRules((current) => [ruleC, ...current])
    await undoBookmarkRoutingRulesTagPatch(deleteHead.undoPatch)
    assert.deepEqual(
      (await loadBookmarkRoutingRules()).map((rule) => rule.id),
      ['rule-c', 'rule-b', 'rule-a']
    )

    // When chrome.storage.local.set becomes unavailable, both sync and undo must throw (never silently return 0).
    const renamePatch = (await syncBookmarkRoutingRulesForTagRename('keep-a', 'keep-a2')).undoPatch
    const localStorage = (globalThis as unknown as { chrome: { storage: { local: Record<string, unknown> } } }).chrome.storage.local
    const origSet = localStorage.set
    localStorage.set = undefined
    try {
      await assert.rejects(
        () => syncBookmarkRoutingRulesForTagRename('keep-a2', 'keep-a3'),
        /无法访问扩展本地存储/
      )
      await assert.rejects(
        () => undoBookmarkRoutingRulesTagPatch(renamePatch),
        /无法访问扩展本地存储/
      )
      // Read-only loadBookmarkRoutingRules still works while get is present.
      assert.equal((await loadBookmarkRoutingRules()).length, 3)
    } finally {
      localStorage.set = origSet
    }
  } finally {
    mock.restore()
  }
})

test('areEnabledRoutingRulesEqual ignores disabled rules and detects enabled rule changes or reorders', () => {
  const r1 = createBookmarkRoutingRule({
    id: 'r1', enabled: true, name: 'R1', field: 'domain', operator: 'equals',
    pattern: 'a.example.com', targetFolderPath: '书签栏 / A', addTags: ['t1'], createdAt: 10
  })
  const r2 = createBookmarkRoutingRule({
    id: 'r2', enabled: true, name: 'R2', field: 'domain', operator: 'equals',
    pattern: 'b.example.com', targetFolderPath: '', addTags: ['t2'], createdAt: 20
  })
  const disabled = createBookmarkRoutingRule({
    id: 'r3', enabled: false, name: 'R3', field: 'domain', operator: 'equals',
    pattern: 'c.example.com', targetFolderPath: '', addTags: ['t3'], createdAt: 30
  })

  assert.equal(areEnabledRoutingRulesEqual([r1, r2], [r1, disabled, r2]), true)
  assert.equal(areAllRoutingRulesEqual([r1, disabled], [r1, disabled]), true)
  assert.equal(areAllRoutingRulesEqual([r1, disabled], [r1, { ...disabled, addTags: ['t3-new'] }]), false)
  assert.equal(areEnabledRoutingRulesEqual([r1, r2], [r2, r1]), false)
  assert.equal(areEnabledRoutingRulesEqual([r1, r2], [r1, { ...r2, addTags: ['t2-new'] }]), false)
  assert.equal(areEnabledRoutingRulesEqual([r1], []), false)
})

test('tag governance epoch advances monotonically across bumps, rule sync/undo, and storage write failures', async () => {
  const mock = installDomainRulesChromeStorageMock()
  try {
    const readStoredEpoch = async () => (await getLocalStorage<Record<string, unknown>>(BOOKMARK_TAG_GOVERNANCE_EPOCH_STORAGE_KEY))[BOOKMARK_TAG_GOVERNANCE_EPOCH_STORAGE_KEY]
    const startEpoch = await readTagGovernanceEpoch()
    const bumped1 = await bumpTagGovernanceEpoch()
    assert.equal(bumped1, startEpoch + 1)
    assert.equal(await readStoredEpoch(), bumped1)

    // Storage write failure during bumpTagGovernanceEpoch logs warning, does not throw, and still advances in-memory epoch.
    const origWarn = console.warn
    const warnings: unknown[][] = []
    console.warn = (...args: unknown[]) => { warnings.push(args) }
    try {
      mock.failNextSet(new Error('quota-full'))
      const bumped2 = await bumpTagGovernanceEpoch()
      assert.equal(bumped2, bumped1 + 1)
      assert.equal(await readTagGovernanceEpoch(), bumped2)
      assert.equal(warnings.length, 1)
    } finally {
      console.warn = origWarn
    }

    // Rule sync advances epoch atomically when rules change, and keeps epoch steady when no rule is affected.
    const rule = createBookmarkRoutingRule({
      id: 'epoch-rule', enabled: false, name: 'Disabled', field: 'domain', operator: 'equals',
      pattern: 'epoch.example.com', targetFolderPath: '', addTags: ['old'], createdAt: 100
    })
    await saveBookmarkRoutingRules([rule])
    const beforeNoop = await readTagGovernanceEpoch()
    const noopSync = await syncBookmarkRoutingRulesForTagRename('missing', 'other')
    assert.equal(noopSync.affectedRuleCount, 0)
    assert.equal(await readTagGovernanceEpoch(), beforeNoop)

    const renameSync = await syncBookmarkRoutingRulesForTagRename('old', 'temp')
    assert.equal(renameSync.affectedRuleCount, 1)
    const afterRename = await readTagGovernanceEpoch()
    assert.equal(afterRename, beforeNoop + 1)
    assert.equal(await readStoredEpoch(), afterRename)

    // ABA undo restores rules to exact original value while strictly advancing epoch again.
    const undoRes = await undoBookmarkRoutingRulesTagPatch(renameSync.undoPatch)
    assert.equal(undoRes.restoredRuleCount, 1)
    const afterUndo = await readTagGovernanceEpoch()
    assert.equal(afterUndo, afterRename + 1)
    assert.equal(await readStoredEpoch(), afterUndo)
  } finally {
    mock.restore()
  }
})
