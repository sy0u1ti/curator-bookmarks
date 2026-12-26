import assert from 'node:assert/strict'
import { test } from 'node:test'
import { IDBFactory } from 'fake-indexeddb'
import { setCuratorDataDbFailureForTest } from './repositories/curator-data-db.js'
import { withLocalStorageTransaction } from './storage.js'
import {
  __resetBookmarkTagRepositoryForTest,
  BOOKMARK_TAG_NOTES_LIMIT,
  BOOKMARK_TAG_TAGS_LIMIT,
  addManualTagsToBookmarks,
  addManualTagsToBookmarksDetailed,
  appendBookmarkNotes,
  backfillMissingBookmarkMetadata,
  previewMissingBookmarkMetadataBackfill,
  collectBookmarkLibraryTags,
  createEmptyBookmarkTagIndex,
  getEffectiveBookmarkTags,
  hasUsefulBookmarkTagData,
  loadBookmarkTagIndex,
  mergeBookmarkTagImport,
  normalizeBookmarkNotes,
  normalizeBookmarkTagIndex,
  normalizeBookmarkTagRecord,
  removeManualTagFromBookmarks,
  restoreManualTagsSnapshot,
  saveManualBookmarkTags,
  setBookmarkManualMetadata,
  setBookmarkNotes,
  upsertBookmarkTagFromAnalysis,
  upsertBookmarkTagRecords,
  type BookmarkTagRecord
} from './bookmark-tags.js'

function buildRecord(
  bookmarkId: string,
  url: string,
  overrides: Partial<BookmarkTagRecord> = {}
): BookmarkTagRecord {
  const record = normalizeBookmarkTagRecord({
    bookmarkId,
    url,
    title: bookmarkId,
    path: 'Bookmarks bar / Work',
    tags: ['saved'],
    source: 'imported',
    generatedAt: 10,
    updatedAt: 10,
    ...overrides
  })
  assert.ok(record)
  return record
}

test('tag import rejects a cross-profile ID collision and matches the actual URL', () => {
  const record = buildRecord('10', 'https://saved.example/guide')
  const result = mergeBookmarkTagImport(createEmptyBookmarkTagIndex(), {
    records: [record]
  }, [
    { id: '10', url: 'https://unrelated.example/', path: record.path },
    { id: '25', url: record.url, path: record.path }
  ])

  assert.equal(result.added, 1)
  assert.equal(result.unmatched, 0)
  assert.deepEqual(Object.keys(result.index.records), ['25'])
  assert.equal(result.index.records['25'].url, record.url)
})

for (const [label, importedUrl, collidingUrl] of [
  ['fragment routes', 'https://saved.example/#/A', 'https://saved.example/#/B'],
  ['trailing slashes', 'https://saved.example/guide', 'https://saved.example/guide/']
]) {
  test(`tag import distinguishes ${label} when profile IDs collide`, () => {
    const record = buildRecord('10', importedUrl)
    const result = mergeBookmarkTagImport(createEmptyBookmarkTagIndex(), {
      records: [record]
    }, [
      { id: '10', url: collidingUrl, path: record.path },
      { id: '25', url: importedUrl, path: record.path }
    ])

    assert.equal(result.added, 1)
    assert.equal(result.unmatched, 0)
    assert.deepEqual(Object.keys(result.index.records), ['25'])
    assert.equal(result.index.records['25'].url, importedUrl)
  })
}

test('tag import derives URL identity from the URL instead of stale exported lookup fields', () => {
  const record = buildRecord('10', 'https://saved.example/guide', {
    normalizedUrl: 'https://unrelated.example',
    duplicateKey: 'https://unrelated.example'
  })
  const result = mergeBookmarkTagImport(createEmptyBookmarkTagIndex(), {
    records: [record]
  }, [{ id: '10', url: 'https://unrelated.example/', path: record.path }])

  assert.equal(result.unmatched, 1)
  assert.deepEqual(result.index.records, {})
})

test('tag import keeps same-URL records separate by folder even when profile IDs collide', () => {
  const url = 'https://shared.example/guide'
  const result = mergeBookmarkTagImport(createEmptyBookmarkTagIndex(), {
    records: [
      buildRecord('10', url, { path: 'Bookmarks bar / Work', tags: ['work'] }),
      buildRecord('20', url, { path: 'Bookmarks bar / Personal', tags: ['personal'] })
    ]
  }, [
    { id: '10', url, path: 'Bookmarks bar / Personal' },
    { id: '20', url, path: 'Bookmarks bar / Work' }
  ])

  assert.equal(result.added, 2)
  assert.deepEqual(result.index.records['20'].tags, ['work'])
  assert.deepEqual(result.index.records['10'].tags, ['personal'])
})

test('tag import preserves distinct folders whose names differ only in case', () => {
  const url = 'https://shared.example/guide'
  const result = mergeBookmarkTagImport(createEmptyBookmarkTagIndex(), {
    records: [
      buildRecord('10', url, { path: 'Bookmarks bar / Work', tags: ['upper'] }),
      buildRecord('20', url, { path: 'Bookmarks bar / work', tags: ['lower'] })
    ]
  }, [
    { id: '10', url, path: 'Bookmarks bar / work' },
    { id: '20', url, path: 'Bookmarks bar / Work' }
  ])

  assert.equal(result.added, 2)
  assert.deepEqual(result.index.records['20'].tags, ['upper'])
  assert.deepEqual(result.index.records['10'].tags, ['lower'])
})

test('tag import preserves a verified ID after a folder move and accepts standard URL equivalences', () => {
  const record = buildRecord('10', 'HTTPS://SAVED.EXAMPLE:443/guide')
  const result = mergeBookmarkTagImport(createEmptyBookmarkTagIndex(), {
    records: [record]
  }, [{ id: '10', url: 'https://saved.example/guide', path: 'Bookmarks bar / Renamed' }])

  assert.equal(result.added, 1)
  assert.equal(result.index.records['10'].path, 'Bookmarks bar / Renamed')
})

