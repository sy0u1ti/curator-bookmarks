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

test('NewtabBookmarkInboxPanel and newtab-controller open #inbox instead of #bookmark-history', () => {
  const inboxPanelSrc = readFileSync('src/newtab/components/NewtabBookmarkInboxPanel.tsx', 'utf8')
  const controllerSrc = readFileSync('src/newtab/newtab-controller.ts', 'utf8')
  const optionsAppSrc = readFileSync('src/options/OptionsApp.tsx', 'utf8')
  assert.equal(inboxPanelSrc.includes('#bookmark-history'), false)
  assert.equal(inboxPanelSrc.includes('actions.onOpenInboxPage()'), true)
  const handlerIdx = controllerSrc.indexOf('function handleOpenInboxFromWidget')
  assert.ok(handlerIdx >= 0)
  const handlerBody = controllerSrc.slice(handlerIdx, handlerIdx + 160)
  assert.equal(handlerBody.includes("openOptionsHash('#inbox')"), true)

  const cmdStart = controllerSrc.indexOf("id: 'open-inbox'")
  assert.ok(cmdStart >= 0)
  const cmdBlock = controllerSrc.slice(cmdStart, controllerSrc.indexOf('},', cmdStart) + 2)
  assert.equal(cmdBlock.includes('#bookmark-history'), false)
  assert.equal(cmdBlock.includes("openNewtabBookmarkInbox('inbox')"), true)
  assert.match(cmdBlock, /待整理/)
  assert.doesNotMatch(cmdBlock, /自动分析记录/)

  const openFnStart = controllerSrc.indexOf('function openOptionsHash(')
  assert.ok(openFnStart >= 0)
  const openFnEnd = controllerSrc.indexOf('function openAiProviderSettings(', openFnStart)
  const openFnBody = controllerSrc.slice(openFnStart, openFnEnd)
  assert.equal(openFnBody.includes('setBackgroundStatus'), false)
  assert.equal(openFnBody.includes('publishNewTabNotice'), true)
  assert.equal(openFnBody.includes("label: '重试'"), true)
  assert.equal(openFnBody.includes('[Curator]'), true)
  assert.equal(openFnBody.includes('pendingOptionsHashOpens'), true)
  assert.equal(openFnBody.includes('session !== newTabControllerGeneration'), true)
  assert.equal(openFnBody.includes('activeOptionsOpenFailure.hash === normalizedHash'), true)
  const createTabStart = controllerSrc.indexOf('function createExtensionTab(')
  const createTabBody = controllerSrc.slice(createTabStart, openFnStart)
  assert.equal(createTabBody.includes('onCreated'), true)
  assert.equal(createTabBody.includes('chrome.runtime?.lastError'), true)

  // AI bookmark history is now integrated under #ai with legacy #bookmark-history alias
  assert.equal(optionsAppSrc.includes("sectionKey === 'ai'"), true)
  assert.equal(optionsAppSrc.includes("sectionKey === 'inbox'"), true)
})
