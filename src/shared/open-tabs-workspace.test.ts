import assert from 'node:assert/strict'
import test from 'node:test'
import {
  archiveSelectedOpenTabs,
  buildCanonicalBookmarkLookup,
  filterOpenWindowTabs,
  normalizeOpenWindowTabs,
  parseOpenTabsLensQuery
} from './open-tabs-workspace.js'

test('parseOpenTabsLensQuery matches /tabs, /tab, /标签 with optional filter query', () => {
  assert.deepEqual(parseOpenTabsLensQuery('/tabs'), { matched: true, filterQuery: '' })
  assert.deepEqual(parseOpenTabsLensQuery('/tabs react docs'), { matched: true, filterQuery: 'react docs' })
  assert.deepEqual(parseOpenTabsLensQuery('/TAB  github '), { matched: true, filterQuery: 'github' })
  assert.deepEqual(parseOpenTabsLensQuery('/标签 性能'), { matched: true, filterQuery: '性能' })
  assert.deepEqual(parseOpenTabsLensQuery('/reminders'), { matched: false, filterQuery: '' })
  assert.deepEqual(parseOpenTabsLensQuery('tabs'), { matched: false, filterQuery: '' })
})

test('normalizeOpenWindowTabs filters internal URLs and flags canonical bookmarked tabs', () => {
  const lookup = buildCanonicalBookmarkLookup([
    { url: 'https://example.test/post?id=42', path: '书签栏 / 技术资料' }
  ])
  const tabs = normalizeOpenWindowTabs(
    [
      { id: 1, windowId: 10, title: 'Extensions', url: 'chrome://extensions' },
      { id: 2, windowId: 10, title: 'Extension UI', url: 'chrome-extension://abc/popup.html' },
      { id: 3, windowId: 10, title: 'Article', url: 'https://example.test/post?id=42&utm_source=twitter&fbclid=xyz', active: true },
      { id: 4, windowId: 10, title: 'React Docs', url: 'https://react.dev/learn' }
    ],
    lookup
  )
  assert.equal(tabs.length, 2)
  assert.equal(tabs[0].tabId, 3)
  assert.equal(tabs[0].bookmarked, true)
  assert.equal(tabs[0].bookmarkedFolder, '技术资料')
  assert.equal(tabs[1].bookmarked, false)

  const filtered = filterOpenWindowTabs(tabs, 'react learn')
  assert.deepEqual(filtered.map((t) => t.tabId), [4])
})

test('filterOpenWindowTabs supports quoted phrases, negation, diacritics, acronyms, and relevance ranking', () => {
  const tabs = [
    { tabId: 1, windowId: 1, title: 'Notes on React legacy migration', url: 'https://blog.example/react', domain: 'blog.example', favIconUrl: '', active: false, pinned: false, bookmarked: false },
    { tabId: 2, windowId: 1, title: 'React Compiler Guide', url: 'https://react.dev/compiler', domain: 'react.dev', favIconUrl: '', active: false, pinned: false, bookmarked: false },
    { tabId: 3, windowId: 1, title: 'Café Espresso Bar', url: 'https://coffee.example/menu', domain: 'coffee.example', favIconUrl: '', active: false, pinned: false, bookmarked: true, bookmarkedFolder: '生活' },
    { tabId: 4, windowId: 1, title: 'React Docs Reference', url: 'https://react.dev/reference', domain: 'react.dev', favIconUrl: '', active: false, pinned: false, bookmarked: false }
  ]

  // Relevance ranking: title prefix beats mid-title match
  assert.deepEqual(
    filterOpenWindowTabs(tabs, 'react').map((t) => t.tabId),
    [2, 4, 1]
  )
  // Exclusion term filters out unwanted tab
  assert.deepEqual(
    filterOpenWindowTabs(tabs, 'react -legacy').map((t) => t.tabId),
    [2, 4]
  )
  // Trailing lone "-" while typing does not drop results
  assert.deepEqual(
    filterOpenWindowTabs(tabs, 'react -').map((t) => t.tabId),
    [2, 4, 1]
  )
  // Quoted exact phrase
  assert.deepEqual(
    filterOpenWindowTabs(tabs, '"react docs"').map((t) => t.tabId),
    [4]
  )
  // Diacritic folding
  assert.deepEqual(
    filterOpenWindowTabs(tabs, 'cafe').map((t) => t.tabId),
    [3]
  )
  // Multi-word acronym match ("rcg" -> React Compiler Guide)
  assert.deepEqual(
    filterOpenWindowTabs(tabs, 'rcg').map((t) => t.tabId),
    [2]
  )
  // Pure exclusion preserves original tab order
  assert.deepEqual(
    filterOpenWindowTabs(tabs, '-react').map((t) => t.tabId),
    [3]
  )
})

test('archiveSelectedOpenTabs saves selected subset to folder and closes only archived tabs', async () => {
  const created = []
  const closed = []
  let seq = 100
  const result = await archiveSelectedOpenTabs(
    {
      tabs: [
        { tabId: 11, windowId: 1, title: 'One', url: 'https://one.example.test', domain: 'one.example.test', favIconUrl: '', active: false, pinned: false, bookmarked: false },
        { tabId: 12, windowId: 1, title: 'Two', url: 'https://two.example.test', domain: 'two.example.test', favIconUrl: '', active: false, pinned: false, bookmarked: false }
      ],
      parentId: 'folder-9',
      folderTitle: '调研资料',
      createSubfolder: false,
      closeArchivedTabs: true
    },
    {
      createBookmark: async (details) => {
        const id = String(++seq)
        created.push({ id, ...details })
        return { id, title: details.title }
      },
      removeTabs: async (ids) => {
        closed.push(...ids)
      }
    }
  )
  assert.equal(result.savedCount, 2)
  assert.equal(result.closedCount, 2)
  assert.equal(result.closeError, '')
  assert.equal(created.length, 2)
  assert.equal(created[0].parentId, 'folder-9')
  assert.deepEqual(closed, [11, 12])
})

