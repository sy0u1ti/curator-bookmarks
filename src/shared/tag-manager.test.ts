import assert from 'node:assert/strict'
import { test } from 'node:test'
import { IDBFactory } from 'fake-indexeddb'
import {
  __resetBookmarkTagRepositoryForTest,
  createEmptyBookmarkTagIndex,
  loadBookmarkTagIndex,
  normalizeBookmarkTagRecord,
  saveBookmarkTagIndex,
  saveManualBookmarkTags,
  upsertBookmarkTagRecords,
  type BookmarkTagIndex,
  type BookmarkTagRecord
} from './bookmark-tags.js'
import { matchesParsedSearchQuery, parseSearchQuery } from './search-query.js'
import {
  buildTagInventory,
  buildTagSearchQuery,
  deleteTagAcrossLibrary,
  mergeTagsAcrossLibrary,
  normalizeManagedTag,
  planTagDelete,
  planTagMerge,
  planTagRename,
  renameTagAcrossLibrary,
  restoreTagIndexMutation,
  syncBookmarkTagRecordUrls,
  undoTagMutationPatch,
  validateManagedTargetTag
} from './tag-manager.js'
import {
  createBookmarkRoutingRule,
  loadBookmarkRoutingRules,
  saveBookmarkRoutingRules,
  syncBookmarkRoutingRulesForTagDelete,
  syncBookmarkRoutingRulesForTagMerge,
  syncBookmarkRoutingRulesForTagRename,
  undoBookmarkRoutingRulesTagPatch,
  withTagGovernanceLock
} from './domain-rules.js'
import { applyAutoRoutingForBookmark } from '../service-worker/auto-routing.js'

function buildRecord(
  bookmarkId: string,
  url: string,
  overrides: Partial<BookmarkTagRecord> = {}
): BookmarkTagRecord {
  const record = normalizeBookmarkTagRecord({
    bookmarkId,
    url,
    title: `Title ${bookmarkId}`,
    path: '书签栏 / 开发',
    tags: [],
    topics: [],
    source: 'auto_analyze',
    generatedAt: 100,
    updatedAt: 100,
    ...overrides
  })
  assert.ok(record)
  return record
}

function buildIndex(records: BookmarkTagRecord[]): BookmarkTagIndex {
  const recordMap: Record<string, BookmarkTagRecord> = {}
  for (const record of records) {
    recordMap[record.bookmarkId] = record
  }
  return {
    version: 1,
    updatedAt: 100,
    records: recordMap
  }
}

function installStorageMock() {
  const store: Record<string, unknown> = {}
  const globalRecord = globalThis as unknown as {
    chrome?: unknown
    indexedDB?: IDBFactory
  }
  const previousChrome = globalRecord.chrome
  const previousIndexedDb = globalRecord.indexedDB

  globalRecord.indexedDB = new IDBFactory()
  globalRecord.chrome = {
    runtime: { lastError: undefined },
    storage: {
      local: {
        get(keys: string[] | string | null, callback: (items: Record<string, unknown>) => void) {
          if (!keys) {
            callback({ ...store })
            return
          }
          const keyList = Array.isArray(keys) ? keys : [keys]
          const result: Record<string, unknown> = {}
          for (const key of keyList) {
            if (key in store) {
              result[key] = store[key]
            }
          }
          callback(result)
        },
        set(items: Record<string, unknown>, callback?: () => void) {
          Object.assign(store, items)
          callback?.()
        },
        remove(keys: string[] | string, callback?: () => void) {
          const keyList = Array.isArray(keys) ? keys : [keys]
          for (const key of keyList) {
            delete store[key]
          }
          callback?.()
        }
      }
    }
  }
  __resetBookmarkTagRepositoryForTest()

  return () => {
    __resetBookmarkTagRepositoryForTest()
    globalRecord.chrome = previousChrome
    globalRecord.indexedDB = previousIndexedDb
  }
}

