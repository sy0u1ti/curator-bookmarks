import assert from 'node:assert/strict'
import { beforeEach, test } from 'node:test'
import { IDBFactory } from 'fake-indexeddb'
import {
  buildBackupRestorePreview,
  describeBackupRestoreMode,
  parseCuratorBackupFile,
  restoreCuratorBackup
} from './backup.js'
import { NEWTAB_BACKUP_FIELDS } from './backup-newtab.js'
import { __resetBookmarkTagRepositoryForTest, loadBookmarkTagIndex, saveManualBookmarkTags, setBookmarkNotes } from './bookmark-tags.js'
import { STORAGE_KEYS } from './constants.js'
import { RSS_CACHE_STORAGE_KEY } from './rss-feed.js'

let storageState: Record<string, unknown> = {}
let bookmarkNodes = new Map<string, chrome.bookmarks.BookmarkTreeNode>()
let nextBookmarkId = 200
let storageSetCalls = 0
let customGetStorage: ((keys?: unknown) => Promise<Record<string, unknown>>) | null = null
let customGetTree: (() => Promise<chrome.bookmarks.BookmarkTreeNode[]>) | null = null

function buildTree(id = '0'): chrome.bookmarks.BookmarkTreeNode {
  const node = bookmarkNodes.get(id)
  if (!node) throw new Error(`Missing node ${id}`)
  const children = [...bookmarkNodes.values()]
    .filter((item) => item.parentId === id)
    .map((item) => buildTree(item.id))
  return node.url ? { ...node } : { ...node, children }
}

let runtimeError = ''

function invokeChromeCallback<TArgs extends unknown[]>(
  callback: ((...args: TArgs) => void) | undefined,
  args: TArgs,
  errorMessage = ''
) {
  runtimeError = errorMessage
  try {
    callback?.(...args)
  } finally {
    runtimeError = ''
  }
}

function resetFixture() {
  storageState = {}
  runtimeError = ''
  nextBookmarkId = 200
  storageSetCalls = 0
  customGetStorage = null
  customGetTree = null
  bookmarkNodes = new Map([
    ['0', { id: '0', title: '', syncing: false }],
    ['1', { id: '1', parentId: '0', title: 'Bookmarks Bar', syncing: false }],
    ['10', { id: '10', parentId: '1', title: 'Alpha', url: 'https://alpha.example/a', syncing: false }],
    ['11', { id: '11', parentId: '1', title: 'Beta', url: 'https://beta.example/b', syncing: false }],
    ['12', { id: '12', parentId: '1', title: 'Gamma', url: 'https://gamma.example/c', syncing: false }]
  ])
  __resetBookmarkTagRepositoryForTest()
  Object.defineProperty(globalThis, 'indexedDB', { configurable: true, writable: true, value: new IDBFactory() })
  Object.defineProperty(globalThis, 'chrome', {
    configurable: true,
    value: {
      runtime: {
        get lastError() { return runtimeError ? { message: runtimeError } : undefined },
        getManifest: () => ({ version: '1.6.1' })
      },
      storage: {
        local: {
          get(keys: string | string[] | Record<string, unknown> | null, callback?: (items: Record<string, unknown>) => void) {
            const finish = (promise: Promise<Record<string, unknown>>) => {
              if (!callback) return promise
              promise.then(
                (items) => invokeChromeCallback(callback, [items]),
                (err) => invokeChromeCallback(callback, [{}], err instanceof Error ? err.message : String(err))
              )
              return undefined
            }
            if (customGetStorage) return finish(customGetStorage(keys))
            const out: Record<string, unknown> = {}
            if (keys == null) Object.assign(out, structuredClone(storageState))
            else if (typeof keys === 'string') {
              if (Object.prototype.hasOwnProperty.call(storageState, keys)) out[keys] = structuredClone(storageState[keys])
            } else if (Array.isArray(keys)) {
              for (const key of keys) {
                if (Object.prototype.hasOwnProperty.call(storageState, key)) out[key] = structuredClone(storageState[key])
              }
            } else {
              for (const [key, fallback] of Object.entries(keys)) {
                out[key] = Object.prototype.hasOwnProperty.call(storageState, key) ? structuredClone(storageState[key]) : fallback
              }
            }
            if (!callback) return Promise.resolve(out)
            invokeChromeCallback(callback, [out])
            return undefined
          },
          set(items: Record<string, unknown>, callback?: () => void) {
            storageSetCalls += 1
            Object.assign(storageState, structuredClone(items))
            if (!callback) return Promise.resolve()
            invokeChromeCallback(callback, [])
            return undefined
          },
          remove(keys: string | string[], callback?: () => void) {
            for (const key of Array.isArray(keys) ? keys : [keys]) delete storageState[key]
            if (!callback) return Promise.resolve()
            invokeChromeCallback(callback, [])
            return undefined
          }
        }
      },
      bookmarks: {
        getTree(callback?: (tree: chrome.bookmarks.BookmarkTreeNode[]) => void) {
          if (customGetTree) {
            const promise = customGetTree()
            if (!callback) return promise
            promise.then(
              (tree) => invokeChromeCallback(callback, [tree]),
              (err) => invokeChromeCallback(callback, [[]], err instanceof Error ? err.message : String(err))
            )
            return undefined
          }
          const tree = [buildTree('0')]
          if (!callback) return Promise.resolve(tree)
          invokeChromeCallback(callback, [tree])
          return undefined
        },
        create(details: { parentId?: string; title?: string; url?: string }, callback?: (node: chrome.bookmarks.BookmarkTreeNode) => void) {
          const id = String(++nextBookmarkId)
          const node: chrome.bookmarks.BookmarkTreeNode = {
            id,
            parentId: details.parentId || '1',
            title: details.title || '',
            ...(details.url ? { url: details.url } : {}),
            syncing: false
          }
          bookmarkNodes.set(id, node)
          if (!callback) return Promise.resolve({ ...node })
          invokeChromeCallback(callback, [{ ...node }])
          return undefined
        },
        removeTree(id: string, callback?: () => void) {
          bookmarkNodes.delete(id)
          if (!callback) return Promise.resolve()
          invokeChromeCallback(callback, [])
          return undefined
        }
      }
    }
  })
}
function makeBaseBackup(overrides: Record<string, unknown> = {}) {
  const storageOverrides = (overrides.storage as Record<string, unknown> | undefined) || {}
  return parseCuratorBackupFile({
    app: 'curator-bookmarks',
    kind: 'full-backup',
    schemaVersion: 1,
    exportedAt: '2026-11-27T00:00:00.000Z',
    extensionVersion: '1.6.1',
    manifestVersion: 3,
    source: overrides.source ?? 'manual',
    chromeBookmarks: overrides.chromeBookmarks ?? { exportedAt: '2026-11-27T00:00:00.000Z', tree: [] },
    storage: {
      bookmarkTagIndex: { version: 1, updatedAt: 100, records: {} },
      recycleBin: [],
      ignoreRules: { bookmarks: [], domains: [], folders: [] },
      redirectCache: null,
      newTab: {},
      preferences: {},
      popupPreferences: null,
      aiRejectedSuggestions: [],
      aiProviderSettings: { apiKeyRedacted: true },
      ...storageOverrides
    }
  })
}

