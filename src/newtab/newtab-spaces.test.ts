import assert from 'node:assert/strict'
import { afterEach, describe, test } from 'node:test'
import {
  DEFAULT_NEWTAB_SPACES_STATE,
  MAX_NEWTAB_SPACES,
  MAX_NEWTAB_SPACE_ITEMS,
  NEWTAB_SPACES_STORAGE_KEY,
  addItemToNewtabSpace,
  addItemsToNewtabSpace,
  createDefaultNewtabSpacesState,
  createNewtabSpace,
  deleteNewtabSpace,
  loadNewtabSpaces,
  loadNewtabSpacesDetailed,
  mutateNewtabSpaces,
  normalizeNewtabSpacesState,
  removeItemFromNewtabSpace,
  renameNewtabSpace,
  restoreNewtabSpace,
  saveNewtabSpaces,
  setActiveNewtabSpace
} from './newtab-spaces.js'

const originalChromeDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'chrome')

function restoreChromeGlobal(): void {
  if (originalChromeDescriptor) {
    Object.defineProperty(globalThis, 'chrome', originalChromeDescriptor)
  } else {
    Reflect.deleteProperty(globalThis, 'chrome')
  }
}

function installMockChromeStorage(
  initialStore: Record<string, unknown> = {},
  options: { failGet?: boolean } = {}
): Record<string, unknown> {
  const store: Record<string, unknown> = { ...initialStore }
  Object.defineProperty(globalThis, 'chrome', {
    configurable: true,
    value: {
      runtime: {
        get lastError() {
          return options.failGet ? { message: 'storage read error' } : undefined
        }
      },
      storage: {
        local: {
          get: (
            keys: string | string[] | Record<string, unknown> | null,
            callback: (items: Record<string, unknown>) => void
          ) => {
            if (typeof keys === 'string') {
              callback(Object.hasOwn(store, keys) ? { [keys]: structuredClone(store[keys]) } : {})
              return
            }
            callback(structuredClone(store))
          },
          set: (payload: Record<string, unknown>, callback: () => void) => {
            for (const [entryKey, entryValue] of Object.entries(payload)) {
              store[entryKey] = structuredClone(entryValue)
            }
            callback()
          }
        }
      }
    }
  })
  return store
}

afterEach(() => {
  restoreChromeGlobal()
})