test('tag import reports ambiguous URL matches instead of choosing an arbitrary folder', () => {
  const url = 'https://shared.example/guide'
  const result = mergeBookmarkTagImport(createEmptyBookmarkTagIndex(), {
    records: [buildRecord('old-profile-id', url, { path: '' })]
  }, [
    { id: '10', url, path: 'Bookmarks bar / Work' },
    { id: '20', url, path: 'Bookmarks bar / Personal' }
  ])

  assert.equal(result.unmatched, 1)
  assert.deepEqual(result.index.records, {})
})

test('tag import preserves newer records and current manual tags when importing newer AI data', () => {
  const url = 'https://saved.example/guide'
  const currentRecord = buildRecord('25', url, {
    tags: ['current-ai'],
    manualTags: ['my-choice'],
    manualUpdatedAt: 30,
    updatedAt: 30
  })
  const current = normalizeBookmarkTagIndex({ records: { 25: currentRecord } })
  const bookmarks = [{ id: '25', url, path: currentRecord.path }]
  const olderResult = mergeBookmarkTagImport(current, {
    records: [buildRecord('10', url, { tags: ['old-ai'], updatedAt: 20 })]
  }, bookmarks)
  assert.equal(olderResult.skipped, 1)
  assert.deepEqual(olderResult.index.records['25'], currentRecord)

  for (const manualFields of [{}, { manualTags: ['old-choice'], manualUpdatedAt: 20 }]) {
    const result = mergeBookmarkTagImport(current, {
      records: [buildRecord('10', url, { tags: ['new-ai'], updatedAt: 40, ...manualFields })]
    }, bookmarks)
    assert.equal(result.overwritten, 1)
    assert.deepEqual(result.index.records['25'].tags, ['new-ai'])
    assert.deepEqual(result.index.records['25'].manualTags, ['my-choice'])
    assert.equal(result.index.records['25'].manualUpdatedAt, 30)
  }
})

test('tag import accepts an explicitly newer manual choice', () => {
  const url = 'https://saved.example/guide'
  const currentRecord = buildRecord('25', url, {
    manualTags: ['old-choice'],
    manualUpdatedAt: 20,
    updatedAt: 20
  })
  const result = mergeBookmarkTagImport(
    normalizeBookmarkTagIndex({ records: { 25: currentRecord } }),
    { records: [buildRecord('10', url, {
      manualTags: ['new-choice'],
      manualUpdatedAt: 40,
      updatedAt: 40
    })] },
    [{ id: '25', url, path: currentRecord.path }]
  )

  assert.deepEqual(result.index.records['25'].manualTags, ['new-choice'])
  assert.equal(result.index.records['25'].manualUpdatedAt, 40)
})

function setupIsolatedTagStorage(): {
  getStorage: () => Record<string, unknown>
  getSetCalls: () => number
  setFailSet: (message: string | null) => void
} {
  const storageState: Record<string, unknown> = {}
  let setCalls = 0
  let failSetMessage: string | null = null
  let lastErrorMessage = ''
  __resetBookmarkTagRepositoryForTest()
  Object.defineProperty(globalThis, 'indexedDB', {
    configurable: true,
    writable: true,
    value: new IDBFactory()
  })
  Object.defineProperty(globalThis, 'chrome', {
    configurable: true,
    value: {
      runtime: {
        get lastError() {
          return lastErrorMessage ? { message: lastErrorMessage } : undefined
        }
      },
      storage: {
        local: {
          get(keys: string[] | string, callback: (items: Record<string, unknown>) => void) {
            const requestedKeys = Array.isArray(keys) ? keys : [keys]
            const result: Record<string, unknown> = {}
            for (const key of requestedKeys) {
              if (Object.prototype.hasOwnProperty.call(storageState, key)) {
                result[key] = structuredClone(storageState[key])
              }
            }
            callback(result)
          },
          set(payload: Record<string, unknown>, callback: () => void) {
            setCalls += 1
            if (failSetMessage) {
              lastErrorMessage = failSetMessage
              try {
                callback()
              } finally {
                lastErrorMessage = ''
              }
              return
            }
            for (const [key, value] of Object.entries(payload)) {
              storageState[key] = structuredClone(value)
            }
            callback()
          },
          remove(keys: string[] | string, callback: () => void) {
            for (const key of Array.isArray(keys) ? keys : [keys]) {
              delete storageState[key]
            }
            callback()
          }
        }
      }
    } as unknown as typeof chrome
  })
  return {
    getStorage: () => storageState,
    getSetCalls: () => setCalls,
    setFailSet: (message: string | null) => { failSetMessage = message }
  }
}

test('normalizeBookmarkNotes trims, normalizes newlines, strips empty notes, and clamps length', () => {
  assert.equal(normalizeBookmarkNotes('   \r\n\t  '), '')
  assert.equal(normalizeBookmarkNotes('  第一行\r\n第二行\u0007  '), '第一行\n第二行')
  const longNotes = '备'.repeat(BOOKMARK_TAG_NOTES_LIMIT + 40)
  assert.equal(normalizeBookmarkNotes(longNotes).length, BOOKMARK_TAG_NOTES_LIMIT)

  const emptyNotesRecord = buildRecord('30', 'https://notes.example/', { notes: '   ' })
  assert.equal(emptyNotesRecord.notes, undefined)
  assert.equal(emptyNotesRecord.notesUpdatedAt, undefined)

  const notesOnlyRecord = normalizeBookmarkTagRecord({
    bookmarkId: '31',
    url: 'https://notes-only.example/',
    tags: [],
    notes: '  核心参考资料  ',
    notesUpdatedAt: 123,
    updatedAt: 123
  })
  assert.ok(notesOnlyRecord)
  assert.equal(notesOnlyRecord.notes, '核心参考资料')
  assert.equal(notesOnlyRecord.notesUpdatedAt, 123)
  assert.equal(hasUsefulBookmarkTagData(notesOnlyRecord), true)
})