beforeEach(() => {
  resetFixture()
})

test('preview and final restore warning count confirmed recycle IDs without publishing them', async () => {
  const backup = makeBaseBackup()
  const row = (bookmarkId: string, recycleId = 'dormant-recycle-' + bookmarkId) => ({
    bookmarkId, recycleId, url: 'https://qa.invalid/' + bookmarkId, parentId: '1', deletedAt: 1
  })
  const prepared = { id: 'prepared', phase: 'prepared', entries: [row('A')] }
  const confirmed = { id: 'confirmed', phase: 'confirmed', entries: [row('B')] }
  const preview = async () => (await buildBackupRestorePreview(backup)).modes.find(item => item.mode === 'safeFull')!.willReplace
  const final = async () => (await describeBackupRestoreMode(backup, 'safeFull')).willReplace
  storageState[STORAGE_KEYS.recycleBin] = []
  storageState[STORAGE_KEYS.dormantRecycleJournal] = [prepared]
  assert.doesNotMatch(await preview(), /回收站（备份为空，将清空当前/)
  storageState[STORAGE_KEYS.dormantRecycleJournal] = [prepared, confirmed]
  const saved = structuredClone(storageState)
  assert.match(await final(), /回收站（备份为空，将清空当前 1 条）/)
  assert.match(await preview(), /回收站（备份为空，将清空当前 1 条）/)
  for (const mode of ['newTabOnly', 'tagsOnly', 'bookmarksOnly'] as const) {
    assert.doesNotMatch((await describeBackupRestoreMode(backup, mode)).willReplace, /回收站/)
  }
  assert.deepEqual(storageState, saved)
  storageState[STORAGE_KEYS.recycleBin] = [{ ...row('B'), restoringAt: 27 }, row('B', 'another-deletion')]
  assert.match(await final(), /回收站（备份为空，将清空当前 2 条）/)
  storageState[STORAGE_KEYS.dormantRecycleJournal] = 'unreadable'
  await assert.rejects(final, /回收/)
  for (const mode of ['newTabOnly', 'tagsOnly', 'bookmarksOnly'] as const) {
    assert.equal((await describeBackupRestoreMode(backup, mode)).expectedRecycleIds, undefined)
  }
  customGetStorage = async () => undefined
  await assert.rejects(final, /读取/)
  assert.equal(storageSetCalls, 0)
})

test('preview and mode summaries accurately distinguish local empty-collection wipes, bookmarksOnly preservation, and newTabOnly with vs without notes', async () => {
  storageState[STORAGE_KEYS.recycleBin] = [
    { recycleId: 'r-1', title: 'Local Deleted 1', url: 'https://deleted.example/1', deletedAt: 100 },
    { recycleId: 'r-2', title: 'Local Deleted 2', url: 'https://deleted.example/2', deletedAt: 200 }
  ]
  storageState[NEWTAB_BACKUP_FIELDS.notes] = { content: '本地便签', updatedAt: 100 }

  const withoutNotes = makeBaseBackup({
    storage: { newTab: { backgroundSettings: { type: 'color', value: '#111111' } } }
  })
  const preview = await buildBackupRestorePreview(withoutNotes, 'minimal.json')
  const safeFull = preview.modes.find((m) => m.mode === 'safeFull')!
  const bookmarksOnly = preview.modes.find((m) => m.mode === 'bookmarksOnly')!
  const newTabNoNotes = preview.modes.find((m) => m.mode === 'newTabOnly')!

  assert.match(safeFull.willReplace, /回收站（备份为空，将清空当前 2 条）/)
  assert.match(safeFull.willReplace, /新标签页外观与布局/)
  assert.doesNotMatch(safeFull.willReplace, /便签|订阅|提醒|稍后读|AI 服务非密钥设置|类功能偏好/)
  assert.match(safeFull.willPreserve, /不会替换整个 Chrome 书签树/)
  assert.ok(preview.warnings.some((w) => w.includes('空回收站清空本地现有的 2 条回收站记录')))

  assert.match(bookmarksOnly.willPreserve, /回收站、忽略规则与其他清理记录/)
  assert.doesNotMatch(bookmarksOnly.willReplace, /回收站|忽略规则/)

  assert.match(newTabNoNotes.willReplace, /新标签页外观与布局/)
  assert.doesNotMatch(newTabNoNotes.willReplace, /便签|订阅|提醒|稍后读/)
  assert.match(newTabNoNotes.willPreserve, /本备份未包含的新标签页项/)

  const withNotes = makeBaseBackup({
    storage: {
      newTab: {
        backgroundSettings: { type: 'color', value: '#111111' },
        notes: { content: '备份便签', updatedAt: 200 }
      }
    }
  })
  const newTabWithNotes = await describeBackupRestoreMode(withNotes, 'newTabOnly')
  assert.match(newTabWithNotes.willReplace, /新标签页外观与布局/)
  assert.match(newTabWithNotes.willReplace, /便签/)
  assert.doesNotMatch(newTabWithNotes.willReplace, /订阅|提醒|稍后读/)

  const noNewTab = makeBaseBackup({ storage: { newTab: {} } })
  const noNewTabMode = await describeBackupRestoreMode(noNewTab, 'newTabOnly')
  assert.match(noNewTabMode.willReplace, /无（本备份不包含可写入的新标签页字段）/)
  assert.match(noNewTabMode.willPreserve, /当前新标签页数据/)
})

test('auto recovery point with empty bookmark tree discloses full current-bookmark tag wipe matching actual restore', async () => {
  const postBackupBookmark = { id: '10', title: 'Alpha', url: 'https://alpha.example/a', path: 'Bookmarks Bar' }
  await saveManualBookmarkTags(postBackupBookmark, ['later-tag'])
  await setBookmarkNotes(postBackupBookmark, '后新增备注')

  const emptyAutoPoint = makeBaseBackup({
    source: 'auto',
    chromeBookmarks: { exportedAt: '2026-11-27T00:00:00.000Z', tree: [] }
  })

  const preview = await buildBackupRestorePreview(emptyAutoPoint, 'auto-empty.json')
  const tagsOnly = await describeBackupRestoreMode(emptyAutoPoint, 'tagsOnly')
  const bookmarksOnly = await describeBackupRestoreMode(emptyAutoPoint, 'bookmarksOnly')
  const safeFull = await describeBackupRestoreMode(emptyAutoPoint, 'safeFull')

  assert.match(tagsOnly.willReplace, /当前全部书签的标签与笔记.*清空当前全部书签/)
  assert.doesNotMatch(tagsOnly.willReplace, /恢复点范围内匹配书签/)
  assert.match(bookmarksOnly.willReplace, /当前全部书签的标签与笔记/)
  assert.match(safeFull.willReplace, /当前全部书签的标签与笔记/)
  assert.ok(preview.warnings.some((w) => w.includes('按当前全部书签范围清空现有标签与笔记')))

  await restoreCuratorBackup(emptyAutoPoint, 'tagsOnly')
  assert.equal(bookmarkNodes.has('10'), true)
  const afterTags = await loadBookmarkTagIndex()
  assert.equal(afterTags.records['10'], undefined)
})

