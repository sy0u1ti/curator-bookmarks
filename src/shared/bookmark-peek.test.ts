import assert from 'node:assert/strict'
import test from 'node:test'
import {
  BOOKMARK_PEEK_ENABLED_STORAGE_KEY,
  buildBookmarkPeekSnapshot,
  BOOKMARK_PEEK_HOVER_CLOSE_MS,
  BOOKMARK_PEEK_HOVER_OPEN_MS,
  isPointerHeadingToPeekPopover,
  isPointerSweepingFast,
  resolveBookmarkPeekEnabled,
  shouldSuppressBookmarkPeek
} from './bookmark-peek.js'
import {
  getBookmarkPeekEnabledState,
  hydrateBookmarkPeekEnabled,
  isBookmarkPeekEffectivelyEnabled,
  resetBookmarkPeekEnabledStoreForTests,
  setBookmarkPeekEnabled
} from '../ui/components/bookmark-peek-enabled-store.js'

test('aggregates tags, highlights, plain notes, snapshot summary, and earliest pending reminder', () => {
  const now = new Date('2026-11-25T10:00:00Z')
  const snap = buildBookmarkPeekSnapshot({
    bookmark: {
      bookmarkId: 'bm-1',
      title: 'Distributed Systems Reading List',
      url: 'https://systems.example.test/raft?ref=nav',
      folderPath: '书签栏 / 架构'
    },
    tagIndex: {
      version: 1,
      updatedAt: 1000,
      records: {
        'bm-1': {
          bookmarkId: 'bm-1',
          url: 'https://systems.example.test/raft?ref=nav',
          manualTags: ['distributed', 'consensus'],
          tags: ['raft', 'paper'],
          notes: '> Leader election keeps safety under network partitions.\nhttps://systems.example.test/raft#:~:text=Leader%20election\n\n核心笔记：对比 Paxos 与 Raft。',
          updatedAt: 1000
        } as never
      }
    },
    snapshotIndex: {
      version: 1,
      updatedAt: 1000,
      records: {
        'bm-1': {
          bookmarkId: 'bm-1',
          url: 'https://systems.example.test/raft?ref=nav',
          summary: '一份系统梳理 Raft 与共识算法的工程笔记。',
          hasFullText: true, fullTextBytes: 4200, headings: [],
          fullTextStorage: 'idb',
          extractedAt: 1000
        } as never
      }
    },
    remindersState: {
      version: 1,
      updatedAt: 1000,
      items: [
        {
          id: 'rem-done',
          bookmarkId: 'bm-1',
          title: 'Done',
          url: 'https://systems.example.test/raft?ref=nav',
          remindAt: now.getTime() + 60_000,
          status: 'done',
          note: '',
          createdAt: 1,
          updatedAt: 1
        } as never,
        {
          id: 'rem-later',
          bookmarkId: 'bm-1',
          title: 'Later',
          url: 'https://systems.example.test/raft?ref=nav',
          remindAt: now.getTime() + 3 * 3600_000,
          status: 'pending',
          note: '周会讨论',
          createdAt: 1,
          updatedAt: 1
        } as never,
        {
          id: 'rem-soon',
          bookmarkId: 'bm-1',
          title: 'Soon',
          url: 'https://systems.example.test/raft?ref=nav',
          remindAt: now.getTime() + 45 * 60_000,
          status: 'pending',
          note: '复读第 5 节',
          createdAt: 1,
          updatedAt: 1
        } as never
      ]
    },
    now
  })

  assert.equal(snap.domain, 'systems.example.test')
  assert.equal(snap.folderPath, '书签栏 / 架构')
  assert.deepEqual(snap.tags.slice(0, 2), ['distributed', 'consensus'])
  assert.equal(snap.highlights.count, 1)
  assert.match(snap.highlights.firstQuote, /Leader election/)
  assert.equal(snap.plainNotes, '核心笔记：对比 Paxos 与 Raft。')
  assert.equal(snap.hasSnapshot, true)
  assert.equal(snap.snapshotSummary, '一份系统梳理 Raft 与共识算法的工程笔记。')
  assert.equal(snap.nextReminder?.id, 'rem-soon')
  assert.equal(snap.nextReminder?.note, '复读第 5 节')
})

