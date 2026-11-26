import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import {
  buildFolderPreviewIcons,
  isDropTargetOccludedInHitStack,
  isPointInCenterHotzone,
  resolveFolderDropTargetFromCandidates,
  setActiveFolderDropOverElement,
  type BookmarkFolderDropCandidate
} from './bookmark-folder-drop.js'

test('isPointInCenterHotzone enforces center 70% area and leaves outer 15% edges for reorder', () => {
  const rect = { left: 100, top: 200, right: 200, bottom: 300, width: 100, height: 100 }
  assert.equal(isPointInCenterHotzone(150, 250, rect), true)
  assert.equal(isPointInCenterHotzone(115, 215, rect), true)
  assert.equal(isPointInCenterHotzone(185, 285, rect), true)
  // Edge margins belong to same-folder reorder gaps
  assert.equal(isPointInCenterHotzone(105, 250, rect), false)
  assert.equal(isPointInCenterHotzone(195, 250, rect), false)
  assert.equal(isPointInCenterHotzone(150, 205, rect), false)
  assert.equal(isPointInCenterHotzone(150, 295, rect), false)
  // Zero-sized rect never hits
  assert.equal(isPointInCenterHotzone(0, 0, { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }), false)
})

test('resolveFolderDropTargetFromCandidates excludes same parentId and root, distinguishes card vs chip hotzones', () => {
  const candidates: BookmarkFolderDropCandidate<string>[] = [
    {
      folderId: '10',
      kind: 'folder-card',
      rect: { left: 0, top: 0, right: 100, bottom: 100, width: 100, height: 100 },
      target: 'same-folder'
    },
    {
      folderId: '0',
      kind: 'breadcrumb',
      rect: { left: 10, top: 120, right: 90, bottom: 146, width: 80, height: 26 },
      target: 'root'
    },
    {
      folderId: '20',
      kind: 'folder-card',
      rect: { left: 120, top: 0, right: 220, bottom: 100, width: 100, height: 100 },
      target: 'child-folder'
    },
    {
      folderId: '30',
      kind: 'breadcrumb',
      rect: { left: 100, top: 120, right: 180, bottom: 146, width: 80, height: 26 },
      target: 'ancestor-crumb'
    },
    {
      folderId: '40',
      kind: 'folder-header',
      rect: { left: 200, top: 120, right: 320, bottom: 146, width: 120, height: 26 },
      target: 'other-section-header'
    }
  ]

  // Same parentId excluded even at exact center
  assert.equal(resolveFolderDropTargetFromCandidates({ x: 50, y: 50 }, '10', candidates), null)
  // Root '0' excluded
  assert.equal(resolveFolderDropTargetFromCandidates({ x: 50, y: 133 }, '10', candidates), null)
  // Folder card edge misses center hotzone, center hits
  assert.equal(resolveFolderDropTargetFromCandidates({ x: 125, y: 50 }, '10', candidates), null)
  assert.equal(resolveFolderDropTargetFromCandidates({ x: 170, y: 50 }, '10', candidates)?.folderId, '20')
  // Breadcrumb and folder-header chips hit even near their edges
  assert.equal(resolveFolderDropTargetFromCandidates({ x: 102, y: 122 }, '10', candidates)?.folderId, '30')
  assert.equal(resolveFolderDropTargetFromCandidates({ x: 202, y: 122 }, '10', candidates)?.folderId, '40')
})

test('buildFolderPreviewIcons handles 0, 1, 4, and 6 direct child bookmarks while skipping nested folders', () => {
  const resolve = (b: chrome.bookmarks.BookmarkTreeNode) => ({
    fallbackLabel: (b.title || '?')[0].toUpperCase(),
    src: `icon://${b.id}`
  })
  const makeBookmark = (id: string, title: string, url: string): chrome.bookmarks.BookmarkTreeNode => ({
    id,
    syncing: false,
    title,
    url
  })
  const makeFolder = (id: string, title: string): chrome.bookmarks.BookmarkTreeNode => ({
    id,
    syncing: false,
    title,
    children: [makeBookmark(`${id}-nested`, 'Nested', 'https://nested.example')]
  })

  // 0 direct bookmarks (even with nested folder) => fallback to Folder icon
  assert.deepEqual(buildFolderPreviewIcons([makeFolder('f1', 'Sub')], resolve), [])
  assert.deepEqual(buildFolderPreviewIcons([], resolve), [])

  // 1 direct bookmark
  const one = buildFolderPreviewIcons([makeBookmark('1', 'Alpha', 'https://a.example')], resolve)
  assert.equal(one.length, 1)
  assert.equal(one[0].src, 'icon://1')
  assert.equal(one[0].fallbackLabel, 'A')

  // 4 direct bookmarks
  const four = buildFolderPreviewIcons([
    makeBookmark('1', 'A', 'https://1.example'),
    makeBookmark('2', 'B', 'https://2.example'),
    makeBookmark('3', 'C', 'https://3.example'),
    makeBookmark('4', 'D', 'https://4.example')
  ], resolve)
  assert.deepEqual(four.map((item) => item.id), ['1', '2', '3', '4'])

  // 6 direct bookmarks interleaved with subfolders => first 4 direct bookmarks only
  const six = buildFolderPreviewIcons([
    makeFolder('sf1', 'Folder 1'),
    makeBookmark('1', 'One', 'https://1.example'),
    makeBookmark('2', 'Two', 'https://2.example'),
    makeFolder('sf2', 'Folder 2'),
    makeBookmark('3', 'Three', 'https://3.example'),
    makeBookmark('4', 'Four', 'https://4.example'),
    makeBookmark('5', 'Five', 'https://5.example'),
    makeBookmark('6', 'Six', 'https://6.example')
  ], resolve)
  assert.deepEqual(six.map((item) => item.id), ['1', '2', '3', '4'])
})