describe('newtab spaces engine', () => {
  test('provides default starter spaces and normalizes malformed payloads', () => {
    assert.equal(DEFAULT_NEWTAB_SPACES_STATE.activeSpaceId, 'work')
    assert.deepEqual(
      DEFAULT_NEWTAB_SPACES_STATE.spaces.map((space) => ({ id: space.id, name: space.name })),
      [
        { id: 'work', name: '工作' },
        { id: 'daily', name: '日常' }
      ]
    )

    assert.deepEqual(normalizeNewtabSpacesState(null), createDefaultNewtabSpacesState(0))
    assert.deepEqual(normalizeNewtabSpacesState({ spaces: [] }), createDefaultNewtabSpacesState(0))

    const extraSpaces = Array.from({ length: MAX_NEWTAB_SPACES + 3 }, (_unused, index) => ({
      id: `custom-${index}`,
      name: `  场景 ${index}  `,
      items: Array.from({ length: MAX_NEWTAB_SPACE_ITEMS + 4 }, (_itemUnused, itemIndex) => ({
        id: `item-${itemIndex}`,
        title: `Site ${itemIndex}`,
        url: `https://site-${itemIndex}.example.com/path`,
        addedAt: 1000 + itemIndex
      })),
      createdAt: 100,
      updatedAt: 200
    }))

    const normalized = normalizeNewtabSpacesState({
      activeSpaceId: 'nonexistent',
      spaces: [
        {
          id: 'dup',
          name: '研发',
          items: [
            { id: 'first', title: 'Docs', url: 'https://docs.example.com', addedAt: 500 },
            { id: 'second', title: 'Duplicate URL', url: 'https://docs.example.com/', addedAt: 600 },
            { id: 'bad', title: 'Chrome', url: 'chrome://settings', addedAt: 700 }
          ],
          createdAt: 10,
          updatedAt: 20
        },
        ...extraSpaces
      ]
    })

    assert.equal(normalized.spaces.length, MAX_NEWTAB_SPACES)
    assert.equal(normalized.activeSpaceId, 'dup')
    assert.equal(normalized.spaces[0].items.length, 1)
    assert.equal(normalized.spaces[0].items[0].url, 'https://docs.example.com/')
    assert.equal(normalized.spaces[1].items.length, MAX_NEWTAB_SPACE_ITEMS)
    assert.equal(normalized.spaces[1].name, '场景 0')
  })

  test('creates, renames, switches, and deletes spaces while enforcing min 1 and max 6 limits', () => {
    let current = createDefaultNewtabSpacesState(1000)

    assert.equal(createNewtabSpace(current, '   ', 1100), current)
    current = createNewtabSpace(current, '  研究  ', 1200)
    assert.equal(current.spaces.length, 3)
    const researchSpace = current.spaces[2]
    assert.equal(researchSpace.name, '研究')
    assert.equal(current.activeSpaceId, researchSpace.id)

    current = renameNewtabSpace(current, researchSpace.id, '深度研究', 1300)
    assert.equal(current.spaces[2].name, '深度研究')
    assert.equal(current.spaces[2].updatedAt, 1300)
    assert.equal(renameNewtabSpace(current, researchSpace.id, '   ', 1400), current)

    current = setActiveNewtabSpace(current, 'daily')
    assert.equal(current.activeSpaceId, 'daily')
    assert.equal(setActiveNewtabSpace(current, 'missing-space'), current)

    for (let index = 0; index < MAX_NEWTAB_SPACES + 2; index += 1) {
      current = createNewtabSpace(current, `扩展 ${index}`, 2000 + index)
    }
    assert.equal(current.spaces.length, MAX_NEWTAB_SPACES)

    while (current.spaces.length > 1) {
      current = deleteNewtabSpace(current, current.activeSpaceId)
    }
    assert.equal(current.spaces.length, 1)
    const onlySpaceId = current.spaces[0].id
    assert.equal(current.activeSpaceId, onlySpaceId)
    assert.equal(deleteNewtabSpace(current, onlySpaceId), current)
  })

  test('adds single and batch items with URL deduplication, cap enforcement, and removal', () => {
    let current = createDefaultNewtabSpacesState(1000)

    current = addItemToNewtabSpace(
      current,
      'work',
      { title: 'GitHub', url: 'https://github.com/openai' },
      2000
    )
    assert.equal(current.spaces[0].items.length, 1)
    assert.equal(current.spaces[0].items[0].title, 'GitHub')

    const duplicateAttempt = addItemToNewtabSpace(
      current,
      'work',
      { title: 'GitHub Dup', url: 'https://github.com/openai' },
      2100
    )
    assert.equal(duplicateAttempt, current)

    const invalidAttempt = addItemToNewtabSpace(
      current,
      'work',
      { title: 'Internal', url: 'chrome://newtab' },
      2200
    )
    assert.equal(invalidAttempt, current)

    const batchInputs = [
      { title: 'Existing', url: 'https://github.com/openai' },
      { title: '', url: 'https://www.mdn.dev/docs' },
      { title: 'Bad JS', url: 'javascript:alert(1)' },
      ...Array.from({ length: MAX_NEWTAB_SPACE_ITEMS + 5 }, (_unused, index) => ({
        title: `Tab ${index}`,
        url: `https://tab-${index}.example.com`
      }))
    ]
    current = addItemsToNewtabSpace(current, 'work', batchInputs, 3000)
    assert.equal(current.spaces[0].items.length, MAX_NEWTAB_SPACE_ITEMS)
    assert.equal(current.spaces[0].items[1].title, 'mdn.dev')

    const firstItemId = current.spaces[0].items[0].id
    const afterRemoval = removeItemFromNewtabSpace(current, 'work', firstItemId, 4000)
    assert.equal(afterRemoval.spaces[0].items.length, MAX_NEWTAB_SPACE_ITEMS - 1)
    assert.equal(afterRemoval.spaces[0].updatedAt, 4000)
    assert.equal(removeItemFromNewtabSpace(afterRemoval, 'work', 'missing-id', 4100), afterRemoval)
  })

  test('loads and persists spaces state with chrome.storage and graceful fallbacks', async () => {
    Reflect.deleteProperty(globalThis, 'chrome')
    assert.deepEqual(await loadNewtabSpaces(), createDefaultNewtabSpacesState(0))

    const nextState = addItemToNewtabSpace(
      createDefaultNewtabSpacesState(500),
      'daily',
      { title: 'News', url: 'https://news.ycombinator.com' },
      900
    )
    assert.deepEqual(await saveNewtabSpaces(nextState), nextState)

    const store = installMockChromeStorage()
    const saved = await saveNewtabSpaces(nextState)
    assert.deepEqual(store[NEWTAB_SPACES_STORAGE_KEY], saved)
    assert.deepEqual(await loadNewtabSpaces(), saved)
    const detailedSuccess = await loadNewtabSpacesDetailed()
    assert.equal(detailedSuccess.ok, true)
    assert.deepEqual(detailedSuccess.state, saved)

    installMockChromeStorage({}, { failGet: true })
    assert.deepEqual(await loadNewtabSpaces(), createDefaultNewtabSpacesState(0))
    const detailedFailure = await loadNewtabSpacesDetailed()
    assert.equal(detailedFailure.ok, false)
    assert.ok(detailedFailure.error)
  })

  test('restores deleted space with its items and serializes concurrent transactional mutations', async () => {
    const initial = addItemToNewtabSpace(
      createDefaultNewtabSpacesState(1000),
      'daily',
      { id: 'item-news', title: 'News', url: 'https://news.example.com' },
      1100
    )
    const deletedSpace = initial.spaces[1]
    const afterDelete = deleteNewtabSpace(initial, deletedSpace.id)
    assert.equal(afterDelete.spaces.length, 1)

    const restored = restoreNewtabSpace(afterDelete, deletedSpace, 1, true)
    assert.equal(restored.spaces.length, 2)
    assert.equal(restored.activeSpaceId, deletedSpace.id)
    assert.deepEqual(restored.spaces[1].items, deletedSpace.items)
    assert.equal(restoreNewtabSpace(restored, deletedSpace, 1, true), restored)

    const store = installMockChromeStorage({
      [NEWTAB_SPACES_STORAGE_KEY]: createDefaultNewtabSpacesState(1000)
    })

    const [afterWorkAdd, afterDailyAdd] = await Promise.all([
      mutateNewtabSpaces((current) =>
        addItemToNewtabSpace(
          current,
          'work',
          { title: 'Docs', url: 'https://docs.example.com' },
          2000
        )
      ),
      mutateNewtabSpaces((current) =>
        addItemToNewtabSpace(
          current,
          'daily',
          { title: 'News', url: 'https://news.example.com' },
          2100
        )
      )
    ])

    assert.equal(afterWorkAdd.spaces[0].items.length, 1)
    assert.equal(afterDailyAdd.spaces[0].items.length, 1)
    assert.equal(afterDailyAdd.spaces[1].items.length, 1)
    assert.deepEqual(store[NEWTAB_SPACES_STORAGE_KEY], afterDailyAdd)
  })
})