test('setBookmarkNotes and setBookmarkManualMetadata persist, preserve AI fields, and clean up empty records', async () => {
  setupIsolatedTagStorage()

  const bookmark = {
    id: 'bm-1',
    title: 'Curator Docs',
    url: 'https://docs.curator.example/guide',
    path: '书签栏 / 文档'
  }

  const withNotes = await setBookmarkNotes(bookmark, '  面试复习重点\r\n第 2 章  ', 1000)
  assert.equal(withNotes.records['bm-1']?.notes, '面试复习重点\n第 2 章')
  assert.equal(withNotes.records['bm-1']?.notesUpdatedAt, 1000)
  assert.equal(withNotes.records['bm-1']?.source, 'manual')

  const aiRecord = buildRecord('bm-1', bookmark.url, {
    title: bookmark.title,
    path: bookmark.path,
    summary: 'AI 自动摘要',
    tags: ['文档', '指南'],
    source: 'popup_smart',
    updatedAt: 1500
  })
  await upsertBookmarkTagRecords([aiRecord])
  const afterAi = await loadBookmarkTagIndex()
  assert.equal(afterAi.records['bm-1']?.summary, 'AI 自动摘要')
  assert.deepEqual(afterAi.records['bm-1']?.tags, ['文档', '指南'])
  assert.equal(afterAi.records['bm-1']?.notes, '面试复习重点\n第 2 章')
  assert.equal(afterAi.records['bm-1']?.notesUpdatedAt, 1000)

  await setBookmarkManualMetadata(bookmark, {
    manualTags: ['重点', '复习'],
    notes: '更新后的个人备注'
  }, 2000)
  const reloaded = await loadBookmarkTagIndex()
  assert.deepEqual(reloaded.records['bm-1']?.manualTags, ['重点', '复习'])
  assert.equal(reloaded.records['bm-1']?.notes, '更新后的个人备注')
  assert.equal(reloaded.records['bm-1']?.summary, 'AI 自动摘要')
  assert.deepEqual(reloaded.records['bm-1']?.tags, ['文档', '指南'])

  await setBookmarkNotes('bm-1', '   ', 2500)
  const afterClearingNotes = await loadBookmarkTagIndex()
  assert.equal(afterClearingNotes.records['bm-1']?.notes, undefined)
  assert.deepEqual(afterClearingNotes.records['bm-1']?.manualTags, ['重点', '复习'])

  const manualOnlyBookmark = {
    id: 'bm-2',
    title: 'Manual Only',
    url: 'https://manual.example/'
  }
  await setBookmarkManualMetadata(manualOnlyBookmark, { manualTags: ['待读'], notes: '周末看' }, 3000)
  assert.equal((await loadBookmarkTagIndex()).records['bm-2']?.notes, '周末看')
  await setBookmarkManualMetadata(manualOnlyBookmark, { manualTags: [], notes: '' }, 3100)
  assert.equal((await loadBookmarkTagIndex()).records['bm-2'], undefined)
})

test('undo checks only the metadata fields being restored inside the storage transaction', async () => {
  setupIsolatedTagStorage()
  const bookmark = { id: 'doc', title: '文档', url: 'https://example.test/doc' }
  await setBookmarkManualMetadata(bookmark, { notes: '新备注', manualTags: ['新标签'] }, 1000)
  await assert.rejects(setBookmarkManualMetadata(bookmark, { notes: '' }, 1100, { notes: '旧备注' }), /已在别处更改/)
  await assert.rejects(setBookmarkManualMetadata(bookmark, { manualTags: [] }, 1200, { manualTags: [] }), /已在别处更改/)
  const updated = await setBookmarkManualMetadata(bookmark, { manualTags: ['已还原'] }, 1300, { manualTags: ['新标签'] })
  assert.equal(updated.records.doc.notes, '新备注')
  assert.deepEqual(updated.records.doc.manualTags, ['已还原'])
})

test('tag import preserves newer local notes and accepts newer imported notes', () => {
  const url = 'https://notes-merge.example/doc'
  const currentRecord = buildRecord('25', url, {
    tags: ['ai-old'],
    notes: '本地较新备注',
    notesUpdatedAt: 50,
    updatedAt: 50
  })
  const current = normalizeBookmarkTagIndex({ records: { 25: currentRecord } })
  const bookmarks = [{ id: '25', url, path: currentRecord.path }]

  const preserved = mergeBookmarkTagImport(current, {
    records: [buildRecord('10', url, {
      tags: ['ai-new'],
      notes: '旧备注',
      notesUpdatedAt: 20,
      updatedAt: 80
    })]
  }, bookmarks)
  assert.equal(preserved.overwritten, 1)
  assert.equal(preserved.index.records['25']?.notes, '本地较新备注')
  assert.equal(preserved.index.records['25']?.notesUpdatedAt, 50)

  const updated = mergeBookmarkTagImport(current, {
    records: [buildRecord('10', url, {
      tags: ['ai-new'],
      notes: '导入的新备注',
      notesUpdatedAt: 90,
      updatedAt: 90
    })]
  }, bookmarks)
  assert.equal(updated.overwritten, 1)
  assert.equal(updated.index.records['25']?.notes, '导入的新备注')
  assert.equal(updated.index.records['25']?.notesUpdatedAt, 90)
})