test('newTabOnly discloses non-appearance data wipes (customBangs, calculatorState) and collateral RSS cache pruning', async () => {
  storageState[NEWTAB_BACKUP_FIELDS.customBangs] = [{ key: 'gh', label: 'GitHub', urlTemplate: 'https://github.com/search?q={query}' }]
  storageState[NEWTAB_BACKUP_FIELDS.calculatorState] = {
    version: 1,
    updatedAt: 100,
    baseFontSizePx: 14,
    history: [{ id: 'c1', expression: '1+1', result: '2', createdAt: 100 }]
  }
  storageState[NEWTAB_BACKUP_FIELDS.rssFeeds] = {
    version: 1,
    feeds: [{ id: 'feed-old', title: 'Old Feed', url: 'https://old.example/rss', addedAt: 10 }],
    readItemIds: [],
    refreshMinutes: 30,
    updatedAt: 100
  }
  storageState[RSS_CACHE_STORAGE_KEY] = {
    version: 1,
    entries: {
      'feed-old': { feedId: 'feed-old', fetchedAt: 100, items: [{ id: 'i1', title: 'Old Post', url: 'https://old.example/1', publishedAt: 100 }] }
    }
  }

  const backup = makeBaseBackup({
    storage: {
      newTab: {
        customBangs: [],
        calculatorState: { version: 1, updatedAt: 200, baseFontSizePx: 14, history: [] },
        rssFeeds: {
          version: 1,
          feeds: [{ id: 'feed-new', title: 'New Feed', url: 'https://new.example/rss', addedAt: 20 }],
          readItemIds: [],
          refreshMinutes: 30,
          updatedAt: 200
        }
      }
    }
  })

  const preview = await buildBackupRestorePreview(backup, 'newtab-data.json')
  const mode = await describeBackupRestoreMode(backup, 'newTabOnly')

  assert.match(mode.willReplace, /自定义搜索指令（备份为空，将清空当前 1 条）/)
  assert.match(mode.willReplace, /计算器历史（备份为空，将清空当前 1 条）/)
  assert.match(mode.willReplace, /订阅（并清除 1 个旧源的缓存文章）/)
  assert.doesNotMatch(mode.willReplace, /新标签页外观与布局/)
  assert.ok(preview.warnings.some((w) => w.includes('自定义搜索指令（当前 1 条）') && w.includes('计算器历史（当前 1 条）')))
  assert.ok(preview.warnings.some((w) => w.includes('清除 1 个旧订阅源的本地缓存文章')))

  await restoreCuratorBackup(backup, 'newTabOnly')
  assert.deepEqual(storageState[NEWTAB_BACKUP_FIELDS.customBangs], [])
  assert.deepEqual((storageState[NEWTAB_BACKUP_FIELDS.calculatorState] as { history: unknown[] }).history, [])
  assert.deepEqual((storageState[RSS_CACHE_STORAGE_KEY] as { entries: Record<string, unknown> }).entries, {})
})

test('workspace pinned items and ignore rules judge emptiness after reference remapping and count pinned items accurately', async () => {
  storageState[NEWTAB_BACKUP_FIELDS.workspaceSettings] = {
    activeWorkspaceId: 'w1',
    workspaces: [{ id: 'w1', name: 'Work', pinnedIds: ['10', '11', '12'] }]
  }
  storageState[STORAGE_KEYS.ignoreRules] = {
    bookmarks: [],
    domains: [{ domain: 'keep.example', createdAt: 100 }],
    folders: []
  }

  const unmappableBackup = makeBaseBackup({
    storage: {
      ignoreRules: {
        bookmarks: [{ bookmarkId: '999', url: 'https://ghost.example/x', title: 'Ghost', createdAt: 100 }],
        domains: [],
        folders: []
      },
      newTab: {
        workspaceSettings: {
          activeWorkspaceId: 'w1',
          workspaces: [{ id: 'w1', name: 'Work', pinnedIds: ['999'] }]
        }
      }
    }
  })

  const newTabMode = await describeBackupRestoreMode(unmappableBackup, 'newTabOnly')
  assert.match(newTabMode.willReplace, /工作区固定项（映射后为空，将清空当前 3 项）/)
  assert.doesNotMatch(newTabMode.willReplace, /清空当前 1 个/)

  const explicitEmptyPins = makeBaseBackup({
    storage: {
      newTab: {
        workspaceSettings: {
          activeWorkspaceId: 'w1',
          workspaces: [{ id: 'w1', name: 'Work', pinnedIds: [] }]
        }
      }
    }
  })
  const emptyPinsMode = await describeBackupRestoreMode(explicitEmptyPins, 'newTabOnly')
  assert.match(emptyPinsMode.willReplace, /工作区固定项（备份为空，将清空当前 3 项）/)

  const safeFullPreview = await buildBackupRestorePreview(unmappableBackup, 'unmappable.json')
  const safeFullMode = safeFullPreview.modes.find((m) => m.mode === 'safeFull')!
  assert.match(safeFullMode.willReplace, /忽略规则（映射后为空，将清空当前 1 条）/)
  assert.ok(safeFullPreview.warnings.some((w) => w.includes('忽略规则映射结果为空，将清空本地现有的 1 条忽略规则')))

  await restoreCuratorBackup(unmappableBackup, 'newTabOnly')
  assert.deepEqual(
    (storageState[NEWTAB_BACKUP_FIELDS.workspaceSettings] as { workspaces: Array<{ pinnedIds: string[] }> }).workspaces[0].pinnedIds,
    []
  )
  await restoreCuratorBackup(unmappableBackup, 'safeFull', (await describeBackupRestoreMode(unmappableBackup, 'safeFull')).expectedRecycleIds)
  assert.deepEqual(storageState[STORAGE_KEYS.ignoreRules], { bookmarks: [], domains: [], folders: [] })
})

