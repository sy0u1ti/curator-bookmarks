import assert from 'node:assert/strict'
import { beforeEach, test } from 'node:test'
import { IDBFactory } from 'fake-indexeddb'
import {
  BACKUP_RESTORE_ROLLED_BACK_CODE,
  buildBackupRestorePreview,
  compactStoredAutoBackups,
  createAutoBackupBeforeDangerousOperation,
  createCuratorBackupFile,
  describeBackupRestoreMode,
  executeJournaledCuratorBackupRestore as runJournaledRestore,
  getAutoBackupStorageUsage,
  listAutoBackupPoints,
  loadBackupProtectedIconReferences,
  parseCuratorBackupFile,
  readAutoBackupPoint,
  recoverInterruptedCuratorBackupRestore,
  restoreCuratorBackup as runDirectRestore,
  stageAutoBackupBeforeDangerousOperation,
  type BackupRestoreMutationLock,
  type BackupRestoreMode,
  type JournaledBackupRestoreOptions,
  type CuratorBackupFileV1
} from './backup.js'
import { NEWTAB_BACKUP_FIELDS, normalizeNewTabBackup } from './backup-newtab.js'
import { BACKUP_PREFERENCE_FIELDS, normalizeBackupPreferences } from './backup-preferences.js'
import { CUSTOM_BANGS_STORAGE_KEY } from '../newtab/custom-bangs.js'
import { NEWTAB_CALCULATOR_STORAGE_KEY } from './newtab-calculator-core.js'
import { NEWTAB_PRIVACY_MODE_STORAGE_KEY } from '../newtab/newtab-privacy.js'
import { NEWTAB_QUOTE_STORAGE_KEY } from './newtab-quote-core.js'
import { NEWTAB_SNIPPETS_STORAGE_KEY } from './newtab-snippets-core.js'
import { BOOKMARK_REMINDERS_STORAGE_KEY } from './bookmark-reminders.js'
import { READ_LATER_STORAGE_KEY } from './read-later.js'
import { RSS_CACHE_STORAGE_KEY, RSS_FEEDS_STORAGE_KEY } from './rss-feed.js'
import { NEWTAB_CLOCK_PREFS_STORAGE_KEY } from '../newtab/newtab-widgets-data.js'

const AMBIENT_SOUND_PREFS_STORAGE_KEY = NEWTAB_BACKUP_FIELDS.ambientSoundPrefs
const NEWTAB_COUNTDOWN_STORAGE_KEY = NEWTAB_BACKUP_FIELDS.countdown
const NEWTAB_FREQUENT_SITES_STORAGE_KEY = NEWTAB_BACKUP_FIELDS.frequentSitesPrefs
const NEWTAB_HABITS_STORAGE_KEY = NEWTAB_BACKUP_FIELDS.habits
const NEWTAB_SPACES_STORAGE_KEY = NEWTAB_BACKUP_FIELDS.spaces
const NEWTAB_WEATHER_PREFS_STORAGE_KEY = NEWTAB_BACKUP_FIELDS.weatherPrefs
const NEWTAB_WORLD_CLOCK_STORAGE_KEY = NEWTAB_BACKUP_FIELDS.worldClock
const NEWTAB_FOCUS_STORAGE_KEY = NEWTAB_BACKUP_FIELDS.focus
const NEWTAB_NOTES_STORAGE_KEY = NEWTAB_BACKUP_FIELDS.notes
import {
  WALLPAPER_DAILY_STORAGE_KEY,
  WALLPAPER_FAVORITES_STORAGE_KEY
} from '../newtab/wallpaper-gallery.js'
import { BOOKMARK_BADGE_ENABLED_STORAGE_KEY } from '../service-worker/tab-bookmark-badge.js'
import { BOOKMARK_PEEK_ENABLED_STORAGE_KEY } from './bookmark-peek.js'
import {
  __resetBookmarkTagRepositoryForTest,
  loadBookmarkTagIndex,
  saveBookmarkTagIndex,
  type BookmarkTagIndex,
  type BookmarkTagRecord
} from './bookmark-tags.js'
import { STORAGE_KEYS } from './constants.js'
import { finishDormantRecycle, RECYCLE_RESTORE_SCOPE_CHANGED, recycleReplacementIds, stageDormantRecycle, syncDormantRecycle } from './dormant-recycle-journal.js'
import { setLocalStorage, withLocalStorageTransaction } from './storage.js'
import { BOOKMARK_ROUTING_RULES_STORAGE_KEY } from './domain-rules.js'
import { resolveCustomIcons } from './repositories/custom-icon-repository.js'
import {
  AUTO_CLEAN_ON_CREATE_STORAGE_KEY,
  AUTO_CLEAN_URL_ON_CREATE_STORAGE_KEY
} from './url-cleaner.js'

const AUTO_BACKUP_DB_NAME = 'curatorBookmarkHeavyUserData'
const AUTO_BACKUP_DB_VERSION = 2
const AUTO_BACKUP_STORE = 'autoBackups'
const ACTIVE_RESTORE_JOURNAL_KEY = 'restore-journal:active'
const RESTORE_RECEIPT_PREFIX = 'restore-receipt:'

const initialStorage: Record<string, unknown> = {
  [STORAGE_KEYS.bookmarkTagIndex]: {
    version: 1,
    updatedAt: 10,
    records: {}
  },
  [STORAGE_KEYS.newTabGeneralSettings]: {
    density: 'compact'
  },
  [STORAGE_KEYS.recycleBin]: [{ recycleId: 'old-entry' }],
  [STORAGE_KEYS.ignoreRules]: {
    bookmarks: [],
    domains: [{ domain: 'kept.example', createdAt: 1 }],
    folders: []
  },
  [STORAGE_KEYS.redirectCache]: {
    version: 1,
    results: [{ id: 'old-redirect' }]
  }
}

class TestLockManager {
  events: string[] = []
  private queues = new Map<string, Promise<void>>()

  request<T>(
    name: string,
    _options: LockOptions,
    callback: (lock: Lock | null) => T | PromiseLike<T>
  ): Promise<T> {
    const queue = this.queues.get(name) || Promise.resolve()
    const result = queue.then(async () => {
      this.events.push(`${name}:start`)
      try {
        return await callback({
          name,
          mode: 'exclusive'
        } as Lock)
      } finally {
        this.events.push(`${name}:end`)
      }
    })
    this.queues.set(name, result.then(() => undefined, () => undefined))
    return result
  }
}

const lockManager = new TestLockManager()
let storageState: Record<string, unknown> = {}

function executeJournaledCuratorBackupRestore(backup: CuratorBackupFileV1, mode: BackupRestoreMode, options: JournaledBackupRestoreOptions) {
  return runJournaledRestore(backup, mode, { expectedRecycleIds: mode === 'safeFull' ? recycleReplacementIds(storageState) : undefined, ...options })
}

function restoreCuratorBackup(backup: CuratorBackupFileV1, mode: BackupRestoreMode) {
  return runDirectRestore(backup, mode, mode === 'safeFull' ? recycleReplacementIds(storageState) : undefined)
}
let runtimeError = ''
let storageSetCalls = 0
let storageSetFailuresRemaining = 0
let beforeStorageSet: ((payload: Record<string, unknown>) => Promise<void> | void) | null = null
let failBookmarkCopy = false
let nextBookmarkId = 1
let beforeBookmarkCreate:
  | ((
    payload: chrome.bookmarks.CreateDetails,
    node: chrome.bookmarks.BookmarkTreeNode | null
  ) => Promise<void> | void)
  | null = null
const bookmarkNodes = new Map<string, chrome.bookmarks.BookmarkTreeNode>()
const removedBookmarkTrees: string[] = []
const createdBookmarkPayloads: chrome.bookmarks.CreateDetails[] = []

function invokeChromeCallback(
  callback: (...args: any[]) => void,
  args: any[],
  error = ''
): void {
  runtimeError = error
  callback(...args)
  runtimeError = ''
}

function getRequestedStorageKeys(
  keys: string[] | string | Record<string, unknown> | null
): string[] {
  if (keys === null) {
    return Object.keys(storageState)
  }
  if (Array.isArray(keys)) {
    return keys
  }
  if (typeof keys === 'string') {
    return [keys]
  }
  return Object.keys(keys)
}

function materializeBookmarkNode(
  node: chrome.bookmarks.BookmarkTreeNode
): chrome.bookmarks.BookmarkTreeNode {
  const result = structuredClone(node)
  if (!result.url) {
    result.children = [...bookmarkNodes.values()]
      .filter((candidate) => candidate.parentId === result.id)
      .map(materializeBookmarkNode)
  }
  return result
}

function buildBookmarkTree(): chrome.bookmarks.BookmarkTreeNode[] {
  const bookmarkBar = bookmarkNodes.get('1')
  return [{
    id: '0',
    title: '',
    syncing: false,
    children: bookmarkBar ? [materializeBookmarkNode(bookmarkBar)] : []
  }]
}

function removeBookmarkNodeTree(bookmarkId: string): void {
  for (const child of [...bookmarkNodes.values()]) {
    if (child.parentId === bookmarkId) {
      removeBookmarkNodeTree(String(child.id))
    }
  }
  bookmarkNodes.delete(bookmarkId)
}

Object.defineProperty(globalThis, 'navigator', {
  configurable: true,
  value: {
    locks: lockManager
  }
})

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
        return runtimeError ? { message: runtimeError } : undefined
      },
      getManifest() {
        return { version: '1.5.2' }
      }
    },
    storage: {
      local: {
        get(
          keys: string[] | string | Record<string, unknown> | null,
          callback: (items: Record<string, unknown>) => void
        ) {
          const result: Record<string, unknown> = {}
          for (const key of getRequestedStorageKeys(keys)) {
            if (Object.prototype.hasOwnProperty.call(storageState, key)) {
              result[key] = structuredClone(storageState[key])
            }
          }
          invokeChromeCallback(callback, [result])
        },
        set(payload: Record<string, unknown>, callback: () => void) {
          storageSetCalls += 1
          void Promise.resolve(beforeStorageSet?.(structuredClone(payload)))
            .then(() => {
              if (storageSetFailuresRemaining > 0) {
                storageSetFailuresRemaining -= 1
                invokeChromeCallback(callback, [], 'simulated storage write failure')
                return
              }
              for (const [key, value] of Object.entries(payload)) {
                storageState[key] = structuredClone(value)
              }
              invokeChromeCallback(callback, [])
            })
            .catch((error) => {
              invokeChromeCallback(
                callback,
                [],
                error instanceof Error ? error.message : 'storage observer failed'
              )
            })
        },
        remove(keys: string[] | string, callback: () => void) {
          for (const key of Array.isArray(keys) ? keys : [keys]) {
            delete storageState[key]
          }
          invokeChromeCallback(callback, [])
        }
      }
    },
    bookmarks: {
      getTree(callback: (tree: chrome.bookmarks.BookmarkTreeNode[]) => void) {
        invokeChromeCallback(callback, [buildBookmarkTree()])
      },
      get(
        bookmarkId: string,
        callback: (nodes?: chrome.bookmarks.BookmarkTreeNode[]) => void
      ) {
        const node = bookmarkNodes.get(String(bookmarkId))
        if (!node) {
          invokeChromeCallback(callback, [undefined], 'bookmark not found')
          return
        }
        invokeChromeCallback(callback, [[materializeBookmarkNode(node)]])
      },
      create(
        payload: chrome.bookmarks.CreateDetails,
        callback: (node?: chrome.bookmarks.BookmarkTreeNode) => void
      ) {
        createdBookmarkPayloads.push(structuredClone(payload))
        void (async () => {
          if (payload.url && failBookmarkCopy) {
            await beforeBookmarkCreate?.(payload, null)
            invokeChromeCallback(callback, [undefined], 'simulated bookmark copy failure')
            return
          }

          const id = nextBookmarkId === 1 ? 'restore-root' : `bookmark-${nextBookmarkId}`
          nextBookmarkId += 1
          const node: chrome.bookmarks.BookmarkTreeNode = {
            id,
            parentId: payload.parentId,
            title: payload.title || '',
            url: payload.url,
            syncing: false
          }
          bookmarkNodes.set(id, node)
          await beforeBookmarkCreate?.(payload, node)
          invokeChromeCallback(callback, [materializeBookmarkNode(node)])
        })().catch((error) => {
          invokeChromeCallback(
            callback,
            [undefined],
            error instanceof Error ? error.message : 'bookmark observer failed'
          )
        })
      },
      removeTree(bookmarkId: string, callback: () => void) {
        removedBookmarkTrees.push(bookmarkId)
        removeBookmarkNodeTree(bookmarkId)
        invokeChromeCallback(callback, [])
      }
    }
  } as unknown as typeof chrome
})

beforeEach(() => {
  __resetBookmarkTagRepositoryForTest()
  globalThis.indexedDB = new IDBFactory()
  storageState = structuredClone(initialStorage)
  runtimeError = ''
  storageSetCalls = 0
  storageSetFailuresRemaining = 0
  beforeStorageSet = null
  failBookmarkCopy = false
  nextBookmarkId = 1
  beforeBookmarkCreate = null
  bookmarkNodes.clear()
  bookmarkNodes.set('1', {
    id: '1',
    parentId: '0',
    title: 'Bookmarks bar',
    syncing: false
  })
  removedBookmarkTrees.length = 0
  createdBookmarkPayloads.length = 0
  lockManager.events.length = 0
})

test('rolls back storage, tags, and the restore folder after a copy failure', async () => {
  const previousTagIndex = await loadBookmarkTagIndex()
  const previousStorage = structuredClone(storageState)
  failBookmarkCopy = true

  await assert.rejects(
    restoreCuratorBackup(buildBackup(), 'safeFull'),
    /simulated bookmark copy failure.*已自动回滚本次恢复写入/
  )

  assert.deepEqual(storageState, previousStorage)
  assert.deepEqual(await loadBookmarkTagIndex(), previousTagIndex)
  assert.deepEqual(removedBookmarkTrees, ['restore-root'])
})

test('restore preview excludes unrelated bookmarks with colliding profile IDs', async () => {
  bookmarkNodes.set('10', {
    id: '10', parentId: '1', title: 'Unrelated bookmark', url: 'https://unrelated.example/', syncing: false
  })
  const backup = buildBackup({ includeMissingBookmark: false })
  backup.storage.bookmarkTagIndex = buildTagIndex({
    10: buildTagRecord('10', 'https://saved.example/guide')
  })

  const preview = await buildBackupRestorePreview(backup)
  assert.equal(preview.counts.tagMatched, 0)
  assert.equal(preview.counts.tagUnmatched, 1)
})

test('backups include confirmed dormant deletions, never preparations; only replacement of the recycle bin retires the private queue', async () => {
  const row = (id: string) => ({ recycleId: 'dormant-recycle-' + id, bookmarkId: id, parentId: '1', title: id,
    url: 'https://qa.invalid/' + id, deletedAt: 1 })
  const pending = [
    { id: 'batch-one', phase: 'prepared', entries: [row('never-deleted')] },
    { id: 'batch-two', phase: 'confirmed', entries: [row('deleted')] }
  ]
  storageState[STORAGE_KEYS.dormantRecycleJournal] = structuredClone(pending)
  bookmarkNodes.set('never-deleted', { id: 'never-deleted', parentId: '1', title: 'still here', url: row('never-deleted').url, syncing: false })
  const exportedIds = async () => (await createCuratorBackupFile('manual')).storage.recycleBin
    .map(value => (value as { recycleId: string }).recycleId).sort()
  assert.deepEqual(await exportedIds(), ['dormant-recycle-deleted', 'old-entry'])
  const replacement = buildBackup({ includeMissingBookmark: false })
  const claimed = { ...row('deleted'), restoringAt: 17, title: 'Published title' }
  const earlier = { ...row('deleted'), recycleId: 'earlier-deletion' }
  storageState[STORAGE_KEYS.recycleBin] = [claimed, earlier]
  for (const mode of ['newTabOnly', 'tagsOnly', 'bookmarksOnly'] as const) {
    await restoreCuratorBackup(replacement, mode)
    storageState[STORAGE_KEYS.backupRestoredAt] = Date.now()
    assert.deepEqual(storageState[STORAGE_KEYS.dormantRecycleJournal], pending)
    assert.deepEqual((await createCuratorBackupFile('manual')).storage.recycleBin, [claimed, earlier])
  }
  await restoreCuratorBackup(replacement, 'safeFull')
  assert.deepEqual(storageState[STORAGE_KEYS.dormantRecycleJournal], [])
  assert.deepEqual(await exportedIds(), ['restored-entry'])
})