test('addManualTagsToBookmarks, removeManualTagFromBookmarks, and collectBookmarkLibraryTags handle batch tagging cleanly', async () => {
  setupIsolatedTagStorage()

  const firstBookmark = { id: 'b1', title: 'Alpha', url: 'https://alpha.example/' }
  const secondBookmark = { id: 'b2', title: 'Beta', url: 'https://beta.example/' }

  await setBookmarkManualMetadata(firstBookmark, {
    manualTags: ['React'],
    notes: '保留这条备注'
  }, 1000)

  await addManualTagsToBookmarks([firstBookmark, secondBookmark], 'react, 前端, 工具', 2000)
  const afterAdd = await loadBookmarkTagIndex()
  assert.deepEqual(afterAdd.records['b1']?.manualTags, ['React', '前端', '工具'])
  assert.equal(afterAdd.records['b1']?.notes, '保留这条备注')
  assert.deepEqual(afterAdd.records['b2']?.manualTags, ['react', '前端', '工具'])

  const libraryTags = collectBookmarkLibraryTags(afterAdd, 10)
  assert.deepEqual(libraryTags.slice(0, 3).sort(), ['React', '前端', '工具'].sort())

  await removeManualTagFromBookmarks(['b1', 'b2'], 'REACT', 3000)
  const afterRemoveOne = await loadBookmarkTagIndex()
  assert.deepEqual(afterRemoveOne.records['b1']?.manualTags, ['前端', '工具'])
  assert.deepEqual(afterRemoveOne.records['b2']?.manualTags, ['前端', '工具'])

  await removeManualTagFromBookmarks(['b1', 'b2'], ['前端', '工具'], 4000)
  const afterRemoveAll = await loadBookmarkTagIndex()
  assert.equal(afterRemoveAll.records['b1']?.manualTags, undefined)
  assert.equal(afterRemoveAll.records['b1']?.notes, '保留这条备注')
  assert.equal(afterRemoveAll.records['b2'], undefined)
})

test('appendBookmarkNotes serializes concurrent note appends atomically', async () => {
  setupIsolatedTagStorage()

  const target = { id: 'clip-1', title: 'Article', url: 'https://article.example/post' }
  await setBookmarkNotes(target, '初始笔记', 1000)

  const [firstResult, secondResult, rejectedResult] = await Promise.all([
    appendBookmarkNotes(target, (existing) => ({
      appended: true,
      nextNotes: `${existing}\n\n> 第一条摘录`
    }), 2000),
    appendBookmarkNotes(target, (existing) => ({
      appended: true,
      nextNotes: `${existing}\n\n> 第二条摘录`
    }), 2001),
    appendBookmarkNotes(target, (existing) => ({
      appended: false,
      nextNotes: existing
    }), 2002)
  ])

  assert.equal(firstResult.appended, true)
  assert.equal(secondResult.appended, true)
  assert.equal(rejectedResult.appended, false)

  const finalIndex = await loadBookmarkTagIndex()
  assert.equal(
    finalIndex.records['clip-1']?.notes,
    '初始笔记\n\n> 第一条摘录\n\n> 第二条摘录'
  )
  assert.equal(rejectedResult.notes, '初始笔记\n\n> 第一条摘录\n\n> 第二条摘录')
})

test('addManualTagsToBookmarksDetailed preserves AI tags, detects 12-tag truncation, and supports snapshot undo', async () => {
  setupIsolatedTagStorage()

  const aiBookmark = { id: 'ai-1', title: 'AI Tagged', url: 'https://ai.example/docs' }
  const nearFullBookmark = { id: 'near-1', title: 'Near Full', url: 'https://near.example/docs' }
  const fullBookmark = { id: 'full-1', title: 'Full Tags', url: 'https://full.example/docs' }
  const freshBookmark = { id: 'fresh-1', title: 'Fresh', url: 'https://fresh.example/docs' }

  await upsertBookmarkTagFromAnalysis({
    bookmark: aiBookmark,
    analysis: {
      tags: ['前端', '架构'],
      summary: 'AI 自动摘要'
    },
    source: 'auto_analyze',
    now: 1000
  })

  const elevenTags = Array.from({ length: BOOKMARK_TAG_TAGS_LIMIT - 1 }, (_unused, index) => `tag-${index + 1}`)
  const twelveTags = Array.from({ length: BOOKMARK_TAG_TAGS_LIMIT }, (_unused, index) => `full-${index + 1}`)
  await saveManualBookmarkTags(nearFullBookmark, elevenTags, 1100)
  await saveManualBookmarkTags(fullBookmark, twelveTags, 1200)

  const detailed = await addManualTagsToBookmarksDetailed(
    [aiBookmark, nearFullBookmark, fullBookmark, freshBookmark],
    ['精选', '必读'],
    2000
  )

  assert.deepEqual(detailed.updatedBookmarkIds, ['ai-1', 'near-1', 'fresh-1'])
  assert.deepEqual(detailed.skippedBookmarkIds, ['full-1'])
  assert.deepEqual(detailed.truncatedBookmarkIds, ['near-1', 'full-1'])

  assert.deepEqual(detailed.index.records['ai-1']?.manualTags, ['前端', '架构', '精选', '必读'])
  assert.deepEqual(getEffectiveBookmarkTags(detailed.index.records['ai-1']), ['前端', '架构', '精选', '必读'])
  assert.deepEqual(detailed.index.records['near-1']?.manualTags, [...elevenTags, '精选'])
  assert.deepEqual(detailed.index.records['full-1']?.manualTags, twelveTags)
  assert.equal(detailed.index.records['full-1']?.manualUpdatedAt, 1200)
  assert.deepEqual(detailed.index.records['fresh-1']?.manualTags, ['精选', '必读'])

  const restored = await restoreManualTagsSnapshot(detailed.undoEntries, 3000)
  assert.equal(restored.records['ai-1']?.manualTags, undefined)
  assert.deepEqual(getEffectiveBookmarkTags(restored.records['ai-1']), ['前端', '架构'])
  assert.equal(restored.records['ai-1']?.summary, 'AI 自动摘要')
  assert.deepEqual(restored.records['near-1']?.manualTags, elevenTags)
  assert.equal(restored.records['near-1']?.manualUpdatedAt, 1100)
  assert.deepEqual(restored.records['full-1']?.manualTags, twelveTags)
  assert.equal(restored.records['fresh-1'], undefined)
})