test('buildTagInventory aligns with effective bookmark tags, excludes topics, and respects manual tag shadowing', () => {
  const index = buildIndex([
    buildRecord('bm-1', 'https://react.dev/', {
      manualTags: ['Frontend', 'React'],
      tags: ['frontend', 'UI'],
      topics: ['Web Dev', '这是一个超过二十四个字符的主题标签不应出现在标签管理清单']
    }),
    buildRecord('bm-2', 'https://vuejs.org/', {
      tags: ['frontend', 'Vue'],
      topics: ['Web Dev']
    }),
    buildRecord('bm-3', 'https://topics-only.example/', {
      tags: [],
      topics: ['Only Topic']
    }),
    buildRecord('bm-orphan', 'https://removed.example/', {
      manualTags: ['OrphanTag']
    })
  ])

  const inventory = buildTagInventory(index, new Set(['bm-1', 'bm-2', 'bm-3']))

  assert.equal(inventory.find((item) => item.tag === 'OrphanTag'), undefined)
  assert.equal(inventory.find((item) => item.tag === 'UI'), undefined)
  assert.equal(inventory.find((item) => item.tag === 'Web Dev'), undefined)
  assert.equal(inventory.find((item) => item.tag === 'Only Topic'), undefined)

  const frontendItem = inventory.find((item) => item.tag === 'Frontend')
  assert.deepEqual(frontendItem, {
    tag: 'Frontend',
    totalCount: 2,
    manualCount: 1,
    aiCount: 1,
    bookmarkIds: ['bm-1', 'bm-2']
  })

  const vueItem = inventory.find((item) => item.tag === 'Vue')
  assert.deepEqual(vueItem, {
    tag: 'Vue',
    totalCount: 1,
    manualCount: 0,
    aiCount: 1,
    bookmarkIds: ['bm-2']
  })

  assert.equal(inventory.length, 3)
  assert.equal(inventory[0].totalCount, 2)
  assert.equal(inventory[0].tag, 'Frontend')
})

test('buildTagSearchQuery quotes spaces, CJK punctuation, and quotes so queries round-trip through search parsing', () => {
  assert.equal(buildTagSearchQuery('React'), 'tag:React')
  assert.equal(buildTagSearchQuery('Web Dev'), 'tag:"Web Dev"')
  assert.equal(buildTagSearchQuery('前端、工具'), 'tag:"前端、工具"')
  assert.equal(buildTagSearchQuery('say "hi"'), 'tag:\'say "hi"\'')
  assert.equal(buildTagSearchQuery("O'Reilly"), 'tag:"O\'Reilly"')
  assert.equal(buildTagSearchQuery('a "b" \'c\''), 'tag:“a "b" \'c\'”')
  assert.equal(buildTagSearchQuery(''), '')

  const sampleTags = [
    'React',
    'Web Dev',
    '前端、工具',
    '笔记；归档',
    'say "hi"',
    "O'Reilly",
    'a "b" \'c\'',
    '“重点”'
  ]

  for (const tag of sampleTags) {
    const query = buildTagSearchQuery(tag)
    const parsed = parseSearchQuery(query)
    assert.deepEqual(parsed.textTerms, [], `Expected no leaked text terms for ${tag} (${query})`)
    assert.deepEqual(parsed.tagFilters, [tag.toLowerCase()], `Expected exact tag filter for ${tag}`)
    assert.equal(
      matchesParsedSearchQuery(parsed, {
        searchText: 'example bookmark',
        tags: [tag]
      }),
      true,
      `Expected search match for ${tag} via ${query}`
    )
  }
})

test('planTagRename normalizes tag names, prevents no-op, deduplicates, and updates manual tags and AI topics', () => {
  const index = buildIndex([
    buildRecord('bm-1', 'https://a.example/', {
      manualTags: ['JS', 'TypeScript'],
      tags: ['js', 'Tools'],
      topics: ['JS', 'Web']
    }),
    buildRecord('bm-2', 'https://b.example/', {
      manualTags: ['JavaScript', 'JS'],
      tags: ['JavaScript'],
      topics: ['JavaScript', 'js']
    })
  ])

  const noOpPlan = planTagRename(index, 'JS', '  #JS  ', 500)
  assert.deepEqual(noOpPlan.affectedBookmarkIds, [])
  assert.equal(noOpPlan.mergedIntoExisting, false)

  const renamePlan = planTagRename(index, '  js  ', '#JavaScript', 500)
  assert.equal(renamePlan.normalizedSource, 'js')
  assert.equal(renamePlan.normalizedTarget, 'JavaScript')
  assert.equal(renamePlan.mergedIntoExisting, true)
  assert.deepEqual(renamePlan.affectedBookmarkIds.sort(), ['bm-1', 'bm-2'])

  assert.deepEqual(renamePlan.nextIndex.records['bm-1'].manualTags, ['JavaScript', 'TypeScript'])
  assert.deepEqual(renamePlan.nextIndex.records['bm-1'].tags, ['JavaScript', 'Tools'])
  assert.deepEqual(renamePlan.nextIndex.records['bm-1'].topics, ['JavaScript', 'Web'])
  assert.deepEqual(renamePlan.nextIndex.records['bm-2'].manualTags, ['JavaScript'])
  assert.deepEqual(renamePlan.nextIndex.records['bm-2'].topics, ['JavaScript'])
  assert.deepEqual(index.records['bm-1'].manualTags, ['JS', 'TypeScript'])
})

