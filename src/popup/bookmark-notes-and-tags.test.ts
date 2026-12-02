import assert from 'node:assert/strict'
import { test } from 'node:test'
import { IDBFactory } from 'fake-indexeddb'
import {
  __resetBookmarkTagRepositoryForTest,
  addManualTagsToBookmarksDetailed,
  normalizeBookmarkTagRecord,
  restoreManualTagsSnapshot,
  saveBookmarkTagIndex
} from '../shared/bookmark-tags.js'
import { buildDuplicateKey, extractDomain, normalizeText } from '../shared/text.js'
import type { BookmarkRecord } from '../shared/types.js'
import {
  applySingleLineNotesEdit,
  displayNotesOnOneLine,
  getPopupEditBookmarkDraftState,
  getPopupEditBookmarkSavePlan,
  syncPopupEditBookmarkDraft
} from './edit-bookmark-draft.js'
import { buildPopupSearchRowPresentation } from './popup-row-presentation.js'
import { indexBookmarkForSearch, searchBookmarksTopK } from './search-lookup.js'

function createBookmark(id: string, title: string, url: string, path = '书签栏 / 资料'): BookmarkRecord {
  return {
    id,
    title,
    url,
    displayUrl: url.replace(/^https?:\/\//, ''),
    normalizedTitle: normalizeText(title),
    normalizedUrl: normalizeText(url),
    duplicateKey: buildDuplicateKey(url),
    domain: extractDomain(url),
    path,
    ancestorIds: ['1'],
    parentId: '1',
    index: 0,
    dateAdded: Date.now()
  }
}

test('searchBookmarksTopK finds bookmarks by personal notes and surfaces note match reason', () => {
  const firstBookmark = createBookmark('1', 'Design System', 'https://design.example/')
  const secondBookmark = createBookmark('2', 'API Reference', 'https://api.example/')
  const noteTagRecord = normalizeBookmarkTagRecord({
    bookmarkId: '1',
    url: firstBookmark.url,
    title: firstBookmark.title,
    path: firstBookmark.path,
    manualTags: ['规范'],
    notes: '季度评审需要重点参考的配色方案和 spacing checklist',
    source: 'manual',
    updatedAt: 100
  })
  assert.ok(noteTagRecord)

  const indexed = [
    indexBookmarkForSearch(firstBookmark, noteTagRecord),
    indexBookmarkForSearch(secondBookmark, null)
  ]

  const chineseHits = searchBookmarksTopK('季度评审', indexed, 10)
  assert.equal(chineseHits.length, 1)
  assert.equal(chineseHits[0].id, '1')
  assert.ok(chineseHits[0].matchReasons.some((reason) => reason.includes('备注')))

  const presentation = buildPopupSearchRowPresentation({
    title: chineseHits[0].title,
    url: chineseHits[0].url,
    displayUrl: chineseHits[0].displayUrl,
    path: chineseHits[0].path,
    parentId: chineseHits[0].parentId,
    query: '季度评审',
    matchReasons: chineseHits[0].matchReasons,
    matchEvidence: chineseHits[0].matchEvidence
  })
  assert.ok(presentation.reasonTokens.includes('备注命中'))

  const englishHits = searchBookmarksTopK('spacingchecklist', indexed, 10)
  assert.equal(englishHits.length, 1)
  assert.equal(englishHits[0].id, '1')
})

test('single-line note edits preserve untouched line breaks and quoted excerpts', () => {
  const notes = 'First line\nSecond line\n\n> Excerpt\nhttps://example.test/'
  const line = displayNotesOnOneLine(notes)
  assert.equal(line, 'First line Second line  > Excerpt https://example.test/')
  assert.equal(applySingleLineNotesEdit(notes, line), notes)
  assert.equal(applySingleLineNotesEdit(notes, line.replace('Second', 'New')), notes.replace('Second', 'New'))
  assert.equal(applySingleLineNotesEdit(notes, line + 'a'), notes + 'a')
  assert.equal(applySingleLineNotesEdit(notes, line.replace('line Second', 'lineSecond')), notes.replace('line\nSecond', 'lineSecond'))
  assert.equal(applySingleLineNotesEdit(notes, ''), '')
  assert.equal(applySingleLineNotesEdit('', '新备注'), '新备注')
})

test('getPopupEditBookmarkDraftState and getPopupEditBookmarkSavePlan track manual tags, pending input, and notes', () => {
  const baseBookmark = {
    title: 'Curator',
    url: 'https://curator.example/',
    parentId: '1',
    manualTags: ['工作'],
    notes: '初始备注'
  }

  const cleanState = getPopupEditBookmarkDraftState({
    bookmark: baseBookmark,
    draftTitle: 'Curator',
    draftUrl: 'https://curator.example/',
    draftParentId: '1',
    draftManualTags: ['工作'],
    draftTagInput: '   ',
    draftNotes: '  初始备注  '
  })
  assert.equal(cleanState.dirty, false)
  assert.equal(cleanState.manualTagsChanged, false)
  assert.equal(cleanState.notesChanged, false)

  const pendingTagPlan = getPopupEditBookmarkSavePlan({
    bookmark: baseBookmark,
    draftTitle: 'Curator',
    draftUrl: 'https://curator.example/',
    draftParentId: '1',
    draftManualTags: ['工作'],
    draftTagInput: '重要, 复盘',
    draftNotes: '初始备注'
  })
  assert.equal(pendingTagPlan.dirty, true)
  assert.equal(pendingTagPlan.manualTagsChanged, true)
  assert.equal(pendingTagPlan.notesChanged, false)
  assert.equal(pendingTagPlan.updateChanges, null)
  assert.deepEqual(pendingTagPlan.manualTags, ['工作', '重要', '复盘'])

  const notesOnlyPlan = getPopupEditBookmarkSavePlan({
    bookmark: baseBookmark,
    draftTitle: 'Curator',
    draftUrl: 'https://curator.example/',
    draftParentId: '1',
    draftManualTags: ['工作'],
    draftTagInput: '',
    draftNotes: '更新后的个人备注\r\n第二行'
  })
  assert.equal(notesOnlyPlan.dirty, true)
  assert.equal(notesOnlyPlan.manualTagsChanged, false)
  assert.equal(notesOnlyPlan.notesChanged, true)
  assert.equal(notesOnlyPlan.notes, '更新后的个人备注\n第二行')
  assert.deepEqual(notesOnlyPlan.metadataPatch, { notes: '更新后的个人备注\n第二行' })
  assert.equal(Object.hasOwn(notesOnlyPlan.metadataPatch, 'manualTags'), false)
})

test('editing title before tagIndex loads never marks tags or notes dirty or emits metadataPatch', () => {
  const savePlan = getPopupEditBookmarkSavePlan({
    bookmark: {
      title: 'Original Title',
      url: 'https://curator.example/docs',
      parentId: '1',
      manualTags: [],
      notes: ''
    },
    draftTitle: 'Renamed Title',
    draftUrl: 'https://curator.example/docs',
    draftParentId: '1',
    draftManualTags: [],
    draftTagInput: '',
    draftNotes: '',
    metadataLoaded: false
  })

  assert.equal(savePlan.dirty, true)
  assert.equal(savePlan.titleChanged, true)
  assert.equal(savePlan.urlChanged, false)
  assert.deepEqual(savePlan.updateChanges, {
    title: 'Renamed Title'
  })
  assert.equal(Object.hasOwn(savePlan.updateChanges, 'url'), false)
  assert.equal(savePlan.manualTagsChanged, false)
  assert.equal(savePlan.notesChanged, false)
  assert.equal(savePlan.metadataPatch, null)
})

test('editing only title emits title-only updateChanges without url', () => {
  const savePlan = getPopupEditBookmarkSavePlan({
    bookmark: {
      title: 'Curator',
      url: 'https://curator.example/',
      parentId: '1',
      manualTags: ['工作'],
      notes: '初始备注'
    },
    draftTitle: '  Curator Docs  ',
    draftUrl: 'https://curator.example/',
    draftParentId: '1',
    draftManualTags: ['工作'],
    draftTagInput: '',
    draftNotes: '初始备注',
    metadataLoaded: true
  })

  assert.equal(savePlan.dirty, true)
  assert.equal(savePlan.titleChanged, true)
  assert.equal(savePlan.urlChanged, false)
  assert.deepEqual(savePlan.updateChanges, { title: 'Curator Docs' })
  assert.ok(savePlan.updateChanges)
  assert.equal(Object.hasOwn(savePlan.updateChanges, 'url'), false)
})

test('editing only url emits url-only updateChanges without title', () => {
  const savePlan = getPopupEditBookmarkSavePlan({
    bookmark: {
      title: 'Curator',
      url: 'https://curator.example/',
      parentId: '1',
      manualTags: ['工作'],
      notes: '初始备注'
    },
    draftTitle: 'Curator',
    draftUrl: '  https://curator.example/v2  ',
    draftParentId: '1',
    draftManualTags: ['工作'],
    draftTagInput: '',
    draftNotes: '初始备注',
    metadataLoaded: true
  })

  assert.equal(savePlan.dirty, true)
  assert.equal(savePlan.titleChanged, false)
  assert.equal(savePlan.urlChanged, true)
  assert.deepEqual(savePlan.updateChanges, { url: 'https://curator.example/v2' })
  assert.ok(savePlan.updateChanges)
  assert.equal(Object.hasOwn(savePlan.updateChanges, 'title'), false)
})

test('editing only tags or notes on empty or whitespace-padded original title never marks title changed', () => {
  const emptyTitlePlan = getPopupEditBookmarkSavePlan({
    bookmark: {
      title: '',
      url: 'https://curator.example/untitled',
      parentId: '1',
      manualTags: [],
      notes: ''
    },
    draftTitle: '',
    draftUrl: 'https://curator.example/untitled',
    draftParentId: '1',
    draftManualTags: ['收藏'],
    draftTagInput: '',
    draftNotes: '',
    metadataLoaded: true
  })

  assert.equal(emptyTitlePlan.dirty, true)
  assert.equal(emptyTitlePlan.titleChanged, false)
  assert.equal(emptyTitlePlan.urlChanged, false)
  assert.equal(emptyTitlePlan.updateChanges, null)
  assert.deepEqual(emptyTitlePlan.metadataPatch, { manualTags: ['收藏'] })

  const paddedTitlePlan = getPopupEditBookmarkSavePlan({
    bookmark: {
      title: '  Curator  ',
      url: 'https://curator.example/padded',
      parentId: '1',
      manualTags: ['工作'],
      notes: ''
    },
    draftTitle: '  Curator  ',
    draftUrl: 'https://curator.example/padded',
    draftParentId: '1',
    draftManualTags: ['工作'],
    draftTagInput: '',
    draftNotes: '仅更新备注',
    metadataLoaded: true
  })

  assert.equal(paddedTitlePlan.dirty, true)
  assert.equal(paddedTitlePlan.titleChanged, false)
  assert.equal(paddedTitlePlan.urlChanged, false)
  assert.equal(paddedTitlePlan.updateChanges, null)
  assert.deepEqual(paddedTitlePlan.metadataPatch, { notes: '仅更新备注' })
})

test('editing only manual tags emits manualTags-only metadataPatch without rewriting notes', () => {
  const savePlan = getPopupEditBookmarkSavePlan({
    bookmark: {
      title: 'Curator',
      url: 'https://curator.example/',
      parentId: '1',
      manualTags: ['工作'],
      notes: '保留原备注'
    },
    draftTitle: 'Curator',
    draftUrl: 'https://curator.example/',
    draftParentId: '1',
    draftManualTags: ['工作', '置顶'],
    draftTagInput: '',
    draftNotes: '保留原备注',
    metadataLoaded: true
  })

  assert.equal(savePlan.dirty, true)
  assert.equal(savePlan.manualTagsChanged, true)
  assert.equal(savePlan.notesChanged, false)
  assert.deepEqual(savePlan.metadataPatch, { manualTags: ['工作', '置顶'] })
  assert.equal(Object.hasOwn(savePlan.metadataPatch, 'notes'), false)
})

test('batch addManualTagsToBookmarksDetailed preserves AI tags, reports 12-tag truncation, and restores snapshot', async () => {
  const previousIndexedDb = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB')
  const previousChrome = Object.getOwnPropertyDescriptor(globalThis, 'chrome')
  const storageState: Record<string, unknown> = {}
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
          return undefined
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
          set(items: Record<string, unknown>, callback?: () => void) {
            Object.assign(storageState, structuredClone(items))
            callback?.()
          },
          remove(keys: string[] | string, callback?: () => void) {
            const targetKeys = Array.isArray(keys) ? keys : [keys]
            for (const key of targetKeys) {
              delete storageState[key]
            }
            callback?.()
          }
        }
      }
    }
  })

  try {
    const aiRecord = normalizeBookmarkTagRecord({
      bookmarkId: 'bm-ai',
      url: 'https://ai.example/docs',
      title: 'AI Docs',
      path: '书签栏',
      tags: ['AI标签1', 'AI标签2'],
      source: 'ai_naming',
      updatedAt: 100
    })
    const fullRecord = normalizeBookmarkTagRecord({
      bookmarkId: 'bm-full',
      url: 'https://full.example/docs',
      title: 'Full Tags',
      path: '书签栏',
      manualTags: ['t1', 't2', 't3', 't4', 't5', 't6', 't7', 't8', 't9', 't10', 't11', 't12'],
      source: 'manual',
      updatedAt: 100
    })
    assert.ok(aiRecord && fullRecord)
    await saveBookmarkTagIndex({
      version: 1,
      updatedAt: 100,
      records: {
        'bm-ai': aiRecord,
        'bm-full': fullRecord
      }
    })

    const result = await addManualTagsToBookmarksDetailed(
      [
        { id: 'bm-ai', url: 'https://ai.example/docs', title: 'AI Docs' },
        { id: 'bm-full', url: 'https://full.example/docs', title: 'Full Tags' }
      ],
      ['精选'],
      200
    )

    assert.deepEqual(result.updatedBookmarkIds, ['bm-ai'])
    assert.deepEqual(result.truncatedBookmarkIds, ['bm-full'])
    assert.deepEqual(result.skippedBookmarkIds, ['bm-full'])
    assert.deepEqual(result.index.records['bm-ai']?.manualTags, ['AI标签1', 'AI标签2', '精选'])
    assert.equal(result.undoEntries.length, 1)

    const restored = await restoreManualTagsSnapshot(result.undoEntries, 300)
    assert.equal(restored.records['bm-ai']?.manualTags, undefined)
    assert.deepEqual(restored.records['bm-ai']?.tags, ['AI标签1', 'AI标签2'])
  } finally {
    __resetBookmarkTagRepositoryForTest()
    if (previousIndexedDb) {
      Object.defineProperty(globalThis, 'indexedDB', previousIndexedDb)
    } else {
      delete (globalThis as { indexedDB?: unknown }).indexedDB
    }
    if (previousChrome) {
      Object.defineProperty(globalThis, 'chrome', previousChrome)
    } else {
      delete (globalThis as { chrome?: unknown }).chrome
    }
  }
})