test('addManualTagsToBookmarksDetailed filters targets inside the storage lock, right before committing', async () => {
  setupIsolatedTagStorage()
  const staying = { id: 'scope-stay', title: 'Stay', url: 'https://stay.example/' }
  const leaving = { id: 'scope-leave', title: 'Leave', url: 'https://leave.example/' }
  const inScope = new Set(['scope-stay', 'scope-leave'])
  let releaseLock!: () => void
  let lockEntered!: () => void
  const entered = new Promise<void>((resolve) => { lockEntered = resolve })
  const holder = withLocalStorageTransaction(() => new Promise<void>((resolve) => {
    releaseLock = resolve
    lockEntered()
  }))
  await entered

  let filterRuns = 0
  const pending = addManualTagsToBookmarksDetailed([staying, leaving], ['范围内'], 2000, async (targets) => {
    filterRuns += 1
    return targets.filter((target) => inScope.has(target.bookmarkId))
  })
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(filterRuns, 0, 'the filter must wait for the lock instead of deciding early')
  inScope.delete('scope-leave')
  releaseLock()
  await holder

  const result = await pending
  assert.equal(filterRuns, 1)
  assert.deepEqual(result.updatedBookmarkIds, ['scope-stay'])
  assert.deepEqual(result.undoEntries.map((entry) => entry.bookmarkId), ['scope-stay'])
  const stored = await loadBookmarkTagIndex()
  assert.deepEqual(stored.records['scope-stay']?.manualTags, ['范围内'])
  assert.equal(stored.records['scope-leave'], undefined)

  await assert.rejects(
    addManualTagsToBookmarksDetailed([staying], ['读取失败'], 3000, async () => { throw new Error('scope-read-boom') }),
    /scope-read-boom/
  )
  assert.deepEqual((await loadBookmarkTagIndex()).records['scope-stay']?.manualTags, ['范围内'])
  const afterFailure = await addManualTagsToBookmarksDetailed([staying], ['队列仍可用'], 4000)
  assert.deepEqual(afterFailure.updatedBookmarkIds, ['scope-stay'])
})

test('mergeBookmarkTagImport restore strategy overwrites newer manual tags and notes with snapshot and advances timestamps monotonically', () => {
  const bookmark = {
    id: 'bm-restore-1',
    title: 'Docs',
    url: 'https://docs.example.com/guide',
    path: '书签栏'
  }
  const currentIndex = normalizeBookmarkTagIndex({
    version: 1,
    updatedAt: 5000,
    records: {
      'bm-restore-1': buildRecord('bm-restore-1', bookmark.url, {
        title: bookmark.title,
        tags: ['ai-tag'],
        manualTags: ['修改后标签'],
        manualUpdatedAt: 5000,
        notes: '修改后的新笔记',
        notesUpdatedAt: 5000,
        updatedAt: 5000
      })
    }
  })
  const olderSnapshotPayload = {
    records: [
      buildRecord('bm-restore-1', bookmark.url, {
        title: bookmark.title,
        tags: ['ai-tag'],
        manualTags: ['恢复前原标签'],
        manualUpdatedAt: 1000,
        notes: '恢复前原笔记',
        notesUpdatedAt: 1000,
        updatedAt: 1000
      })
    ]
  }

  const mergedIncremental = mergeBookmarkTagImport(currentIndex, olderSnapshotPayload, [bookmark])
  assert.equal(mergedIncremental.skipped, 1)
  assert.deepEqual(mergedIncremental.index.records['bm-restore-1']?.manualTags, ['修改后标签'])

  const restored = mergeBookmarkTagImport(currentIndex, olderSnapshotPayload, [bookmark], {
    strategy: 'restore'
  })
  assert.equal(restored.overwritten, 1)
  assert.deepEqual(restored.index.records['bm-restore-1']?.manualTags, ['恢复前原标签'])
  assert.equal(restored.index.records['bm-restore-1']?.notes, '恢复前原笔记')
  assert.ok((restored.index.records['bm-restore-1']?.updatedAt ?? 0) > 5000)
  assert.ok((restored.index.records['bm-restore-1']?.manualUpdatedAt ?? 0) > 5000)
  assert.ok((restored.index.records['bm-restore-1']?.notesUpdatedAt ?? 0) > 5000)
})