test('planTagRename handles case-only rename and rejects generic or invalid target tags', () => {
  const index = buildIndex([
    buildRecord('bm-case', 'https://react.dev/', {
      manualTags: ['react'],
      tags: ['react'],
      topics: ['react']
    })
  ])

  const caseRename = planTagRename(index, 'react', 'React', 520)
  assert.deepEqual(caseRename.affectedBookmarkIds, ['bm-case'])
  assert.equal(caseRename.mergedIntoExisting, false)
  assert.deepEqual(caseRename.nextIndex.records['bm-case'].manualTags, ['React'])
  assert.deepEqual(caseRename.nextIndex.records['bm-case'].tags, ['React'])
  assert.deepEqual(caseRename.nextIndex.records['bm-case'].topics, ['React'])

  const invalidTargetPlan = planTagRename(index, 'react', '未分类', 530)
  assert.equal(invalidTargetPlan.normalizedTarget, '')
  assert.deepEqual(invalidTargetPlan.affectedBookmarkIds, [])
})

test('planTagMerge merges multiple source tags into target cleanly with deduplication', () => {
  const index = buildIndex([
    buildRecord('bm-1', 'https://a.example/', {
      manualTags: ['ML', 'LLM'],
      tags: ['DeepLearning'],
      topics: ['LLM']
    }),
    buildRecord('bm-2', 'https://b.example/', {
      manualTags: ['AI', 'ML'],
      tags: ['AI']
    })
  ])

  const mergePlan = planTagMerge(index, ['ML', 'LLM', 'DeepLearning'], 'AI', 600)
  assert.equal(mergePlan.mergedIntoExisting, true)
  assert.deepEqual(mergePlan.affectedBookmarkIds.sort(), ['bm-1', 'bm-2'])
  assert.deepEqual(mergePlan.nextIndex.records['bm-1'].manualTags, ['AI'])
  assert.deepEqual(mergePlan.nextIndex.records['bm-1'].tags, ['AI'])
  assert.deepEqual(mergePlan.nextIndex.records['bm-1'].topics, ['AI'])
  assert.deepEqual(mergePlan.nextIndex.records['bm-2'].manualTags, ['AI'])
})

test('planTagDelete removes tags while preserving notes and other metadata', () => {
  const index = buildIndex([
    buildRecord('bm-with-notes', 'https://notes.example/', {
      manualTags: ['TempTag'],
      tags: ['TempTag'],
      topics: ['TempTag'],
      notes: '必须保留的书签笔记'
    }),
    buildRecord('bm-only-tag', 'https://only-tag.example/', {
      manualTags: ['TempTag'],
      tags: [],
      topics: []
    }),
    buildRecord('bm-mixed', 'https://mixed.example/', {
      manualTags: ['TempTag', 'KeepMe'],
      tags: ['OtherAi'],
      topics: ['TempTag', 'KeepTopic']
    })
  ])

  const deletePlan = planTagDelete(index, 'TempTag', 700)
  assert.deepEqual(deletePlan.affectedBookmarkIds.sort(), ['bm-mixed', 'bm-only-tag', 'bm-with-notes'])

  const preservedNotesRecord = deletePlan.nextIndex.records['bm-with-notes']
  assert.ok(preservedNotesRecord)
  assert.equal(preservedNotesRecord.notes, '必须保留的书签笔记')
  assert.equal(preservedNotesRecord.manualTags, undefined)
  assert.deepEqual(preservedNotesRecord.tags, [])
  assert.deepEqual(preservedNotesRecord.topics, [])

  assert.equal(deletePlan.nextIndex.records['bm-only-tag'], undefined)

  const mixedRecord = deletePlan.nextIndex.records['bm-mixed']
  assert.ok(mixedRecord)
  assert.deepEqual(mixedRecord.manualTags, ['KeepMe'])
  assert.deepEqual(mixedRecord.tags, ['OtherAi'])
  assert.deepEqual(mixedRecord.topics, ['KeepTopic'])
})