test('archiveSelectedOpenTabs exposes tab close error without hiding saved result', async () => {
  const result = await archiveSelectedOpenTabs(
    {
      tabs: [
        { tabId: 21, windowId: 1, title: 'Keep', url: 'https://keep.example.test', domain: 'keep.example.test', favIconUrl: '', active: false, pinned: false, bookmarked: false }
      ],
      parentId: 'folder-9',
      folderTitle: '调研资料',
      createSubfolder: false,
      closeArchivedTabs: true
    },
    {
      createBookmark: async (details) => ({ id: '501', title: details.title }),
      removeTabs: async () => {
        throw new Error('tab locked')
      }
    }
  )
  assert.equal(result.savedCount, 1)
  assert.equal(result.closedCount, 0)
  assert.match(result.closeError, /tab locked/)
})

test('R5-3: archiveSelectedOpenTabs validates saveable tabs before tree lookup and rolls back newly created empty root on failure', async () => {
  let treeCalls = 0
  let createCalls = 0
  await assert.rejects(
    () =>
      archiveSelectedOpenTabs(
        {
          tabs: [
            { tabId: 1, windowId: 1, title: 'Settings', url: 'chrome://settings', domain: '', favIconUrl: '', active: false, pinned: false, bookmarked: false }
          ],
          createSubfolder: true,
          closeArchivedTabs: false
        },
        {
          getBookmarkTree: async () => {
            treeCalls += 1
            return []
          },
          createBookmark: async (d) => {
            createCalls += 1
            return { id: 'x', title: d.title }
          }
        }
      ),
    /请先勾选至少一个可保存的网页标签页/
  )
  assert.equal(treeCalls, 0)
  assert.equal(createCalls, 0)

  // Lazy root creation + full rollback when session creation or first bookmark fails
  const removedIds: string[] = []
  const otherChildren: Array<{ id: string; title: string; children?: Array<{ id: string; title: string }> }> = []
  await assert.rejects(
    () =>
      archiveSelectedOpenTabs(
        {
          tabs: [
            { tabId: 2, windowId: 1, title: 'Docs', url: 'https://docs.example.test', domain: 'docs.example.test', favIconUrl: '', active: false, pinned: false, bookmarked: false }
          ],
          folderTitle: 'Workspace Snapshot',
          createSubfolder: true,
          closeArchivedTabs: true
        },
        {
          getBookmarkTree: async () => [
            { id: '0', title: '', children: [{ id: '1', title: 'Bar', children: [] }, { id: '2', title: 'Other', children: otherChildren }] } as chrome.bookmarks.BookmarkTreeNode
          ],
          createBookmark: async (details) => {
            if (!details.url && details.title === '标签页快照') {
              const node = { id: 'ws-root', title: details.title, children: [] }
              otherChildren.push(node)
              return node
            }
            if (!details.url) {
              const node = { id: 'ws-sess', title: details.title }
              otherChildren[0].children!.push(node)
              return node
            }
            throw new Error('workspace write failed')
          },
          removeBookmark: async (id) => {
            removedIds.push(id)
            if (id === 'ws-sess') otherChildren[0].children = []
            else if (id === 'ws-root') otherChildren.length = 0
          },
          removeTabs: async () => {
            throw new Error('should not close tabs when save failed')
          }
        }
      ),
    { message: 'workspace write failed' }
  )
  assert.deepEqual(removedIds, ['ws-sess', 'ws-root'])
  assert.equal(otherChildren.length, 0)

  // Rollback failure exposes residual folder name and logs [Curator] warning
  const warnings: unknown[][] = []
  const originalWarn = console.warn
  console.warn = (...args: unknown[]) => warnings.push(args)
  try {
    await assert.rejects(
      () =>
        archiveSelectedOpenTabs(
          {
            tabs: [
              { tabId: 3, windowId: 1, title: 'Docs', url: 'https://docs.example.test', domain: 'docs.example.test', favIconUrl: '', active: false, pinned: false, bookmarked: false }
            ],
            folderTitle: 'Residual Workspace Snapshot',
            createSubfolder: true,
            closeArchivedTabs: false
          },
          {
            getBookmarkTree: async () => [
              { id: '0', title: '', children: [{ id: '1', title: 'Bar', children: [] }, { id: '2', title: 'Other', children: [] }] } as chrome.bookmarks.BookmarkTreeNode
            ],
            createBookmark: async (details) => {
              if (!details.url && details.title === '标签页快照') return { id: 'ws-root-2', title: details.title }
              if (!details.url) return { id: 'ws-sess-2', title: details.title }
              throw new Error('workspace quota full')
            },
            removeBookmark: async () => {
              throw new Error('delete blocked')
            }
          }
        ),
      (err: unknown) => {
        assert.ok(err instanceof Error)
        assert.match(err.message, /workspace quota full/)
        assert.match(err.message, /Residual Workspace Snapshot/)
        assert.match(err.message, /标签页快照/)
        return true
      }
    )
    assert.ok(warnings.some((args) => String(args[0]).includes('[Curator]') && String(args[0]).includes('Residual Workspace Snapshot')))
  } finally {
    console.warn = originalWarn
  }
})