test('describeBackupRestoreMode uses live bookmark tree and deduplicates identical missing URLs in the same folder like the restore engine', async () => {
  const backupWithExisting = makeBaseBackup({
    chromeBookmarks: {
      exportedAt: '2026-11-27T00:00:00.000Z',
      tree: [{
        id: '0',
        title: '',
        children: [{
          id: '1',
          parentId: '0',
          title: 'Bookmarks Bar',
          children: [{ id: '10', parentId: '1', title: 'Alpha', url: 'https://alpha.example/a' }]
        }]
      }]
    }
  })

  const beforeDelete = await describeBackupRestoreMode(backupWithExisting, 'bookmarksOnly')
  assert.match(beforeDelete.willReplace, /无（本备份无缺失书签或标签数据）/)

  bookmarkNodes.delete('10')
  const afterDelete = await describeBackupRestoreMode(backupWithExisting, 'bookmarksOnly')
  assert.match(afterDelete.willReplace, /补回 1 条缺失书签/)

  const duplicateInSameFolder = makeBaseBackup({
    chromeBookmarks: {
      exportedAt: '2026-11-27T00:00:00.000Z',
      tree: [{
        id: '0',
        title: '',
        children: [{
          id: '1',
          parentId: '0',
          title: 'Bookmarks Bar',
          children: [
            { id: '50', parentId: '1', title: 'Dup 1', url: 'https://dup.example/same' },
            { id: '51', parentId: '1', title: 'Dup 2', url: 'https://dup.example/same' }
          ]
        }]
      }]
    }
  })

  const dupSummary = await describeBackupRestoreMode(duplicateInSameFolder, 'bookmarksOnly')
  assert.match(dupSummary.willReplace, /补回 1 条缺失书签/)
  assert.doesNotMatch(dupSummary.willReplace, /补回 2 条/)
  const restoreResult = await restoreCuratorBackup(duplicateInSameFolder, 'bookmarksOnly')
  assert.equal(restoreResult.restored.copiedBookmarks, 1)
})

test('describeBackupRestoreMode leaves zero unhandledRejection when local storage and bookmark tree both reject', async () => {
  const unhandled: unknown[] = []
  const onUnhandled = (reason: unknown) => { unhandled.push(reason) }
  process.on('unhandledRejection', onUnhandled)
  try {
    customGetStorage = () => Promise.reject(new Error('local read failed'))
    customGetTree = () => new Promise((_, reject) => {
      setTimeout(() => reject(new Error('tree unavailable')), 10)
    })
    const backup = makeBaseBackup()
    await assert.rejects(() => describeBackupRestoreMode(backup, 'safeFull'), /local read failed|tree unavailable/)
    await new Promise((resolve) => setTimeout(resolve, 30))
    assert.deepEqual(unhandled, [])
  } finally {
    process.off('unhandledRejection', onUnhandled)
  }
})

test('non-appearance newTab settings (privacyMode, folderSettings, frequentSitesPrefs, clockPrefs.worldClocks) are explicitly disclosed without hiding behind appearance', async () => {
  storageState[NEWTAB_BACKUP_FIELDS.privacyMode] = true
  storageState[NEWTAB_BACKUP_FIELDS.folderSettings] = { selectedFolderIds: ['1'] }
  storageState[NEWTAB_BACKUP_FIELDS.frequentSitesPrefs] = { viewMode: 'top', hiddenHosts: ['old.example'] }
  storageState[NEWTAB_BACKUP_FIELDS.clockPrefs] = {
    worldClocks: [{ id: 'tz1', label: 'Tokyo', timeZone: 'Asia/Tokyo' }]
  }

  const functionalBackup = makeBaseBackup({
    storage: {
      newTab: {
        privacyMode: false,
        folderSettings: { selectedFolderIds: [] },
        frequentSitesPrefs: { hiddenHosts: ['new.example'] }
      }
    }
  })

  const functionalPreview = await buildBackupRestorePreview(functionalBackup, 'functional.json')
  const functionalMode = await describeBackupRestoreMode(functionalBackup, 'newTabOnly')
  assert.doesNotMatch(functionalMode.willReplace, /新标签页外观与布局/)
  assert.match(functionalMode.willReplace, /演示隐私护盾（将关闭当前护盾）/)
  assert.match(functionalMode.willReplace, /书签来源文件夹（备份为空，将清空当前 1 个）/)
  assert.match(functionalMode.willReplace, /常访站隐藏列表/)
  assert.ok(functionalPreview.warnings.some((w) => w.includes('关闭当前已开启的演示隐私护盾')))
  assert.ok(functionalPreview.warnings.some((w) => w.includes('书签来源文件夹（当前 1 个）')))

  await restoreCuratorBackup(functionalBackup, 'newTabOnly')
  assert.equal(storageState[NEWTAB_BACKUP_FIELDS.privacyMode], false)
  assert.deepEqual((storageState[NEWTAB_BACKUP_FIELDS.folderSettings] as { selectedFolderIds: string[] }).selectedFolderIds, [])
  assert.deepEqual((storageState[NEWTAB_BACKUP_FIELDS.frequentSitesPrefs] as { hiddenHosts: string[] }).hiddenHosts, ['new.example'])

  const clockOnlyBackup = makeBaseBackup({
    storage: { newTab: { clockPrefs: { worldClocks: [] } } }
  })
  const clockPreview = await buildBackupRestorePreview(clockOnlyBackup, 'clock-empty.json')
  const clockMode = await describeBackupRestoreMode(clockOnlyBackup, 'newTabOnly')
  assert.doesNotMatch(clockMode.willReplace, /新标签页外观与布局/)
  assert.match(clockMode.willReplace, /时钟时区（备份为空，将清空当前 1 个）/)
  assert.ok(clockPreview.warnings.some((w) => w.includes('时钟时区（当前 1 个）')))

  await restoreCuratorBackup(clockOnlyBackup, 'newTabOnly')
  assert.deepEqual((storageState[NEWTAB_BACKUP_FIELDS.clockPrefs] as { worldClocks: unknown[] }).worldClocks, [])
})

test('workspaceSettings deletion of named workspaces and active selection is distinguished from pinned items and spaces', async () => {
  storageState[NEWTAB_BACKUP_FIELDS.workspaceSettings] = {
    activeWorkspaceId: 'w1',
    workspaces: [
      { id: 'w1', name: 'Work', pinnedIds: [] },
      { id: 'w2', name: 'Personal', pinnedIds: [] }
    ]
  }
  const clearWorkspacesBackup = makeBaseBackup({
    storage: {
      newTab: {
        workspaceSettings: { activeWorkspaceId: 'w3', workspaces: [] }
      }
    }
  })

  const preview = await buildBackupRestorePreview(clearWorkspacesBackup, 'ws-clear.json')
  const mode = await describeBackupRestoreMode(clearWorkspacesBackup, 'newTabOnly')
  assert.match(mode.willReplace, /工作区列表与当前选择（备份为空，将清空当前 2 个工作区）/)
  assert.doesNotMatch(mode.willReplace, /空的工作区固定项|工作区空间/)
  assert.ok(preview.warnings.some((w) => w.includes('工作区列表（当前 2 个）')))

  await restoreCuratorBackup(clearWorkspacesBackup, 'newTabOnly')
  assert.deepEqual(storageState[NEWTAB_BACKUP_FIELDS.workspaceSettings], { activeWorkspaceId: 'w3', workspaces: [] })
})