test('safeFull restores missing bookmarks with their tags and replays the receipt without duplicates', async () => {
  const backup = buildBackup()
  backup.storage.bookmarkTagIndex = buildTagIndex({
    'backup-bookmark': buildTagRecord('backup-bookmark', 'https://missing.example/', {
      manualTags: ['my-choice'],
      manualUpdatedAt: 20
    })
  })

  const result = await executeJournaledCuratorBackupRestore(backup, 'safeFull', {
    operationId: 'op-tag-remap',
    now: 0
  })

  const restoredBookmark = [...bookmarkNodes.values()].find((node) => node.url === 'https://missing.example/')
  assert.ok(restoredBookmark)
  assert.notEqual(restoredBookmark.id, 'backup-bookmark')
  const index = await loadBookmarkTagIndex()
  assert.deepEqual(Object.keys(index.records), [restoredBookmark.id])
  assert.deepEqual(index.records[restoredBookmark.id].tags, ['test'])
  assert.deepEqual(index.records[restoredBookmark.id].manualTags, ['my-choice'])
  assert.equal(
    index.records[restoredBookmark.id].path,
    'Bookmarks bar / Curator Restore 1970-01-01 [op-tag-remap] / Bookmarks bar'
  )
  assert.equal(result.restored.copiedBookmarks, 1)
  assert.equal(result.restored.tags, 1)
  assert.equal(result.unmatchedTags, 0)

  const createCount = createdBookmarkPayloads.length
  const duplicateResult = await executeJournaledCuratorBackupRestore(backup, 'safeFull', {
    operationId: 'op-tag-remap',
    now: 0
  })
  assert.deepEqual(duplicateResult, result)
  assert.equal(createdBookmarkPayloads.length, createCount)
  assert.deepEqual(await loadBookmarkTagIndex(), index)
})

test('safeFull restores two distinct fragment routes in the same folder with their own tags', async () => {
  const backup = buildBackup({ includeMissingBookmark: false })
  backup.chromeBookmarks.tree[0].children![0].children = [
    { id: 'route-a', title: 'Route A', url: 'https://app.example/#/A', syncing: false },
    { id: 'route-b', title: 'Route B', url: 'https://app.example/#/B', syncing: false }
  ]
  backup.storage.bookmarkTagIndex = buildTagIndex({
    'route-a': buildTagRecord('route-a', 'https://app.example/#/A', { tags: ['route-a'] }),
    'route-b': buildTagRecord('route-b', 'https://app.example/#/B', { tags: ['route-b'] })
  })

  const result = await executeJournaledCuratorBackupRestore(backup, 'safeFull', {
    operationId: 'op-fragment-routes', now: 0
  })

  const copiedBookmarks = [...bookmarkNodes.values()].filter((node) => node.url)
  assert.equal(result.restored.copiedBookmarks, 2)
  assert.equal(result.restored.tags, 2)
  assert.equal(result.unmatchedTags, 0)
  assert.deepEqual(copiedBookmarks.map((node) => node.url).sort(), [
    'https://app.example/#/A', 'https://app.example/#/B'
  ])
  const index = await loadBookmarkTagIndex()
  for (const node of copiedBookmarks) {
    assert.deepEqual(index.records[node.id].tags, [node.url!.endsWith('/A') ? 'route-a' : 'route-b'])
    assert.equal(index.records[node.id].url, node.url)
  }
})

test('safeFull separates case-distinct folders for the same URL and preserves newer manual records', async () => {
  const url = 'https://shared.example/guide'
  bookmarkNodes.set('current-work', {
    id: 'current-work', parentId: '1', title: 'Work', syncing: false
  })
  bookmarkNodes.set('10', {
    id: '10', parentId: 'current-work', title: 'Work guide', url, syncing: false
  })
  const currentRecord = buildTagRecord('10', url, {
    path: 'Bookmarks bar / Work',
    manualTags: ['keep-work'],
    manualUpdatedAt: 50,
    updatedAt: 50
  })
  await saveBookmarkTagIndex(buildTagIndex({ 10: currentRecord }))
  const previousRecords = (await loadBookmarkTagIndex()).records
  const backup = buildBackup({ includeMissingBookmark: false })
  backup.chromeBookmarks.tree[0].children![0].children = [
    {
      id: 'backup-work', title: 'Work', syncing: false,
      children: [{ id: 'source-work', title: 'Work guide', url, syncing: false }]
    },
    {
      id: 'backup-lower-work', title: 'work', syncing: false,
      children: [{ id: '10', title: 'Lowercase work guide', url, syncing: false }]
    }
  ]
  backup.storage.bookmarkTagIndex = buildTagIndex({
    'source-work': buildTagRecord('source-work', url, { path: 'Bookmarks bar / Work', tags: ['old-work'] }),
    10: buildTagRecord('10', url, {
      path: 'Bookmarks bar / work', tags: ['lower-work'], manualTags: ['my-lower-work'], manualUpdatedAt: 20
    })
  })

  const result = await executeJournaledCuratorBackupRestore(backup, 'safeFull', {
    operationId: 'op-duplicate-url-tags', now: 0
  })

  const copiedBookmark = [...bookmarkNodes.values()].find((node) => node.url === url && node.id !== '10')
  assert.ok(copiedBookmark)
  const index = await loadBookmarkTagIndex()
  assert.deepEqual(index.records['10'], previousRecords['10'])
  assert.deepEqual(index.records[copiedBookmark.id].tags, ['lower-work'])
  assert.deepEqual(index.records[copiedBookmark.id].manualTags, ['my-lower-work'])
  assert.match(index.records[copiedBookmark.id].path, /op-duplicate-url-tags.*\/ work$/)
  assert.equal(Object.keys(index.records).length, 2)
  assert.equal(result.restored.copiedBookmarks, 1)
  assert.equal(result.restored.tags, 1)
  assert.equal(result.unmatchedTags, 0)
})

test('journals before mutation and returns a committed receipt for duplicate operations', async () => {
  let journalAtMutation: Record<string, unknown> | null = null
  let mutationLockCalls = 0
  let beforeApplyCalls = 0
  let journalAtBeforeApply: Record<string, unknown> | null | undefined
  beforeStorageSet = async (payload) => {
    if (
      journalAtMutation === null &&
      Object.prototype.hasOwnProperty.call(payload, STORAGE_KEYS.newTabGeneralSettings)
    ) {
      journalAtMutation = await getAutoBackupRecord(ACTIVE_RESTORE_JOURNAL_KEY)
    }
  }
  const withMutationLock: BackupRestoreMutationLock = async (task) => {
    mutationLockCalls += 1
    return task()
  }

  const backup = buildBackup({ includeMissingBookmark: false })
  const firstResult = await executeJournaledCuratorBackupRestore(
    backup,
    'newTabOnly',
    {
      operationId: 'op-success',
      now: 0,
      withMutationLock,
      async beforeApply() {
        beforeApplyCalls += 1
        journalAtBeforeApply = await getAutoBackupRecord(ACTIVE_RESTORE_JOURNAL_KEY)
      }
    }
  )

  assert.equal(firstResult.restored.newTabSections, 1)
  assert.equal(mutationLockCalls, 0, 'non-safeFull restores must not take the mutation lock')
  assert.equal(beforeApplyCalls, 1)
  assert.equal(journalAtBeforeApply, null)
  assert.equal(journalAtMutation?.status, 'applying')
  assert.equal(journalAtMutation?.storageStateMayHaveChanged, true)
  assert.deepEqual(
    journalAtMutation?.expectedStorage,
    { [STORAGE_KEYS.newTabGeneralSettings]: { density: 'comfortable' } }
  )
  assert.equal(await getAutoBackupRecord(ACTIVE_RESTORE_JOURNAL_KEY), null)
  const receipt = await getAutoBackupRecord(`${RESTORE_RECEIPT_PREFIX}op-success`)
  assert.equal(receipt?.status, 'committed')

  const setCallsAfterFirstRun = storageSetCalls
  storageState[STORAGE_KEYS.newTabGeneralSettings] = { density: 'after-first-run' }
  const duplicateResult = await executeJournaledCuratorBackupRestore(
    buildBackup({
      includeMissingBookmark: false,
      density: 'must-not-be-applied'
    }),
    'newTabOnly',
    {
      operationId: 'op-success',
      withMutationLock,
      async beforeApply() {
        beforeApplyCalls += 1
      }
    }
  )

  assert.deepEqual(duplicateResult, firstResult)
  assert.equal(beforeApplyCalls, 1, 'receipt replay must skip beforeApply')
  assert.equal(storageSetCalls, setCallsAfterFirstRun)
  assert.deepEqual(
    storageState[STORAGE_KEYS.newTabGeneralSettings],
    { density: 'after-first-run' }
  )
})

test('safeFull restore lock order is restore, mutation, then local storage', async () => {
  const withMutationLock: BackupRestoreMutationLock = async <T>(
    task: () => Promise<T>
  ): Promise<T> => {
    lockManager.events.push('mutation:start')
    try {
      return await task()
    } finally {
      lockManager.events.push('mutation:end')
    }
  }

  await executeJournaledCuratorBackupRestore(
    buildBackup({ includeMissingBookmark: false }),
    'safeFull',
    {
      operationId: 'op-lock-order',
      withMutationLock,
      async beforeApply() {
        lockManager.events.push('before-apply')
      }
    }
  )

  const events = lockManager.events
  assert.ok(
    events.indexOf('curator:backup-restore:start') <
      events.indexOf('mutation:start')
  )
  assert.ok(
    events.indexOf('mutation:start') <
      events.indexOf('before-apply')
  )
  assert.ok(
    events.indexOf('curator:local-storage-transaction:start') <
      events.indexOf('before-apply')
  )
  assert.ok(
    events.indexOf('curator:local-storage-transaction:end') <
      events.indexOf('mutation:end')
  )
  assert.ok(
    events.indexOf('mutation:end') <
      events.indexOf('curator:backup-restore:end')
  )
})

test('a queued full restore cannot use an older confirmation, even when the count is unchanged', async () => {
  const row = (id: string) => ({ recycleId: id, bookmarkId: id, url: 'https://qa.invalid/' + id })
  const backup = buildBackup({ includeMissingBookmark: false })
  backup.storage.recycleBin = []
  storageState[STORAGE_KEYS.recycleBin] = [row('A')]
  const expectedRecycleIds = recycleReplacementIds(storageState)
  let enter!: () => void, release!: () => void
  const entered = new Promise<void>(resolve => { enter = resolve })
  const proceed = new Promise<void>(resolve => { release = resolve })
  let checkpoints = 0
  const attempt = runJournaledRestore(backup, 'safeFull', { operationId: 'stale-scope', expectedRecycleIds,
    withMutationLock: async task => { enter(); await proceed; return task() },
    beforeApply: async () => { checkpoints++ }
  })
  await entered
  storageState[STORAGE_KEYS.recycleBin] = []
  storageState[STORAGE_KEYS.dormantRecycleJournal] = [{ id: 'confirmed', phase: 'confirmed', entries: [row('B')] }]
  const preserved = structuredClone(storageState)
  release()
  await assert.rejects(attempt, { code: RECYCLE_RESTORE_SCOPE_CHANGED })
  assert.deepEqual(storageState, preserved)
  assert.equal(checkpoints, 0)
  assert.equal(storageSetCalls, 0)
  assert.equal(await getAutoBackupRecord(ACTIVE_RESTORE_JOURNAL_KEY), null)
  assert.equal(await getAutoBackupRecord(RESTORE_RECEIPT_PREFIX + 'stale-scope'), null)
  await assert.rejects(runJournaledRestore(backup, 'safeFull', { operationId: 'missing-scope' }), /确认/)
  await assert.rejects(runDirectRestore(backup, 'safeFull', ['A']), { code: RECYCLE_RESTORE_SCOPE_CHANGED })
  assert.deepEqual(storageState, preserved)
  const newScope = recycleReplacementIds(storageState)
  storageState[STORAGE_KEYS.recycleBin] = [{ ...row('B'), restoringAt: 17 }]
  const apply = () => runJournaledRestore(backup, 'safeFull', { operationId: 'new-scope', expectedRecycleIds: newScope,
    beforeApply: async transaction => { assert.ok(transaction); checkpoints++ } })
  const receipt = await apply()
  assert.equal(checkpoints, 1)
  storageState[STORAGE_KEYS.recycleBin] = [row('later')]
  const writes = storageSetCalls
  assert.deepEqual(await apply(), receipt)
  assert.deepEqual(storageState[STORAGE_KEYS.recycleBin], [row('later')])
  assert.equal(checkpoints, 1)
  assert.equal(storageSetCalls, writes)
})

test('full restore publishes and prunes its checkpoint under the same lock; a later writer survives', async () => {
  const options = { kind: 'restore' as const, source: 'service-worker' as const, reason: 'QA', retentionLimit: 1 }
  const oldPoint = await createAutoBackupBeforeDangerousOperation(options)
  let enter!: () => void, release!: () => void
  const entered = new Promise<void>(resolve => { enter = resolve })
  const resume = new Promise<void>(resolve => { release = resolve })
  const backup = buildBackup({ includeMissingBookmark: false })
  backup.storage.recycleBin = []
  const restoring = runJournaledRestore(backup, 'safeFull', {
    operationId: 'locked-checkpoint', expectedRecycleIds: ['old-entry'],
    beforeApply: async transaction => {
      assert.ok(transaction)
      enter(); await resume
      await createAutoBackupBeforeDangerousOperation(options, transaction)
    }
  })
  await entered
  const later = [{ recycleId: 'later', url: 'https://qa.invalid/later' }]
  const writing = setLocalStorage({ [STORAGE_KEYS.recycleBin]: later })
  assert.deepEqual(storageState[STORAGE_KEYS.recycleBin], initialStorage[STORAGE_KEYS.recycleBin])
  release()
  await Promise.all([restoring, writing])
  assert.deepEqual(storageState[STORAGE_KEYS.recycleBin], later)
  assert.equal(await getAutoBackupRecord(oldPoint.backupId), null)
  assert.equal((await listAutoBackupPoints()).length, 1)
})

test('unidentified rows and failed scope reads reject before any full restore write', async () => {
  const backup = buildBackup({ includeMissingBookmark: false })
  let checkpoints = 0
  const attempt = () => runJournaledRestore(backup, 'safeFull', { operationId: 'unreadable-scope', expectedRecycleIds: [],
    beforeApply: async () => { checkpoints++ } })
  storageState[STORAGE_KEYS.recycleBin] = [{ title: 'legacy row without ID' }]
  await assert.rejects(attempt(), /缺少编号/)
  const original = chrome.storage.local.get
  chrome.storage.local.get = (() => { throw new Error('scope read refused') }) as typeof original
  try { await assert.rejects(attempt(), /scope read refused/) } finally { chrome.storage.local.get = original }
  assert.equal(checkpoints, 0)
  assert.equal(storageSetCalls, 0)
  assert.equal(await getAutoBackupRecord(ACTIVE_RESTORE_JOURNAL_KEY), null)
})

