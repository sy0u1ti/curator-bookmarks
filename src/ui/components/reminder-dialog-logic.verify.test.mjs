import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdir, readFile, rm } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'

const repoRoot = process.cwd()
const bundleDir = path.join(repoRoot, '.tmp-test', `reminder-dialog-logic-${process.pid}-${Date.now()}`)
const bundleFile = path.join(bundleDir, 'bundle.mjs')

const PREMATURE_LIFECYCLE_FRAGMENT = '已过期的提醒不会补发弹窗'

async function loadModuleBundle() {
  await mkdir(bundleDir, { recursive: true })
  await build({
    stdin: {
      contents: `
        export {
          cancelExactOwnedPendingReminder,
          findOwnedPendingReminder,
          upsertBookmarkReminder
        } from './src/shared/bookmark-reminders';
        export {
          dispatchNewtabNoticeToastView,
          dismissNewtabNoticeToast,
          getNewtabNoticeToastView
        } from './src/newtab/newtab-delete-toast-store';
      `,
      resolveDir: repoRoot,
      loader: 'ts'
    },
    bundle: true,
    format: 'esm',
    platform: 'browser',
    jsx: 'automatic',
    outfile: bundleFile
  })
  return import(pathToFileURL(bundleFile).href)
}

function makeReminder(overrides = {}) {
  const now = 1_800_000_000_000
  return {
    id: 'rem-1',
    bookmarkId: 'bm-1',
    title: '回归测试书签',
    url: 'https://reminder-logic.example/doc',
    note: '原始备注',
    remindAt: now + 3_600_000,
    createdAt: now - 60_000,
    updatedAt: now - 60_000,
    status: 'pending',
    ...overrides
  }
}

function makeState(items) {
  return {
    version: 1,
    updatedAt: 1_800_000_000_000,
    items
  }
}