test('mergeBookmarkTagImport restore strategy removes post-backup records in scope, keeps out-of-scope records, and preserves source', () => {
  const restoredBookmark = {
    id: 'bm-kept',
    title: 'Kept',
    url: 'https://kept.example/docs',
    path: '书签栏'
  }
  const postBackupTaggedBookmark = {
    id: 'bm-added-after',
    title: 'Added Tags After Backup',
    url: 'https://added-after.example/page',
    path: '书签栏'
  }
  const createdLaterBookmark = {
    id: 'bm-created-later',
    title: 'Created After Backup',
    url: 'https://created-later.example/post',
    path: '书签栏'
  }

  const currentIndex = normalizeBookmarkTagIndex({
    version: 1,
    updatedAt: 5000,
    records: {
      'bm-kept': buildRecord('bm-kept', restoredBookmark.url, {
        source: 'manual',
        manualTags: ['新标签'],
        manualUpdatedAt: 5000,
        updatedAt: 5000
      }),
      'bm-added-after': buildRecord('bm-added-after', postBackupTaggedBookmark.url, {
        source: 'manual',
        manualTags: ['误加标签'],
        notes: '误加笔记',
        manualUpdatedAt: 5000,
        notesUpdatedAt: 5000,
        updatedAt: 5000
      }),
      'bm-created-later': buildRecord('bm-created-later', createdLaterBookmark.url, {
        source: 'manual',
        manualTags: ['备份后新建书签标签'],
        manualUpdatedAt: 6000,
        updatedAt: 6000
      })
    }
  })

  const snapshotPayload = {
    records: [
      buildRecord('bm-kept', restoredBookmark.url, {
        source: 'auto_analyze',
        tags: ['AI标签'],
        manualTags: ['原标签'],
        manualUpdatedAt: 1000,
        updatedAt: 1000
      })
    ]
  }

  const restoredWithScope = mergeBookmarkTagImport(
    currentIndex,
    snapshotPayload,
    [restoredBookmark, postBackupTaggedBookmark, createdLaterBookmark],
    {
      strategy: 'restore',
      restoreScope: {
        bookmarkIds: ['bm-kept', 'bm-added-after'],
        duplicateKeys: [restoredBookmark.url, postBackupTaggedBookmark.url]
      }
    }
  )

  assert.equal(restoredWithScope.index.records['bm-kept']?.source, 'auto_analyze')
  assert.deepEqual(restoredWithScope.index.records['bm-kept']?.manualTags, ['原标签'])
  assert.equal(restoredWithScope.index.records['bm-added-after'], undefined)
  assert.deepEqual(restoredWithScope.index.records['bm-created-later']?.manualTags, ['备份后新建书签标签'])

  const restoredDefaultScope = mergeBookmarkTagImport(
    currentIndex,
    snapshotPayload,
    [restoredBookmark, postBackupTaggedBookmark],
    { strategy: 'restore' }
  )
  assert.equal(restoredDefaultScope.index.records['bm-added-after'], undefined)
  assert.deepEqual(restoredDefaultScope.index.records['bm-created-later']?.manualTags, ['备份后新建书签标签'])
})

test('restoreManualTagsSnapshot skips records modified after batch tag mutation while rolling back untouched records', async () => {
  setupIsolatedTagStorage()

  const editedBookmark = { id: 'undo-edited', title: 'Edited', url: 'https://edited.example/' }
  const untouchedBookmark = { id: 'undo-untouched', title: 'Untouched', url: 'https://untouched.example/' }
  const clearedBookmark = { id: 'undo-cleared', title: 'Cleared', url: 'https://cleared.example/' }

  await saveManualBookmarkTags(editedBookmark, ['原始'], 1000)
  await saveManualBookmarkTags(untouchedBookmark, ['原始'], 1000)

  const detailed = await addManualTagsToBookmarksDetailed(
    [editedBookmark, untouchedBookmark, clearedBookmark],
    ['批量新增'],
    2000
  )
  assert.equal(detailed.undoEntries.length, 3)
  assert.ok(detailed.undoEntries.every((entry) => entry.expectedManualUpdatedAt === 2000))

  await saveManualBookmarkTags(editedBookmark, ['用户最新修改'], 2500)
  await removeManualTagFromBookmarks([clearedBookmark], ['批量新增'], 2600)

  const restored = await restoreManualTagsSnapshot(detailed.undoEntries, 3000)
  assert.deepEqual(restored.records['undo-edited']?.manualTags, ['用户最新修改'])
  assert.equal(restored.records['undo-edited']?.manualUpdatedAt, 2500)
  assert.deepEqual(restored.records['undo-untouched']?.manualTags, ['原始'])
  assert.equal(restored.records['undo-untouched']?.manualUpdatedAt, 1000)
  assert.equal(restored.records['undo-cleared'], undefined)
})

test('backfillMissingBookmarkMetadata fills empty manualTags and notes without overwriting existing values', async () => {
  setupIsolatedTagStorage()

  const emptyBookmark = { id: 'bf-1', title: 'Empty', url: 'https://empty.example/', path: '书签栏' }
  const partialBookmark = { id: 'bf-2', title: 'Partial', url: 'https://partial.example/', path: '书签栏' }
  const completeBookmark = { id: 'bf-3', title: 'Complete', url: 'https://complete.example/', path: '书签栏' }

  await upsertBookmarkTagFromAnalysis({
    bookmark: partialBookmark,
    analysis: { tags: ['AI标签'], summary: '保留摘要' },
    source: 'auto_analyze',
    now: 1000
  })
  await setBookmarkManualMetadata(partialBookmark, { manualTags: ['已有标签'] }, 1100)
  await setBookmarkManualMetadata(completeBookmark, {
    manualTags: ['已有完整标签'],
    notes: '已有完整笔记'
  }, 1200)

  const result = await backfillMissingBookmarkMetadata([
    { bookmark: emptyBookmark, manualTags: ['导入标签'], notes: '导入笔记' },
    { bookmark: partialBookmark, manualTags: ['不应覆盖'], notes: '补全的笔记' },
    { bookmark: completeBookmark, manualTags: ['不应覆盖'], notes: '不应覆盖笔记' }
  ], 2000)

  assert.deepEqual(result.updatedBookmarkIds.sort(), ['bf-1', 'bf-2'])
  assert.deepEqual(result.index.records['bf-1']?.manualTags, ['导入标签'])
  assert.equal(result.index.records['bf-1']?.notes, '导入笔记')
  assert.deepEqual(result.index.records['bf-2']?.manualTags, ['已有标签'])
  assert.equal(result.index.records['bf-2']?.notes, '补全的笔记')
  assert.equal(result.index.records['bf-2']?.summary, '保留摘要')
  assert.equal(result.index.records['bf-2']?.source, 'auto_analyze')
  assert.deepEqual(result.index.records['bf-3']?.manualTags, ['已有完整标签'])
  assert.equal(result.index.records['bf-3']?.notes, '已有完整笔记')
})