test('suppresses bookmark peek during scroll, drag, selection, overlays, or privacy mode', () => {
  const idle = {
    scrolling: false,
    dragging: false,
    selectionMode: false,
    contextMenuOpen: false,
    modalOpen: false,
    quicklinkOpen: false,
    privacyMode: false
  }
  assert.equal(shouldSuppressBookmarkPeek(idle), false)
  assert.equal(shouldSuppressBookmarkPeek({ ...idle, scrolling: true }), true)
  assert.equal(shouldSuppressBookmarkPeek({ ...idle, dragging: true }), true)
  assert.equal(shouldSuppressBookmarkPeek({ ...idle, selectionMode: true }), true)
  assert.equal(shouldSuppressBookmarkPeek({ ...idle, contextMenuOpen: true }), true)
  assert.equal(shouldSuppressBookmarkPeek({ ...idle, modalOpen: true }), true)
  assert.equal(shouldSuppressBookmarkPeek({ ...idle, quicklinkOpen: true }), true)
  assert.equal(shouldSuppressBookmarkPeek({ ...idle, privacyMode: true }), true)
  assert.equal(shouldSuppressBookmarkPeek({ ...idle, enabled: false }), true)
  assert.equal(shouldSuppressBookmarkPeek({ ...idle, enabled: true }), false)
  assert.equal(resolveBookmarkPeekEnabled(undefined), true)
  assert.equal(resolveBookmarkPeekEnabled(true), true)
  assert.equal(resolveBookmarkPeekEnabled(false), false)
})

test('detects safe-triangle pointer transit toward popover horizontally and vertically', () => {
  const popover = { left: 200, right: 500, top: 100, bottom: 320 }
  // Moving diagonally from left trigger toward right popover
  assert.equal(isPointerHeadingToPeekPopover({ x: 140, y: 180 }, { x: 170, y: 200 }, popover), true)
  // Moving away to the left
  assert.equal(isPointerHeadingToPeekPopover({ x: 170, y: 180 }, { x: 140, y: 180 }, popover), false)
  // Moving downward from tile above toward popover below
  assert.equal(isPointerHeadingToPeekPopover({ x: 320, y: 60 }, { x: 330, y: 82 }, popover), true)
  // Already inside popover bounds
  assert.equal(isPointerHeadingToPeekPopover({ x: 250, y: 150 }, { x: 260, y: 160 }, popover), true)
})


test('bookmark peek enabled store hydrates, syncs across tabs, and rolls back on write error', async () => {
  const previousChrome = (globalThis as { chrome?: unknown }).chrome
  const storeData: Record<string, unknown> = {
    [BOOKMARK_PEEK_ENABLED_STORAGE_KEY]: false
  }
  const changeListeners: Array<(changes: Record<string, { newValue?: unknown }>, areaName: string) => void> = []
  let failNextSet = false

  const mockChrome = {
    runtime: { lastError: null as { message: string } | null },
    storage: {
      local: {
        get: (keys: string[], cb: (items: Record<string, unknown>) => void) => {
          const out: Record<string, unknown> = {}
          for (const key of keys) {
            if (key in storeData) out[key] = storeData[key]
          }
          cb(out)
        },
        set: (payload: Record<string, unknown>, cb: () => void) => {
          if (failNextSet) {
            failNextSet = false
            mockChrome.runtime.lastError = { message: 'Disk full' }
            cb()
            mockChrome.runtime.lastError = null
            return
          }
          Object.assign(storeData, payload)
          cb()
        }
      },
      onChanged: {
        addListener: (fn: (changes: Record<string, { newValue?: unknown }>, areaName: string) => void) => {
          changeListeners.push(fn)
        }
      }
    }
  }
  ;(globalThis as { chrome?: unknown }).chrome = mockChrome

  try {
    resetBookmarkPeekEnabledStoreForTests()
    assert.equal(getBookmarkPeekEnabledState().loading, true)
    assert.equal(isBookmarkPeekEffectivelyEnabled(), false, 'must remain suppressed while hydrating')

    const hydratedValue = await hydrateBookmarkPeekEnabled()
    assert.equal(hydratedValue, false)
    assert.equal(getBookmarkPeekEnabledState().loading, false)
    assert.equal(isBookmarkPeekEffectivelyEnabled(), false)

    const savedOn = await setBookmarkPeekEnabled(true)
    assert.equal(savedOn, true)
    assert.equal(storeData[BOOKMARK_PEEK_ENABLED_STORAGE_KEY], true)
    assert.equal(isBookmarkPeekEffectivelyEnabled(), true)

    // External storage change immediately updates state
    for (const listener of changeListeners) {
      listener({ [BOOKMARK_PEEK_ENABLED_STORAGE_KEY]: { newValue: false } }, 'local')
    }
    assert.equal(getBookmarkPeekEnabledState().enabled, false)
    assert.equal(isBookmarkPeekEffectivelyEnabled(), false)

    // Write error must roll back to last persisted value and expose error message
    failNextSet = true
    const failedSave = await setBookmarkPeekEnabled(true)
    assert.equal(failedSave, false)
    assert.equal(getBookmarkPeekEnabledState().enabled, false)
    assert.equal(getBookmarkPeekEnabledState().saving, false)
    assert.match(getBookmarkPeekEnabledState().error, /保存失败/)
  } finally {
    ;(globalThis as { chrome?: unknown }).chrome = previousChrome
    resetBookmarkPeekEnabledStoreForTests({ enabled: true, loading: false })
  }
})

