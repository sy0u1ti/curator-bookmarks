import assert from 'node:assert/strict'
import {
  AVAILABILITY_ENGINE_VERSION,
  AVAILABILITY_NAVIGATION_CONCURRENCY_LIMIT,
  AVAILABILITY_NAVIGATION_TIMEOUT_MAX_MS,
  AVAILABILITY_NAVIGATION_TIMEOUT_MIN_MS,
  assertAvailabilityEngineReady,
  parseAvailabilityProbeMessage,
  parseBackupRestoreMessage,
  parseBookmarkSaveMessage,
  parseInboxCaptureMessage,
  parseInboxReviewMessage,
  parseInboxUndoMessage,
  parseNavigationCancelMessage,
  parseNavigationCheckMessage,
  parseRuntimeNotificationMessage,
  requestAvailabilityProbe
} from './messages.js'

assert.equal(
  AVAILABILITY_NAVIGATION_CONCURRENCY_LIMIT,
  6,
  'service worker navigation capacity should match the frontend concurrency ceiling'
)

const validProbe = parseAvailabilityProbeMessage({
  type: 'availability:probe',
  url: 'https://example.com/path',
  method: 'HEAD',
  timeoutMs: 20000,
  deadlineAtMs: Date.now() + 20000,
  checkId: 'probe-1234'
})
assert.equal(validProbe.ok, true)
if (validProbe.ok) {
  assert.equal(validProbe.value.method, 'HEAD')
  assert.equal(validProbe.value.url, 'https://example.com/path')
  assert.equal(typeof validProbe.value.deadlineAtMs, 'number')
}
assert.equal(
  parseAvailabilityProbeMessage({
    type: 'availability:probe',
    url: 'https://user:password@example.com/',
    method: 'GET',
    checkId: 'probe-credentials'
  }).ok,
  false
)
assert.equal(
  parseAvailabilityProbeMessage({
    type: 'availability:probe',
    url: 'https://example.com/',
    method: 'HEAD',
    deadlineAtMs: Number.NaN,
    checkId: 'probe-deadline'
  }).ok,
  false
)
assert.equal(
  parseAvailabilityProbeMessage({
    type: 'availability:probe',
    url: 'https://example.com/',
    method: 'POST',
    checkId: 'probe-method'
  }).ok,
  false
)

const validNavigation = parseNavigationCheckMessage({
  type: 'availability:navigate',
  url: ' https://example.com/path ',
  timeoutMs: 30000,
  checkId: 'nav-1234-abcd'
})
assert.equal(validNavigation.ok, true)
if (validNavigation.ok) {
  assert.equal(validNavigation.value.url, 'https://example.com/path')
  assert.equal(validNavigation.value.timeoutMs, 30000)
  assert.equal(validNavigation.value.checkId, 'nav-1234-abcd')
}

for (const timeoutMs of [
  AVAILABILITY_NAVIGATION_TIMEOUT_MIN_MS,
  AVAILABILITY_NAVIGATION_TIMEOUT_MAX_MS
]) {
  assert.equal(
    parseNavigationCheckMessage({
      type: 'availability:navigate',
      url: 'https://example.com/',
      timeoutMs,
      checkId: `nav-timeout-${timeoutMs}`
    }).ok,
    true,
    `timeout boundary ${timeoutMs} should be accepted`
  )
}

for (const timeoutMs of [
  AVAILABILITY_NAVIGATION_TIMEOUT_MIN_MS - 1,
  AVAILABILITY_NAVIGATION_TIMEOUT_MAX_MS + 1,
  Number.NaN,
  '30000'
]) {
  assert.equal(
    parseNavigationCheckMessage({
      type: 'availability:navigate',
      url: 'https://example.com/',
      timeoutMs,
      checkId: 'nav-invalid-timeout'
    }).ok,
    false,
    `invalid timeout ${String(timeoutMs)} should be rejected`
  )
}