test('storage-backed rename, merge, delete, and undo restore snapshots accurately', async () => {
  const restoreEnvironment = installStorageMock()
  try {
    const initialIndex = buildIndex([
      buildRecord('bm-1', 'https://one.example/', {
        manualTags: ['OldTag'],
        tags: ['OldTag'],
        notes: '保留笔记'
      }),
      buildRecord('bm-2', 'https://two.example/', {
        manualTags: ['AltTag'],
        topics: ['AltTag']
      })
    ])
    await saveBookmarkTagIndex(initialIndex, { updatedAt: 200 })

    const renameResult = await renameTagAcrossLibrary('OldTag', 'UnifiedTag', { now: 300 })
    assert.equal(renameResult.affectedCount, 1)
    const afterRename = await loadBookmarkTagIndex()
    assert.deepEqual(afterRename.records['bm-1'].manualTags, ['UnifiedTag'])

    const mergeResult = await mergeTagsAcrossLibrary(['AltTag'], 'UnifiedTag', { now: 400 })
    assert.equal(mergeResult.affectedCount, 1)
    assert.equal(mergeResult.mergedIntoExisting, true)
    const afterMerge = await loadBookmarkTagIndex()
    assert.deepEqual(afterMerge.records['bm-2'].manualTags, ['UnifiedTag'])
    assert.deepEqual(afterMerge.records['bm-2'].topics, ['UnifiedTag'])

    const deleteResult = await deleteTagAcrossLibrary('UnifiedTag', { now: 500 })
    assert.equal(deleteResult.affectedCount, 2)
    const afterDelete = await loadBookmarkTagIndex()
    assert.equal(afterDelete.records['bm-1'].notes, '保留笔记')
    assert.equal(afterDelete.records['bm-1'].manualTags, undefined)
    assert.equal(afterDelete.records['bm-2'], undefined)

    await restoreTagIndexMutation(deleteResult.previousIndex)
    const afterUndo = await loadBookmarkTagIndex()
    assert.deepEqual(afterUndo.records['bm-1'].manualTags, ['UnifiedTag'])
    assert.deepEqual(afterUndo.records['bm-2'].manualTags, ['UnifiedTag'])

    await saveBookmarkTagIndex(createEmptyBookmarkTagIndex(600), { updatedAt: 600 })
    const emptyRename = await renameTagAcrossLibrary('Missing', 'NewTag', { now: 700 })
    assert.equal(emptyRename.affectedCount, 0)
    assert.deepEqual(emptyRename.undoPatch, { records: {} })
  } finally {
    restoreEnvironment()
  }
})

test('validateManagedTargetTag rejects compound split delimiters, over-length tags, and generic terms instead of truncating', async () => {
  const invalidInputs = [
    'UI/UX',
    '前端,后端',
    '前端，后端',
    '设计、产品',
    'dev;ops',
    '开发；测试',
    'foo|bar',
    '第一行\n第二行',
    'a'.repeat(25),
    '一'.repeat(25),
    'React Native Mobile App',
    '未分类',
    '   '
  ]

  for (const invalidInput of invalidInputs) {
    const validation = validateManagedTargetTag(invalidInput)
    assert.equal(validation.valid, false, `Expected invalid target tag: ${JSON.stringify(invalidInput)}`)
    assert.equal(validation.normalizedTag, '')
    assert.ok(validation.error && validation.error.length > 0)
    assert.equal(normalizeManagedTag(invalidInput), '')
  }

  const validInput = validateManagedTargetTag('  #Frontend  ')
  assert.equal(validInput.valid, true)
  assert.equal(validInput.normalizedTag, 'Frontend')
  assert.equal(validInput.error, null)

  const index = buildIndex([
    buildRecord('bm-1', 'https://ui.example/', { manualTags: ['Design'] })
  ])
  const rejectedPlan = planTagRename(index, 'Design', 'UI/UX', 500)
  assert.equal(rejectedPlan.normalizedTarget, '')
  assert.deepEqual(rejectedPlan.affectedBookmarkIds, [])

  const restoreEnvironment = installStorageMock()
  try {
    await saveBookmarkTagIndex(index, { updatedAt: 200 })
    await assert.rejects(() => renameTagAcrossLibrary('Design', 'UI/UX'), /分隔符/)
    await assert.rejects(() => mergeTagsAcrossLibrary(['Design'], 'a'.repeat(25)), /不能超过/)
    const untouched = await loadBookmarkTagIndex()
    assert.deepEqual(untouched.records['bm-1'].manualTags, ['Design'])
  } finally {
    restoreEnvironment()
  }
})