test('BookmarkPeek components obey motion, container-query, radius, and file-size contracts', async () => {
  const { readFileSync } = await import('node:fs')
  const files = [
    'src/shared/bookmark-peek.ts',
    'src/shared/bookmark-broken-rescue.ts',
    'src/ui/components/BookmarkPeekPopover.tsx',
    'src/ui/components/bookmark-peek-enabled-store.ts',
    'src/ui/components/useBookmarkPeekHover.ts',
    'src/popup/components/PopupBookmarkPeekHost.tsx',
    'src/newtab/components/NewtabBookmarkPeekHost.tsx',
    'src/options/components/BookmarkPeekSettings.tsx'
  ]
  for (const file of files) {
    const src = readFileSync(file, 'utf8')
    assert.ok(src.split(/\r?\n/).length <= 1000, `${file} exceeds 1000 lines`)
    assert.doesNotMatch(src, /(?:^|[\s'"])(?:sm|md|lg|xl|2xl):/, `${file} must not use viewport breakpoints`)
  }
  const popoverSrc = readFileSync('src/ui/components/BookmarkPeekPopover.tsx', 'utf8')
  assert.match(popoverSrc, /MotionPanel/, 'BookmarkPeekPopover must use shared MotionPanel transitions')
  assert.match(popoverSrc, /variant="popover"/, 'BookmarkPeekPopover must use popover motion variant')
  assert.match(popoverSrc, /onOpenChangeComplete/, 'BookmarkPeekPopover must retain content until exit transition finishes')
  assert.match(popoverSrc, /latestKeyDownRef/, 'BookmarkPeekBody must clean up keyDownHandlerRef via stable delegate')

  const controllerSrc = readFileSync('src/newtab/newtab-controller.ts', 'utf8')
  assert.match(controllerSrc, /hydrateBookmarkPeekEnabled\(\)/, 'New Tab startup must hydrate bookmark peek setting')
  assert.match(controllerSrc, /requestNewtabDeferredHosts\(\)\r?\n\s*dispatchNewtabBookmarkPeekTarget\(/, 'New Tab Alt+I must request deferred hosts before dispatching peek target')
})

test('stale hydration resolution does not clobber lastPersistedEnabled after newer local save', async () => {
  const previousChrome = (globalThis as { chrome?: unknown }).chrome
  let resolveSlowGet: ((items: Record<string, unknown>) => void) | null = null
  let failNextSet = false
  const storeData: Record<string, unknown> = {
    [BOOKMARK_PEEK_ENABLED_STORAGE_KEY]: true
  }

  const mockChrome = {
    runtime: { lastError: null as { message: string } | null },
    storage: {
      local: {
        get: (_keys: string[], cb: (items: Record<string, unknown>) => void) => {
          resolveSlowGet = cb
        },
        set: (payload: Record<string, unknown>, cb: () => void) => {
          if (failNextSet) {
            failNextSet = false
            mockChrome.runtime.lastError = { message: 'Quota exceeded' }
            cb()
            mockChrome.runtime.lastError = null
            return
          }
          Object.assign(storeData, payload)
          cb()
        }
      },
      onChanged: {
        addListener: () => {}
      }
    }
  }
  ;(globalThis as { chrome?: unknown }).chrome = mockChrome

  try {
    resetBookmarkPeekEnabledStoreForTests({ enabled: true, loading: true })
    const slowHydrate = hydrateBookmarkPeekEnabled()
    assert.ok(resolveSlowGet, 'hydrate must initiate storage.local.get')

    // Local save commits false while hydration is still in flight
    const saved = await setBookmarkPeekEnabled(false)
    assert.equal(saved, true)
    assert.equal(getBookmarkPeekEnabledState().enabled, false)

    // Stale hydration resolves with old true value
    resolveSlowGet!({ [BOOKMARK_PEEK_ENABLED_STORAGE_KEY]: true })
    await slowHydrate
    assert.equal(getBookmarkPeekEnabledState().enabled, false)

    // Subsequent failed write must roll back to false (not stale true)
    failNextSet = true
    const failed = await setBookmarkPeekEnabled(true)
    assert.equal(failed, false)
    assert.equal(getBookmarkPeekEnabledState().enabled, false)
  } finally {
    ;(globalThis as { chrome?: unknown }).chrome = previousChrome
    resetBookmarkPeekEnabledStoreForTests({ enabled: true, loading: false })
  }
})

test('BookmarkPeek surfaces preserve clips on edit, attach brokenDetail, and wire New Tab glass surfaces', async () => {
  const { readFileSync } = await import('node:fs')
  const brokenSnap = buildBookmarkPeekSnapshot({
    bookmark: { bookmarkId: 'bm-bad', title: 'Old Link', url: 'https://bad.example/x' },
    detectionHistory: {
      version: 2,
      runs: [{ completedAt: 1000, results: [{ id: 'bm-bad', url: 'https://bad.example/x', status: 'failed', reason: 'HTTP 404', streak: 2 }], recoveredResults: [] }]
    }
  })
  assert.equal(brokenSnap.brokenDetail?.reason, 'HTTP 404')
  assert.equal(brokenSnap.brokenDetail?.streak, 2)

  const popoverSrc = readFileSync('src/ui/components/BookmarkPeekPopover.tsx', 'utf8')
  assert.match(popoverSrc, /replaceBookmarkPlainNotesPreservingClips/, 'BookmarkPeekPopover must save notes via clip-preserving helper')
  assert.doesNotMatch(popoverSrc, /setNoteDraft\(snapshot\.notes\)/, 'BookmarkPeekPopover must never fill editor with raw clip markup')
  assert.match(popoverSrc, /SurfaceComponent\?: /, 'BookmarkPeekPopover must support SurfaceComponent prop')

  const newtabHostSrc = readFileSync('src/newtab/components/NewtabBookmarkPeekHost.tsx', 'utf8')
  assert.match(newtabHostSrc, /SurfaceComponent=\{NewtabFloatingSurface\}/, 'NewtabBookmarkPeekHost must pass NewtabFloatingSurface to BookmarkPeekPopover')
  assert.match(newtabHostSrc, /<NewtabDialogGlassSurface>[\s\S]*LazyBookmarkSnapshotDialog/, 'NewtabBookmarkPeekHost must wrap LazyBookmarkSnapshotDialog in NewtabDialogGlassSurface')
})
test('BookmarkPeekPopover expands tag and reminder pill hit areas without enlarging 20px visuals or clipping ::before', async () => {
  const { readFileSync } = await import('node:fs')
  const popoverSrc = readFileSync('src/ui/components/BookmarkPeekPopover.tsx', 'utf8')

  assert.ok(popoverSrc.includes('PILL_HIT_AREA_CLASS'))
  assert.match(popoverSrc, /before:-top-\[3px\] before:-bottom-\[3px\]/)
  assert.match(popoverSrc, /pointer-coarse:before:-top-\[6px\] pointer-coarse:before:-bottom-\[6px\]/)
  assert.match(popoverSrc, /TAG_PILL_BASE_CLASS =\s*\n\s*'inline-flex h-5 min-w-0/)
  assert.match(popoverSrc, /REMINDER_PILL_BASE_CLASS =\s*\n\s*'inline-flex h-5 min-w-0/)
  assert.doesNotMatch(popoverSrc, /TAG_PILL_BASE_CLASS =\s*\n\s*'[^']*\btruncate\b/, 'tag pill button itself must not clip ::before via overflow-hidden')
  assert.doesNotMatch(popoverSrc, /REMINDER_PILL_BASE_CLASS =\s*\n\s*'[^']*\btruncate\b/, 'reminder pill button itself must not clip ::before via overflow-hidden')
  assert.match(popoverSrc, /flex flex-wrap items-center gap-2 pointer-coarse:gap-y-3/)
})

test('calibrates hover-card timing and distinguishes fast pointer sweeps from resting', () => {
  assert.equal(BOOKMARK_PEEK_HOVER_OPEN_MS, 700)
  assert.equal(BOOKMARK_PEEK_HOVER_CLOSE_MS, 300)
  assert.equal(
    isPointerSweepingFast([{ x: 100, y: 100, t: 1000 }, { x: 140, y: 100, t: 1050 }], 1060),
    true
  )
  assert.equal(
    isPointerSweepingFast([{ x: 100, y: 100, t: 1000 }, { x: 102, y: 101, t: 1080 }], 1090),
    false
  )
  assert.equal(
    isPointerSweepingFast([{ x: 100, y: 100, t: 1000 }, { x: 200, y: 100, t: 1050 }], 1250),
    false
  )
})