test('auto recovery point with bookmark tree discloses clearing local tags and notes for unscored bookmarks and post-snapshot notes', async () => {
  const bmA = { id: '10', title: 'Alpha', url: 'https://alpha.example/a', path: 'Bookmarks Bar' }
  const bmB = { id: '11', title: 'Beta', url: 'https://beta.example/b', path: 'Bookmarks Bar' }
  await saveManualBookmarkTags(bmA, ['tag-a'])
  await setBookmarkNotes(bmA, '快照后新增给 A 的笔记')
  await saveManualBookmarkTags(bmB, ['tag-b'])
  await setBookmarkNotes(bmB, '快照后新增给 B 的笔记')

  const autoWithTree = makeBaseBackup({
    source: 'auto',
    chromeBookmarks: {
      exportedAt: '2026-11-27T00:00:00.000Z',
      tree: [{ id: '0', title: '', children: [{ id: '1', parentId: '0', title: 'Bookmarks Bar', children: [
        { id: '10', parentId: '1', title: 'Alpha', url: 'https://alpha.example/a' },
        { id: '11', parentId: '1', title: 'Beta', url: 'https://beta.example/b' }
      ] }] }]
    },
    storage: {
      bookmarkTagIndex: {
        version: 1,
        updatedAt: 50,
        records: { '10': makeTagRow('10', 'Alpha', 'https://alpha.example/a', { tag: 'tag-a', updatedAt: 50 }) }
      }
    }
  })

  const preview = await buildBackupRestorePreview(autoWithTree, 'auto-tree.json')
  const tagsOnly = await describeBackupRestoreMode(autoWithTree, 'tagsOnly')
  const safeFull = await describeBackupRestoreMode(autoWithTree, 'safeFull')

  assert.match(tagsOnly.willReplace, /范围内无备份标签记录的书签会清除现有标签与笔记.*清除 1 条本地标签\/笔记记录及 1 条后续新增备注/)
  assert.match(safeFull.willReplace, /范围内无备份标签记录的书签会清除现有标签与笔记/)
  assert.ok(preview.warnings.some((w) => w.includes('清除当前 1 条范围内无备份记录的本地标签/笔记及 1 条快照后新增的本地备注')))

  await restoreCuratorBackup(autoWithTree, 'tagsOnly')
  assert.equal(bookmarkNodes.has('11'), true)
  const after = await loadBookmarkTagIndex()
  assert.equal(after.records['11'], undefined)
  assert.equal(after.records['10']?.notes || '', '')
})

test('simulated restore root title never falsely matches static Curator Restore path in folder ignore rules', async () => {
  storageState[STORAGE_KEYS.ignoreRules] = {
    bookmarks: [],
    domains: [{ domain: 'keep.example', createdAt: 100 }],
    folders: []
  }
  const backup = makeBaseBackup({
    chromeBookmarks: {
      exportedAt: '2026-11-27T00:00:00.000Z',
      tree: [{
        id: '0',
        title: '',
        children: [{
          id: '1',
          parentId: '0',
          title: 'Bookmarks Bar',
          children: [{ id: '88', parentId: '1', title: 'Missing', url: 'https://missing.example/m' }]
        }]
      }]
    },
    storage: {
      ignoreRules: {
        bookmarks: [],
        domains: [],
        folders: [{ folderId: '999', title: 'Curator Restore', path: 'Bookmarks Bar / Curator Restore', createdAt: 100 }]
      }
    }
  })

  const preview = await buildBackupRestorePreview(backup, 'virtual-folder.json')
  const safeFull = preview.modes.find((m) => m.mode === 'safeFull')!
  assert.match(safeFull.willReplace, /忽略规则（映射后为空，将清空当前 1 条）/)
  assert.ok(preview.warnings.some((w) => w.includes('忽略规则映射结果为空，将清空本地现有的 1 条忽略规则')))
})

test('preview warnings and mode summaries both report deduplicated bookmark copy count for duplicate missing URLs in same folder', async () => {
  const duplicateInSameFolder = makeBaseBackup({
    chromeBookmarks: {
      exportedAt: '2026-11-27T00:00:00.000Z',
      tree: [{
        id: '0',
        title: '',
        children: [{
          id: '1',
          parentId: '0',
          title: 'Bookmarks Bar',
          children: [
            { id: '50', parentId: '1', title: 'Dup 1', url: 'https://dup2.example/same' },
            { id: '51', parentId: '1', title: 'Dup 2', url: 'https://dup2.example/same' }
          ]
        }]
      }]
    }
  })

  const preview = await buildBackupRestorePreview(duplicateInSameFolder, 'dup-same-folder.json')
  assert.equal(preview.counts.missingBookmarkUrls, 2)
  assert.ok(preview.warnings.some((w) => w.includes('2 个备份书签实例当前不存在') && w.includes('去重复制 1 条')))
  assert.match(preview.modes.find((m) => m.mode === 'safeFull')!.willReplace, /补回 1 条缺失书签/)
  assert.match(preview.modes.find((m) => m.mode === 'bookmarksOnly')!.willReplace, /补回 1 条缺失书签/)
})