for (const message of [
  {
    type: 'availability:navigate',
    url: 'chrome://extensions',
    timeoutMs: 30000,
    checkId: 'nav-invalid-scheme'
  },
  {
    type: 'availability:navigate',
    url: 'https://user:password@example.com/',
    timeoutMs: 30000,
    checkId: 'nav-url-credentials'
  },
  {
    type: 'availability:navigate',
    url: 'https://example.com/',
    timeoutMs: 30000,
    checkId: ''
  },
  {
    type: 'availability:navigate',
    url: 'https://example.com/',
    timeoutMs: 30000,
    checkId: 'invalid check id'
  }
]) {
  assert.equal(
    parseNavigationCheckMessage(message).ok,
    false,
    'malformed navigation messages should be rejected'
  )
}

assert.deepEqual(
  parseNavigationCancelMessage({
    type: 'availability:cancel',
    checkId: 'nav-1234-abcd'
  }),
  {
    ok: true,
    value: {
      type: 'availability:cancel',
      checkId: 'nav-1234-abcd'
    }
  }
)
assert.equal(
  parseNavigationCancelMessage({
    type: 'availability:cancel',
    checkId: '../other-check'
  }).ok,
  false
)

assert.equal(
  parseBackupRestoreMessage({
    type: 'backup:restore',
    operationId: 'restore-20260723-abc123',
    mode: 'safeFull',
    expectedRecycleIds: [],
    backup: {}
  }).ok,
  true
)
for (const invalidRestoreMessage of [
  ...[undefined, null, 'B', [''], [' B'], ['B', 'A'], ['B', 'B']].map(expectedRecycleIds => ({
    type: 'backup:restore', operationId: 'restore-scope', mode: 'safeFull', backup: {}, expectedRecycleIds
  })),
  {
    type: 'backup:restore',
    operationId: '../restore',
    mode: 'safeFull',
    backup: {}
  },
  {
    type: 'backup:restore',
    operationId: 'restore-valid',
    mode: 'replaceEverything',
    backup: {}
  },
  {
    type: 'backup:restore',
    operationId: 'restore-valid',
    mode: 'tagsOnly',
    backup: null
  }
]) {
  assert.equal(
    parseBackupRestoreMessage(invalidRestoreMessage).ok,
    false,
    'malformed restore messages must be rejected before reaching the backup engine'
  )
}

// Runtime message boundary parsers for bookmark:save, inbox:*, and notification:create.
assert.equal(
  parseBookmarkSaveMessage({
    type: 'bookmark:save',
    url: 'https://example.com/docs',
    title: 'Docs',
    parentId: '1'
  }).ok,
  true
)
for (const invalidSave of [
  { type: 'bookmark:save', url: 'javascript:alert(1)', title: 'x' },
  { type: 'bookmark:save', url: 'file:///etc/passwd', title: 'x' },
  { type: 'bookmark:save', url: 'https://example.com/a b', title: 'x' },
  { type: 'bookmark:save', url: 'https://example.com/', analysis: 'not-an-object' }
]) {
  assert.equal(parseBookmarkSaveMessage(invalidSave).ok, false)
}

assert.equal(
  parseInboxCaptureMessage({ type: 'inbox:capture', url: 'https://example.com/article', title: 'Article', silent: true }).ok,
  true
)
assert.equal(parseInboxCaptureMessage({ type: 'inbox:capture', url: 'chrome://settings' }).ok, false)

assert.equal(
  parseInboxReviewMessage({ type: 'inbox:review', bookmarkId: '10', captureId: 'cap-1', action: 'accept' }).ok,
  true
)
assert.equal(
  parseInboxReviewMessage({ type: 'inbox:review', bookmarkId: '10', captureId: 'cap-1', action: 'delete-all' }).ok,
  false
)
assert.equal(parseInboxReviewMessage({ type: 'inbox:review', bookmarkId: '', captureId: 'cap-1', action: 'keep' }).ok, false)

