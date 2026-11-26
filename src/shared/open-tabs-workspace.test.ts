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