test('preview performs zero storage writes and zero IndexedDB creation on legacy full local tag copy, and broken tag store never blocks manual newTab preview', async () => {
  const legacyFullCopy = {
    version: 1,
    updatedAt: 500,
    records: { '10': makeTagRow('10', 'Alpha', 'https://alpha.example/a', { tag: 'legacy-tag', notes: '完整旧副本备注', updatedAt: 500 }) }
  }
  storageState[STORAGE_KEYS.bookmarkTagIndex] = structuredClone(legacyFullCopy)

  const manualBackup = makeBaseBackup({
    storage: { newTab: { notes: { content: '新便签', updatedAt: 600 } } }
  })
  const autoBackup = makeBaseBackup({
    source: 'auto',
    chromeBookmarks: {
      exportedAt: '2026-11-27T00:00:00.000Z',
      tree: [{
        id: '0',
        title: '',
        children: [{ id: '1', parentId: '0', title: 'Bookmarks Bar', children: [{ id: '10', parentId: '1', title: 'Alpha', url: 'https://alpha.example/a' }] }]
      }]
    }
  })

  await buildBackupRestorePreview(manualBackup, 'manual.json')
  await describeBackupRestoreMode(manualBackup, 'safeFull')
  const autoPreview = await buildBackupRestorePreview(autoBackup, 'auto.json')
  await describeBackupRestoreMode(autoBackup, 'tagsOnly')

  assert.equal(storageSetCalls, 0)
  const dbs = typeof indexedDB.databases === 'function' ? await indexedDB.databases() : []
  assert.equal(dbs.some((db) => db.name === 'curatorData'), false)
  assert.deepEqual(storageState[STORAGE_KEYS.bookmarkTagIndex], legacyFullCopy)
  assert.ok(autoPreview.warnings.some((w) => w.includes('清除当前 1 条范围内无备份记录的本地标签/笔记')))

  // Broken migrated marker with missing IDB metadata must NOT block manual newTab preview, while actual tag restore remains strict
  storageState[STORAGE_KEYS.bookmarkTagIndex] = {
    version: 1,
    updatedAt: 700,
    migratedTo: 'indexedDB',
    repository: 'bookmarkTags',
    recordCount: 1,
    records: {}
  }
  const brokenDb = await new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open('curatorData', 1)
    req.onupgradeneeded = () => {
      const db = req.result
      if (!db.objectStoreNames.contains('bookmarkTags')) db.createObjectStore('bookmarkTags', { keyPath: 'bookmarkId' })
      if (!db.objectStoreNames.contains('metadata')) db.createObjectStore('metadata', { keyPath: 'key' })
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
  brokenDb.close()

  const manualPreview = await buildBackupRestorePreview(manualBackup, 'manual-notes.json')
  assert.match(manualPreview.modes.find((m) => m.mode === 'newTabOnly')!.willReplace, /便签/)
  assert.equal(storageSetCalls, 0)
  await assert.rejects(() => restoreCuratorBackup(manualBackup, 'tagsOnly'), /标签与备注/)
})

test('generalSettings.openBookmarksInNewTab and focus Pomodoro timer/duration are disclosed explicitly instead of appearance or empty list', async () => {
  const openModeBackup = makeBaseBackup({
    storage: { newTab: { generalSettings: { openBookmarksInNewTab: false } } }
  })
  const openModeSummary = await describeBackupRestoreMode(openModeBackup, 'newTabOnly')
  assert.doesNotMatch(openModeSummary.willReplace, /新标签页外观与布局/)
  assert.match(openModeSummary.willReplace, /书签打开方式（改为当前标签页打开）/)
  await restoreCuratorBackup(openModeBackup, 'newTabOnly')
  assert.equal((storageState[NEWTAB_BACKUP_FIELDS.generalSettings] as { openBookmarksInNewTab: boolean }).openBookmarksInNewTab, false)

  storageState[NEWTAB_BACKUP_FIELDS.focus] = {
    items: [],
    focusMinutes: 25,
    breakMinutes: 5,
    timer: { phase: 'focus', running: true, endsAt: Date.now() + 600000, remainingSeconds: 600 }
  }
  const focusBackup = makeBaseBackup({
    storage: {
      newTab: {
        focus: {
          items: [],
          focusMinutes: 50,
          timer: { phase: 'focus', running: false, endsAt: null, remainingSeconds: 3000 }
        }
      }
    }
  })
  const focusPreview = await buildBackupRestorePreview(focusBackup, 'focus-stop.json')
  const focusMode = await describeBackupRestoreMode(focusBackup, 'newTabOnly')
  assert.match(focusMode.willReplace, /番茄钟状态与时长（将停止当前计时，专注 50 分钟）/)
  assert.ok(focusPreview.warnings.some((w) => w.includes('停止当前正在运行的番茄钟计时')))
  await restoreCuratorBackup(focusBackup, 'newTabOnly')
  const restoredFocus = storageState[NEWTAB_BACKUP_FIELDS.focus] as { focusMinutes: number; timer: { running: boolean } }
  assert.equal(restoredFocus.focusMinutes, 50)
  assert.equal(restoredFocus.timer.running, false)
})

test('auto recovery preview reports mutually exclusive tag losses per mode instead of summing across modes', async () => {
  bookmarkNodes = new Map([
    ['0', { id: '0', title: '', syncing: false }],
    ['1', { id: '1', parentId: '0', title: 'Bookmarks Bar', syncing: false }],
    ['20', { id: '20', parentId: '1', title: 'Folder B', syncing: false }],
    ['21', { id: '21', parentId: '20', title: 'Shared', url: 'https://same.example/item', syncing: false }]
  ])
  const bmB = { id: '21', title: 'Shared', url: 'https://same.example/item', path: 'Bookmarks Bar / Folder B' }
  await saveManualBookmarkTags(bmB, ['tag-b'])
  await setBookmarkNotes(bmB, 'B 本地备注')

  const autoBackup = makeBaseBackup({
    source: 'auto',
    chromeBookmarks: {
      exportedAt: '2026-11-27T00:00:00.000Z',
      tree: [{ id: '0', title: '', children: [{ id: '1', parentId: '0', title: 'Bookmarks Bar', children: [{
        id: '30', parentId: '1', title: 'Folder A',
        children: [{ id: '31', parentId: '30', title: 'Shared', url: 'https://same.example/item' }]
      }] }] }]
    },
    storage: {
      bookmarkTagIndex: {
        version: 1,
        updatedAt: 50,
        records: { '31': { ...makeTagRow('31', 'Shared', 'https://same.example/item', { tag: 'tag-a', updatedAt: 50 }), path: 'Bookmarks Bar / Folder A' } }
      }
    }
  })

  const preview = await buildBackupRestorePreview(autoBackup, 'auto-split.json')
  const fullWarn = preview.warnings.find((w) => w.includes('完整恢复或「书签与标签」')) || ''
  const tagsWarn = preview.warnings.find((w) => w.includes('「仅标签数据」')) || ''
  assert.match(fullWarn, /1 条范围内无备份记录的本地标签\/笔记/)
  assert.doesNotMatch(fullWarn, /快照后新增的本地备注/)
  assert.match(tagsWarn, /1 条快照后新增的本地备注/)
  assert.doesNotMatch(tagsWarn, /范围内无备份记录/)
  assert.equal(preview.warnings.some((w) => /1 条.*及 1 条/.test(w)), false)
})

test('simulated restore root is excluded from path-fallback matching even if rule literally references the internal placeholder title', async () => {
  storageState[STORAGE_KEYS.ignoreRules] = {
    bookmarks: [],
    domains: [{ domain: 'keep.example', createdAt: 100 }],
    folders: []
  }
  const backup = makeBaseBackup({
    chromeBookmarks: {
      exportedAt: '2026-11-27T00:00:00.000Z',
      tree: [{
        id: '0',
        title: '',
        children: [{
          id: '1',
          parentId: '0',
          title: 'Bookmarks Bar',
          children: [{ id: '88', parentId: '1', title: 'Missing', url: 'https://missing-placeholder.example/m' }]
        }]
      }]
    },
    storage: {
      ignoreRules: {
        bookmarks: [],
        domains: [],
        folders: [{
          folderId: '999',
          title: '__curator_preview_unconfirmed_restore_root__',
          path: 'Bookmarks Bar / __curator_preview_unconfirmed_restore_root__',
          createdAt: 100
        }]
      }
    }
  })

  const preview = await buildBackupRestorePreview(backup, 'placeholder-path.json')
  assert.match(preview.modes.find((m) => m.mode === 'safeFull')!.willReplace, /忽略规则（映射后为空，将清空当前 1 条）/)
  assert.ok(preview.warnings.some((w) => w.includes('忽略规则映射结果为空，将清空本地现有的 1 条忽略规则')))
})

async function seedCuratorTagIdb(meta: Record<string, unknown> | null, rows: Array<Record<string, unknown>>) {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open('curatorData', 1)
    req.onupgradeneeded = () => {
      const target = req.result
      if (!target.objectStoreNames.contains('bookmarkTags')) target.createObjectStore('bookmarkTags', { keyPath: 'bookmarkId' })
      if (!target.objectStoreNames.contains('metadata')) target.createObjectStore('metadata', { keyPath: 'key' })
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(['bookmarkTags', 'metadata'], 'readwrite')
    tx.objectStore('bookmarkTags').clear()
    for (const row of rows) tx.objectStore('bookmarkTags').put(row)
    tx.objectStore('metadata').clear()
    if (meta) tx.objectStore('metadata').put(meta)
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
  })
  db.close()
}