test('atomic tag mutations preserve concurrent writes and stamp strictly monotonic timestamps', async () => {
  const restoreEnvironment = installStorageMock()
  try {
    const initialIndex = buildIndex([
      buildRecord('bm-1', 'https://one.example/', {
        manualTags: ['LegacyTag'],
        updatedAt: 500
      }),
      buildRecord('bm-untouched', 'https://keep.example/', {
        manualTags: ['OtherTag'],
        updatedAt: 500
      })
    ])
    await saveBookmarkTagIndex(initialIndex, { updatedAt: 500 })

    const [renameResult] = await Promise.all([
      renameTagAcrossLibrary('LegacyTag', 'ModernTag', { now: 100 }),
      saveManualBookmarkTags(
        { id: 'bm-concurrent', url: 'https://concurrent.example/', title: 'Concurrent' },
        ['PopupTag'],
        600
      ),
      upsertBookmarkTagRecords([
        buildRecord('bm-ai', 'https://ai.example/', {
          tags: ['AiTag'],
          updatedAt: 610
        })
      ])
    ])

    assert.equal(renameResult.affectedCount, 1)
    assert.ok(renameResult.nextIndex.updatedAt > 500)
    assert.equal(
      renameResult.nextIndex.records['bm-1'].updatedAt,
      renameResult.nextIndex.updatedAt
    )
    assert.deepEqual(Object.keys(renameResult.undoPatch.records), ['bm-1'])

    const finalIndex = await loadBookmarkTagIndex()
    assert.deepEqual(finalIndex.records['bm-1'].manualTags, ['ModernTag'])
    assert.deepEqual(finalIndex.records['bm-untouched'].manualTags, ['OtherTag'])
    assert.deepEqual(finalIndex.records['bm-concurrent'].manualTags, ['PopupTag'])
    assert.deepEqual(finalIndex.records['bm-ai'].tags, ['AiTag'])
  } finally {
    restoreEnvironment()
  }
})

test('undoTagMutationPatch restores untouched records monotonically while skipping externally modified ones', async () => {
  const restoreEnvironment = installStorageMock()
  try {
    const initialIndex = buildIndex([
      buildRecord('bm-1', 'https://one.example/', {
        manualTags: ['OldName'],
        updatedAt: 200
      }),
      buildRecord('bm-2', 'https://two.example/', {
        manualTags: ['OldName'],
        updatedAt: 200
      }),
      buildRecord('bm-untouched', 'https://untouched.example/', {
        manualTags: ['Static'],
        updatedAt: 200
      })
    ])
    await saveBookmarkTagIndex(initialIndex, { updatedAt: 200 })

    const renameResult = await renameTagAcrossLibrary('OldName', 'NewName', { now: 300 })
    assert.deepEqual(Object.keys(renameResult.undoPatch.records).sort(), ['bm-1', 'bm-2'])
    assert.equal(renameResult.undoPatch.records['bm-untouched'], undefined)

    await saveManualBookmarkTags(
      { id: 'bm-2', url: 'https://two.example/', title: 'Two' },
      ['ExternalOverride'],
      400
    )
    await saveManualBookmarkTags(
      { id: 'bm-added', url: 'https://added.example/', title: 'Added' },
      ['BrandNew'],
      410
    )

    const preUndoIndex = await loadBookmarkTagIndex()
    const undoResult = await undoTagMutationPatch(renameResult.undoPatch, { now: 250 })

    assert.equal(undoResult.restoredCount, 1)
    assert.equal(undoResult.skippedCount, 1)
    assert.deepEqual(undoResult.restoredBookmarkIds, ['bm-1'])
    assert.ok(undoResult.index.updatedAt > preUndoIndex.updatedAt)
    assert.equal(undoResult.index.records['bm-1'].updatedAt, undoResult.index.updatedAt)

    const reloadedIndex = await loadBookmarkTagIndex()
    assert.deepEqual(reloadedIndex.records['bm-1'].manualTags, ['OldName'])
    assert.deepEqual(reloadedIndex.records['bm-2'].manualTags, ['ExternalOverride'])
    assert.deepEqual(reloadedIndex.records['bm-added'].manualTags, ['BrandNew'])
    assert.deepEqual(reloadedIndex.records['bm-untouched'].manualTags, ['Static'])

    const deleteOnlyTagResult = await deleteTagAcrossLibrary('OldName', { now: 900 })
    assert.equal(deleteOnlyTagResult.affectedCount, 1)
    assert.equal(deleteOnlyTagResult.undoPatch.records['bm-1'].afterUpdatedAt, 0)
    assert.equal((await loadBookmarkTagIndex()).records['bm-1'], undefined)

    const restoreDeleted = await undoTagMutationPatch(deleteOnlyTagResult.undoPatch, { now: 950 })
    assert.equal(restoreDeleted.restoredCount, 1)
    assert.equal(restoreDeleted.skippedCount, 0)
    assert.deepEqual((await loadBookmarkTagIndex()).records['bm-1'].manualTags, ['OldName'])

    const deleteAgainResult = await deleteTagAcrossLibrary('OldName', { now: 1000 })
    await saveManualBookmarkTags(
      { id: 'bm-1', url: 'https://one.example/', title: 'One' },
      ['RecreatedExternally'],
      1100
    )
    const skippedDeletedUndo = await undoTagMutationPatch(deleteAgainResult.undoPatch, { now: 1200 })
    assert.equal(skippedDeletedUndo.restoredCount, 0)
    assert.equal(skippedDeletedUndo.skippedCount, 1)
    assert.deepEqual((await loadBookmarkTagIndex()).records['bm-1'].manualTags, [
      'RecreatedExternally'
    ])
  } finally {
    restoreEnvironment()
  }
})