test('full restore never promotes or destroys another document’s unresolved prepared receipt', async () => {
  const row = (id: string) => ({ recycleId: 'dormant-recycle-' + id, bookmarkId: id, url: 'https://qa.invalid/' + id })
  const unresolved = row('absent'), published = row('public'), present = row('still-here')
  const batch = { id: 'private-batch', phase: 'prepared', entries: [present, unresolved, published] }
  bookmarkNodes.set(present.bookmarkId, { id: present.bookmarkId, parentId: '1', title: 'still here', url: present.url, syncing: false })
  storageState[STORAGE_KEYS.dormantRecycleJournal] = [batch]
  storageState[STORAGE_KEYS.recycleBin] = [published]
  const backup = buildBackup({ includeMissingBookmark: false })
  backup.storage.recycleBin = []
  await assert.rejects(runJournaledRestore(backup, 'safeFull', { operationId: 'unproven', expectedRecycleIds: [unresolved.recycleId] }), { code: RECYCLE_RESTORE_SCOPE_CHANGED })
  assert.equal(storageSetCalls, 0)
  await runJournaledRestore(backup, 'safeFull', { operationId: 'preserve', expectedRecycleIds: [published.recycleId] })
  assert.deepEqual(storageState[STORAGE_KEYS.dormantRecycleJournal], [{ ...batch, entries: [unresolved] }])
  assert.deepEqual((await createCuratorBackupFile()).storage.recycleBin, [])
})

test('the origin cannot authorize a memory-only deletion until its exact receipt is durable', async () => {
  const row = (id: string) => ({ recycleId: 'dormant-recycle-' + id, bookmarkId: id, parentId: '1', title: id, url: 'https://qa.invalid/' + id, deletedAt: 1 })
  const skipped = row('A'), removed = row('B')
  await withLocalStorageTransaction(async transaction => {
    const batch = await stageDormantRecycle([skipped, removed], transaction)
    beforeStorageSet = () => { throw new Error('confirmation and publication unavailable') }
    try { assert.equal(await finishDormantRecycle(batch, [removed.recycleId], transaction), false) } finally { beforeStorageSet = null }
  })
  const backup = buildBackup({ includeMissingBookmark: false })
  const stored = structuredClone(storageState), writes = storageSetCalls
  await assert.rejects(describeBackupRestoreMode(backup, 'safeFull'), /尚未同步/)
  await assert.rejects(runDirectRestore(backup, 'safeFull', ['old-entry']), /尚未同步/)
  assert.deepEqual(storageState, stored)
  assert.equal(storageSetCalls, writes)
  await syncDormantRecycle()
  assert.deepEqual((await describeBackupRestoreMode(backup, 'safeFull')).expectedRecycleIds, [removed.recycleId, 'old-entry'])
})

test('beforeApply failure leaves no journal, receipt, or restored state', async () => {
  await assert.rejects(
    executeJournaledCuratorBackupRestore(
      buildBackup({ includeMissingBookmark: false }),
      'newTabOnly',
      {
        operationId: 'op-before-apply-failure',
        async beforeApply() {
          throw new Error('simulated auto backup failure')
        }
      }
    ),
    /simulated auto backup failure/
  )

  assert.deepEqual(storageState, initialStorage)
  assert.equal(await getAutoBackupRecord(ACTIVE_RESTORE_JOURNAL_KEY), null)
  assert.equal(
    await getAutoBackupRecord(
      `${RESTORE_RECEIPT_PREFIX}op-before-apply-failure`
    ),
    null
  )
})

test('records the unique restore folder id before copying children', async () => {
  let journalBeforeChildCopy: Record<string, unknown> | null = null
  failBookmarkCopy = true
  beforeBookmarkCreate = async (payload) => {
    if (payload.url) {
      journalBeforeChildCopy = await getAutoBackupRecord(ACTIVE_RESTORE_JOURNAL_KEY)
    }
  }

  await assert.rejects(
    executeJournaledCuratorBackupRestore(buildBackup(), 'safeFull', {
      operationId: 'op-folder',
      now: 0
    }),
    /simulated bookmark copy failure/
  )

  assert.equal(journalBeforeChildCopy?.status, 'copying-bookmarks')
  assert.equal(journalBeforeChildCopy?.restoreFolderId, 'restore-root')
  assert.equal(
    journalBeforeChildCopy?.restoreFolderTitle,
    'Curator Restore 1970-01-01 [op-folder]'
  )
  assert.equal(
    createdBookmarkPayloads[0]?.title,
    'Curator Restore 1970-01-01 [op-folder]'
  )
  assert.deepEqual(removedBookmarkTrees, ['restore-root'])
  assert.equal(await getAutoBackupRecord(ACTIVE_RESTORE_JOURNAL_KEY), null)
  assert.equal(
    (await getAutoBackupRecord(`${RESTORE_RECEIPT_PREFIX}op-folder`))?.status,
    'rolled-back'
  )
  await assert.rejects(
    executeJournaledCuratorBackupRestore(buildBackup(), 'safeFull', {
      operationId: 'op-folder',
      now: 0
    }),
    (error: unknown) => {
      return Boolean(
        error &&
        typeof error === 'object' &&
        'code' in error &&
        error.code === BACKUP_RESTORE_ROLLED_BACK_CODE
      )
    }
  )
})

test('journaled rollback restores tags written with the recorded target timestamp', async () => {
  bookmarkNodes.set('existing-tag', {
    id: 'existing-tag',
    parentId: '1',
    title: 'Existing tag target',
    url: 'https://existing-tag.example/',
    syncing: false
  })
  const backup = buildBackup()
  backup.storage.bookmarkTagIndex = buildTagIndex({
    'existing-tag': buildTagRecord(
      'existing-tag',
      'https://existing-tag.example/'
    ),
    'backup-bookmark': buildTagRecord('backup-bookmark', 'https://missing.example/', {
      manualTags: ['restored-choice'], manualUpdatedAt: 20
    })
  })
  let journalAtFailure: Record<string, any> | null = null
  let failureInjected = false
  beforeStorageSet = async (payload) => {
    if (!failureInjected && Object.prototype.hasOwnProperty.call(payload, STORAGE_KEYS.newTabGeneralSettings)) {
      failureInjected = true
      journalAtFailure = await getAutoBackupRecord(ACTIVE_RESTORE_JOURNAL_KEY)
      throw new Error('simulated post-tag storage failure')
    }
  }

  await assert.rejects(
    executeJournaledCuratorBackupRestore(backup, 'safeFull', {
      operationId: 'op-tag-target-time',
      now: 0
    }),
    /simulated post-tag storage failure/
  )

  const copiedTagRecords = Object.values(journalAtFailure?.expectedTagIndex?.records || {}) as BookmarkTagRecord[]
  assert.equal(copiedTagRecords.length, 2)
  assert.ok(copiedTagRecords.some((record) => record.manualTags?.includes('restored-choice')))
  assert.deepEqual((await loadBookmarkTagIndex()).records, {})
  assert.deepEqual(removedBookmarkTrees, ['restore-root'])
  assert.equal(bookmarkNodes.has('restore-root'), false)
  assert.equal(bookmarkNodes.has('existing-tag'), true)
  assert.deepEqual(storageState[STORAGE_KEYS.newTabGeneralSettings], initialStorage[STORAGE_KEYS.newTabGeneralSettings])
  assert.equal(
    (await getAutoBackupRecord(
      `${RESTORE_RECEIPT_PREFIX}op-tag-target-time`
    ))?.status,
    'rolled-back'
  )
})

test('recovers an interrupted safeFull restore idempotently by tag, local state, and title', async () => {
  await saveBookmarkTagIndex(buildTagIndex({
    mutated: buildTagRecord('mutated', 'https://mutated.example/')
  }))
  const interruptedRestoreTagIndex = await loadBookmarkTagIndex()
  storageState[STORAGE_KEYS.newTabGeneralSettings] = { density: 'mutated' }
  const restoreFolderTitle = 'Curator Restore 1970-01-01 [op-recovery]'
  bookmarkNodes.set('orphan-restore-root', {
    id: 'orphan-restore-root',
    parentId: '1',
    title: restoreFolderTitle,
    syncing: false
  })
  await putAutoBackupRecord(buildRestoreJournal({
    operationId: 'op-recovery',
    mode: 'safeFull',
    restoreStorageKeys: [
      STORAGE_KEYS.bookmarkTagIndex,
      STORAGE_KEYS.newTabGeneralSettings
    ],
    previousStorage: {
      [STORAGE_KEYS.bookmarkTagIndex]: initialStorage[STORAGE_KEYS.bookmarkTagIndex],
      [STORAGE_KEYS.newTabGeneralSettings]:
        initialStorage[STORAGE_KEYS.newTabGeneralSettings]
    },
    previousTagIndex: buildTagIndex({}),
    expectedTagIndex: interruptedRestoreTagIndex,
    restoreFolderTitle,
    restoreFolderId: 'stale-restore-root-id'
  }))
  lockManager.events.length = 0
  let mutationLockCalls = 0
  const withMutationLock: BackupRestoreMutationLock = async (task) => {
    mutationLockCalls += 1
    return task()
  }

  const recovery = await recoverInterruptedCuratorBackupRestore({ withMutationLock })

  assert.deepEqual(recovery, {
    operationId: 'op-recovery',
    recovered: true,
    errors: []
  })
  assert.equal(mutationLockCalls, 1)
  assert.deepEqual(
    storageState[STORAGE_KEYS.newTabGeneralSettings],
    initialStorage[STORAGE_KEYS.newTabGeneralSettings]
  )
  assert.deepEqual(
    storageState[STORAGE_KEYS.bookmarkTagIndex],
    initialStorage[STORAGE_KEYS.bookmarkTagIndex]
  )
  assert.deepEqual((await loadBookmarkTagIndex()).records, {})
  assert.equal(bookmarkNodes.has('orphan-restore-root'), false)
  assert.deepEqual(removedBookmarkTrees, ['orphan-restore-root'])
  assert.equal(await getAutoBackupRecord(ACTIVE_RESTORE_JOURNAL_KEY), null)
  assert.equal(
    (await getAutoBackupRecord(`${RESTORE_RECEIPT_PREFIX}op-recovery`))?.status,
    'rolled-back'
  )

  assert.equal(
    await recoverInterruptedCuratorBackupRestore({ withMutationLock }),
    null
  )
  assert.equal(mutationLockCalls, 1)
  assert.deepEqual(removedBookmarkTrees, ['orphan-restore-root'])
})

test('recovery preserves writes made after an interrupted restore', async () => {
  const restoreTargetTagIndex = buildTagIndex({
    target: buildTagRecord('target', 'https://target.example/')
  })
  const laterTagIndex = buildTagIndex({
    later: buildTagRecord('later', 'https://later.example/')
  })
  await saveBookmarkTagIndex(laterTagIndex)
  storageState[STORAGE_KEYS.newTabGeneralSettings] = { density: 'user-later' }

  await putAutoBackupRecord(buildRestoreJournal({
    operationId: 'op-preserve-later-writes',
    mode: 'safeFull',
    restoreStorageKeys: [STORAGE_KEYS.newTabGeneralSettings],
    previousStorage: {
      [STORAGE_KEYS.newTabGeneralSettings]:
        initialStorage[STORAGE_KEYS.newTabGeneralSettings]
    },
    previousTagIndex: buildTagIndex({}),
    expectedTagIndex: restoreTargetTagIndex,
    expectedStorage: {
      [STORAGE_KEYS.newTabGeneralSettings]: { density: 'restore-target' }
    },
    tagStateMayHaveChanged: true,
    storageStateMayHaveChanged: true
  }))

  const recovery = await recoverInterruptedCuratorBackupRestore()

  assert.deepEqual(recovery, {
    operationId: 'op-preserve-later-writes',
    recovered: true,
    errors: []
  })
  assert.deepEqual(
    storageState[STORAGE_KEYS.newTabGeneralSettings],
    { density: 'user-later' }
  )
  assert.deepEqual(
    Object.keys((await loadBookmarkTagIndex()).records),
    ['later']
  )
})

test('legacy recovery preserves unverifiable data and records a terminal receipt', async () => {
  const laterTagIndex = buildTagIndex({
    later: buildTagRecord('later', 'https://later.example/')
  })
  await saveBookmarkTagIndex(laterTagIndex)
  storageState[STORAGE_KEYS.newTabGeneralSettings] = { density: 'user-later' }
  const restoreFolderTitle = 'Curator Restore 1970-01-01 [op-legacy-recovery]'
  bookmarkNodes.set('legacy-restore-root', {
    id: 'legacy-restore-root',
    parentId: '1',
    title: restoreFolderTitle,
    syncing: false
  })

  await putAutoBackupRecord(buildRestoreJournal({
    schemaVersion: 1,
    operationId: 'op-legacy-recovery',
    mode: 'safeFull',
    restoreStorageKeys: [STORAGE_KEYS.newTabGeneralSettings],
    previousStorage: {
      [STORAGE_KEYS.newTabGeneralSettings]:
        initialStorage[STORAGE_KEYS.newTabGeneralSettings]
    },
    previousTagIndex: buildTagIndex({}),
    restoreFolderTitle,
    restoreFolderId: 'legacy-restore-root'
  }))

  const recovery = await recoverInterruptedCuratorBackupRestore()

  assert.deepEqual(recovery, {
    operationId: 'op-legacy-recovery',
    recovered: true,
    errors: []
  })
  assert.deepEqual(
    storageState[STORAGE_KEYS.newTabGeneralSettings],
    { density: 'user-later' }
  )
  assert.deepEqual(
    Object.keys((await loadBookmarkTagIndex()).records),
    ['later']
  )
  assert.equal(bookmarkNodes.has('legacy-restore-root'), false)
  assert.deepEqual(removedBookmarkTrees, ['legacy-restore-root'])
  assert.equal(await getAutoBackupRecord(ACTIVE_RESTORE_JOURNAL_KEY), null)
  const receipt = await getAutoBackupRecord(
    `${RESTORE_RECEIPT_PREFIX}op-legacy-recovery`
  )
  assert.equal(receipt?.schemaVersion, 2)
  assert.equal(receipt?.status, 'preserved')

  await assert.rejects(
    executeJournaledCuratorBackupRestore(buildBackup(), 'safeFull', {
      operationId: 'op-legacy-recovery',
      now: 0
    }),
    (error: unknown) => {
      return Boolean(
        error &&
        typeof error === 'object' &&
        'code' in error &&
        error.code === BACKUP_RESTORE_ROLLED_BACK_CODE &&
        'message' in error &&
        /旧版恢复日志/.test(String(error.message))
      )
    }
  )
})

test('prepared recovery does not overwrite state when no restore write began', async () => {
  await putAutoBackupRecord(buildRestoreJournal({
    operationId: 'op-prepared',
    mode: 'safeFull',
    restoreStorageKeys: [STORAGE_KEYS.newTabGeneralSettings],
    previousStorage: {
      [STORAGE_KEYS.newTabGeneralSettings]:
        initialStorage[STORAGE_KEYS.newTabGeneralSettings]
    },
    previousTagIndex: buildTagIndex({}),
    tagStateMayHaveChanged: false,
    storageStateMayHaveChanged: false,
    status: 'prepared'
  }))

  const laterTagIndex = buildTagIndex({
    later: buildTagRecord('later', 'https://later.example/')
  })
  await saveBookmarkTagIndex(laterTagIndex)
  storageState[STORAGE_KEYS.newTabGeneralSettings] = { density: 'user-later' }

  const recovery = await recoverInterruptedCuratorBackupRestore()

  assert.equal(recovery?.recovered, true)
  assert.deepEqual(
    storageState[STORAGE_KEYS.newTabGeneralSettings],
    { density: 'user-later' }
  )
  assert.deepEqual(
    Object.keys((await loadBookmarkTagIndex()).records),
    ['later']
  )
})