function makeTagRow(id: string, title: string, url: string, opts: { tag: string; notes?: string; updatedAt: number }) {
  return {
    bookmarkId: id, url, normalizedUrl: url, duplicateKey: url, title, path: 'Bookmarks Bar',
    tags: [opts.tag], manualTags: [opts.tag], notes: opts.notes || '',
    updatedAt: opts.updatedAt, manualUpdatedAt: opts.updatedAt, notesUpdatedAt: opts.notes ? opts.updatedAt : 0, source: 'manual'
  }
}

test('auto preview matches repository source selection for incomplete IDB reconciliation and legacy row-timestamp local copies', async () => {
  const rowA = makeTagRow('10', 'Alpha', 'https://alpha.example/a', { tag: 'a', updatedAt: 500 })
  const rowB = makeTagRow('11', 'Beta', 'https://beta.example/b', { tag: 'b', updatedAt: 500 })
  await seedCuratorTagIdb({ key: 'bookmarkTags', version: 1, updatedAt: 500, recordCount: 2, migratedAt: 500 }, [rowA])
  storageState[STORAGE_KEYS.bookmarkTagIndex] = { version: 1, updatedAt: 500, records: { '10': rowA, '11': rowB } }

  const autoEmpty = makeBaseBackup({
    source: 'auto',
    chromeBookmarks: {
      exportedAt: '2026-11-27T00:00:00.000Z',
      tree: [{ id: '0', title: '', children: [{ id: '1', parentId: '0', title: 'Bookmarks Bar', children: [
        { id: '10', parentId: '1', title: 'Alpha', url: 'https://alpha.example/a' },
        { id: '11', parentId: '1', title: 'Beta', url: 'https://beta.example/b' }
      ] }] }]
    }
  })

  const preview1 = await buildBackupRestorePreview(autoEmpty, 'auto-reconcile.json')
  const mode1 = await describeBackupRestoreMode(autoEmpty, 'tagsOnly')
  assert.equal(storageSetCalls, 0)
  assert.match(mode1.willReplace, /清除 2 条本地标签\/笔记记录/)
  assert.ok(preview1.warnings.some((w) => w.includes('清除当前 2 条范围内无备份记录的本地标签/笔记')))
  await restoreCuratorBackup(autoEmpty, 'tagsOnly')
  const after1 = await loadBookmarkTagIndex()
  assert.equal(after1.records['10'], undefined)
  assert.equal(after1.records['11'], undefined)

  resetFixture()
  const olderIdbRow = makeTagRow('10', 'Alpha', 'https://alpha.example/a', { tag: 'a', notes: '', updatedAt: 500 })
  const newerLocalRow = makeTagRow('10', 'Alpha', 'https://alpha.example/a', { tag: 'a', notes: '本地行更新备注', updatedAt: 900 })
  await seedCuratorTagIdb({ key: 'bookmarkTags', version: 1, updatedAt: 500, recordCount: 1, migratedAt: 500 }, [olderIdbRow])
  storageState[STORAGE_KEYS.bookmarkTagIndex] = { version: 1, records: { '10': newerLocalRow } }

  const autoWithA = makeBaseBackup({
    source: 'auto',
    chromeBookmarks: autoEmpty.chromeBookmarks,
    storage: { bookmarkTagIndex: { version: 1, updatedAt: 50, records: { '10': makeTagRow('10', 'Alpha', 'https://alpha.example/a', { tag: 'a', updatedAt: 50 }) } } }
  })
  const preview2 = await buildBackupRestorePreview(autoWithA, 'auto-legacy-row-ts.json')
  const mode2 = await describeBackupRestoreMode(autoWithA, 'tagsOnly')
  assert.equal(storageSetCalls, 0)
  assert.match(mode2.willReplace, /1 条后续新增备注/)
  assert.ok(preview2.warnings.some((w) => w.includes('1 条快照后新增的本地备注')))
  await restoreCuratorBackup(autoWithA, 'tagsOnly')
  assert.equal((await loadBookmarkTagIndex()).records['10']?.notes || '', '')
})