test('syncBookmarkTagRecordUrls updates url, normalizedUrl, duplicateKey, and monotonic updatedAt for existing records only', async () => {
  const restoreEnvironment = installStorageMock()
  try {
    const initialIndex = buildIndex([
      buildRecord('bm-1', 'http://old.example.com/docs?utm_source=newsletter&id=42#top', {
        manualTags: ['Docs'],
        notes: '保留说明',
        updatedAt: 500
      })
    ])
    await saveBookmarkTagIndex(initialIndex, { updatedAt: 500 })

    const syncResult = await syncBookmarkTagRecordUrls(
      [
        {
          bookmarkId: 'bm-1',
          url: 'https://new.example.com/docs?id=42&utm_medium=social#section'
        },
        {
          bookmarkId: 'bm-untagged',
          url: 'https://untagged.example.com/'
        }
      ],
      { now: 300 }
    )

    assert.equal(syncResult.updatedCount, 1)
    assert.deepEqual(syncResult.updatedBookmarkIds, ['bm-1'])
    assert.ok(syncResult.index.updatedAt > 500)

    const reloaded = await loadBookmarkTagIndex()
    const updatedRecord = reloaded.records['bm-1']
    assert.ok(updatedRecord)
    assert.equal(updatedRecord.url, 'https://new.example.com/docs?id=42&utm_medium=social#section')
    assert.equal(updatedRecord.normalizedUrl, 'https://new.example.com/docs?id=42')
    assert.equal(updatedRecord.duplicateKey, 'https://new.example.com/docs?id=42')
    assert.equal(updatedRecord.updatedAt, reloaded.updatedAt)
    assert.deepEqual(updatedRecord.manualTags, ['Docs'])
    assert.equal(updatedRecord.notes, '保留说明')
    assert.equal(reloaded.records['bm-untagged'], undefined)

    const noOpSync = await syncBookmarkTagRecordUrls([
      {
        bookmarkId: 'bm-1',
        url: 'https://new.example.com/docs?id=42&utm_medium=social#section'
      }
    ])
    assert.equal(noOpSync.updatedCount, 0)
  } finally {
    restoreEnvironment()
  }
})