test('previewMissingBookmarkMetadataBackfill performs zero writes on legacy copy and matches empty-field rules', async () => {
  const env = setupIsolatedTagStorage()
  const storage = env.getStorage()
  const existingRecord = buildRecord('bf-complete', 'https://complete.example/', {
    manualTags: ['已有标签'],
    notes: '已有笔记',
    updatedAt: 500
  })
  const partialRecord = buildRecord('bf-partial', 'https://partial.example/', {
    manualTags: ['已有标签'],
    notes: '',
    updatedAt: 500
  })
  storage.curatorBookmarkTagIndex = {
    version: 1,
    updatedAt: 500,
    records: {
      'bf-complete': existingRecord,
      'bf-partial': partialRecord
    }
  }

  const noopPreview = await previewMissingBookmarkMetadataBackfill([
    {
      bookmark: { id: 'bf-complete', title: 'Complete', url: 'https://complete.example/', path: '书签栏' },
      manualTags: ['导入标签'],
      notes: '导入笔记'
    }
  ], 1000)
  assert.deepEqual(noopPreview.updatedBookmarkIds, [])
  assert.deepEqual(noopPreview.actionableEntries, [])
  assert.equal(env.getSetCalls(), 0)
  const dbs = typeof indexedDB.databases === 'function' ? await indexedDB.databases() : []
  assert.equal(dbs.some((db) => db.name === 'curatorData'), false)

  const partialPreview = await previewMissingBookmarkMetadataBackfill([
    {
      bookmark: { id: 'bf-complete', title: 'Complete', url: 'https://complete.example/', path: '书签栏' },
      manualTags: ['忽略'],
      notes: '忽略'
    },
    {
      bookmark: { id: 'bf-partial', title: 'Partial', url: 'https://partial.example/', path: '书签栏' },
      manualTags: ['忽略标签'],
      notes: '补全的笔记'
    }
  ], 1000)
  assert.deepEqual(partialPreview.updatedBookmarkIds, ['bf-partial'])
  assert.equal(partialPreview.actionableEntries.length, 1)
  assert.equal(env.getSetCalls(), 0)
})

test('backfillMissingBookmarkMetadata re-checks live notes at commit time without overwriting concurrent user notes', async () => {
  setupIsolatedTagStorage()
  const target = { id: 'bf-race', title: 'Race', url: 'https://race.example/', path: '书签栏' }
  const entry = { bookmark: target, manualTags: ['导入标签'], notes: '导入笔记' }

  const preview = await previewMissingBookmarkMetadataBackfill([entry], 1000)
  assert.deepEqual(preview.updatedBookmarkIds, ['bf-race'])

  // User adds a manual note between preview/backup and commit
  await setBookmarkNotes(target, '用户刚刚写下的笔记', 1500)

  const committed = await backfillMissingBookmarkMetadata(preview.actionableEntries, 2000)
  assert.deepEqual(committed.updatedBookmarkIds, ['bf-race'])
  assert.deepEqual(committed.index.records['bf-race']?.manualTags, ['导入标签'])
  assert.equal(committed.index.records['bf-race']?.notes, '用户刚刚写下的笔记')

  // If both manualTags and notes were added concurrently, commit performs zero overwrite
  const target2 = { id: 'bf-race-2', title: 'Race 2', url: 'https://race2.example/', path: '书签栏' }
  const entry2 = { bookmark: target2, notes: '旧导入笔记' }
  const preview2 = await previewMissingBookmarkMetadataBackfill([entry2], 2100)
  assert.deepEqual(preview2.updatedBookmarkIds, ['bf-race-2'])
  await setBookmarkNotes(target2, '用户新笔记', 2200)
  const committed2 = await backfillMissingBookmarkMetadata(preview2.actionableEntries, 2300)
  assert.deepEqual(committed2.updatedBookmarkIds, [])
  assert.equal(committed2.index.records['bf-race-2']?.notes, '用户新笔记')
})

test('101-item batched backfill stops cleanly on batch 2 failure and retry preview selects only the remaining 1 item', async () => {
  const env = setupIsolatedTagStorage()
  const entries = Array.from({ length: 101 }, (_, idx) => ({
    bookmark: {
      id: `bf-batch-${idx + 1}`,
      title: `Item ${idx + 1}`,
      url: `https://batch.example/item-${idx + 1}`,
      path: '书签栏'
    },
    manualTags: [`tag-${idx + 1}`],
    notes: `note-${idx + 1}`
  }))

  const initialPreview = await previewMissingBookmarkMetadataBackfill(entries, 1000)
  assert.equal(initialPreview.updatedBookmarkIds.length, 101)

  const batch1 = await backfillMissingBookmarkMetadata(initialPreview.actionableEntries.slice(0, 100), 1000)
  assert.equal(batch1.updatedBookmarkIds.length, 100)

  // Simulate batch 2 write failure (IDB write + local fallback both fail after reading batch 1)
  setCuratorDataDbFailureForTest(() => new Error('idb write blocked'))
  env.setFailSet('QUOTA_BYTES quota exceeded')
  try {
    await assert.rejects(
      () => backfillMissingBookmarkMetadata(initialPreview.actionableEntries.slice(100), 1000),
      /QUOTA_BYTES/
    )
  } finally {
    setCuratorDataDbFailureForTest(null)
    env.setFailSet(null)
  }

  // Retry preview against the same 101 entries selects only the 1 remaining item
  const retryPreview = await previewMissingBookmarkMetadataBackfill(entries, 2000)
  assert.deepEqual(retryPreview.updatedBookmarkIds, ['bf-batch-101'])
  assert.equal(retryPreview.actionableEntries.length, 1)

  const retryCommit = await backfillMissingBookmarkMetadata(retryPreview.actionableEntries, 2000)
  assert.deepEqual(retryCommit.updatedBookmarkIds, ['bf-batch-101'])
  assert.equal(Object.keys(retryCommit.index.records).length, 101)
  assert.equal(retryCommit.index.records['bf-batch-101']?.notes, 'note-101')
})

