import test from 'node:test'
import assert from 'node:assert/strict'
import {
  NEWTAB_BOOKMARK_PREBOOT_LOCAL_KEY,
  NEWTAB_PRIVACY_MODE_LOCAL_MIRROR_KEY,
  readNewtabPrivacyLocalMirror,
  writeNewtabPrivacyLocalMirror
} from '../shared/newtab-privacy-mirror.js'
import {
  isPrivacySensitiveNewTabModule,
  loadNewtabPrivacyModeDetailed,
  NEWTAB_PRIVACY_MODE_STORAGE_KEY,
  normalizeNewtabPrivacyMode,
  PRIVACY_SENSITIVE_MODULES,
  saveNewtabPrivacyMode
} from './newtab-privacy.js'
import {
  __resetNewtabPrivacyStoreForTests,
  getNewtabPrivacyMode,
  hydrateNewtabPrivacyMode,
  setNewtabPrivacyMode,
  subscribeNewtabPrivacySaveError
} from './newtab-privacy-store.js'

function installChromeStorageMock(initialStore: Record<string, unknown> = {}) {
  const store: Record<string, unknown> = { ...initialStore }
  let failGet = false
  let failSet = false

  const originalChrome = (globalThis as Record<string, unknown>).chrome
  ;(globalThis as Record<string, unknown>).chrome = {
    runtime: { lastError: undefined },
    storage: {
      local: {
        get(keys: unknown, callback: (items: Record<string, unknown>) => void) {
          if (failGet) {
            throw new Error('storage read failed')
          }
          if (typeof keys === 'string') {
            callback({ [keys]: store[keys] })
            return
          }
          callback({ ...store })
        },
        set(items: Record<string, unknown>, callback: () => void) {
          if (failSet) {
            throw new Error('storage write failed')
          }
          Object.assign(store, items)
          callback()
        }
      }
    }
  }

  return {
    store,
    setFailGet(flag: boolean) {
      failGet = flag
    },
    setFailSet(flag: boolean) {
      failSet = flag
    },
    restore() {
      if (originalChrome === undefined) {
        delete (globalThis as Record<string, unknown>).chrome
      } else {
        ;(globalThis as Record<string, unknown>).chrome = originalChrome
      }
    }
  }
}

test('normalizeNewtabPrivacyMode handles booleans, objects, and invalid values safely', () => {
  assert.equal(normalizeNewtabPrivacyMode(true), true)
  assert.equal(normalizeNewtabPrivacyMode(false), false)
  assert.equal(normalizeNewtabPrivacyMode({ enabled: true }), true)
  assert.equal(normalizeNewtabPrivacyMode({ enabled: false }), false)
  assert.equal(normalizeNewtabPrivacyMode('true'), false)
  assert.equal(normalizeNewtabPrivacyMode(1), false)
  assert.equal(normalizeNewtabPrivacyMode(null), false)
  assert.equal(normalizeNewtabPrivacyMode(undefined), false)
  assert.equal(normalizeNewtabPrivacyMode([]), false)
})

test('isPrivacySensitiveNewTabModule keeps public clocks visible and masks personal modules', () => {
  assert.equal(isPrivacySensitiveNewTabModule('clock'), false)
  assert.equal(isPrivacySensitiveNewTabModule('worldClock'), false)

  for (const sensitiveKey of [
    'speedDial',
    'weather',
    'spaces',
    'notes',
    'focus',
    'countdown',
    'habits',
    'inboxGlance',
    'digest',
    'frequentSites',
    'readLater',
    'rss',
    'reminders',
    'snippets',
    'quote',
    'calculator',
    'unknownFutureWidget',
    ''
  ]) {
    assert.equal(isPrivacySensitiveNewTabModule(sensitiveKey), true, `expected ${sensitiveKey} to be masked`)
  }

  assert.equal(PRIVACY_SENSITIVE_MODULES.has('clock'), false)
  assert.equal(PRIVACY_SENSITIVE_MODULES.has('worldClock'), false)
  assert.equal(PRIVACY_SENSITIVE_MODULES.has('spaces'), true)
  assert.equal(PRIVACY_SENSITIVE_MODULES.has('digest'), true)
  assert.equal(PRIVACY_SENSITIVE_MODULES.has('focus'), true)
  assert.equal(PRIVACY_SENSITIVE_MODULES.has('notes'), true)
  assert.equal(PRIVACY_SENSITIVE_MODULES.has('reminders'), true)
})

