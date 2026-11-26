import assert from 'node:assert/strict'
import test from 'node:test'
import {
  SIDEPANEL_FOLDER_HEIGHT_MAX,
  SIDEPANEL_FOLDER_HEIGHT_MIN,
  clampSidepanelFolderHeight,
  getSidepanelFolderMaxHeight,
  normalizePopupPreferences
} from '../shared/popup-preferences.js'
import {
  canDropBookmarksIntoFolder,
  hitTestPopupFolderDropTarget,
  resolvePopupFolderDragBookmarkIds,
  resolveSidepanelAutoExpandOnDrag
} from './popup-folder-drop.js'

test('popup preferences normalize sidepanel collapse and height bounds safely', () => {
  const defaults = normalizePopupPreferences(null)
  assert.equal(defaults.sidepanelFolderCollapsed, false)
  assert.equal(defaults.sidepanelFolderHeight, null)
  assert.equal(defaults.animatedCaret, true)

  const clamped = normalizePopupPreferences({
    animatedCaret: false,
    naturalSearchEnabled: true,
    sidepanelFolderCollapsed: true,
    sidepanelFolderHeight: 40
  })
  assert.equal(clamped.animatedCaret, false)
  assert.equal(clamped.naturalSearchEnabled, true)
  assert.equal(clamped.sidepanelFolderCollapsed, true)
  assert.equal(clamped.sidepanelFolderHeight, SIDEPANEL_FOLDER_HEIGHT_MIN)

  assert.equal(clampSidepanelFolderHeight(999, 800), Math.floor(800 * 0.58))
  assert.equal(clampSidepanelFolderHeight(999), SIDEPANEL_FOLDER_HEIGHT_MAX)
  assert.equal(clampSidepanelFolderHeight(null), null)
  assert.equal(clampSidepanelFolderHeight('not-a-number'), null)
  assert.equal(getSidepanelFolderMaxHeight(200), SIDEPANEL_FOLDER_HEIGHT_MIN)
})

test('resolvePopupFolderDragBookmarkIds supports single drag and selected batch drag', () => {
  const rows = [
    { bookmarkId: 'b1', parentId: 'f1', selected: true },
    { bookmarkId: 'b2', parentId: 'f1', selected: false },
    { bookmarkId: 'b3', parentId: 'f2', selected: true }
  ]
  assert.deepEqual(resolvePopupFolderDragBookmarkIds(rows[0], false, rows), ['b1'])
  assert.deepEqual(resolvePopupFolderDragBookmarkIds(rows[0], true, rows), ['b1', 'b3'])
  assert.deepEqual(resolvePopupFolderDragBookmarkIds(rows[1], true, rows), ['b2'])
})

test('canDropBookmarksIntoFolder rejects root and same-parent drops while allowing mixed batches', () => {
  assert.equal(canDropBookmarksIntoFolder({ folderId: 'all', root: true }, [{ bookmarkId: 'b1', parentId: 'f1' }]), false)
  assert.equal(canDropBookmarksIntoFolder({ folderId: 'f1', root: false }, [{ bookmarkId: 'b1', parentId: 'f1' }]), false)
  assert.equal(canDropBookmarksIntoFolder({ folderId: 'f2', root: false }, [{ bookmarkId: 'b1', parentId: 'f1' }]), true)
  assert.equal(
    canDropBookmarksIntoFolder({ folderId: 'f1', root: false }, [
      { bookmarkId: 'b1', parentId: 'f1' },
      { bookmarkId: 'b2', parentId: 'f2' }
    ]),
    true
  )
  assert.equal(
    canDropBookmarksIntoFolder({ folderId: 'f1', root: false }, [
      { bookmarkId: 'b1', parentId: 'f1' },
      { bookmarkId: 'b2', parentId: 'f1' }
    ]),
    false
  )
})

test('resolveSidepanelAutoExpandOnDrag only temporarily expands collapsed sidepanel during drag', () => {
  assert.equal(resolveSidepanelAutoExpandOnDrag(true, true, true), true)
  assert.equal(resolveSidepanelAutoExpandOnDrag(true, true, false), false)
  assert.equal(resolveSidepanelAutoExpandOnDrag(true, false, true), false)
  assert.equal(resolveSidepanelAutoExpandOnDrag(false, true, true), false)
})

test('hitTestPopupFolderDropTarget only matches topmost unoccluded folder rows', () => {
  const originalDocument = globalThis.document
  const treeItem = { getAttribute: (name: string) => (name === 'aria-expanded' ? 'false' : null) }
  const folderRow = {
    dataset: { folderRowId: 'f2' },
    querySelector: (selector: string) => (selector === '[role="treeitem"]' ? treeItem : null)
  }
  const svgIconChild = {
    closest: (selector: string) => (selector === '[data-folder-row-id]' ? folderRow : null)
  }
  const foregroundOverlay = {
    closest: () => null
  }
  const folderTree = {
    hidden: false,
    getBoundingClientRect: () => ({ left: 0, top: 0, right: 240, bottom: 400, width: 240, height: 400 }),
    contains: (node: unknown) => node === folderRow
  } as unknown as HTMLElement

  try {
    let topNode: unknown = svgIconChild
    globalThis.document = {
      elementFromPoint: () => topNode
    } as unknown as Document

    assert.deepEqual(hitTestPopupFolderDropTarget(80, 120, folderTree), { folderId: 'f2', collapsed: true })

    topNode = foregroundOverlay
    assert.equal(hitTestPopupFolderDropTarget(80, 120, folderTree), null)
  } finally {
    globalThis.document = originalDocument
  }
})