test('tag rename, merge, delete, and undo stay synchronized with auto-routing rules and prevent old tag resurrection', async () => {
  const restoreEnvironment = installStorageMock()
  try {
    const initialIndex = buildIndex([
      buildRecord('bm-1', 'https://github.com/curator/app', {
        manualTags: ['old'],
        updatedAt: 100
      }),
      buildRecord('bm-2', 'https://notes.example.com/guide', {
        manualTags: ['only-tag'],
        updatedAt: 100
      })
    ])
    await saveBookmarkTagIndex(initialIndex, { updatedAt: 100 })

    const folderAndTagRule = createBookmarkRoutingRule({
      id: 'rule-github-old',
      enabled: true,
      name: 'GitHub 开发',
      field: 'domain',
      operator: 'equals',
      pattern: 'github.com',
      targetFolderPath: '书签栏 / 开发',
      addTags: ['old'],
      createdAt: 100
    })
    const onlyTagRule = createBookmarkRoutingRule({
      id: 'rule-only-tag',
      enabled: true,
      name: '仅标签规则',
      field: 'domain',
      operator: 'equals',
      pattern: 'notes.example.com',
      targetFolderPath: '',
      addTags: ['only-tag'],
      createdAt: 200
    })
    await saveBookmarkRoutingRules([folderAndTagRule, onlyTagRule])

    // 1. Rename old -> staging, then merge staging -> new.
    const renameBm = await renameTagAcrossLibrary('old', 'staging', { now: 200 })
    const renameRules = await syncBookmarkRoutingRulesForTagRename('old', renameBm.normalizedTarget)
    assert.equal(renameBm.affectedCount, 1)
    assert.equal(renameRules.updatedRuleCount, 1)
    assert.deepEqual((await loadBookmarkRoutingRules())[0].addTags, ['staging'])

    const mergeBm = await mergeTagsAcrossLibrary(['staging'], 'new', { now: 300 })
    const mergeRules = await syncBookmarkRoutingRulesForTagMerge(['staging'], mergeBm.normalizedTarget)
    assert.equal(mergeBm.affectedCount, 1)
    assert.equal(mergeRules.updatedRuleCount, 1)
    assert.deepEqual((await loadBookmarkRoutingRules())[0].addTags, ['new'])

    // 2. Newly created matching bookmark runs auto-routing and only receives ['new'], never 'old'.
    const routedBookmark = {
      id: 'bm-new-github',
      parentId: '1',
      title: 'Curator Repo',
      url: 'https://github.com/curator/new-repo'
    }
    const routeResult = await applyAutoRoutingForBookmark(routedBookmark, {
      getTree: async () => [
        {
          id: '0',
          title: '',
          children: [
            {
              id: '1',
              parentId: '0',
              title: '书签栏',
              children: [{ id: '10', parentId: '1', title: '开发', children: [] }]
            }
          ]
        }
      ],
      moveBookmark: async () => {},
      getInboxFolderIds: async () => [],
      getInboxFolderTitles: async () => []
    })
    assert.equal(routeResult.applied, true)
    assert.deepEqual(routeResult.appliedTags, ['new'])
    const indexAfterRoute = await loadBookmarkTagIndex()
    assert.deepEqual(indexAfterRoute.records['bm-new-github']?.manualTags, ['new'])

    // 3. Delete only-tag removes pure-tag rule, then Undo restores both bookmark tag and rule while keeping new rules.
    const deleteBm = await deleteTagAcrossLibrary('only-tag', { now: 400 })
    const deleteRules = await syncBookmarkRoutingRulesForTagDelete('only-tag')
    assert.equal(deleteBm.affectedCount, 1)
    assert.equal(deleteRules.removedRuleCount, 1)
    assert.equal((await loadBookmarkRoutingRules()).some((rule) => rule.id === 'rule-only-tag'), false)

    const extraRule = createBookmarkRoutingRule({
      id: 'rule-extra',
      enabled: true,
      name: 'Extra',
      field: 'domain',
      operator: 'equals',
      pattern: 'extra.example.com',
      targetFolderPath: '书签栏 / 额外',
      addTags: ['extra'],
      createdAt: 500
    })
    await saveBookmarkRoutingRules([...(await loadBookmarkRoutingRules()), extraRule])

    const undoBm = await undoTagMutationPatch(deleteBm.undoPatch, { now: 600 })
    const undoRules = await undoBookmarkRoutingRulesTagPatch(deleteRules.undoPatch)
    assert.equal(undoBm.restoredCount, 1)
    assert.equal(undoRules.restoredRuleCount, 1)
    assert.deepEqual((await loadBookmarkTagIndex()).records['bm-2']?.manualTags, ['only-tag'])
    assert.deepEqual(
      (await loadBookmarkRoutingRules()).map((rule) => rule.id),
      ['rule-github-old', 'rule-only-tag', 'rule-extra']
    )
  } finally {
    restoreEnvironment()
  }
})