assert.equal(parseInboxUndoMessage({ type: 'inbox:undo-last-move' }).ok, true)
assert.equal(parseInboxUndoMessage({ type: 'inbox:undo-move', moveId: 'mv-1' }).ok, true)
assert.equal(parseInboxUndoMessage({ type: 'inbox:undo-move', moveId: '   ' }).ok, false)

const parsedNotice = parseRuntimeNotificationMessage({
  type: 'notification:create',
  notificationId: 'note-1',
  title: 'Curator',
  message: 'Saved',
  priority: 99
})
assert.equal(parsedNotice.ok, true)
if (parsedNotice.ok) {
  assert.equal(parsedNotice.value.priority, 2)
}
const lowNotice = parseRuntimeNotificationMessage({
  type: 'notification:create',
  notificationId: 'note-2',
  title: 'Curator',
  message: 'Low',
  priority: -99
})
assert.equal(lowNotice.ok, true)
if (lowNotice.ok) {
  assert.equal(lowNotice.value.priority, -2)
}

Object.defineProperty(globalThis, 'chrome', {
  configurable: true,
  value: {
    runtime: {
      lastError: undefined,
      sendMessage(
        _message: unknown,
        callback: (response: unknown) => void
      ) {
        callback({
          ok: false,
          error: '网络探测已取消。',
          errorName: 'AbortError',
          errorCode: 'cancelled'
        })
      }
    }
  } as unknown as typeof chrome
})

await assert.rejects(
  requestAvailabilityProbe(
    'https://example.com/',
    'HEAD',
    20000,
    'probe-abort',
    Date.now() + 20000
  ),
  (error: unknown) => {
    assert.equal(error instanceof Error ? error.name : '', 'AbortError')
    assert.equal(
      error && typeof error === 'object' && 'code' in error
        ? error.code
        : '',
      'cancelled'
    )
    return true
  }
)

const engineMessages: unknown[] = []
for (const version of [undefined, 1, AVAILABILITY_ENGINE_VERSION + 1, AVAILABILITY_ENGINE_VERSION]) {
  Object.defineProperty(globalThis, 'chrome', {
    configurable: true,
    value: { runtime: { sendMessage: (message: unknown, callback: (response: unknown) => void) => {
      engineMessages.push(message)
      callback({ ok: true, result: { version } })
    } } }
  })
  if (version === AVAILABILITY_ENGINE_VERSION) await assertAvailabilityEngineReady()
  else await assert.rejects(assertAvailabilityEngineReady(), (error: unknown) => {
    assert.equal((error as { code?: string }).code, 'availability-engine-mismatch')
    assert.match((error as Error).message, /现有检测结果已保留/)
    return true
  })
}
assert.deepEqual(engineMessages, Array.from({ length: 4 }, () => ({ type: 'availability:engine' })),
  'engine compatibility must not start any bookmark navigation or probe')

{
  let reloads = 0
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window')
  const previousDocument = Object.getOwnPropertyDescriptor(globalThis, 'document')
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: { location: { reload() { reloads++ } } }
  })
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: { documentElement: { dataset: { curatorSurface: 'options' } } }
  })
  Object.defineProperty(globalThis, 'chrome', {
    configurable: true,
    value: {
      runtime: {
        lastError: { message: 'The message port closed before a response was received.' },
        sendMessage(_message: unknown, callback: (response: unknown) => void) {
          callback(undefined)
        }
      }
    } as unknown as typeof chrome
  })
  try {
    await assert.rejects(
      requestAvailabilityProbe('https://example.com/', 'HEAD', 5000, 'probe-drop', Date.now() + 5000),
      (error: unknown) => (error as { code?: string })?.code === 'background-unavailable'
    )
    assert.equal(reloads, 0, 'runtime channel drop must surface an error without reloading the page')
  } finally {
    if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow); else Reflect.deleteProperty(globalThis, 'window')
    if (previousDocument) Object.defineProperty(globalThis, 'document', previousDocument); else Reflect.deleteProperty(globalThis, 'document')
  }
}

console.log('Availability runtime message tests passed.')