test('loadNewtabPrivacyModeDetailed and saveNewtabPrivacyMode round-trip cleanly', async () => {
  const mock = installChromeStorageMock()
  try {
    const initial = await loadNewtabPrivacyModeDetailed()
    assert.equal(initial.ok, true)
    assert.equal(initial.enabled, false)

    const savedOn = await saveNewtabPrivacyMode(true)
    assert.equal(savedOn.ok, true)
    assert.equal(savedOn.enabled, true)
    assert.equal(mock.store[NEWTAB_PRIVACY_MODE_STORAGE_KEY], true)

    const reloaded = await loadNewtabPrivacyModeDetailed()
    assert.equal(reloaded.ok, true)
    assert.equal(reloaded.enabled, true)

    const savedOff = await saveNewtabPrivacyMode(false)
    assert.equal(savedOff.ok, true)
    assert.equal(savedOff.enabled, false)
    assert.equal(mock.store[NEWTAB_PRIVACY_MODE_STORAGE_KEY], false)
  } finally {
    mock.restore()
  }
})

test('loadNewtabPrivacyModeDetailed and saveNewtabPrivacyMode surface storage errors cleanly', async () => {
  const mock = installChromeStorageMock()
  try {
    mock.setFailGet(true)
    const failedLoad = await loadNewtabPrivacyModeDetailed()
    assert.equal(failedLoad.ok, false)
    assert.equal(failedLoad.enabled, false)
    assert.match(failedLoad.errorMessage, /storage read failed/)

    mock.setFailSet(true)
    const failedSave = await saveNewtabPrivacyMode(true)
    assert.equal(failedSave.ok, false)
    assert.equal(failedSave.enabled, true)
    assert.match(failedSave.errorMessage, /storage write failed/)
  } finally {
    mock.restore()
  }
})

test('privacy local mirror clears preboot snapshot when enabled and resets when disabled', () => {
  const memory = new Map<string, string>([
    [NEWTAB_BOOKMARK_PREBOOT_LOCAL_KEY, '{"sections":[{"folderId":"1","items":[]}]}']
  ])
  const storageMock = {
    getItem(key: string) {
      return memory.get(key) ?? null
    },
    setItem(key: string, value: string) {
      memory.set(key, value)
    },
    removeItem(key: string) {
      memory.delete(key)
    }
  }

  assert.equal(readNewtabPrivacyLocalMirror(storageMock), false)
  writeNewtabPrivacyLocalMirror(true, storageMock)
  assert.equal(readNewtabPrivacyLocalMirror(storageMock), true)
  assert.equal(memory.get(NEWTAB_PRIVACY_MODE_LOCAL_MIRROR_KEY), '1')
  assert.equal(memory.has(NEWTAB_BOOKMARK_PREBOOT_LOCAL_KEY), false)

  writeNewtabPrivacyLocalMirror(false, storageMock)
  assert.equal(readNewtabPrivacyLocalMirror(storageMock), false)
  assert.equal(memory.has(NEWTAB_PRIVACY_MODE_LOCAL_MIRROR_KEY), false)
})

test('privacy store retries hydration after read failure and rolls back on write failure', async () => {
  const mock = installChromeStorageMock({ [NEWTAB_PRIVACY_MODE_STORAGE_KEY]: true })
  __resetNewtabPrivacyStoreForTests(false)
  const saveErrors: string[] = []
  const unsubscribeError = subscribeNewtabPrivacySaveError((message) => {
    saveErrors.push(message)
  })

  try {
    mock.setFailGet(true)
    const firstAttempt = await hydrateNewtabPrivacyMode()
    assert.equal(firstAttempt, false)

    mock.setFailGet(false)
    const [secondA, secondB] = await Promise.all([
      hydrateNewtabPrivacyMode(),
      hydrateNewtabPrivacyMode()
    ])
    assert.equal(secondA, true)
    assert.equal(secondB, true)
    assert.equal(getNewtabPrivacyMode(), true)

    mock.setFailSet(true)
    const failedToggle = await setNewtabPrivacyMode(false)
    assert.equal(failedToggle.ok, false)
    assert.equal(getNewtabPrivacyMode(), true)
    assert.equal(saveErrors.length, 1)
    assert.match(saveErrors[0], /storage write failed/)
  } finally {
    unsubscribeError()
    __resetNewtabPrivacyStoreForTests(false)
    mock.restore()
  }
})