test('retains a failed recovery journal and succeeds on the next attempt', async () => {
  storageState[STORAGE_KEYS.newTabGeneralSettings] = { density: 'mutated' }
  await putAutoBackupRecord(buildRestoreJournal({
    operationId: 'op-retry',
    mode: 'newTabOnly',
    restoreStorageKeys: [STORAGE_KEYS.newTabGeneralSettings],
    previousStorage: {
      [STORAGE_KEYS.newTabGeneralSettings]:
        initialStorage[STORAGE_KEYS.newTabGeneralSettings]
    }
  }))
  storageSetFailuresRemaining = 1

  const failedRecovery = await recoverInterruptedCuratorBackupRestore()

  assert.equal(failedRecovery?.recovered, false)
  assert.match(failedRecovery?.errors[0] || '', /simulated storage write failure/)
  assert.equal(
    (await getAutoBackupRecord(ACTIVE_RESTORE_JOURNAL_KEY))?.status,
    'rollback-failed'
  )
  assert.equal(await getAutoBackupRecord(`${RESTORE_RECEIPT_PREFIX}op-retry`), null)
  assert.deepEqual(
    storageState[STORAGE_KEYS.newTabGeneralSettings],
    { density: 'mutated' }
  )

  const successfulRetry = await recoverInterruptedCuratorBackupRestore()

  assert.equal(successfulRetry?.recovered, true)
  assert.equal(await getAutoBackupRecord(ACTIVE_RESTORE_JOURNAL_KEY), null)
  assert.equal(
    (await getAutoBackupRecord(`${RESTORE_RECEIPT_PREFIX}op-retry`))?.status,
    'rolled-back'
  )
  assert.deepEqual(
    storageState[STORAGE_KEYS.newTabGeneralSettings],
    initialStorage[STORAGE_KEYS.newTabGeneralSettings]
  )
})

test('recovery points list only indexed snapshots, with valid dates and newest first', async () => {
  const point = { backupId: 'auto-100-first', createdAt: 100, kind: 'batch-delete', source: 'options', operationReason: '清理重复书签', skipped: false, sizeBytes: 250 }
  storageState[STORAGE_KEYS.autoBackupIndex] = [
    point,
    { ...point, backupId: 'auto-200-newer', createdAt: 200, operationReason: null, sizeBytes: -1 },
    point,
    { ...point, backupId: ACTIVE_RESTORE_JOURNAL_KEY },
    { ...point, backupId: `${RESTORE_RECEIPT_PREFIX}op-private` },
    { ...point, backupId: 'auto-500-outofrange', createdAt: 1e30 },
    { ...point, backupId: 'auto-300-failed', skipped: true },
    null
  ]

  const points = await listAutoBackupPoints()
  assert.deepEqual(points.map(entry => entry.backupId), ['auto-200-newer', 'auto-100-first'])
  assert.equal(points[0].operationReason, '自动恢复点')
  assert.equal(points[0].sizeBytes, 0)
  assert.match(points[0].fileName, /^curator-backup-1970-01-01\.json$/)
})

test('recovery preview cannot read journals, receipts, expired snapshots or inconsistent records', async () => {
  const backup = { ...buildBackup(), source: 'auto' }
  const point = { backupId: 'auto-100-read', createdAt: 100, kind: 'batch-delete', source: 'options', operationReason: '整理前', skipped: false }
  storageState[STORAGE_KEYS.autoBackupIndex] = [point]
  await putAutoBackupRecord({ ...point, payload: backup })
  assert.equal((await readAutoBackupPoint(point.backupId)).backup.source, 'auto')
  await putAutoBackupRecord({ backupId: ACTIVE_RESTORE_JOURNAL_KEY, payload: backup, kind: 'batch-delete' })
  await putAutoBackupRecord({ backupId: `${RESTORE_RECEIPT_PREFIX}private`, payload: backup, kind: 'batch-delete' })
  for (const id of [ACTIVE_RESTORE_JOURNAL_KEY, `${RESTORE_RECEIPT_PREFIX}private`, 'auto-999-pruned']) {
    await assert.rejects(readAutoBackupPoint(id), /已过期或不存在/)
  }
  await putAutoBackupRecord({ ...point, kind: 'restore-journal', payload: backup })
  await assert.rejects(readAutoBackupPoint(point.backupId), /内容不可用/)
  await putAutoBackupRecord({ ...point, payload: buildBackup() })
  await assert.rejects(readAutoBackupPoint(point.backupId), /格式无效/)
  storageState[STORAGE_KEYS.autoBackupIndex] = [{ ...point, backupId: 'auto-200-missing' }]
  await assert.rejects(readAutoBackupPoint('auto-200-missing'), /内容不可用/)
})

test('preview exposes original titles and paths, and distinguishes present from missing bookmarks', async () => {
  bookmarkNodes.set('existing', {
    id: 'existing', parentId: '1', title: 'Current title', url: 'https://existing.example/', syncing: false
  })
  const backup = buildBackup()
  backup.chromeBookmarks.tree[0].children![0].children!.push({
    id: 'backup-existing', title: 'Saved title', url: 'https://existing.example/', syncing: false
  })
  const preview = await buildBackupRestorePreview(backup)
  assert.deepEqual(preview.bookmarks, [
    { id: 'backup-bookmark', title: 'Missing bookmark', url: 'https://missing.example/', path: 'Bookmarks bar', missing: true },
    { id: 'backup-existing', title: 'Saved title', url: 'https://existing.example/', path: 'Bookmarks bar', missing: false }
  ])
  assert.equal(preview.counts.missingBookmarkUrls, 1)
  assert.ok(preview.modes.some(mode => mode.mode === 'bookmarksOnly'))
})

test('bookmarksOnly restores missing bookmarks and tags while preserving settings, cleanup data and API keys', async () => {
  storageState[STORAGE_KEYS.aiProviderSettings] = { provider: 'custom', apiKey: 'local-secret' }
  storageState[STORAGE_KEYS.popupPreferences] = { compact: false }
  const previousStorage = structuredClone(storageState)
  const backup = buildBackup()
  backup.storage.bookmarkTagIndex = buildTagIndex({
    'backup-bookmark': buildTagRecord('backup-bookmark', 'https://missing.example/', { manualTags: ['saved-tag'] })
  })
  let locks = 0
  const result = await executeJournaledCuratorBackupRestore(backup, 'bookmarksOnly', {
    operationId: 'op-bookmarks-only', now: 0,
    withMutationLock: async task => { locks++; return task() }
  })
  assert.equal(locks, 1)
  assert.deepEqual(result.restored, { copiedBookmarks: 1, tags: 1, newTabSections: 0, storageSections: 0 })
  for (const [key, value] of Object.entries(previousStorage)) {
    if (key !== STORAGE_KEYS.bookmarkTagIndex) assert.deepEqual(storageState[key], value, key)
  }
  const restored = [...bookmarkNodes.values()].find(node => node.url === 'https://missing.example/')!
  assert.deepEqual((await loadBookmarkTagIndex()).records[restored.id].manualTags, ['saved-tag'])
  const created = createdBookmarkPayloads.length
  await executeJournaledCuratorBackupRestore(backup, 'bookmarksOnly', { operationId: 'op-bookmarks-only', now: 0 })
  assert.equal(createdBookmarkPayloads.length, created, 'replaying an acknowledged restore must not copy again')
})

test('bookmarksOnly rolls back its restore folder and records a recoverable failure', async () => {
  await loadBookmarkTagIndex()
  const previousStorage = structuredClone(storageState)
  failBookmarkCopy = true
  await assert.rejects(executeJournaledCuratorBackupRestore(buildBackup(), 'bookmarksOnly', {
    operationId: 'op-bookmarks-failed', now: 0
  }), /simulated bookmark copy failure/)
  assert.deepEqual(storageState, previousStorage)
  assert.deepEqual(removedBookmarkTrees, ['restore-root'])
  assert.equal(await getAutoBackupRecord(ACTIVE_RESTORE_JOURNAL_KEY), null)
  assert.equal((await getAutoBackupRecord(`${RESTORE_RECEIPT_PREFIX}op-bookmarks-failed`))?.status, 'rolled-back')
})

test('newTabOnly rebinds matching bookmarks and drops foreign profile ID collisions', async () => {
  bookmarkNodes.set('backup-bookmark', { id: 'backup-bookmark', parentId: '1', title: 'Unrelated', url: 'https://unrelated.example/', syncing: false })
  bookmarkNodes.set('matching-bookmark', { id: 'matching-bookmark', parentId: '1', title: 'Missing bookmark', url: 'https://missing.example/', syncing: false })
  const backup = buildBackup()
  backup.storage.newTab = {
    customIcons: { 'backup-bookmark': 'data:image/png;base64,aW1hZ2U=' },
    workspaceSettings: { activeWorkspaceId: 'work', workspaces: [{ id: 'work', pinnedIds: ['backup-bookmark', 'absent'] }] },
    folderSettings: { selectedFolderIds: ['backup-bar', 'absent'] },
    moduleSettings: { speedDial: false },
    activity: { records: { 'backup-bookmark': { bookmarkId: 'backup-bookmark', openCount: 8 } }, pinnedIds: ['backup-bookmark'] }
  }
  await restoreCuratorBackup(backup, 'newTabOnly')
  assert.deepEqual(await resolveCustomIcons(storageState[STORAGE_KEYS.newTabCustomIcons]), { 'matching-bookmark': 'data:image/png;base64,aW1hZ2U=' })
  assert.deepEqual(storageState[STORAGE_KEYS.newTabWorkspaceSettings], { activeWorkspaceId: 'work', workspaces: [{ id: 'work', pinnedIds: ['matching-bookmark'] }] })
  assert.deepEqual(storageState[STORAGE_KEYS.newTabFolderSettings], { selectedFolderIds: ['1'] })
  assert.deepEqual(storageState[STORAGE_KEYS.newTabActivity], { records: { 'matching-bookmark': { bookmarkId: 'matching-bookmark', openCount: 8 } }, pinnedIds: ['matching-bookmark'] })
  assert.deepEqual(storageState[STORAGE_KEYS.newTabModuleSettings], { speedDial: false })
  assert.equal(createdBookmarkPayloads.length, 0)
})

test('newTabOnly restores v2 moduleSettings version, order, zone placement, and custom size while dropping invalid entries', async () => {
  const backup = buildBackup()
  backup.storage.newTab = {
    moduleSettings: {
      version: 2,
      spaces: true,
      notes: true,
      quote: true,
      order: ['clock', 'notes', 'spaces', 'quote', 'unknownWidget'],
      placement: {
        spaces: 'above',
        notes: 'below',
        quote: 'footer',
        clock: 'above',
        weather: 'invalidZone'
      },
      size: {
        spaces: 'lg',
        notes: 'sm',
        quote: 'full',
        clock: 'lg',
        weather: 'giant'
      }
    }
  }
  await restoreCuratorBackup(backup, 'newTabOnly')
  assert.deepEqual(storageState[STORAGE_KEYS.newTabModuleSettings], {
    version: 2,
    spaces: true,
    notes: true,
    quote: true,
    order: ['clock', 'notes', 'spaces', 'quote'],
    placement: {
      spaces: 'above',
      notes: 'below',
      quote: 'footer'
    },
    size: {
      spaces: 'lg',
      notes: 'sm',
      quote: 'full'
    }
  })
})

test('failed full restore rolls back newly covered workspace, modules and icon references', async () => {
  const backup = buildBackup()
  storageState[STORAGE_KEYS.newTabWorkspaceSettings] = { workspaces: [{ id: 'original', pinnedIds: [] }] }
  const previous = structuredClone(storageState)
  backup.storage.newTab = {
    customIcons: { 'backup-bookmark': 'data:image/png;base64,aW1hZ2U=' },
    workspaceSettings: { workspaces: [{ id: 'imported', pinnedIds: ['backup-bookmark'] }] },
    moduleSettings: { speedDial: false }
  }
  let sawNewTabWrite = false
  beforeStorageSet = payload => {
    if (payload[STORAGE_KEYS.newTabCustomIcons]) sawNewTabWrite = true
    if (sawNewTabWrite && payload[STORAGE_KEYS.recycleBin]) {
      beforeStorageSet = null
      throw new Error('fail after new tab commit')
    }
  }
  await assert.rejects(restoreCuratorBackup(backup, 'safeFull'), /fail after new tab commit/)
  assert.equal(sawNewTabWrite, true)
  assert.deepEqual(storageState, previous)
  assert.deepEqual(removedBookmarkTrees, ['restore-root'])
})

test('backup exports all feature preferences and omits only unreadable icon attachments', async () => {
  storageState[STORAGE_KEYS.inboxSettings] = { autoMoveToRecommendedFolder: false }
  storageState[STORAGE_KEYS.contentSnapshotSettings] = { fullTextSearchEnabled: false }
  storageState[STORAGE_KEYS.availabilitySettings] = { concurrency: 3 }
  storageState[STORAGE_KEYS.newTabCustomIcons] = { missing: 'curator-icon:v1:absent', valid: 'data:image/png;base64,aW1hZ2U=' }
  storageState[STORAGE_KEYS.recycleBin] = [{ recycleId: 'deleted', url: 'https://deleted.example/', customIcon: 'curator-icon:v1:absent' }]
  const backup = await createCuratorBackupFile()
  assert.deepEqual(backup.storage.preferences, {
    inboxSettings: { autoMoveToRecommendedFolder: false }, contentSnapshotSettings: { fullTextSearchEnabled: false }, availabilitySettings: { concurrency: 3 }
  })
  assert.deepEqual(backup.storage.newTab.customIcons, { valid: 'data:image/png;base64,aW1hZ2U=' })
  assert.deepEqual(backup.storage.recycleBin, [{ recycleId: 'deleted', url: 'https://deleted.example/' }])
  assert.equal(backup.notes?.filter(note => note.includes('图标无法读取')).length, 2)
})

test('old backups preserve omitted preferences; full restore journals newly included preferences', async () => {
  storageState[STORAGE_KEYS.inboxSettings] = { enabled: false }
  await restoreCuratorBackup(buildBackup(), 'safeFull')
  assert.deepEqual(storageState[STORAGE_KEYS.inboxSettings], { enabled: false })
  const backup = buildBackup()
  backup.storage.preferences = { inboxSettings: { enabled: true }, contentSnapshotSettings: { fullTextSearchEnabled: false } }
  let journalCaptured = false
  beforeStorageSet = async payload => {
    if (!payload[STORAGE_KEYS.inboxSettings]) return
    const journal = await getAutoBackupRecord(ACTIVE_RESTORE_JOURNAL_KEY)
    assert.ok(journal?.restoreStorageKeys.includes(STORAGE_KEYS.inboxSettings))
    assert.ok(journal?.restoreStorageKeys.includes(STORAGE_KEYS.contentSnapshotSettings))
    assert.deepEqual(journal?.previousStorage[STORAGE_KEYS.inboxSettings], { enabled: false })
    journalCaptured = true
  }
  await executeJournaledCuratorBackupRestore(backup, 'safeFull', { operationId: 'preferences-journal' })
  assert.equal(journalCaptured, true)
  assert.deepEqual(storageState[STORAGE_KEYS.inboxSettings], { enabled: true })
  assert.deepEqual(storageState[STORAGE_KEYS.contentSnapshotSettings], { fullTextSearchEnabled: false })
})

test('recovery collections map identities instead of colliding profile-local IDs', async () => {
  bookmarkNodes.set('backup-bookmark', { id: 'backup-bookmark', parentId: '1', title: 'Unrelated', url: 'https://unrelated.example/', syncing: false })
  const backup = buildBackup()
  backup.storage.ignoreRules.bookmarks = [{ bookmarkId: 'backup-bookmark', url: 'https://missing.example/', createdAt: 1 }]
  backup.storage.ignoreRules.folders = [{ folderId: 'backup-bar', path: 'Bookmarks bar', createdAt: 1 }, { folderId: 'unknown', path: 'Missing folder', createdAt: 1 }]
  backup.storage.recycleBin = [{ recycleId: 'deleted', bookmarkId: 'deleted-id', parentId: 'backup-bar', path: 'Bookmarks bar', url: 'https://deleted.example/' }]
  await restoreCuratorBackup(backup, 'safeFull')
  const restored = [...bookmarkNodes.values()].find(node => node.url === 'https://missing.example/')!
  const rules = storageState[STORAGE_KEYS.ignoreRules] as { bookmarks: { bookmarkId: string }[]; folders: { folderId: string }[] }
  assert.equal(rules.bookmarks[0].bookmarkId, restored.id)
  assert.notEqual(rules.bookmarks[0].bookmarkId, 'backup-bookmark')
  assert.ok(rules.folders.length > 0 && rules.folders.every(rule => rule.folderId !== 'unknown'))
  assert.equal((storageState[STORAGE_KEYS.recycleBin] as { parentId: string }[])[0].parentId, '1')
})

