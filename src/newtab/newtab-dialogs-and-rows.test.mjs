import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdir, mkdtempDisposable, readFile } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'

await mkdir('.tmp-test', { recursive: true })
await using work = await mkdtempDisposable(path.resolve('.tmp-test/newtab-fusion3-'))
const output = path.join(work.path, 'bundle.mjs')
await build({
  stdin: {
    contents: `
      import { createElement } from 'react';
      import { renderToStaticMarkup } from 'react-dom/server';
      import { NewtabDialogGlassSurface } from './src/newtab/components/NewtabDialogGlassSurface';
      import { SurfaceMaterial, useHasSurfaceMaterial } from './src/ui/base/SurfaceMaterial';
      import { MotionPanel } from './src/ui/motion/MotionPanel';
      import { ReadLaterRow, resolveReadLaterRowCapabilities } from './src/newtab/components/widgets/ReadLaterRow';
      import { ReminderRow, resolveReminderSnapshotCapability } from './src/newtab/components/widgets/ReminderRow';
      export {
        dispatchNewtabBookmarkReminderTarget,
        dispatchNewtabBookmarkSnapshotTarget,
        getNewtabBookmarkMenusView
      } from './src/newtab/newtab-bookmark-menu-store';
      export { resolveReadLaterRowCapabilities, resolveReminderSnapshotCapability };
      function MaterialProbe() {
        const has = useHasSurfaceMaterial();
        return createElement(MotionPanel, { id: 'probe-dialog', variant: 'dialog', role: 'dialog', 'data-has-material': String(has), className: 'custom-cls' }, 'Body');
      }
      export function renderDialogShell(wrapped) {
        const probe = createElement(MaterialProbe);
        return renderToStaticMarkup(wrapped ? createElement(NewtabDialogGlassSurface, null, probe) : probe);
      }
      export function renderReadLaterRow(props) {
        return renderToStaticMarkup(createElement('ul', null, createElement(ReadLaterRow, props)));
      }
      export function renderReminderRow(props) {
        return renderToStaticMarkup(createElement('ul', null, createElement(ReminderRow, props)));
      }
      export function inspectReadLaterRowElement(props) {
        return ReadLaterRow(props);
      }
      export function inspectReminderRowElement(props) {
        return ReminderRow(props);
      }
    `,
    resolveDir: process.cwd(),
    loader: 'tsx'
  },
  bundle: true,
  packages: 'external',
  format: 'esm',
  platform: 'node',
  jsx: 'automatic',
  outfile: output
})

const api = await import(pathToFileURL(output).href)

function findElements(node, predicate, results = []) {
  if (!node || typeof node !== 'object') return results
  if (Array.isArray(node)) {
    for (const child of node) findElements(child, predicate, results)
    return results
  }
  if (predicate(node)) results.push(node)
  if (node.props && 'children' in node.props) {
    findElements(node.props.children, predicate, results)
  }
  return results
}

test('NewtabDialogGlassSurface passes host attributes and glass dialog motion class through SurfaceMaterial', () => {
  const plain = api.renderDialogShell(false)
  assert.match(plain, /id="probe-dialog"/)
  assert.match(plain, /data-has-material="false"/)
  assert.doesNotMatch(plain, /newtab-glass-dialog/)
  assert.doesNotMatch(plain, /data-glass-tone="panel"/)

  const glass = api.renderDialogShell(true)
  assert.match(glass, /id="probe-dialog"/)
  assert.match(glass, /role="dialog"/)
  assert.match(glass, /data-has-material="true"/)
  assert.match(glass, /data-glass-tone="panel"/)
  assert.match(glass, /newtab-glass-dialog/)
  assert.match(glass, /curator-overlay-panel--dialog/)
  assert.match(glass, /custom-cls/)
  assert.equal((glass.match(/<div /g) || []).length, 1)
})