test('setActiveFolderDropOverElement toggles data-drop-over without leaking stale attributes', () => {
  const makeFakeEl = () => {
    const attrs = new Map<string, string>()
    return {
      attrs,
      setAttribute(k: string, v: string) { attrs.set(k, v) },
      removeAttribute(k: string) { attrs.delete(k) }
    } as unknown as HTMLElement & { attrs: Map<string, string> }
  }
  const elA = makeFakeEl()
  const elB = makeFakeEl()

  assert.equal(setActiveFolderDropOverElement(null, elA), elA)
  assert.equal(elA.attrs.get('data-drop-over'), 'true')

  assert.equal(setActiveFolderDropOverElement(elA, elB), elB)
  assert.equal(elA.attrs.has('data-drop-over'), false)
  assert.equal(elB.attrs.get('data-drop-over'), 'true')

  assert.equal(setActiveFolderDropOverElement(elB, null), null)
  assert.equal(elB.attrs.has('data-drop-over'), false)
})

test('isDropTargetOccludedInHitStack blocks clipped targets and overlays while ignoring transparent hotzones', () => {
  const makeEl = (matchedSelectors: string[], closestSelectors: string[] = []): Element => ({
    matches(selector: string) {
      return selector.split(',').map((s) => s.trim()).some((s) => matchedSelectors.includes(s))
    },
    closest(selector: string) {
      const list = selector.split(',').map((s) => s.trim())
      return list.some((s) => matchedSelectors.includes(s) || closestSelectors.includes(s)) ? ({} as Element) : null
    }
  } as unknown as Element)

  const folderCard = makeEl(['[data-folder-card-id]'])
  const cardChildSpan = makeEl(['.bookmark-folder-card-icon'])
  const ghost = makeEl(['.bookmark-drag-ghost'])
  const triggerZone = makeEl(['.settings-trigger-zone'])
  const drawerChild = makeEl(['.settings-drawer-body'], ['#newtab-settings-drawer'])
  const toastChild = makeEl(['.newtab-delete-toast-copy'], ['.newtab-delete-toast-panel'])
  const searchPanel = makeEl(['.newtab-search-suggestions-panel'])
  const settingsTriggerBtn = makeEl(['.settings-trigger'])

  // Target clipped out of scroll container (not present in elementsFromPoint)
  assert.equal(isDropTargetOccludedInHitStack(folderCard, [cardChildSpan]), true)
  // Own descendant + drag ghost + transparent trigger zone do not occlude
  assert.equal(isDropTargetOccludedInHitStack(folderCard, [ghost, triggerZone, cardChildSpan, folderCard]), false)
  // Settings drawer, delete toast, search suggestions panel, and visible settings trigger occlude
  assert.equal(isDropTargetOccludedInHitStack(folderCard, [drawerChild, folderCard]), true)
  assert.equal(isDropTargetOccludedInHitStack(folderCard, [toastChild, folderCard]), true)
  assert.equal(isDropTargetOccludedInHitStack(folderCard, [searchPanel, folderCard]), true)
  assert.equal(isDropTargetOccludedInHitStack(folderCard, [settingsTriggerBtn, folderCard]), true)
})

test('Target 3 source files stay within 1000-line ceiling', () => {
  const files = [
    'src/newtab/components/NewtabBookmarkContent.tsx',
    'src/newtab/components/NewtabBookmarkFolderCard.tsx',
    'src/newtab/components/useBookmarkGridWindow.ts',
    'src/newtab/bookmark-folder-drop.ts'
  ]
  for (const relPath of files) {
    const fullPath = path.resolve(process.cwd(), relPath)
    const lines = fs.readFileSync(fullPath, 'utf8').split(/\r?\n/).length
    assert.ok(lines < 1000, `${relPath} exceeds 1000 lines (${lines})`)
  }
})