test('previewMissingBookmarkMetadataBackfill rejects unreadable migrated tag store instead of pretending empty', async () => {
  const env = setupIsolatedTagStorage()
  env.getStorage().curatorBookmarkTagIndex = {
    version: 1,
    updatedAt: 500,
    migratedTo: 'indexedDB',
    repository: 'bookmarkTags',
    recordCount: 1,
    records: {}
  }
  await assert.rejects(
    () => previewMissingBookmarkMetadataBackfill([
      {
        bookmark: { id: 'bf-broken', title: 'Broken', url: 'https://broken.example/', path: '书签栏' },
        manualTags: ['tag'],
        notes: 'note'
      }
    ], 1000),
    /标签与备注主库缺少已迁移记录/
  )
})

test('backfillMissingBookmarkMetadata skips deleted bookmarks and URL-changed bookmarks when resolveLiveBookmarks is supplied', async () => {
  setupIsolatedTagStorage()
  const bmEdited = { id: 'bf-edit', title: 'Edited', url: 'https://orig-a.example/', path: '书签栏' }
  const bmDeleted = { id: 'bf-del', title: 'Deleted', url: 'https://orig-b.example/', path: '书签栏' }
  const bmValid = { id: 'bf-ok', title: 'Valid', url: 'https://orig-c.example/', path: '书签栏' }

  const res = await backfillMissingBookmarkMetadata([
    { bookmark: bmEdited, manualTags: ['t-a'], notes: 'n-a' },
    { bookmark: bmDeleted, manualTags: ['t-b'], notes: 'n-b' },
    { bookmark: bmValid, manualTags: ['t-c'], notes: 'n-c' }
  ], 3000, {
    async resolveLiveBookmarks() {
      return new Map([
        ['bf-edit', { url: 'https://changed-a.example/', title: 'Edited', path: '书签栏' }],
        ['bf-ok', { url: 'https://orig-c.example/', title: 'Valid Renamed', path: '书签栏 / 新目录' }]
      ])
    }
  })

  assert.deepEqual(res.updatedBookmarkIds, ['bf-ok'])
  assert.equal(res.index.records['bf-edit'], undefined)
  assert.equal(res.index.records['bf-del'], undefined)
  assert.equal(res.index.records['bf-ok']?.notes, 'n-c')
  assert.equal(res.index.records['bf-ok']?.title, 'Valid Renamed')
})

test('previewMissingBookmarkMetadataBackfill applies VersionError compatibility matching formal loadBookmarkTagIndex with zero writes', async () => {
  const env = setupIsolatedTagStorage()
  const v2Db = await new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open('curatorData', 2)
    req.onupgradeneeded = () => {
      const db = req.result
      if (!db.objectStoreNames.contains('bookmarkTags')) db.createObjectStore('bookmarkTags', { keyPath: 'bookmarkId' })
      if (!db.objectStoreNames.contains('metadata')) db.createObjectStore('metadata', { keyPath: 'key' })
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
  const v2Row = buildRecord('bf-v2', 'https://v2.example/', { notes: '主库高版本已有备注', updatedAt: 500 })
  await new Promise<void>((resolve, reject) => {
    const tx = v2Db.transaction(['bookmarkTags', 'metadata'], 'readwrite')
    tx.objectStore('bookmarkTags').put(v2Row)
    tx.objectStore('metadata').put({ key: 'bookmarkTags', version: 1, updatedAt: 500, recordCount: 1, migratedAt: 500 })
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
  })
  v2Db.close()

  const localEmptyNoteRow = buildRecord('bf-v2', 'https://v2.example/', { manualTags: ['已有标签'], notes: '', updatedAt: 500 })
  env.getStorage().curatorBookmarkTagIndex = {
    version: 1,
    updatedAt: 500,
    records: { 'bf-v2': localEmptyNoteRow }
  }

  const entry = { bookmark: { id: 'bf-v2', title: 'V2', url: 'https://v2.example/', path: '书签栏' }, notes: '应补全的备注' }
  const preview = await previewMissingBookmarkMetadataBackfill([entry], 1000)
  assert.deepEqual(preview.updatedBookmarkIds, ['bf-v2'])
  assert.equal(env.getSetCalls(), 0)
  const formal = await loadBookmarkTagIndex()
  assert.equal(formal.records['bf-v2']?.notes || '', '')
})

test('backfillMissingBookmarkMetadata rejects live URL whose hash route changed while keeping tag duplicateKey format', async () => {
  const env = setupIsolatedTagStorage()
  const hashEntry = {
    bookmark: { id: 'bf-hash-changed', title: 'App A', url: 'https://docs.example/app#/A', path: '书签栏' },
    notes: 'route A note'
  }
  const skipped = await backfillMissingBookmarkMetadata([hashEntry], 1000, {
    resolveLiveBookmarks: async () => new Map([
      ['bf-hash-changed', { url: 'https://docs.example/app#/B', title: 'App B', path: '书签栏' }]
    ])
  })
  assert.deepEqual(skipped.updatedBookmarkIds, [])
  assert.equal(skipped.index.records['bf-hash-changed'], undefined)
  assert.equal(env.getSetCalls(), 0)

  const matched = await backfillMissingBookmarkMetadata([hashEntry], 2000, {
    resolveLiveBookmarks: async () => new Map([
      ['bf-hash-changed', { url: 'https://DOCS.EXAMPLE/app#/A', title: 'App A', path: '书签栏' }]
    ])
  })
  assert.deepEqual(matched.updatedBookmarkIds, ['bf-hash-changed'])
  assert.equal(matched.index.records['bf-hash-changed']?.notes, 'route A note')
  assert.equal(matched.index.records['bf-hash-changed']?.duplicateKey, 'https://docs.example/app')
})