test('ReadLaterRow capabilities distinguish bookmarked, unbookmarked, private, and invalid URLs', () => {
  const bookmarked = api.resolveReadLaterRowCapabilities('https://example.com/article', 'bm-42')
  assert.equal(bookmarked.safeHttp, true)
  assert.equal(bookmarked.canOpenSnapshot, true)
  assert.equal(bookmarked.snapshotLabel, '精读快照')
  assert.equal(bookmarked.canOpenReminder, true)
  assert.equal(bookmarked.isPromoted, true)

  const unbookmarked = api.resolveReadLaterRowCapabilities('https://example.com/article', '')
  assert.equal(unbookmarked.canOpenSnapshot, true)
  assert.equal(unbookmarked.snapshotLabel, '转存并精读快照')
  assert.equal(unbookmarked.canOpenReminder, true)
  assert.equal(unbookmarked.isPromoted, false)

  const nullId = api.resolveReadLaterRowCapabilities('https://example.com/article', null)
  assert.equal(nullId.isPromoted, false)

  const intranet = api.resolveReadLaterRowCapabilities('http://127.0.0.1:8080/admin', '')
  assert.equal(intranet.safeHttp, true)
  assert.equal(intranet.canOpenSnapshot, false)
  assert.ok(intranet.snapshotDisabledReason.length > 0)

  const jsUrl = api.resolveReadLaterRowCapabilities('javascript:alert(1)', '')
  assert.equal(jsUrl.safeHttp, false)
  assert.equal(jsUrl.canOpenSnapshot, false)
  assert.equal(jsUrl.canOpenReminder, false)
  assert.ok(jsUrl.snapshotDisabledReason.length > 0)
  assert.ok(jsUrl.reminderDisabledReason.length > 0)
})

test('ReadLaterRow renders borderless glass row, intent rail, and dispatches snapshot/reminder actions', () => {
  const item = {
    id: 'rl-1',
    url: 'https://docs.example.com/spec',
    title: '架构设计文档',
    host: 'docs.example.com',
    addedAt: 1000,
    readAt: null
  }
  const snapshotCalls = []
  const reminderCalls = []
  const props = {
    item,
    liveBookmarkId: '',
    openInNewTab: true,
    isPromoting: false,
    onToggleDone: () => {},
    onOpenSnapshot: (target, bookmarkId, trigger) => snapshotCalls.push({ target, bookmarkId, trigger }),
    onOpenReminder: (target, bookmarkId, trigger) => reminderCalls.push({ target, bookmarkId, trigger }),
    onPromoteBookmark: () => {},
    onRemoveItem: () => {},
    onOpenError: () => {}
  }

  const html = api.renderReadLaterRow(props)
  assert.doesNotMatch(html, /border-ds-border-subtle bg-ds-surface-1/)
  assert.match(html, /newtab-intent-rail/)
  assert.match(html, /转存并精读快照：架构设计文档/)
  assert.match(html, /设为回看提醒：架构设计文档/)

  const tree = api.inspectReadLaterRowElement(props)
  const snapshotBtn = findElements(tree, (el) => String(el.props?.['aria-label'] || '').startsWith('转存并精读快照'))[0]
  const reminderBtn = findElements(tree, (el) => String(el.props?.['aria-label'] || '').startsWith('设为回看提醒'))[0]
  assert.ok(snapshotBtn)
  assert.ok(reminderBtn)
  const fakeBtn = { tagName: 'BUTTON' }
  snapshotBtn.props.onClick({ currentTarget: fakeBtn })
  reminderBtn.props.onClick({ currentTarget: fakeBtn })
  assert.equal(snapshotCalls.length, 1)
  assert.equal(snapshotCalls[0].bookmarkId, '')
  assert.equal(snapshotCalls[0].trigger, fakeBtn)
  assert.equal(reminderCalls.length, 1)
  assert.equal(reminderCalls[0].target.id, 'rl-1')

  const badHtml = api.renderReadLaterRow({
    ...props,
    item: { ...item, url: 'http://127.0.0.1/secret', host: '127.0.0.1' }
  })
  assert.match(badHtml, /disabled=""[^>]*aria-label="[^"]*架构设计文档"/)
})