test('exports, previews, and round-trip restores all new New Tab and preference fields while excluding transient keys', async () => {
  assert.equal(NEWTAB_BACKUP_FIELDS.customBangs, 'curatorNewtabCustomBangs')
  assert.equal(NEWTAB_BACKUP_FIELDS.spaces, 'curatorNewtabSpaces')
  assert.equal(NEWTAB_BACKUP_FIELDS.clockPrefs, 'curatorBookmarkNewTabClockPrefs')
  assert.equal(NEWTAB_BACKUP_FIELDS.notes, 'curatorBookmarkNewTabNotes')
  assert.equal(NEWTAB_BACKUP_FIELDS.focus, 'curatorBookmarkNewTabFocus')
  assert.equal(NEWTAB_BACKUP_FIELDS.weatherPrefs, 'curatorBookmarkNewTabWeatherPrefs')
  assert.equal(NEWTAB_BACKUP_FIELDS.wallpaperFavorites, 'curatorNewtabWallpaperFavorites')
  assert.equal(NEWTAB_BACKUP_FIELDS.wallpaperDaily, 'curatorNewtabWallpaperDaily')
  assert.equal(BACKUP_PREFERENCE_FIELDS.routingRules, 'curatorBookmarkRoutingRules')
  assert.equal(BACKUP_PREFERENCE_FIELDS.autoCleanUrlOnCreate, 'curatorAutoCleanUrlOnCreate')
  assert.equal(BACKUP_PREFERENCE_FIELDS.bookmarkBadgeEnabled, 'curatorBookmarkBadgeEnabled')
  assert.equal(BACKUP_PREFERENCE_FIELDS.bookmarkPeekEnabled, 'curatorBookmarkPeekEnabled')

  const newTabValues = {
    customBangs: [{ key: 'gh', label: 'GitHub', urlTemplate: 'https://github.com/search?q={q}' }],
    spaces: {
      activeSpaceId: 'work',
      spaces: [{ id: 'work', name: 'Work', items: [{ id: 'item-1', title: 'Docs', url: 'https://docs.example/', addedAt: 10 }], createdAt: 10, updatedAt: 20 }]
    },
    clockPrefs: { use24Hour: false, showSeconds: true, showGreeting: false },
    notes: { content: 'Ship backup coverage', updatedAt: 30 },
    focus: { items: [{ id: 'todo-1', text: 'Verify restore', done: false, createdAt: 40 }], focusMinutes: 30, breakMinutes: 10 },
    weatherPrefs: { enabled: true, city: 'Shanghai', unit: 'c' },
    wallpaperFavorites: [{
      id: 'featured:photo-1',
      title: 'Mountain',
      credit: 'Unsplash',
      category: 'featured',
      thumbUrl: 'https://images.example/thumb.jpg',
      fullUrl: 'https://images.example/full.jpg',
      resolutionLabel: '2.5K',
      addedAt: 50
    }],
    wallpaperDaily: {
      enabled: true,
      category: 'bing',
      lastRotatedDate: '2026-11-23',
      lastWallpaperUrl: 'https://images.example/daily.jpg'
    }
  }
  const preferenceValues = {
    routingRules: [{
      id: 'rule-1',
      enabled: true,
      name: 'GitHub repos',
      field: 'domain',
      operator: 'equals',
      pattern: 'github.com',
      targetFolderPath: 'Dev / GitHub',
      addTags: ['code'],
      createdAt: 60
    }],
    autoCleanUrlOnCreate: true,
    bookmarkBadgeEnabled: false,
    bookmarkPeekEnabled: false
  }

  for (const [field, value] of Object.entries(newTabValues)) {
    storageState[NEWTAB_BACKUP_FIELDS[field as keyof typeof newTabValues]] = structuredClone(value)
  }
  for (const [field, value] of Object.entries(preferenceValues)) {
    storageState[BACKUP_PREFERENCE_FIELDS[field as keyof typeof preferenceValues]] = structuredClone(value)
  }
  storageState.curatorNewtabWallpaperDailyClaim = { dateStamp: '2026-11-23', claimId: 'claim-1', claimUntil: 999999 }
  storageState.curatorBookmarkNewTabWeatherCache = { fetchedAt: 100, tempC: 18 }
  storageState.curatorNewTabBookmarkPreboot = { cachedAt: 100, items: [] }

  const exported = await createCuratorBackupFile('manual', 1000)
  for (const [field, value] of Object.entries(newTabValues)) {
    assert.deepEqual(exported.storage.newTab[field], value, `exported newTab.${field}`)
  }
  assert.deepEqual(exported.storage.preferences, preferenceValues)
  const serialized = JSON.stringify(exported)
  assert.equal(serialized.includes('curatorNewtabWallpaperDailyClaim'), false)
  assert.equal(serialized.includes('curatorBookmarkNewTabWeatherCache'), false)
  assert.equal(serialized.includes('curatorNewTabBookmarkPreboot'), false)

  const parsed = parseCuratorBackupFile(JSON.parse(serialized))
  const preview = await buildBackupRestorePreview(parsed, 'roundtrip.json')
  assert.equal(preview.counts.newTabSections, 11)
  assert.ok(preview.warnings.some(warning => warning.includes('4 类功能偏好')))

  for (const field of Object.keys(newTabValues) as Array<keyof typeof newTabValues>) {
    delete storageState[NEWTAB_BACKUP_FIELDS[field]]
  }
  storageState[BACKUP_PREFERENCE_FIELDS.routingRules] = []
  storageState[BACKUP_PREFERENCE_FIELDS.autoCleanUrlOnCreate] = false
  storageState[BACKUP_PREFERENCE_FIELDS.bookmarkBadgeEnabled] = true
  storageState[BACKUP_PREFERENCE_FIELDS.bookmarkPeekEnabled] = true

  const newTabOnlyResult = await restoreCuratorBackup(parsed, 'newTabOnly')
  assert.equal(newTabOnlyResult.restored.newTabSections, 11)
  for (const [field, value] of Object.entries(newTabValues)) {
    assert.deepEqual(storageState[NEWTAB_BACKUP_FIELDS[field as keyof typeof newTabValues]], value, `newTabOnly.${field}`)
  }
  assert.equal(storageState[BACKUP_PREFERENCE_FIELDS.autoCleanUrlOnCreate], false)
  assert.equal(storageState[BACKUP_PREFERENCE_FIELDS.bookmarkBadgeEnabled], true)
  assert.equal(storageState[BACKUP_PREFERENCE_FIELDS.bookmarkPeekEnabled], true)

  for (const field of Object.keys(newTabValues) as Array<keyof typeof newTabValues>) {
    delete storageState[NEWTAB_BACKUP_FIELDS[field]]
  }
  await restoreCuratorBackup(parsed, 'safeFull')
  for (const [field, value] of Object.entries(newTabValues)) {
    assert.deepEqual(storageState[NEWTAB_BACKUP_FIELDS[field as keyof typeof newTabValues]], value, `safeFull.${field}`)
  }
  for (const [field, value] of Object.entries(preferenceValues)) {
    assert.deepEqual(storageState[BACKUP_PREFERENCE_FIELDS[field as keyof typeof preferenceValues]], value, `safeFull.${field}`)
  }
  assert.deepEqual(storageState.curatorNewtabWallpaperDailyClaim, { dateStamp: '2026-11-23', claimId: 'claim-1', claimUntil: 999999 })

  storageState[NEWTAB_BACKUP_FIELDS.customBangs] = []
  storageState[NEWTAB_BACKUP_FIELDS.wallpaperFavorites] = []
  storageState[BACKUP_PREFERENCE_FIELDS.routingRules] = []
  storageState[BACKUP_PREFERENCE_FIELDS.autoCleanUrlOnCreate] = false
  storageState[BACKUP_PREFERENCE_FIELDS.bookmarkBadgeEnabled] = true
  storageState[BACKUP_PREFERENCE_FIELDS.bookmarkPeekEnabled] = true
  const emptyAndFlipped = parseCuratorBackupFile(JSON.parse(JSON.stringify(await createCuratorBackupFile('manual', 2000))))
  storageState[NEWTAB_BACKUP_FIELDS.customBangs] = newTabValues.customBangs
  storageState[NEWTAB_BACKUP_FIELDS.wallpaperFavorites] = newTabValues.wallpaperFavorites
  storageState[BACKUP_PREFERENCE_FIELDS.routingRules] = preferenceValues.routingRules
  storageState[BACKUP_PREFERENCE_FIELDS.autoCleanUrlOnCreate] = true
  storageState[BACKUP_PREFERENCE_FIELDS.bookmarkBadgeEnabled] = false
  storageState[BACKUP_PREFERENCE_FIELDS.bookmarkPeekEnabled] = false

  await restoreCuratorBackup(emptyAndFlipped, 'safeFull')
  assert.deepEqual(storageState[NEWTAB_BACKUP_FIELDS.customBangs], [])
  assert.deepEqual(storageState[NEWTAB_BACKUP_FIELDS.wallpaperFavorites], [])
  assert.deepEqual(storageState[BACKUP_PREFERENCE_FIELDS.routingRules], [])
  assert.equal(storageState[BACKUP_PREFERENCE_FIELDS.autoCleanUrlOnCreate], false)
  assert.equal(storageState[BACKUP_PREFERENCE_FIELDS.bookmarkBadgeEnabled], true)
  assert.equal(storageState[BACKUP_PREFERENCE_FIELDS.bookmarkPeekEnabled], true)
})

test('normalizes new New Tab and preference fields strictly by expected shape', () => {
  assert.deepEqual(normalizeBackupPreferences({
    inboxSettings: ['not-an-object'],
    contentSnapshotSettings: { fullTextSearchEnabled: true },
    availabilitySettings: null,
    routingRules: { not: 'an-array' },
    autoCleanUrlOnCreate: 'true',
    bookmarkBadgeEnabled: false
  }), {
    contentSnapshotSettings: { fullTextSearchEnabled: true },
    bookmarkBadgeEnabled: false
  })

  assert.deepEqual(normalizeNewTabBackup({
    customBangs: { invalid: true },
    spaces: ['invalid'],
    clockPrefs: { use24Hour: true },
    notes: 'invalid',
    focus: null,
    weatherPrefs: 42,
    wallpaperFavorites: [],
    wallpaperDaily: { enabled: false },
    unknownFutureField: { ignored: true }
  }), {
    clockPrefs: { use24Hour: true },
    wallpaperFavorites: [],
    wallpaperDaily: { enabled: false }
  })
})

test('old backups lacking new New Tab and preference keys leave existing local values intact', async () => {
  const localValues: Record<string, unknown> = {
    [NEWTAB_BACKUP_FIELDS.customBangs]: [{ key: 'mdn', label: 'MDN', urlTemplate: 'https://developer.mozilla.org/search?q={q}' }],
    [NEWTAB_BACKUP_FIELDS.spaces]: { activeSpaceId: 'daily', spaces: [{ id: 'daily', name: 'Daily', items: [], createdAt: 1, updatedAt: 1 }] },
    [NEWTAB_BACKUP_FIELDS.clockPrefs]: { use24Hour: false, showSeconds: true, showGreeting: true },
    [NEWTAB_BACKUP_FIELDS.notes]: { content: 'Keep local note', updatedAt: 12 },
    [NEWTAB_BACKUP_FIELDS.focus]: { items: [{ id: 'todo-keep', text: 'Keep task', done: true, createdAt: 13 }], focusMinutes: 25, breakMinutes: 5 },
    [NEWTAB_BACKUP_FIELDS.weatherPrefs]: { enabled: true, city: 'Tokyo', unit: 'c' },
    [NEWTAB_BACKUP_FIELDS.wallpaperFavorites]: [{ id: 'fav-keep', title: 'Saved', credit: 'Local', category: 'featured', thumbUrl: 'https://img.example/t.jpg', fullUrl: 'https://img.example/f.jpg', resolutionLabel: '4K' }],
    [NEWTAB_BACKUP_FIELDS.wallpaperDaily]: { enabled: true, category: 'spotlight', lastRotatedDate: '2026-11-22', lastWallpaperUrl: 'https://img.example/d.jpg' },
    [BACKUP_PREFERENCE_FIELDS.routingRules]: [{ id: 'rule-keep', enabled: true, name: 'Keep rule', field: 'domain', operator: 'equals', pattern: 'example.com', targetFolderPath: 'Keep', addTags: [], createdAt: 14 }],
    [BACKUP_PREFERENCE_FIELDS.autoCleanUrlOnCreate]: true,
    [BACKUP_PREFERENCE_FIELDS.bookmarkBadgeEnabled]: false
  }
  for (const [storageKey, value] of Object.entries(localValues)) {
    storageState[storageKey] = structuredClone(value)
  }

  const legacyBackup = parseCuratorBackupFile(buildBackup({ includeMissingBookmark: false }))
  await restoreCuratorBackup(legacyBackup, 'newTabOnly')
  for (const [storageKey, value] of Object.entries(localValues)) {
    assert.deepEqual(storageState[storageKey], value, `newTabOnly preserved ${storageKey}`)
  }

  await restoreCuratorBackup(legacyBackup, 'safeFull')
  for (const [storageKey, value] of Object.entries(localValues)) {
    assert.deepEqual(storageState[storageKey], value, `safeFull preserved ${storageKey}`)
  }
})

