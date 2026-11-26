import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import {
  formatInboxMoveSuccessToast,
  resolveInboxRowShortcut as resolveDigestInboxRowShortcut
} from '../shared/inbox-client.js'

test('resolveDigestInboxRowShortcut maps Enter/A/M/E/Ctrl+Z and guards analyzing items', () => {
  const ready = { status: 'needs-review' as const, recommendedFolderId: 'f1', recommendedFolderPath: '前端' }
  const analyzing = { status: 'analyzing' as const, recommendedFolderId: 'f1', recommendedFolderPath: '前端' }
  const noRec = { status: 'captured' as const, recommendedFolderPath: '' }
  const plain = { ctrlKey: false, metaKey: false, altKey: false }

  assert.equal(resolveDigestInboxRowShortcut('Enter', plain, ready), 'open')
  assert.equal(resolveDigestInboxRowShortcut('a', plain, ready), 'accept')
  assert.equal(resolveDigestInboxRowShortcut('A', plain, ready), 'accept')
  assert.equal(resolveDigestInboxRowShortcut('m', plain, ready), 'move')
  assert.equal(resolveDigestInboxRowShortcut('e', plain, ready), 'keep')
  assert.equal(resolveDigestInboxRowShortcut('z', { ctrlKey: true, metaKey: false, altKey: false }, ready), 'undo')
  assert.equal(resolveDigestInboxRowShortcut('Z', { ctrlKey: false, metaKey: true, altKey: false }, ready), 'undo')
  assert.equal(resolveDigestInboxRowShortcut('a', { ctrlKey: false, metaKey: false, altKey: true }, ready), null)

  assert.equal(resolveDigestInboxRowShortcut('a', plain, analyzing), null)
  assert.equal(resolveDigestInboxRowShortcut('m', plain, analyzing), null)
  assert.equal(resolveDigestInboxRowShortcut('e', plain, analyzing), 'keep')
  assert.equal(resolveDigestInboxRowShortcut('a', plain, noRec), null)
})

test('formatInboxMoveSuccessToast formats destination labels cleanly', () => {
  assert.equal(formatInboxMoveSuccessToast('前端开发'), '已移入「前端开发」')
  assert.equal(formatInboxMoveSuccessToast('  '), '已移入目标目录')
})

test('NewtabDigestModule and newtab-controller open #inbox instead of #bookmark-history', () => {
  const digestSrc = readFileSync('src/newtab/components/NewtabDigestModule.tsx', 'utf8')
  const controllerSrc = readFileSync('src/newtab/newtab-controller.ts', 'utf8')
  assert.equal(digestSrc.includes('#bookmark-history'), false)
  assert.equal(digestSrc.includes('getOptionsInboxUrl'), true)
  const handlerIdx = controllerSrc.indexOf('function handleOpenInboxFromWidget')
  assert.ok(handlerIdx >= 0)
  const handlerBody = controllerSrc.slice(handlerIdx, handlerIdx + 120)
  assert.equal(handlerBody.includes("openOptionsHash('#inbox')"), true)
})