test('withTagGovernanceLock serializes concurrent multi-panel renames old->middle and middle->final without rule drift', async () => {
  const restoreEnvironment = installStorageMock()
  try {
    await saveBookmarkTagIndex(
      buildIndex([
        buildRecord('bm-race', 'https://github.com/curator/race', {
          manualTags: ['old'],
          updatedAt: 100
        })
      ]),
      { updatedAt: 100 }
    )
    await saveBookmarkRoutingRules([
      createBookmarkRoutingRule({
        id: 'rule-race',
        enabled: true,
        name: 'GitHub Race',
        field: 'domain',
        operator: 'equals',
        pattern: 'github.com',
        targetFolderPath: '书签栏 / 开发',
        addTags: ['old'],
        createdAt: 100
      })
    ])

    // Panel A starts old -> middle and delays before its routing-rule sync finishes.
    let releasePanelARuleSync!: () => void
    let panelABookmarkDone!: () => void
    const panelABookmarkCommitted = new Promise<void>((resolve) => { panelABookmarkDone = resolve })
    const panelARuleGate = new Promise<void>((resolve) => { releasePanelARuleSync = resolve })

    const panelA = withTagGovernanceLock(async () => {
      const bm = await renameTagAcrossLibrary('old', 'middle', { now: 200 })
      panelABookmarkDone()
      await panelARuleGate
      const rules = await syncBookmarkRoutingRulesForTagRename('old', bm.normalizedTarget)
      return { bm, rules }
    })

    await panelABookmarkCommitted
    // Panel B sees 'middle' in bookmarks and triggers middle -> final while A is still syncing rules.
    const panelB = withTagGovernanceLock(async () => {
      const bm = await renameTagAcrossLibrary('middle', 'final', { now: 300 })
      const rules = await syncBookmarkRoutingRulesForTagRename('middle', bm.normalizedTarget)
      return { bm, rules }
    })

    releasePanelARuleSync()
    const [resA, resB] = await Promise.all([panelA, panelB])
    assert.equal(resA.bm.affectedCount, 1)
    assert.equal(resA.rules.updatedRuleCount, 1)
    assert.equal(resB.bm.affectedCount, 1)
    assert.equal(resB.rules.updatedRuleCount, 1)

    // Both bookmarks and routing rules converge on ['final'], never ['middle'].
    assert.deepEqual((await loadBookmarkTagIndex()).records['bm-race']?.manualTags, ['final'])
    assert.deepEqual((await loadBookmarkRoutingRules())[0]?.addTags, ['final'])

    const routedAfter = await applyAutoRoutingForBookmark(
      { id: 'bm-after', parentId: '1', title: 'After Race', url: 'https://github.com/curator/after' },
      {
        getTree: async () => [{ id: '0', title: '', children: [{ id: '1', parentId: '0', title: '书签栏', children: [{ id: '10', parentId: '1', title: '开发', children: [] }] }] }],
        moveBookmark: async () => {},
        getInboxFolderIds: async () => [],
        getInboxFolderTitles: async () => []
      }
    )
    assert.deepEqual(routedAfter.appliedTags, ['final'])
    assert.deepEqual((await loadBookmarkTagIndex()).records['bm-after']?.manualTags, ['final'])
  } finally {
    restoreEnvironment()
  }
})

test('backup snapshot taken inside withTagGovernanceLock captures consistent post-lock state across concurrent renames', async () => {
  const restoreEnvironment = installStorageMock()
  try {
    await saveBookmarkTagIndex(
      buildIndex([
        buildRecord('bm-snap', 'https://github.com/curator/snap', {
          manualTags: ['old'],
          updatedAt: 100
        })
      ]),
      { updatedAt: 100 }
    )
    await saveBookmarkRoutingRules([
      createBookmarkRoutingRule({
        id: 'rule-snap', enabled: true, name: 'Snap', field: 'domain', operator: 'equals',
        pattern: 'github.com', targetFolderPath: '书签栏 / 开发', addTags: ['old'], createdAt: 100
      })
    ])

    let panelABookmarkDone!: () => void
    let releasePanelARule!: () => void
    const bmCommitted = new Promise<void>((r) => { panelABookmarkDone = r })
    const ruleGate = new Promise<void>((r) => { releasePanelARule = r })
    let panelBBackupSnapshot: { bookmarkTags: string[]; ruleTags: string[] } | null = null

    const panelA = withTagGovernanceLock(async () => {
      const bm = await renameTagAcrossLibrary('old', 'middle', { now: 200 })
      panelABookmarkDone()
      await ruleGate
      await syncBookmarkRoutingRulesForTagRename('old', bm.normalizedTarget)
    })

    await bmCommitted
    const panelB = withTagGovernanceLock(async () => {
      // Snapshot taken right before Panel B mutates must see BOTH bookmarks and rules at ['middle'], never ['old'].
      const idx = await loadBookmarkTagIndex()
      const rules = await loadBookmarkRoutingRules()
      panelBBackupSnapshot = {
        bookmarkTags: [...(idx.records['bm-snap']?.manualTags || [])],
        ruleTags: [...(rules[0]?.addTags || [])]
      }
      const bm = await renameTagAcrossLibrary('middle', 'final', { now: 300 })
      await syncBookmarkRoutingRulesForTagRename('middle', bm.normalizedTarget)
    })

    releasePanelARule()
    await Promise.all([panelA, panelB])

    assert.deepEqual(panelBBackupSnapshot, {
      bookmarkTags: ['middle'],
      ruleTags: ['middle']
    })
    assert.deepEqual((await loadBookmarkTagIndex()).records['bm-snap']?.manualTags, ['final'])
    assert.deepEqual((await loadBookmarkRoutingRules())[0]?.addTags, ['final'])
  } finally {
    restoreEnvironment()
  }
})