test('ReminderRow uses borderless 2px danger bar for overdue items and exposes snapshot action', () => {
  assert.equal(api.resolveReminderSnapshotCapability('https://example.com/a').canOpenSnapshot, true)
  assert.equal(api.resolveReminderSnapshotCapability('http://127.0.0.1/a').canOpenSnapshot, false)
  assert.equal(api.resolveReminderSnapshotCapability('javascript:void(0)').canOpenSnapshot, false)

  const overdueItem = {
    id: 'rem-1',
    bookmarkId: 'bm-9',
    url: 'https://example.com/review',
    title: '季度复盘',
    note: '核对目标',
    remindAt: 1000,
    status: 'pending',
    createdAt: 500,
    updatedAt: 500
  }
  const html = api.renderReminderRow({
    item: overdueItem,
    nowMs: 2000,
    nowDate: new Date(2000),
    hostLabel: 'example.com',
    openInNewTab: true,
    onOpenSnapshot: () => {},
    onSnooze: () => {},
    onComplete: () => {},
    onDelete: () => {}
  })
  assert.match(html, /data-overdue-bar="true"/)
  assert.match(html, /bg-ds-danger/)
  assert.doesNotMatch(html, /bg-ds-danger-soft/)
  assert.doesNotMatch(html, /border-ds-border-subtle bg-ds-surface-1/)
  assert.match(html, /newtab-intent-rail/)
  assert.match(html, /精读快照「季度复盘」/)

  const futureHtml = api.renderReminderRow({
    item: { ...overdueItem, remindAt: 999999999 },
    nowMs: 2000,
    nowDate: new Date(2000),
    hostLabel: 'example.com',
    openInNewTab: true,
    onOpenSnapshot: () => {},
    onSnooze: () => {},
    onComplete: () => {},
    onDelete: () => {}
  })
  assert.doesNotMatch(futureHtml, /data-overdue-bar="true"/)
})

test('bookmark menu store bridges Read Later snapshot promote and reminder onScheduled callbacks', async () => {
  let promoted = false
  api.dispatchNewtabBookmarkSnapshotTarget({
    bookmarkId: '',
    title: '待读长文',
    url: 'https://example.com/long',
    onPromoteBookmark: async () => {
      promoted = true
      return 'bm-promoted'
    }
  })
  const snapTarget = api.getNewtabBookmarkMenusView().snapshotTarget
  assert.equal(snapTarget?.bookmarkId, '')
  assert.equal(await snapTarget?.onPromoteBookmark?.(), 'bm-promoted')
  assert.equal(promoted, true)
  api.dispatchNewtabBookmarkSnapshotTarget(null)
  assert.equal(api.getNewtabBookmarkMenusView().snapshotTarget, null)

  const notices = []
  api.dispatchNewtabBookmarkReminderTarget({
    title: '待读长文',
    url: 'https://example.com/long',
    onScheduled: (title, updated) => notices.push({ title, updated })
  })
  api.getNewtabBookmarkMenusView().reminderTarget?.onScheduled?.('待读长文', false)
  assert.deepEqual(notices, [{ title: '待读长文', updated: false }])
  api.dispatchNewtabBookmarkReminderTarget(null)
})

test('SpacesReadLaterTab and NewtabBookmarkInboxPanel stay under 1000 lines', async () => {
  const rlLines = (await readFile('src/newtab/components/widgets/SpacesReadLaterTab.tsx', 'utf8')).split(/\r?\n/).length
  const inboxLines = (await readFile('src/newtab/components/NewtabBookmarkInboxPanel.tsx', 'utf8')).split(/\r?\n/).length
  assert.ok(rlLines < 1000, `SpacesReadLaterTab.tsx should be < 1000 lines, got ${rlLines}`)
  assert.ok(inboxLines < 1000, `NewtabBookmarkInboxPanel.tsx should be < 1000 lines, got ${inboxLines}`)
})