test('syncPopupEditBookmarkDraft updates undirtied base and draft fields while preserving user edits', () => {
  const afterBookmarkRefresh = syncPopupEditBookmarkDraft(
    {
      baseTitle: 'Old Title',
      baseUrl: 'https://old.example/',
      baseParentId: '1',
      baseManualTags: ['work'],
      baseNotes: 'Old note',
      draftTitle: 'User Edited Title',
      draftUrl: 'https://old.example/',
      draftParentId: '1',
      draftManualTags: ['work'],
      draftTagInput: '',
      draftNotes: 'Old note',
      tagsDirty: false,
      notesDirty: false
    },
    {
      title: 'External Title',
      url: 'https://updated.example/',
      parentId: '2',
      syncBookmarkFields: true
    }
  )

  assert.equal(afterBookmarkRefresh.changed, true)
  assert.equal(afterBookmarkRefresh.baseTitle, 'Old Title')
  assert.equal(afterBookmarkRefresh.draftTitle, 'User Edited Title')
  assert.equal(afterBookmarkRefresh.baseUrl, 'https://updated.example/')
  assert.equal(afterBookmarkRefresh.draftUrl, 'https://updated.example/')
  assert.equal(afterBookmarkRefresh.baseParentId, '2')
  assert.equal(afterBookmarkRefresh.draftParentId, '2')

  const afterMetadataRefresh = syncPopupEditBookmarkDraft(
    {
      ...afterBookmarkRefresh,
      draftNotes: 'User Edited Note',
      notesDirty: true
    },
    {
      manualTags: ['work', 'external-tag'],
      notes: 'External Note',
      syncMetadataFields: true
    }
  )

  assert.equal(afterMetadataRefresh.changed, true)
  assert.deepEqual(afterMetadataRefresh.baseManualTags, ['work', 'external-tag'])
  assert.deepEqual(afterMetadataRefresh.draftManualTags, ['work', 'external-tag'])
  assert.equal(afterMetadataRefresh.baseNotes, 'Old note')
  assert.equal(afterMetadataRefresh.draftNotes, 'User Edited Note')

  const savePlan = getPopupEditBookmarkSavePlan({
    bookmark: {
      title: afterMetadataRefresh.baseTitle,
      url: afterMetadataRefresh.baseUrl,
      parentId: afterMetadataRefresh.baseParentId,
      manualTags: afterMetadataRefresh.baseManualTags,
      notes: afterMetadataRefresh.baseNotes
    },
    draftTitle: afterMetadataRefresh.draftTitle,
    draftUrl: afterMetadataRefresh.draftUrl,
    draftParentId: afterMetadataRefresh.draftParentId,
    draftManualTags: afterMetadataRefresh.draftManualTags,
    draftTagInput: afterMetadataRefresh.draftTagInput,
    draftNotes: afterMetadataRefresh.draftNotes,
    metadataLoaded: true
  })

  assert.equal(savePlan.titleChanged, true)
  assert.equal(savePlan.urlChanged, false)
  assert.equal(savePlan.parentChanged, false)
  assert.equal(savePlan.manualTagsChanged, false)
  assert.equal(savePlan.notesChanged, true)
  assert.deepEqual(savePlan.updateChanges, { title: 'User Edited Title' })
  assert.deepEqual(savePlan.metadataPatch, { notes: 'User Edited Note' })
})