test('T08a unit contracts & counter-examples', async (t) => {
  t.after(async () => {
    await rm(bundleDir, { recursive: true, force: true })
  })

  await t.test('T08a does not prematurely render delete/restore lifecycle copy', async () => {
    const [dialogSource, panelSource] = await Promise.all([
      readFile(path.join(repoRoot, 'src', 'ui', 'components', 'BookmarkReminderDialog.tsx'), 'utf8'),
      readFile(path.join(repoRoot, 'src', 'newtab', 'components', 'NewtabBookmarkInboxPanel.tsx'), 'utf8')
    ])
    assert.equal(
      dialogSource.includes(PREMATURE_LIFECYCLE_FRAGMENT),
      false,
      'BookmarkReminderDialog.tsx must not display premature T08b delete/restore lifecycle copy'
    )
    assert.equal(
      panelSource.includes(PREMATURE_LIFECYCLE_FRAGMENT),
      false,
      'NewtabBookmarkInboxPanel.tsx must not display premature T08b delete/restore lifecycle copy'
    )
  })

  await t.test('the dialog reuses the shared ownership helpers instead of its own copies', async () => {
    const source = await readFile(path.join(repoRoot, 'src', 'ui', 'components', 'BookmarkReminderDialog.tsx'), 'utf8')
    const shared = /import \{([^}]*)\} from '\.\.\/\.\.\/shared\/bookmark-reminders'/.exec(source)?.[1] ?? ''
    for (const name of ['findOwnedPendingReminder', 'cancelExactOwnedPendingReminder']) {
      assert.ok(shared.includes(name), `${name} must come from the shared reminders module`)
      assert.equal(source.includes(`function ${name}`), false)
    }
  })

  const mod = await loadModuleBundle()

  await t.test('cancelExactOwnedPendingReminder rejects cross-tab done item without deleting it', () => {
    const doneItem = makeReminder({ id: 'rem-done', bookmarkId: 'bm-1', status: 'done' })
    const state = makeState([doneItem])
    const res = mod.cancelExactOwnedPendingReminder(state, {
      reminderId: 'rem-done',
      bookmarkId: 'bm-1',
      url: doneItem.url
    })
    assert.equal(res.changed, false)
    assert.equal(res.removed, null)
    assert.equal(res.nextState.items.length, 1)
    assert.equal(res.nextState.items[0].status, 'done')
  })

  await t.test('cancelExactOwnedPendingReminder rejects recreated reminder with a new ID (no URL/bookmarkId fallback)', () => {
    const recreated = makeReminder({ id: 'rem-new-2', bookmarkId: 'bm-1', url: 'https://reminder-logic.example/doc' })
    const state = makeState([recreated])
    const res = mod.cancelExactOwnedPendingReminder(state, {
      reminderId: 'rem-old-1',
      bookmarkId: 'bm-1',
      url: recreated.url
    })
    assert.equal(res.changed, false)
    assert.equal(res.removed, null)
    assert.equal(res.nextState.items.length, 1)
    assert.equal(res.nextState.items[0].id, 'rem-new-2')
  })

  await t.test('cancelExactOwnedPendingReminder returns failure result when original item already disappeared', () => {
    const state = makeState([])
    const res = mod.cancelExactOwnedPendingReminder(state, {
      reminderId: 'rem-gone',
      bookmarkId: 'bm-1',
      url: 'https://reminder-logic.example/doc'
    })
    assert.equal(res.changed, false)
    assert.equal(res.removed, null)
  })

  await t.test('same URL on different bookmarkId is neither matched nor cancelled across bookmarks', () => {
    const otherBookmarkReminder = makeReminder({
      id: 'rem-b',
      bookmarkId: 'bm-B',
      url: 'https://reminder-logic.example/shared'
    })
    const state = makeState([otherBookmarkReminder])
    const found = mod.findOwnedPendingReminder(state.items, {
      bookmarkId: 'bm-A',
      url: 'https://reminder-logic.example/shared'
    })
    assert.equal(found, null)

    const res = mod.cancelExactOwnedPendingReminder(state, {
      reminderId: 'rem-b',
      bookmarkId: 'bm-A',
      url: 'https://reminder-logic.example/shared'
    })
    assert.equal(res.changed, false)
    assert.equal(res.removed, null)
    assert.equal(res.nextState.items.length, 1)
  })

  await t.test('cancelExactOwnedPendingReminder deletes exact owned pending reminder only', () => {
    const target = makeReminder({ id: 'rem-exact', bookmarkId: 'bm-1' })
    const sibling = makeReminder({ id: 'rem-other', bookmarkId: 'bm-2', url: 'https://reminder-logic.example/other' })
    const state = makeState([target, sibling])
    const res = mod.cancelExactOwnedPendingReminder(state, {
      reminderId: 'rem-exact',
      bookmarkId: 'bm-1',
      openedBookmarkId: 'bm-1',
      url: target.url
    })
    assert.equal(res.changed, true)
    assert.equal(res.removed?.id, 'rem-exact')
    assert.deepEqual(res.nextState.items.map((item) => item.id), ['rem-other'])
  })

  await t.test('dialog opened without bookmarkId never matches or cancels reminders bound to a bookmarkId', () => {
    const sharedUrl = 'https://reminder-logic.example/read-later-shared'
    const boundToB = makeReminder({
      id: 'rem-bound-b',
      bookmarkId: 'bm-B',
      url: sharedUrl,
      note: '书签B专属提醒'
    })
    const state = makeState([boundToB])

    assert.equal(
      mod.findOwnedPendingReminder(state.items, { bookmarkId: undefined, url: sharedUrl }),
      null,
      'lookup without bookmarkId must ignore reminders bound to a bookmarkId'
    )

    const cancelRes = mod.cancelExactOwnedPendingReminder(state, {
      reminderId: 'rem-bound-b',
      bookmarkId: undefined,
      openedBookmarkId: '',
      url: sharedUrl
    })
    assert.equal(cancelRes.changed, false)
    assert.equal(cancelRes.removed, null)
    assert.equal(cancelRes.nextState.items.length, 1)
    assert.equal(cancelRes.nextState.items[0].bookmarkId, 'bm-B')

    const cancelWithoutSnapshot = mod.cancelExactOwnedPendingReminder(state, {
      reminderId: 'rem-bound-b',
      bookmarkId: undefined,
      url: sharedUrl
    })
    assert.equal(cancelWithoutSnapshot.changed, false)
    assert.equal(cancelWithoutSnapshot.removed, null)
    assert.equal(cancelWithoutSnapshot.nextState.items.length, 1)
  })

  await t.test('unbound reminder opened without ID then bound to bookmark B elsewhere cannot be cancelled by stale dialog', () => {
    const sharedUrl = 'https://reminder-logic.example/unbound-then-bound'
    const initiallyUnbound = makeReminder({
      id: 'rem-unbound-1',
      bookmarkId: undefined,
      url: sharedUrl,
      note: '未绑定初始提醒'
    })
    const openedMatch = mod.findOwnedPendingReminder([initiallyUnbound], {
      bookmarkId: undefined,
      url: sharedUrl
    })
    assert.equal(openedMatch?.id, 'rem-unbound-1')
    const openedBookmarkId = openedMatch?.bookmarkId ?? ''
    assert.equal(openedBookmarkId, '')

    const boundElsewhereState = makeState([
      {
        ...initiallyUnbound,
        bookmarkId: 'bm-B',
        note: '已在别处绑定给书签B'
      }
    ])

    const cancelRes = mod.cancelExactOwnedPendingReminder(boundElsewhereState, {
      reminderId: 'rem-unbound-1',
      bookmarkId: undefined,
      openedBookmarkId,
      url: sharedUrl
    })
    assert.equal(cancelRes.changed, false)
    assert.equal(cancelRes.removed, null)
    assert.equal(cancelRes.nextState.items.length, 1)
    assert.equal(cancelRes.nextState.items[0].bookmarkId, 'bm-B')
    assert.equal(cancelRes.nextState.items[0].note, '已在别处绑定给书签B')

    const cancelFromAButSnapshotChanged = mod.cancelExactOwnedPendingReminder(boundElsewhereState, {
      reminderId: 'rem-unbound-1',
      bookmarkId: 'bm-B',
      openedBookmarkId: '',
      url: sharedUrl
    })
    assert.equal(cancelFromAButSnapshotChanged.changed, false)
    assert.equal(cancelFromAButSnapshotChanged.removed, null)
  })

  await t.test('A/B same-URL save creates a separate record for A while keeping B ID and note intact', () => {
    const sharedUrl = 'https://reminder-logic.example/same-url-ab'
    const now = 1_800_000_000_000
    const bookmarkBReminder = makeReminder({
      id: 'rem-b-keep',
      bookmarkId: 'bm-B',
      title: '书签 B',
      url: sharedUrl,
      note: '书签B不能被清空的备注',
      remindAt: now + 7_200_000
    })
    const initialState = makeState([bookmarkBReminder])

    assert.equal(
      mod.findOwnedPendingReminder(initialState.items, { bookmarkId: 'bm-A', url: sharedUrl }),
      null
    )

    const upsertA = mod.upsertBookmarkReminder(
      initialState,
      {
        bookmarkId: 'bm-A',
        title: '书签 A',
        url: sharedUrl,
        note: '',
        remindAt: now + 3_600_000
      },
      now + 1000
    )
    assert.equal(upsertA.ok, true)
    assert.equal(upsertA.updatedExisting, false)
    assert.equal(upsertA.state.items.length, 2)

    const keptB = upsertA.state.items.find((item) => item.id === 'rem-b-keep')
    assert.ok(keptB, 'bookmark B reminder ID must stay intact')
    assert.equal(keptB.bookmarkId, 'bm-B')
    assert.equal(keptB.note, '书签B不能被清空的备注')

    const createdA = upsertA.state.items.find((item) => item.bookmarkId === 'bm-A')
    assert.ok(createdA, 'bookmark A must receive its own new reminder record')
    assert.notEqual(createdA.id, 'rem-b-keep')
    assert.equal(createdA.note, '')

    // Unbound save on same URL must also not overwrite B or A; second unbound save updates only unbound.
    const upsertUnbound = mod.upsertBookmarkReminder(
      upsertA.state,
      {
        title: '未绑定稍后读',
        url: sharedUrl,
        note: '稍后读备注',
        remindAt: now + 5_400_000
      },
      now + 2000
    )
    assert.equal(upsertUnbound.ok, true)
    assert.equal(upsertUnbound.updatedExisting, false)
    assert.equal(upsertUnbound.state.items.length, 3)
    assert.equal(upsertUnbound.item.bookmarkId, undefined)

    const updateUnbound = mod.upsertBookmarkReminder(
      upsertUnbound.state,
      {
        title: '未绑定稍后读 v2',
        url: sharedUrl,
        note: '稍后读更新',
        remindAt: now + 6_000_000
      },
      now + 3000
    )
    assert.equal(updateUnbound.ok, true)
    assert.equal(updateUnbound.updatedExisting, true)
    assert.equal(updateUnbound.state.items.length, 3)
    assert.equal(updateUnbound.item.id, upsertUnbound.item.id)
  })

  await t.test('unified notice toast store isolates consecutive notice timers by instance token', (st) => {
    st.mock.timers.enable({ apis: ['setTimeout'] })
    assert.equal(typeof mod.getNewtabNoticeToastView, 'function')
    mod.dismissNewtabNoticeToast()

    const first = { title: '已取消「A」的回看提醒。', detail: '', tone: 'success', countdownMs: 4500 }
    const second = { title: '已设定回看提醒', detail: 'A', tone: 'success', countdownMs: 4500 }
    mod.dispatchNewtabNoticeToastView(first)
    st.mock.timers.tick(2000)
    mod.dispatchNewtabNoticeToastView(second)

    st.mock.timers.tick(3000)
    assert.equal(
      mod.getNewtabNoticeToastView()?.title,
      '已设定回看提醒',
      'earlier notice timer must not dismiss a newer notice'
    )

    st.mock.timers.tick(1500)
    assert.equal(mod.getNewtabNoticeToastView(), null, 'second notice should auto-dismiss after its own countdown')

    const third = { title: '已设定回看提醒', detail: 'B', tone: 'success', countdownMs: 4500 }
    const fourth = { title: '已取消「B」的回看提醒。', detail: '', tone: 'success', countdownMs: 4500 }
    mod.dispatchNewtabNoticeToastView(third)
    st.mock.timers.tick(2000)
    mod.dispatchNewtabNoticeToastView(fourth)
    st.mock.timers.tick(3000)
    assert.equal(
      mod.getNewtabNoticeToastView()?.title,
      '已取消「B」的回看提醒。',
      'reverse consecutive order (schedule then cancel) must also keep newer notice alive'
    )
    mod.dismissNewtabNoticeToast()
    assert.equal(mod.getNewtabNoticeToastView(), null)
  })
})