test('rollback restores previous values of new New Tab and preference keys on failure', async () => {
  const previousValues: Record<string, unknown> = {
    [NEWTAB_BACKUP_FIELDS.customBangs]: [{ key: 'old', label: 'Old', urlTemplate: 'https://old.example/?q={q}' }],
    [NEWTAB_BACKUP_FIELDS.spaces]: { activeSpaceId: 'old', spaces: [{ id: 'old', name: 'Old', items: [], createdAt: 1, updatedAt: 1 }] },
    [NEWTAB_BACKUP_FIELDS.clockPrefs]: { use24Hour: true, showSeconds: false, showGreeting: true },
    [NEWTAB_BACKUP_FIELDS.notes]: { content: 'Previous note', updatedAt: 5 },
    [NEWTAB_BACKUP_FIELDS.focus]: { items: [], focusMinutes: 25, breakMinutes: 5 },
    [NEWTAB_BACKUP_FIELDS.wallpaperFavorites]: [{ id: 'old-fav', title: 'Old', credit: 'Old', category: 'featured', thumbUrl: 'https://old.example/t.jpg', fullUrl: 'https://old.example/f.jpg', resolutionLabel: '2K' }],
    [NEWTAB_BACKUP_FIELDS.wallpaperDaily]: { enabled: false, category: 'bing', lastRotatedDate: '', lastWallpaperUrl: '' },
    [BACKUP_PREFERENCE_FIELDS.routingRules]: [{ id: 'old-rule', enabled: true, name: 'Old rule', field: 'domain', operator: 'contains', pattern: 'old.example', targetFolderPath: 'Old', addTags: [], createdAt: 6 }],
    [BACKUP_PREFERENCE_FIELDS.autoCleanUrlOnCreate]: false,
    [BACKUP_PREFERENCE_FIELDS.bookmarkBadgeEnabled]: true
  }
  for (const [storageKey, value] of Object.entries(previousValues)) {
    storageState[storageKey] = structuredClone(value)
  }
  delete storageState[NEWTAB_BACKUP_FIELDS.weatherPrefs]
  delete storageState[BACKUP_PREFERENCE_FIELDS.availabilitySettings]

  const backup = buildBackup({ includeMissingBookmark: false })
  backup.storage.newTab = {
    generalSettings: { density: 'comfortable' },
    customBangs: [{ key: 'new', label: 'New', urlTemplate: 'https://new.example/?q={q}' }],
    spaces: { activeSpaceId: 'new', spaces: [{ id: 'new', name: 'New', items: [], createdAt: 2, updatedAt: 2 }] },
    clockPrefs: { use24Hour: false, showSeconds: true, showGreeting: false },
    notes: { content: 'New note', updatedAt: 99 },
    focus: { items: [{ id: 'new-todo', text: 'New', done: false, createdAt: 99 }], focusMinutes: 40, breakMinutes: 10 },
    weatherPrefs: { enabled: true, city: 'Beijing', unit: 'c' },
    wallpaperFavorites: [],
    wallpaperDaily: { enabled: true, category: 'anime-art', lastRotatedDate: '2026-11-23', lastWallpaperUrl: 'https://new.example/w.jpg' }
  }
  backup.storage.preferences = {
    routingRules: [],
    availabilitySettings: { concurrency: 4, navigationTimeoutMs: 12000 },
    autoCleanUrlOnCreate: true,
    bookmarkBadgeEnabled: false
  }

  let newTabWriteObserved = false
  let failedRecycleWriteOnce = false
  beforeStorageSet = (payload) => {
    if (Object.prototype.hasOwnProperty.call(payload, NEWTAB_BACKUP_FIELDS.weatherPrefs)) {
      newTabWriteObserved = true
    }
    if (!failedRecycleWriteOnce && Object.prototype.hasOwnProperty.call(payload, STORAGE_KEYS.recycleBin)) {
      failedRecycleWriteOnce = true
      storageSetFailuresRemaining = 1
    }
  }
  await assert.rejects(
    restoreCuratorBackup(backup, 'safeFull'),
    (error: unknown) => Boolean(
      error &&
      typeof error === 'object' &&
      'code' in error &&
      error.code === BACKUP_RESTORE_ROLLED_BACK_CODE &&
      'message' in error &&
      /simulated storage write failure/.test(String(error.message))
    )
  )
  assert.equal(newTabWriteObserved, true)
  for (const [storageKey, value] of Object.entries(previousValues)) {
    assert.deepEqual(storageState[storageKey], value, `restoreCuratorBackup rolled back ${storageKey}`)
  }
  assert.equal(Object.prototype.hasOwnProperty.call(storageState, NEWTAB_BACKUP_FIELDS.weatherPrefs), false)
  assert.equal(Object.prototype.hasOwnProperty.call(storageState, BACKUP_PREFERENCE_FIELDS.availabilitySettings), false)

  let failedJournaledRecycleWriteOnce = false
  beforeStorageSet = (payload) => {
    if (!failedJournaledRecycleWriteOnce && Object.prototype.hasOwnProperty.call(payload, STORAGE_KEYS.recycleBin)) {
      failedJournaledRecycleWriteOnce = true
      storageSetFailuresRemaining = 1
    }
  }
  await assert.rejects(
    executeJournaledCuratorBackupRestore(backup, 'safeFull', {
      operationId: 'op-new-fields-rollback',
      now: 0
    }),
    (error: unknown) => Boolean(
      error &&
      typeof error === 'object' &&
      'code' in error &&
      error.code === BACKUP_RESTORE_ROLLED_BACK_CODE &&
      'message' in error &&
      /simulated storage write failure/.test(String(error.message))
    )
  )
  for (const [storageKey, value] of Object.entries(previousValues)) {
    assert.deepEqual(storageState[storageKey], value, `journaled restore rolled back ${storageKey}`)
  }
  assert.equal(Object.prototype.hasOwnProperty.call(storageState, NEWTAB_BACKUP_FIELDS.weatherPrefs), false)
  assert.equal(Object.prototype.hasOwnProperty.call(storageState, BACKUP_PREFERENCE_FIELDS.availabilitySettings), false)
  assert.equal(
    (await getAutoBackupRecord(`${RESTORE_RECEIPT_PREFIX}op-new-fields-rollback`))?.status,
    'rolled-back'
  )

  beforeStorageSet = null
  const mutatedValues: Record<string, unknown> = {
    [NEWTAB_BACKUP_FIELDS.customBangs]: backup.storage.newTab.customBangs,
    [NEWTAB_BACKUP_FIELDS.spaces]: backup.storage.newTab.spaces,
    [NEWTAB_BACKUP_FIELDS.clockPrefs]: backup.storage.newTab.clockPrefs,
    [NEWTAB_BACKUP_FIELDS.notes]: backup.storage.newTab.notes,
    [NEWTAB_BACKUP_FIELDS.focus]: backup.storage.newTab.focus,
    [NEWTAB_BACKUP_FIELDS.weatherPrefs]: backup.storage.newTab.weatherPrefs,
    [NEWTAB_BACKUP_FIELDS.wallpaperFavorites]: backup.storage.newTab.wallpaperFavorites,
    [NEWTAB_BACKUP_FIELDS.wallpaperDaily]: backup.storage.newTab.wallpaperDaily,
    [BACKUP_PREFERENCE_FIELDS.routingRules]: backup.storage.preferences.routingRules,
    [BACKUP_PREFERENCE_FIELDS.availabilitySettings]: backup.storage.preferences.availabilitySettings,
    [BACKUP_PREFERENCE_FIELDS.autoCleanUrlOnCreate]: backup.storage.preferences.autoCleanUrlOnCreate,
    [BACKUP_PREFERENCE_FIELDS.bookmarkBadgeEnabled]: backup.storage.preferences.bookmarkBadgeEnabled
  }
  for (const [storageKey, value] of Object.entries(mutatedValues)) {
    storageState[storageKey] = structuredClone(value)
  }
  const restoreStorageKeys = Object.keys(mutatedValues)
  await putAutoBackupRecord(buildRestoreJournal({
    operationId: 'op-new-fields-interrupted-recovery',
    mode: 'safeFull',
    restoreStorageKeys,
    previousStorage: structuredClone(previousValues),
    previousTagIndex: null,
    expectedStorage: structuredClone(mutatedValues),
    tagStateMayHaveChanged: false,
    storageStateMayHaveChanged: true
  }))

  const recovery = await recoverInterruptedCuratorBackupRestore()
  assert.deepEqual(recovery, {
    operationId: 'op-new-fields-interrupted-recovery',
    recovered: true,
    errors: []
  })
  for (const [storageKey, value] of Object.entries(previousValues)) {
    assert.deepEqual(storageState[storageKey], value, `interrupted recovery rolled back ${storageKey}`)
  }
  assert.equal(Object.prototype.hasOwnProperty.call(storageState, NEWTAB_BACKUP_FIELDS.weatherPrefs), false)
  assert.equal(Object.prototype.hasOwnProperty.call(storageState, BACKUP_PREFERENCE_FIELDS.availabilitySettings), false)
})

test('backup storage key mappings stay in sync with source module constants', () => {
  assert.deepEqual(NEWTAB_BACKUP_FIELDS, {
    customIcons: STORAGE_KEYS.newTabCustomIcons,
    backgroundSettings: STORAGE_KEYS.newTabBackgroundSettings,
    searchSettings: STORAGE_KEYS.newTabSearchSettings,
    iconSettings: STORAGE_KEYS.newTabIconSettings,
    glassSettings: STORAGE_KEYS.newTabGlassSettings,
    generalSettings: STORAGE_KEYS.newTabGeneralSettings,
    folderSettings: STORAGE_KEYS.newTabFolderSettings,
    workspaceSettings: STORAGE_KEYS.newTabWorkspaceSettings,
    moduleSettings: STORAGE_KEYS.newTabModuleSettings,
    activity: STORAGE_KEYS.newTabActivity,
    customBangs: CUSTOM_BANGS_STORAGE_KEY,
    spaces: NEWTAB_SPACES_STORAGE_KEY,
    clockPrefs: NEWTAB_CLOCK_PREFS_STORAGE_KEY,
    worldClock: NEWTAB_WORLD_CLOCK_STORAGE_KEY,
    notes: NEWTAB_NOTES_STORAGE_KEY,
    focus: NEWTAB_FOCUS_STORAGE_KEY,
    countdown: NEWTAB_COUNTDOWN_STORAGE_KEY,
    habits: NEWTAB_HABITS_STORAGE_KEY,
    ambientSoundPrefs: AMBIENT_SOUND_PREFS_STORAGE_KEY,
    weatherPrefs: NEWTAB_WEATHER_PREFS_STORAGE_KEY,
    frequentSitesPrefs: NEWTAB_FREQUENT_SITES_STORAGE_KEY,
    readLaterQueue: READ_LATER_STORAGE_KEY,
    rssFeeds: RSS_FEEDS_STORAGE_KEY,
    bookmarkReminders: BOOKMARK_REMINDERS_STORAGE_KEY,
    snippetsState: NEWTAB_SNIPPETS_STORAGE_KEY,
    quoteState: NEWTAB_QUOTE_STORAGE_KEY,
    calculatorState: NEWTAB_CALCULATOR_STORAGE_KEY,
    privacyMode: NEWTAB_PRIVACY_MODE_STORAGE_KEY,
    wallpaperFavorites: WALLPAPER_FAVORITES_STORAGE_KEY,
    wallpaperDaily: WALLPAPER_DAILY_STORAGE_KEY
  })

  assert.deepEqual(BACKUP_PREFERENCE_FIELDS, {
    inboxSettings: STORAGE_KEYS.inboxSettings,
    contentSnapshotSettings: STORAGE_KEYS.contentSnapshotSettings,
    availabilitySettings: STORAGE_KEYS.availabilitySettings,
    routingRules: BOOKMARK_ROUTING_RULES_STORAGE_KEY,
    autoCleanUrlOnCreate: AUTO_CLEAN_ON_CREATE_STORAGE_KEY,
    bookmarkBadgeEnabled: BOOKMARK_BADGE_ENABLED_STORAGE_KEY,
    bookmarkPeekEnabled: BOOKMARK_PEEK_ENABLED_STORAGE_KEY,
    recentTargetFolderIds: STORAGE_KEYS.recentTargetFolderIds
  })
  assert.equal(AUTO_CLEAN_URL_ON_CREATE_STORAGE_KEY, AUTO_CLEAN_ON_CREATE_STORAGE_KEY)
})

test('auto recovery point restore rolls back newer modified manual tags and notes', async () => {
  bookmarkNodes.set('10', {
    id: '10',
    parentId: '1',
    title: 'Guide',
    url: 'https://saved.example/guide',
    syncing: false
  })
  await saveBookmarkTagIndex(buildTagIndex({
    10: buildTagRecord('10', 'https://saved.example/guide', {
      manualTags: ['修改后标签'],
      manualUpdatedAt: 9000,
      notes: '修改后笔记',
      notesUpdatedAt: 9000,
      updatedAt: 9000
    })
  }), { updatedAt: 9000 })

  const autoBackup = buildBackup({ includeMissingBookmark: false })
  autoBackup.source = 'auto'
  autoBackup.storage.bookmarkTagIndex = buildTagIndex({
    10: buildTagRecord('10', 'https://saved.example/guide', {
      manualTags: ['回滚前标签'],
      manualUpdatedAt: 1000,
      notes: '回滚前笔记',
      notesUpdatedAt: 1000,
      updatedAt: 1000
    })
  })

  await restoreCuratorBackup(autoBackup, 'tagsOnly')
  const restoredIndex = await loadBookmarkTagIndex()
  assert.deepEqual(restoredIndex.records['10']?.manualTags, ['回滚前标签'])
  assert.equal(restoredIndex.records['10']?.notes, '回滚前笔记')
  assert.ok((restoredIndex.records['10']?.updatedAt ?? 0) > 9000)
})

test('auto recovery point restore deletes newly added post-backup tag records in scope and preserves original source', async () => {
  bookmarkNodes.set('10', {
    id: '10',
    parentId: '1',
    title: 'Guide',
    url: 'https://saved.example/guide',
    syncing: false
  })
  bookmarkNodes.set('20', {
    id: '20',
    parentId: '1',
    title: 'Untagged Before Backup',
    url: 'https://untagged.example/post',
    syncing: false
  })
  bookmarkNodes.set('30', {
    id: '30',
    parentId: '1',
    title: 'Created After Backup',
    url: 'https://created-later.example/item',
    syncing: false
  })

  await saveBookmarkTagIndex(buildTagIndex({
    10: buildTagRecord('10', 'https://saved.example/guide', {
      source: 'manual',
      manualTags: ['修改后标签'],
      manualUpdatedAt: 9000,
      updatedAt: 9000
    }),
    20: buildTagRecord('20', 'https://untagged.example/post', {
      source: 'manual',
      manualTags: ['批量误加标签'],
      notes: '批量误加笔记',
      manualUpdatedAt: 9000,
      notesUpdatedAt: 9000,
      updatedAt: 9000
    }),
    30: buildTagRecord('30', 'https://created-later.example/item', {
      source: 'manual',
      manualTags: ['后续新建书签标签'],
      manualUpdatedAt: 9500,
      updatedAt: 9500
    })
  }), { updatedAt: 9500 })

  const autoBackup = buildBackup({ includeMissingBookmark: false })
  autoBackup.source = 'auto'
  autoBackup.chromeBookmarks.tree[0].children![0].children = [
    { id: '10', parentId: 'backup-bar', title: 'Guide', url: 'https://saved.example/guide', syncing: false },
    { id: '20', parentId: 'backup-bar', title: 'Untagged Before Backup', url: 'https://untagged.example/post', syncing: false }
  ]
  autoBackup.storage.bookmarkTagIndex = buildTagIndex({
    10: buildTagRecord('10', 'https://saved.example/guide', {
      source: 'auto_analyze',
      tags: ['AI分类'],
      manualTags: ['回滚前标签'],
      manualUpdatedAt: 1000,
      updatedAt: 1000
    })
  })

  await restoreCuratorBackup(autoBackup, 'tagsOnly')
  const restoredIndex = await loadBookmarkTagIndex()
  assert.equal(restoredIndex.records['10']?.source, 'auto_analyze')
  assert.deepEqual(restoredIndex.records['10']?.manualTags, ['回滚前标签'])
  assert.equal(restoredIndex.records['20'], undefined)
  assert.deepEqual(restoredIndex.records['30']?.manualTags, ['后续新建书签标签'])
})