test('read-only tag preview falls back to local copy on sync IDB open error and explicitly warns on unreadable migrated store without leaking secrets', async () => {
  const autoWithA = makeBaseBackup({
    source: 'auto',
    chromeBookmarks: {
      exportedAt: '2026-11-27T00:00:00.000Z',
      tree: [{ id: '0', title: '', children: [{ id: '1', parentId: '0', title: 'Bookmarks Bar', children: [
        { id: '10', parentId: '1', title: 'Alpha', url: 'https://alpha.example/a' }
      ] }] }]
    },
    storage: { bookmarkTagIndex: { version: 1, updatedAt: 50, records: { '10': makeTagRow('10', 'Alpha', 'https://alpha.example/a', { tag: 'a', updatedAt: 50 }) } } }
  })

  storageState[STORAGE_KEYS.bookmarkTagIndex] = {
    version: 1, updatedAt: 800,
    records: { '10': makeTagRow('10', 'Alpha', 'https://alpha.example/a', { tag: 'a', notes: '本地完整副本备注', updatedAt: 800 }) }
  }
  const origIdb = globalThis.indexedDB
  Object.defineProperty(globalThis, 'indexedDB', {
    configurable: true, writable: true,
    value: { open() { throw new DOMException('open failed https://secret-open.example', 'InvalidStateError') } }
  })
  try {
    const modeFallback = await describeBackupRestoreMode(autoWithA, 'tagsOnly')
    assert.match(modeFallback.willReplace, /1 条后续新增备注/)
  } finally {
    Object.defineProperty(globalThis, 'indexedDB', { configurable: true, writable: true, value: origIdb })
  }

  resetFixture()
  const bmA = { id: '10', title: 'Alpha', url: 'https://alpha.example/a', path: 'Bookmarks Bar' }
  await saveManualBookmarkTags(bmA, ['a'])
  await setBookmarkNotes(bmA, '迁移后新增备注')
  const workingIdb = globalThis.indexedDB
  const warnLogs: unknown[][] = []
  const origWarn = console.warn
  console.warn = (...args: unknown[]) => { warnLogs.push(args) }
  Object.defineProperty(globalThis, 'indexedDB', {
    configurable: true, writable: true,
    value: {
      open(name: string, version?: number) {
        const req = workingIdb.open(name, version)
        const origAdd = req.addEventListener.bind(req)
        req.addEventListener = ((type: string, listener: EventListenerOrEventListenerObject) => {
          if (type !== 'success') return origAdd(type, listener)
          return origAdd(type, () => {
            const db = req.result
            db.transaction = (() => { throw new DOMException('tx fail https://secret-tx.example 机密备注', 'UnknownError') }) as typeof db.transaction
            if (typeof listener === 'function') listener.call(req, new Event('success'))
            else listener.handleEvent(new Event('success'))
          })
        }) as typeof req.addEventListener
        return req
      }
    }
  })
  try {
    const previewErr = await buildBackupRestorePreview(autoWithA, 'auto-tx-fail.json')
    const modeErr = await describeBackupRestoreMode(autoWithA, 'tagsOnly')
    assert.ok(previewErr.warnings.some((w) => w.includes('当前无法核实标签／备注影响') && w.includes('UnknownError')))
    assert.match(modeErr.willReplace, /当前无法核实标签／备注影响.*UnknownError/)
    const joinedAll = [...previewErr.warnings, modeErr.willReplace, JSON.stringify(warnLogs)].join(' ')
    assert.equal(joinedAll.includes('secret-tx.example'), false)
    assert.equal(joinedAll.includes('机密备注'), false)
    assert.ok(warnLogs.some((entry) => String(entry[0]).includes('[Curator]')))
  } finally {
    console.warn = origWarn
    Object.defineProperty(globalThis, 'indexedDB', { configurable: true, writable: true, value: workingIdb })
  }

  const modeRecovered = await describeBackupRestoreMode(autoWithA, 'tagsOnly')
  assert.match(modeRecovered.willReplace, /1 条后续新增备注/)
  await restoreCuratorBackup(autoWithA, 'tagsOnly')
  assert.equal((await loadBookmarkTagIndex()).records['10']?.notes || '', '')
})

test('whole-key object replacement discloses omitted subfield resets while omitting the whole object preserves local settings', async () => {
  storageState[NEWTAB_BACKUP_FIELDS.generalSettings] = { openBookmarksInNewTab: true }
  storageState[NEWTAB_BACKUP_FIELDS.focus] = { items: [], focusMinutes: 50, breakMinutes: 12 }

  const partialObjectsBackup = makeBaseBackup({
    storage: { newTab: { generalSettings: { density: 'compact' }, focus: { items: [] } } }
  })
  const partialMode = await describeBackupRestoreMode(partialObjectsBackup, 'newTabOnly')
  assert.match(partialMode.willReplace, /新标签页外观与布局/)
  assert.match(partialMode.willReplace, /书签打开方式（将重置为当前标签页打开）/)
  assert.match(partialMode.willReplace, /番茄钟时长（专注重置为 25 分钟／休息重置为 5 分钟）/)
  await restoreCuratorBackup(partialObjectsBackup, 'newTabOnly')
  assert.equal((storageState[NEWTAB_BACKUP_FIELDS.generalSettings] as Record<string, unknown>).openBookmarksInNewTab, undefined)
  assert.equal((storageState[NEWTAB_BACKUP_FIELDS.focus] as Record<string, unknown>).focusMinutes, undefined)
  assert.equal((storageState[NEWTAB_BACKUP_FIELDS.focus] as Record<string, unknown>).breakMinutes, undefined)

  storageState[NEWTAB_BACKUP_FIELDS.generalSettings] = { openBookmarksInNewTab: true }
  storageState[NEWTAB_BACKUP_FIELDS.focus] = { items: [], focusMinutes: 50, breakMinutes: 12 }
  const notesOnlyBackup = makeBaseBackup({
    storage: { newTab: { notes: { content: '仅恢复便签', updatedAt: 200 } } }
  })
  const notesOnlyMode = await describeBackupRestoreMode(notesOnlyBackup, 'newTabOnly')
  assert.doesNotMatch(notesOnlyMode.willReplace, /书签打开方式|番茄钟/)
  assert.match(notesOnlyMode.willPreserve, /本备份未包含的新标签页项/)
  await restoreCuratorBackup(notesOnlyBackup, 'newTabOnly')
  assert.equal((storageState[NEWTAB_BACKUP_FIELDS.generalSettings] as { openBookmarksInNewTab: boolean }).openBookmarksInNewTab, true)
  assert.equal((storageState[NEWTAB_BACKUP_FIELDS.focus] as { focusMinutes: number }).focusMinutes, 50)
  assert.equal((storageState[NEWTAB_BACKUP_FIELDS.focus] as { breakMinutes: number }).breakMinutes, 12)
})

test('note-only backfill record without manualTags opens auto recovery point preview and restores cleanly', async () => {
  const bm = { id: '10', title: 'Alpha', url: 'https://alpha.example/a', path: 'Bookmarks Bar' }
  await setBookmarkNotes(bm, '仅备注回填内容')
  const autoEmpty = makeBaseBackup({
    source: 'auto',
    chromeBookmarks: {
      exportedAt: '2026-11-27T00:00:00.000Z',
      tree: [{ id: '0', title: '', children: [{ id: '1', parentId: '0', title: 'Bookmarks Bar', children: [{ id: '10', parentId: '1', title: 'Alpha', url: 'https://alpha.example/a' }] }] }]
    }
  })
  const preview = await buildBackupRestorePreview(autoEmpty, 'note-only-point.json')
  const mode = await describeBackupRestoreMode(autoEmpty, 'tagsOnly')
  assert.match(mode.willReplace, /清除 1 条本地标签\/笔记记录/)
  assert.ok(preview.warnings.some((w) => w.includes('清除当前 1 条范围内无备份记录的本地标签/笔记')))
  await restoreCuratorBackup(autoEmpty, 'tagsOnly')
  assert.equal((await loadBookmarkTagIndex()).records['10'], undefined)
})