test('sanitizes crafted preferences and newTab payloads against unsafe URLs, oversized inputs, malformed fields, and prototype pollution', async () => {
  const craftedJson = JSON.stringify({
    ...buildBackup({ includeMissingBookmark: false }),
    storage: {
      ...buildBackup({ includeMissingBookmark: false }).storage,
      preferences: JSON.parse(
        '{"__proto__":{"pollutedPref":true},"constructor":{"pollutedCtor":true},' +
        '"inboxSettings":{"enabled":true,"__proto__":{"evil":1},"unknownKey":"x","minAutoMoveConfidence":9,"tagOnlyNoAutoMove":true,"autoMoveToRecommendedFolder":true},' +
        '"availabilitySettings":{"concurrency":999,"navigationTimeoutMs":10,"extra":"drop"},' +
        '"routingRules":[{"id":"r-bad","field":"badField","operator":"equals","pattern":"x","targetFolderPath":"A"},{"id":"r-empty","field":"domain","operator":"equals","pattern":"example.com","targetFolderPath":"","addTags":[]},{"id":"r-ok","field":"domain","operator":"equals","pattern":"example.com","targetFolderPath":"Dev","addTags":["ok","OK"],"createdAt":10}]}'
      ),
      newTab: JSON.parse(
        '{"__proto__":{"pollutedNewTab":true},' +
        '"customIcons":{"good":"data:image/png;base64,aW1hZ2U=","svg":"data:image/svg+xml,<svg onload=alert(1)>","js":"javascript:alert(1)"},' +
        '"backgroundSettings":{"type":"urls","url":"javascript:alert(1)","color":"#101013","unknown":1},' +
        '"customBangs":[{"key":"evil","label":"Evil","urlTemplate":"javascript:alert(1)"},{"key":"ok","label":"Docs","urlTemplate":"https://docs.example/search?q={q}"}],' +
        '"spaces":{"activeSpaceId":"s1","spaces":[{"id":"s1","name":"Work","items":[{"id":"bad","title":"XSS","url":"javascript:alert(1)","addedAt":1},{"id":"good","title":"Safe","url":"https://safe.example/","addedAt":2}],"createdAt":1,"updatedAt":2}]},' +
        '"wallpaperFavorites":[{"id":"bad-wp","title":"Bad","credit":"","category":"featured","thumbUrl":"javascript:alert(1)","fullUrl":"javascript:alert(1)","resolutionLabel":"4K"},{"id":"good-wp","title":"Good","credit":"Author","category":"featured","thumbUrl":"https://img.example/t.jpg","fullUrl":"https://img.example/f.jpg","resolutionLabel":"4K"}],' +
        '"wallpaperDaily":{"enabled":true,"category":"bing","lastRotatedDate":"2026-02-31","lastWallpaperUrl":"javascript:alert(1)"},' +
        '"notes":{"content":"' + 'a'.repeat(20050) + '","updatedAt":123,"injected":true},' +
        '"countdown":{"showProgressBars":true,"items":[{"id":"c-bad","title":"Bad Date","targetDate":"2026-02-31","repeatYearly":false,"pinned":false,"createdAt":1},{"id":"c-ok","title":"Launch","targetDate":"2026-12-31","repeatYearly":false,"pinned":true,"createdAt":2}]},' +
        '"habits":{"items":[{"id":"h-empty","title":"   ","completedDates":["2026-11-24"],"createdAt":1},{"id":"h-ok","title":"Read\u200B  30m","completedDates":["2026-02-31","1999-12-31","2026-11-24","2026-11-23","2026-11-24"],"createdAt":3,"evil":true}]},' +
        '"worldClock":{"version":1,"use24Hour":false,"cities":[{"id":"bad","city":"Mars","region":"Space","timeZone":"Mars/Olympus"},{"id":"tokyo","city":"东京","region":"日本","timeZone":"Asia/Tokyo"},{"id":"tokyo-dup","city":"TokyoDup","region":"JP","timeZone":"Asia/Tokyo"}],"updatedAt":42,"evil":true},' +
        '"frequentSitesPrefs":{"version":1,"viewMode":"unbookmarked","hiddenHosts":["WWW.Example.com","example.com","bad/host","javascript:alert(1)"],"updatedAt":99,"evil":true},' +
        '"readLaterQueue":{"version":1,"items":[{"id":"rl-bad","url":"javascript:alert(1)","title":"XSS","addedAt":1,"readAt":null},{"id":"rl-creds","url":"https://user:pass@secret.example/a","title":"Creds","addedAt":2,"readAt":null},{"id":"rl-ok","url":"https://docs.example/guide?utm_source=x","title":"Guide\u200B  Notes","addedAt":100,"readAt":null,"bookmarkId":"missing-bm"}],"updatedAt":120,"evil":true},' +
        '"rssFeeds":{"version":1,"feeds":[{"id":"f-bad","url":"http://127.0.0.1/rss.xml","title":"Local","addedAt":1},{"id":"f-ok","url":"https://hnrss.org/frontpage","title":"HN\u200B  Front","addedAt":10}],"readItemIds":["item-1","item-1"],"refreshMinutes":30,"updatedAt":50,"evil":true},' +
        '"quoteState":{"version":1,"category":"craft","rotationMode":"manual","pinnedQuoteId":"custom-1","manualQuoteId":"invalid-id","manualDateKey":"2026-11-24","customQuotes":[{"id":"custom-1","text":"Keep\u200B shipping","author":"Me","createdAt":99,"evil":true},{"id":"custom-empty","text":"   ","author":"No","createdAt":100}],"updatedAt":77,"evil":true},' +
        '"calculatorState":{"version":1,"baseFontSizePx":99,"history":[{"id":"calc-1","expression":"16px\u200B to rem","result":"1rem","category":"unit","createdAt":88,"evil":true},{"id":"calc-dup","expression":"16px to rem","result":"1rem","category":"unit","createdAt":89},{"id":"calc-empty","expression":"   ","result":"0","category":"math","createdAt":90}],"updatedAt":88,"evil":true},' +
        '"privacyMode":true,' +
        '"ambientSoundPrefs":{"preset":"invalid-noise","volume":5,"syncWithPomodoro":true,"evil":1},' +
        '"weatherPrefs":{"unit":"kelvin","location":{"name":"Mars","latitude":999,"longitude":0},"evil":1}}'
      )
    }
  })

  const parsed = parseCuratorBackupFile(JSON.parse(craftedJson))
  await restoreCuratorBackup(parsed, 'safeFull')

  assert.equal(({} as Record<string, unknown>).pollutedPref, undefined)
  assert.equal(({} as Record<string, unknown>).pollutedCtor, undefined)
  assert.equal(({} as Record<string, unknown>).pollutedNewTab, undefined)

  assert.deepEqual(storageState[BACKUP_PREFERENCE_FIELDS.inboxSettings], {
    enabled: true,
    minAutoMoveConfidence: 1,
    tagOnlyNoAutoMove: true,
    autoMoveToRecommendedFolder: false
  })
  assert.deepEqual(storageState[BACKUP_PREFERENCE_FIELDS.availabilitySettings], {
    concurrency: 6,
    navigationTimeoutMs: 5000
  })
  assert.deepEqual(storageState[BACKUP_PREFERENCE_FIELDS.routingRules], [{
    id: 'r-ok',
    enabled: true,
    name: 'example.com',
    field: 'domain',
    operator: 'equals',
    pattern: 'example.com',
    targetFolderPath: 'Dev',
    addTags: ['ok'],
    createdAt: 10
  }])

  assert.deepEqual(storageState[NEWTAB_BACKUP_FIELDS.customIcons], {})
  assert.deepEqual(storageState[NEWTAB_BACKUP_FIELDS.backgroundSettings], {
    type: 'urls',
    color: '#101013'
  })
  assert.deepEqual(storageState[NEWTAB_BACKUP_FIELDS.customBangs], [{
    key: 'ok',
    label: 'Docs',
    urlTemplate: 'https://docs.example/search?q={q}'
  }])
  assert.deepEqual(storageState[NEWTAB_BACKUP_FIELDS.spaces], {
    activeSpaceId: 's1',
    spaces: [{
      id: 's1',
      name: 'Work',
      items: [{
        id: 'good',
        title: 'Safe',
        url: 'https://safe.example/',
        addedAt: 2
      }],
      createdAt: 1,
      updatedAt: 2
    }]
  })
  assert.deepEqual(storageState[NEWTAB_BACKUP_FIELDS.wallpaperFavorites], [{
    id: 'good-wp',
    title: 'Good',
    credit: 'Author',
    category: 'featured',
    thumbUrl: 'https://img.example/t.jpg',
    fullUrl: 'https://img.example/f.jpg',
    resolutionLabel: '4K'
  }])
  assert.deepEqual(storageState[NEWTAB_BACKUP_FIELDS.wallpaperDaily], {
    enabled: true,
    category: 'bing'
  })
  assert.deepEqual(storageState[NEWTAB_BACKUP_FIELDS.notes], {
    content: 'a'.repeat(20000),
    updatedAt: 123
  })
  assert.deepEqual(storageState[NEWTAB_BACKUP_FIELDS.countdown], {
    showProgressBars: true,
    items: [{
      id: 'c-ok',
      title: 'Launch',
      targetDate: '2026-12-31',
      repeatYearly: false,
      pinned: true,
      createdAt: 2
    }]
  })
  assert.deepEqual(storageState[NEWTAB_BACKUP_FIELDS.habits], {
    items: [{
      id: 'h-ok',
      title: 'Read 30m',
      completedDates: ['2026-11-23', '2026-11-24'],
      createdAt: 3
    }]
  })
  assert.deepEqual(storageState[NEWTAB_BACKUP_FIELDS.worldClock], {
    version: 1,
    use24Hour: false,
    cities: [{
      id: 'tokyo',
      city: '东京',
      region: '日本',
      timeZone: 'Asia/Tokyo'
    }],
    updatedAt: 42
  })
  assert.deepEqual(storageState[NEWTAB_BACKUP_FIELDS.frequentSitesPrefs], {
    version: 1,
    viewMode: 'unbookmarked',
    hiddenHosts: ['example.com'],
    updatedAt: 99
  })
  assert.deepEqual(storageState[NEWTAB_BACKUP_FIELDS.readLaterQueue], {
    version: 1,
    items: [
      {
        id: 'rl-ok',
        url: 'https://docs.example/guide?utm_source=x',
        title: 'Guide Notes',
        host: 'docs.example',
        addedAt: 100,
        readAt: null
      }
    ],
    updatedAt: 120
  })
  const restoredRssFeeds = storageState[NEWTAB_BACKUP_FIELDS.rssFeeds] as {
    version: number
    feeds: Array<{ id: string; url: string; siteUrl: string; title: string; addedAt: number }>
    readItemIds: string[]
    refreshMinutes: number
    updatedAt: number
  }
  assert.equal(restoredRssFeeds.version, 1)
  assert.equal(restoredRssFeeds.refreshMinutes, 30)
  assert.equal(restoredRssFeeds.updatedAt, 50)
  assert.deepEqual(restoredRssFeeds.readItemIds, ['item-1'])
  assert.equal(restoredRssFeeds.feeds.length, 1)
  assert.equal(restoredRssFeeds.feeds[0].url, 'https://hnrss.org/frontpage')
  assert.equal(restoredRssFeeds.feeds[0].siteUrl, 'https://hnrss.org/')
  assert.equal(restoredRssFeeds.feeds[0].title, 'HN Front')
  assert.equal(restoredRssFeeds.feeds[0].addedAt, 10)
  assert.match(restoredRssFeeds.feeds[0].id, /^rss_/)
  assert.deepEqual(storageState[NEWTAB_BACKUP_FIELDS.quoteState], {
    version: 1,
    updatedAt: 77,
    category: 'craft',
    rotationMode: 'manual',
    pinnedQuoteId: 'custom-1',
    manualQuoteId: null,
    manualDateKey: null,
    customQuotes: [
      {
        id: 'custom-1',
        text: 'Keep shipping',
        author: 'Me',
        createdAt: 99
      }
    ]
  })
  assert.deepEqual(storageState[NEWTAB_BACKUP_FIELDS.calculatorState], {
    version: 1,
    updatedAt: 88,
    baseFontSizePx: 32,
    history: [
      {
        id: 'calc-1',
        expression: '16px to rem',
        result: '1rem',
        category: 'unit',
        createdAt: 88
      }
    ]
  })
  assert.equal(storageState[NEWTAB_BACKUP_FIELDS.privacyMode], true)
  assert.deepEqual(storageState[NEWTAB_BACKUP_FIELDS.ambientSoundPrefs], {
    volume: 1,
    syncWithPomodoro: true
  })
  assert.equal(Object.prototype.hasOwnProperty.call(storageState, NEWTAB_BACKUP_FIELDS.weatherPrefs), false)

  const oversizedPrefs = normalizeBackupPreferences({
    routingRules: Array.from({ length: 250 }, (_unused, index) => ({
      id: `rr-${index}`,
      field: 'domain',
      operator: 'equals',
      pattern: `d${index}.example`,
      targetFolderPath: 'Folder',
      addTags: [],
      createdAt: index + 1
    }))
  })
  assert.equal((oversizedPrefs.routingRules as unknown[]).length, 200)

  const normalizedCraftedNewTab = normalizeNewTabBackup({
    customIcons: {
      good: 'data:image/png;base64,aW1hZ2U=',
      svg: 'data:image/svg+xml,<svg/>',
      js: 'javascript:alert(1)'
    },
    customBangs: Array.from({ length: 50 }, (_unused, index) => ({
      key: `k${index}`,
      label: `Bang ${index}`,
      urlTemplate: `https://b${index}.example/?q={q}`
    })),
    weatherPrefs: { unit: 'kelvin', location: { name: 'Bad', latitude: 200, longitude: 0 } }
  })
  assert.deepEqual(normalizedCraftedNewTab.customIcons, {
    good: 'data:image/png;base64,aW1hZ2U='
  })
  assert.equal((normalizedCraftedNewTab.customBangs as unknown[]).length, 30)
  assert.equal(Object.prototype.hasOwnProperty.call(normalizedCraftedNewTab, 'weatherPrefs'), false)
})

function buildBackup({
  includeMissingBookmark = true,
  density = 'comfortable'
}: {
  includeMissingBookmark?: boolean
  density?: string
} = {}): CuratorBackupFileV1 {
  const bookmarkChildren: chrome.bookmarks.BookmarkTreeNode[] =
    includeMissingBookmark
      ? [{
          id: 'backup-bookmark',
          parentId: 'backup-bar',
          title: 'Missing bookmark',
          url: 'https://missing.example/',
          syncing: false
        }]
      : []

  return {
    app: 'curator-bookmarks',
    kind: 'full-backup',
    schemaVersion: 1,
    exportedAt: new Date(0).toISOString(),
    extensionVersion: '1.5.2',
    manifestVersion: 3,
    source: 'manual',
    redaction: {
      aiProviderSettings: 'apiKey-omitted',
      omittedFields: []
    },
    chromeBookmarks: {
      exportedAt: new Date(0).toISOString(),
      tree: [{
        id: 'backup-root',
        title: '',
        syncing: false,
        children: [{
          id: 'backup-bar',
          parentId: 'backup-root',
          title: 'Bookmarks bar',
          syncing: false,
          children: bookmarkChildren
        }]
      }]
    },
    storage: {
      bookmarkTagIndex: buildTagIndex({}),
      recycleBin: [{ recycleId: 'restored-entry' }],
      ignoreRules: {
        bookmarks: [],
        domains: [{ domain: 'restored.example', createdAt: 2 }],
        folders: []
      },
      redirectCache: {
        version: 1,
        results: [{ id: 'restored-redirect' }]
      },
      newTab: {
        generalSettings: {
          density
        }
      },
      popupPreferences: {
        compact: true
      },
      aiRejectedSuggestions: [],
      aiProviderSettings: {
        apiKeyRedacted: true,
        provider: 'openai'
      }
    }
  }
}

function buildTagIndex(records: Record<string, BookmarkTagRecord>): BookmarkTagIndex {
  return {
    version: 1,
    updatedAt: 20,
    records
  }
}

function buildTagRecord(
  bookmarkId: string,
  url: string,
  overrides: Partial<BookmarkTagRecord> = {}
): BookmarkTagRecord {
  return {
    schemaVersion: 1,
    bookmarkId,
    url,
    normalizedUrl: url,
    duplicateKey: new URL(url).hostname,
    title: bookmarkId,
    path: 'Bookmarks bar',
    summary: '',
    contentType: '',
    topics: [],
    tags: ['test'],
    aliases: [],
    confidence: 1,
    source: 'imported',
    model: '',
    extraction: {
      status: '',
      source: '',
      warnings: []
    },
    generatedAt: 20,
    updatedAt: 20,
    ...overrides
  }
}

function buildRestoreJournal({
  schemaVersion = 2,
  operationId,
  mode,
  restoreStorageKeys,
  previousStorage,
  previousTagIndex = null,
  expectedTagIndex = null,
  expectedStorage,
  restoreFolderTitle = '',
  restoreFolderId = '',
  tagStateMayHaveChanged = Boolean(previousTagIndex),
  storageStateMayHaveChanged = true,
  status = 'applying'
}: {
  schemaVersion?: 1 | 2
  operationId: string
  mode: BackupRestoreMode
  restoreStorageKeys: string[]
  previousStorage: Record<string, unknown>
  previousTagIndex?: BookmarkTagIndex | null
  expectedTagIndex?: BookmarkTagIndex | null
  expectedStorage?: Record<string, unknown>
  restoreFolderTitle?: string
  restoreFolderId?: string
  tagStateMayHaveChanged?: boolean
  storageStateMayHaveChanged?: boolean
  status?: 'prepared' | 'applying'
}): Record<string, unknown> {
  const currentExpectedStorage = expectedStorage || Object.fromEntries(
    restoreStorageKeys.flatMap((storageKey) => {
      return Object.prototype.hasOwnProperty.call(storageState, storageKey)
        ? [[storageKey, structuredClone(storageState[storageKey])]]
        : []
    })
  )
  const journal: Record<string, unknown> = {
    backupId: ACTIVE_RESTORE_JOURNAL_KEY,
    kind: 'restore-journal',
    schemaVersion,
    operationId,
    mode,
    status,
    startedAt: 1,
    updatedAt: 1,
    restoreStorageKeys,
    previousStorage,
    previousTagIndex,
    restoreFolderTitle,
    restoreFolderId,
    tagStateMayHaveChanged,
    storageStateMayHaveChanged,
    lastError: 'simulated interruption',
    rollbackErrors: []
  }
  if (schemaVersion === 2) {
    journal.expectedTagIndex = expectedTagIndex
    journal.expectedStorage = currentExpectedStorage
  }
  return journal
}

function openAutoBackupDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(AUTO_BACKUP_DB_NAME, AUTO_BACKUP_DB_VERSION)
    request.addEventListener('upgradeneeded', () => {
      const db = request.result
      if (!db.objectStoreNames.contains(AUTO_BACKUP_STORE)) {
        db.createObjectStore(AUTO_BACKUP_STORE, { keyPath: 'backupId' })
      }
      if (!db.objectStoreNames.contains('contentFullText')) {
        db.createObjectStore('contentFullText', { keyPath: 'snapshotId' })
      }
    })
    request.addEventListener('success', () => resolve(request.result))
    request.addEventListener('error', () => {
      reject(request.error || new Error('test database open failed'))
    })
  })
}

async function putAutoBackupRecord(record: Record<string, unknown>): Promise<void> {
  const db = await openAutoBackupDb()
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction(AUTO_BACKUP_STORE, 'readwrite')
      transaction.objectStore(AUTO_BACKUP_STORE).put(record)
      transaction.addEventListener('complete', () => resolve())
      transaction.addEventListener('error', () => {
        reject(transaction.error || new Error('test database write failed'))
      })
      transaction.addEventListener('abort', () => {
        reject(transaction.error || new Error('test database write aborted'))
      })
    })
  } finally {
    db.close()
  }
}

async function getAutoBackupRecord(
  backupId: string
): Promise<Record<string, any> | null> {
  const db = await openAutoBackupDb()
  try {
    return await new Promise((resolve, reject) => {
      const transaction = db.transaction(AUTO_BACKUP_STORE, 'readonly')
      const request = transaction.objectStore(AUTO_BACKUP_STORE).get(backupId)
      transaction.addEventListener('complete', () => {
        resolve(request.result || null)
      })
      transaction.addEventListener('error', () => {
        reject(transaction.error || new Error('test database read failed'))
      })
      transaction.addEventListener('abort', () => {
        reject(transaction.error || new Error('test database read aborted'))
      })
    })
  } finally {
    db.close()
  }
}

test('safeFull exports, previews new module counts, and remaps recentTargetFolderIds while legacy backups preserve local list', async () => {
  bookmarkNodes.set('20', { id: '20', parentId: '1', title: 'Work', syncing: false })
  bookmarkNodes.set('21', { id: '21', parentId: '20', title: 'Spec', url: 'https://work.example/spec', syncing: false })

  storageState[STORAGE_KEYS.recentTargetFolderIds] = ['20', '1', '999']
  storageState[NEWTAB_BACKUP_FIELDS.bookmarkReminders] = {
    version: 1,
    updatedAt: 500,
    items: [{ id: 'rem-1', url: 'https://work.example/spec', title: 'Spec', bookmarkId: '21', note: '', remindAt: Date.UTC(2026, 11, 1), status: 'pending', notifiedAt: null, completedAt: null, createdAt: 100, updatedAt: 100 }]
  }
  storageState[NEWTAB_BACKUP_FIELDS.readLaterQueue] = {
    version: 1,
    updatedAt: 500,
    items: [{ id: 'rl-1', url: 'https://work.example/spec', title: 'Spec', host: 'work.example', addedAt: 100, readAt: null, bookmarkId: '21' }]
  }
  storageState[BACKUP_PREFERENCE_FIELDS.routingRules] = [{
    id: 'rule-work',
    enabled: true,
    name: 'Work',
    field: 'domain',
    operator: 'equals',
    pattern: 'work.example',
    targetFolderPath: 'Work',
    addTags: ['work'],
    createdAt: 100
  }]
  storageState[NEWTAB_BACKUP_FIELDS.spaces] = {
    activeSpaceId: 'space-work',
    spaces: [{ id: 'space-work', name: 'Work', items: [], createdAt: 10, updatedAt: 10 }]
  }

  const exported = await createCuratorBackupFile('manual', 2000)
  assert.deepEqual(exported.storage.preferences.recentTargetFolderIds, ['20', '1', '999'])

  const preview = await buildBackupRestorePreview(parseCuratorBackupFile(JSON.parse(JSON.stringify(exported))), 'full.json')
  assert.equal(preview.counts.reminderEntries, 1)
  assert.equal(preview.counts.readLaterEntries, 1)
  assert.equal(preview.counts.routingRules, 1)
  assert.equal(preview.counts.workspaceEntries, 1)

  // Recreate Work folder under a different profile-local ID to prove remapping
  bookmarkNodes.delete('21')
  bookmarkNodes.delete('20')
  bookmarkNodes.set('88', { id: '88', parentId: '1', title: 'Work', syncing: false })
  bookmarkNodes.set('89', { id: '89', parentId: '88', title: 'Spec', url: 'https://work.example/spec', syncing: false })
  storageState[STORAGE_KEYS.recentTargetFolderIds] = ['stale-local']

  await restoreCuratorBackup(parseCuratorBackupFile(JSON.parse(JSON.stringify(exported))), 'safeFull')
  assert.deepEqual(storageState[STORAGE_KEYS.recentTargetFolderIds], ['88', '1'])

  // Legacy backup without recentTargetFolderIds or new modules must parse, preview with zero counts, and preserve existing recent folders
  const legacyRaw = JSON.parse(JSON.stringify(exported))
  delete legacyRaw.storage.preferences.recentTargetFolderIds
  delete legacyRaw.storage.preferences.routingRules
  delete legacyRaw.storage.newTab.bookmarkReminders
  delete legacyRaw.storage.newTab.readLaterQueue
  delete legacyRaw.storage.newTab.spaces
  delete legacyRaw.storage.newTab.workspaceSettings
  const legacyParsed = parseCuratorBackupFile(legacyRaw)
  const legacyPreview = await buildBackupRestorePreview(legacyParsed, 'legacy.json')
  assert.equal(legacyPreview.counts.reminderEntries, 0)
  assert.equal(legacyPreview.counts.readLaterEntries, 0)
  assert.equal(legacyPreview.counts.routingRules, 0)
  assert.equal(legacyPreview.counts.workspaceEntries, 0)

  storageState[STORAGE_KEYS.recentTargetFolderIds] = ['88']
  await restoreCuratorBackup(legacyParsed, 'safeFull')
  assert.deepEqual(storageState[STORAGE_KEYS.recentTargetFolderIds], ['88'])
})

test('safeFull failure after RSS cache pruning rolls back RSS_CACHE_STORAGE_KEY', async () => {
  const previousCache = {
    version: 1,
    entries: {
      'feed-keep': {
        feedId: 'feed-keep',
        fetchedAt: 100,
        items: [{ id: 'item-keep', title: 'Keep', url: 'https://keep.example/1', publishedAt: 100 }]
      },
      'feed-orphan': {
        feedId: 'feed-orphan',
        fetchedAt: 100,
        items: [{ id: 'item-orphan', title: 'Orphan', url: 'https://orphan.example/1', publishedAt: 100 }]
      }
    }
  }
  storageState[RSS_CACHE_STORAGE_KEY] = structuredClone(previousCache)

  const backup = buildBackup({ includeMissingBookmark: false })
  backup.storage.newTab = {
    ...backup.storage.newTab,
    rssFeeds: {
      version: 1,
      feeds: [{ id: 'feed-keep', title: 'Keep Feed', url: 'https://keep.example/rss.xml', addedAt: 10 }],
      readItemIds: [],
      refreshMinutes: 30,
      updatedAt: 200
    }
  }

  let prunedCacheSeen = false
  beforeStorageSet = (payload) => {
    if (Object.prototype.hasOwnProperty.call(payload, RSS_CACHE_STORAGE_KEY)) {
      prunedCacheSeen = true
      return
    }
    if (prunedCacheSeen && Object.prototype.hasOwnProperty.call(payload, STORAGE_KEYS.recycleBin)) {
      throw new Error('simulated safeFull tail write failure')
    }
  }

  await assert.rejects(
    restoreCuratorBackup(backup, 'safeFull'),
    /simulated safeFull tail write failure.*已自动回滚本次恢复写入/
  )

  assert.equal(prunedCacheSeen, true)
  assert.deepEqual(storageState[RSS_CACHE_STORAGE_KEY], previousCache)
})

test('stageAutoBackupBeforeDangerousOperation performs zero tag migration writes on autoBackups failure, cleans orphan payload on index failure, and discard preserves 5 existing points', async () => {
  const legacyCopy = {
    version: 1,
    updatedAt: 500,
    records: {
      '10': {
        bookmarkId: '10', url: 'https://legacy.example/1', normalizedUrl: 'https://legacy.example/1',
        duplicateKey: 'https://legacy.example/1', title: 'Legacy', path: 'Bookmarks bar',
        tags: [], manualTags: ['keep'], notes: '', updatedAt: 500, manualUpdatedAt: 500, source: 'manual'
      }
    }
  }
  storageState[STORAGE_KEYS.bookmarkTagIndex] = structuredClone(legacyCopy)

  const origIdb = globalThis.indexedDB
  globalThis.indexedDB = {
    databases: () => origIdb.databases(),
    open(name: string, version?: number) {
      if (name === AUTO_BACKUP_DB_NAME) {
        throw new DOMException('quota exceeded', 'QuotaExceededError')
      }
      return origIdb.open(name, version)
    }
  } as unknown as IDBFactory
  try {
    await assert.rejects(
      () => stageAutoBackupBeforeDangerousOperation({ kind: 'external-import', source: 'options', reason: 'quota fail', estimatedChangeCount: 1 }),
      /自动备份失败/
    )
  } finally {
    globalThis.indexedDB = origIdb
  }
  assert.equal(storageSetCalls, 0)
  assert.deepEqual(storageState[STORAGE_KEYS.bookmarkTagIndex], legacyCopy)
  const dbsAfterFail = typeof indexedDB.databases === 'function' ? await indexedDB.databases() : []
  assert.equal(dbsAfterFail.some((db) => db.name === 'curatorData'), false)

  // Index write failure cleans up orphan IDB payload
  beforeStorageSet = (payload) => {
    if (Object.prototype.hasOwnProperty.call(payload, STORAGE_KEYS.autoBackupIndex)) {
      throw new Error('auto backup index write blocked')
    }
  }
  try {
    await assert.rejects(
      () => stageAutoBackupBeforeDangerousOperation({ kind: 'external-import', source: 'options', reason: 'index fail', estimatedChangeCount: 1 }),
      /auto backup index write blocked/
    )
  } finally {
    beforeStorageSet = null
  }
  assert.deepEqual(await listAutoBackupPoints(), [])
  const countAutoBackupsInIdb = async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open(AUTO_BACKUP_DB_NAME, AUTO_BACKUP_DB_VERSION)
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => reject(req.error)
    })
    try {
      return await new Promise<string[]>((resolve, reject) => {
        const tx = db.transaction(AUTO_BACKUP_STORE, 'readonly')
        const req = tx.objectStore(AUTO_BACKUP_STORE).getAllKeys()
        tx.oncomplete = () => resolve((req.result || []).map(String))
        tx.onerror = () => reject(tx.error)
      })
    } finally { db.close() }
  }
  assert.deepEqual(await countAutoBackupsInIdb(), [])

  // Seed 5 existing recovery points; staged discard preserves all 5 without evicting oldest, while commit trims oldest
  const seedIds: string[] = []
  const seedIndex: Array<Record<string, unknown>> = []
  for (let i = 1; i <= 5; i += 1) {
    const id = `auto-${1000 * i}-seed0${i}`
    seedIds.push(id)
    seedIndex.push({ backupId: id, fileName: `seed-${i}.json`, createdAt: 1000 * i, skipped: false, sizeBytes: 100, kind: 'external-import', source: 'options', operationReason: `seed ${i}` })
    await putAutoBackupRecord({ backupId: id, createdAt: 1000 * i, payload: buildBackup({ includeMissingBookmark: false }) })
  }
  storageState[STORAGE_KEYS.autoBackupIndex] = seedIndex

  const stagedDiscard = await stageAutoBackupBeforeDangerousOperation({ kind: 'external-import', source: 'options', reason: 'zero commit', estimatedChangeCount: 1, now: 6000 })
  await stagedDiscard.discard()
  assert.deepEqual((await listAutoBackupPoints()).map((p) => p.backupId), [...seedIds].reverse())
  assert.deepEqual((await countAutoBackupsInIdb()).sort(), [...seedIds].sort())

  const stagedCommit = await stageAutoBackupBeforeDangerousOperation({ kind: 'external-import', source: 'options', reason: 'real commit', estimatedChangeCount: 1, now: 7000 })
  await stagedCommit.commit()
  const finalPoints = (await listAutoBackupPoints()).map((p) => p.backupId)
  assert.equal(finalPoints.length, 5)
  assert.equal(finalPoints[0], stagedCommit.result.backupId)
  assert.equal(finalPoints.includes(seedIds[0]), false)
  assert.equal((await countAutoBackupsInIdb()).includes(seedIds[0]), false)
})

test('auto-backup gzip compression shrinks stored payload, preserves protected icons, round-trips cleanly, and compacts legacy backups', async () => {
  for (let i = 0; i < 120; i += 1) {
    const id = String(100 + i)
    bookmarkNodes.set(id, {
      id,
      parentId: '1',
      title: `Curator Bookmark Reference Entry #${i} — Architecture & Documentation`,
      url: `https://docs.example.org/curator/guides/section-${i % 10}/entry-${i}`,
      syncing: false
    })
  }

  const created = await createAutoBackupBeforeDangerousOperation({
    kind: 'batch-delete',
    source: 'options',
    reason: 'gzip compression verification',
    estimatedChangeCount: 10,
    now: 90000
  })
  assert.equal(created.skipped, false)

  const usage = await getAutoBackupStorageUsage()
  assert.equal(usage.count, 1)
  assert.ok(usage.rawBytes > 8000, `expected sizable raw payload, got ${usage.rawBytes}`)
  assert.ok(usage.bytes < usage.rawBytes * 0.4, `expected >60% gzip compression savings, got ${usage.bytes}/${usage.rawBytes}`)

  const loaded = await readAutoBackupPoint(created.backupId)
  assert.equal(loaded.backup.source, 'auto')
  assert.ok((loaded.backup.chromeBookmarks.tree[0]?.children?.[0]?.children?.length || 0) >= 120)

  const protectedIconRef = 'curator-icon:v1:protected-gzip-ref'
  const legacyPayload = structuredClone(loaded.backup)
  legacyPayload.storage.newTab = {
    ...(legacyPayload.storage.newTab || {}),
    customIcons: { '100': protectedIconRef }
  }
  const legacyId = 'auto-80000-legacy01'
  await putAutoBackupRecord({
    backupId: legacyId,
    createdAt: 80000,
    fileName: 'legacy.json',
    kind: 'batch-delete',
    source: 'options',
    operationReason: 'legacy uncompressed backup',
    targetBookmarkIds: [],
    targetFolderIds: [],
    estimatedChangeCount: 1,
    payload: legacyPayload
  })
  assert.equal((await loadBackupProtectedIconReferences()).has(protectedIconRef), true)

  const compactReport = await compactStoredAutoBackups()
  assert.equal(compactReport.compacted, 1)
  assert.ok(compactReport.reclaimedBytes > 4000, `expected legacy compaction to reclaim bytes, got ${compactReport.reclaimedBytes}`)
  assert.equal((await loadBackupProtectedIconReferences()).has(protectedIconRef), true)

  const compactedUsage = await getAutoBackupStorageUsage()
  assert.equal(compactedUsage.count, 2)
  assert.ok(compactedUsage.bytes < compactedUsage.rawBytes * 0.4)
})
