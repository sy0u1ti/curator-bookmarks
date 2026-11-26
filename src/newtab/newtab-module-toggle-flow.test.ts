import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { STORAGE_KEYS } from '../shared/constants.js'
import {
  DEFAULT_NEW_TAB_MODULE_SETTINGS,
  DEFAULT_NEW_TAB_MODULE_SIZE,
  NEW_TAB_DOCK_MODULE_KEYS,
  NEW_TAB_MODULE_SETTING_KEYS,
  buildNewTabModuleSettingRows,
  deriveInitialSubTabHintsFromRawModuleSettings,
  getNewTabUtilityModulesSignature,
  getVisibleNewTabDockKeysByZone,
  getVisibleNewTabModules,
  hasVisibleNewTabDockModules,
  moveEnabledNewTabDockModule,
  moveNewTabDockModuleAcrossZone,
  moveNewTabDockModuleToZone,
  normalizeNewTabModuleSettings,
  setNewTabModuleSize,
  type NewTabDockModuleSettingKey,
  type NewTabModuleSettingKey,
  type NewTabModuleSettings
} from './module-settings.js'
import {
  getNextWidgetSize,
  resolveWidgetSizeFromWidthRatio
} from './newtab-widget-layout.js'
import { getBlockCenteredSearchOffsetY, getFlowCenteredSearchOffsetY, getVerticalCenterCollisionOffset } from './content-state.js'
import {
  resolveWidgetDropIndexInZone,
  resolveWidgetDropZone,
  type WidgetDropZoneRects,
  type WidgetSiblingGeometry
} from './newtab-widget-drag.js'
import {
  notifyNewtabContentLayoutResize,
  subscribeNewtabContentLayoutResize
} from './newtab-content-store.js'
import {
  dispatchNewtabModuleSettingToggle,
  dispatchNewtabModuleSettingsView,
  registerNewtabModuleSettingsActions
} from './newtab-module-settings-store.js'
import {
  createNewtabSettingsPersistence,
  reconcilePendingNewtabSettings,
  type NewtabSettingsStoragePort
} from './newtab-settings-persistence.js'

const EXPECTED_ALL_MODULE_KEYS: readonly NewTabModuleSettingKey[] = [
  'clock',
  'spaces',
  'digest',
  'reminders',
  'rss',
  'focus',
  'countdown',
  'worldClock',
  'weather',
  'notes',
  'calculator',
  'quote'
]

const TIME_AND_FOCUS_KEYS: readonly NewTabModuleSettingKey[] = [
  'clock',
  'worldClock',
  'focus',
  'countdown',
  'weather'
]

const DOCK_MODULE_SHOW_PROP_BY_KEY: Record<NewTabDockModuleSettingKey, string> = {
  spaces: 'showSpaces',
  digest: 'showDigest',
  reminders: 'showReminders',
  rss: 'showRss',
  focus: 'showFocus',
  countdown: 'showCountdown',
  worldClock: 'showWorldClock',
  weather: 'showWeather',
  notes: 'showNotes',
  calculator: 'showCalculator',
  quote: 'showQuote'
}

function createModuleStorageFixture(initialData: Record<string, unknown> = {}) {
  const data: Record<string, unknown> = structuredClone(initialData)
  const listeners = new Set<
    (changes: Record<string, chrome.storage.StorageChange>, areaName: string) => void
  >()
  let queue: Promise<unknown> = Promise.resolve()

  const storage: NewtabSettingsStoragePort = {
    get: async (keys) =>
      Object.fromEntries(
        (keys || Object.keys(data))
          .filter((storageKey) => Object.hasOwn(data, storageKey))
          .map((storageKey) => [storageKey, structuredClone(data[storageKey])])
      ),
    set: async (values) => {
      const changes: Record<string, chrome.storage.StorageChange> = {}
      for (const [storageKey, nextValue] of Object.entries(values)) {
        changes[storageKey] = {
          oldValue: structuredClone(data[storageKey]),
          newValue: structuredClone(nextValue)
        }
        data[storageKey] = structuredClone(nextValue)
      }
      for (const listener of [...listeners]) {
        listener(changes, 'local')
      }
    },
    remove: async (keys) => {
      const changes: Record<string, chrome.storage.StorageChange> = {}
      for (const storageKey of keys) {
        if (!Object.hasOwn(data, storageKey)) {
          continue
        }
        changes[storageKey] = { oldValue: structuredClone(data[storageKey]) }
        delete data[storageKey]
      }
      if (Object.keys(changes).length) {
        for (const listener of [...listeners]) {
          listener(changes, 'local')
        }
      }
    },
    keys: async () => Object.keys(data),
    transaction: (task) => {
      const run = queue.then(() => task(storage))
      queue = run.then(() => {}, () => {})
      return run
    }
  }

  const connectTab = () => {
    let moduleSettings: NewTabModuleSettings = { ...DEFAULT_NEW_TAB_MODULE_SETTINGS }
    const syncedEvents: NewTabModuleSettings[] = []
    const persistence = createNewtabSettingsPersistence({
      storage,
      normalize: (storageKey, rawValue) =>
        storageKey === STORAGE_KEYS.newTabModuleSettings
          ? { ...normalizeNewTabModuleSettings(rawValue) }
          : {},
      onChange: (storageKey, nextValue) => {
        if (storageKey !== STORAGE_KEYS.newTabModuleSettings) {
          return
        }
        moduleSettings = normalizeNewTabModuleSettings(nextValue)
        syncedEvents.push(moduleSettings)
      }
    })
    const listener = (
      changes: Record<string, chrome.storage.StorageChange>,
      areaName: string
    ) => {
      persistence.handleStorageChanges(changes, areaName)
    }
    listeners.add(listener)

    return {
      getSettings: () => moduleSettings,
      syncedEvents,
      hydrate: async () => {
        await reconcilePendingNewtabSettings(storage)
        const stored = await storage.get([STORAGE_KEYS.newTabModuleSettings])
        const hydrated = persistence.hydrate(stored)
        moduleSettings = normalizeNewTabModuleSettings(
          hydrated[STORAGE_KEYS.newTabModuleSettings]
        )
        return moduleSettings
      },
      toggle: async (moduleKey: NewTabModuleSettingKey, enabled: boolean) => {
        moduleSettings = normalizeNewTabModuleSettings({
          ...moduleSettings,
          [moduleKey]: enabled
        })
        await persistence.save({
          [STORAGE_KEYS.newTabModuleSettings]: moduleSettings
        })
      },
      stageAndFlushOnExit: (moduleKey: NewTabModuleSettingKey, enabled: boolean) => {
        moduleSettings = normalizeNewTabModuleSettings({
          ...moduleSettings,
          [moduleKey]: enabled
        })
        persistence.stage({
          [STORAGE_KEYS.newTabModuleSettings]: moduleSettings
        })
        persistence.flushOnExit()
      },
      disconnect: () => {
        listeners.delete(listener)
      }
    }
  }

  return { data, storage, connectTab }
}

test('all 12 v2 module keys are registered, defaulted off, and drive dock/utility layout signatures', () => {
  assert.equal(NEW_TAB_MODULE_SETTING_KEYS.length, 12)
  assert.equal(NEW_TAB_DOCK_MODULE_KEYS.length, 11)
  assert.deepEqual(
    [...NEW_TAB_MODULE_SETTING_KEYS].sort(),
    [...EXPECTED_ALL_MODULE_KEYS].sort()
  )

  const defaultRows = buildNewTabModuleSettingRows(undefined)
  assert.equal(defaultRows.length, 12)
  for (const row of defaultRows) {
    assert.equal(row.enabled, false, `Module ${row.key} must default to off`)
  }
  assert.equal(hasVisibleNewTabDockModules(DEFAULT_NEW_TAB_MODULE_SETTINGS), false)

  const baselineSignature = getNewTabUtilityModulesSignature(DEFAULT_NEW_TAB_MODULE_SETTINGS)
  const clockOnlySettings = normalizeNewTabModuleSettings({
    ...DEFAULT_NEW_TAB_MODULE_SETTINGS,
    clock: true
  })
  assert.equal(hasVisibleNewTabDockModules(clockOnlySettings), false)
  assert.notEqual(
    getNewTabUtilityModulesSignature(clockOnlySettings),
    baselineSignature,
    'Enabling clock must invalidate the shell signature'
  )

  for (const dockKey of NEW_TAB_DOCK_MODULE_KEYS) {
    const enabledSettings = normalizeNewTabModuleSettings({
      ...DEFAULT_NEW_TAB_MODULE_SETTINGS,
      [dockKey]: true
    })
    assert.equal(
      hasVisibleNewTabDockModules(enabledSettings),
      true,
      `Dock module ${dockKey} must activate widgets-dock`
    )
    const enabledSignature = getNewTabUtilityModulesSignature(enabledSettings)
    assert.notEqual(
      enabledSignature,
      baselineSignature,
      `Enabling dock module ${dockKey} must invalidate the shell signature`
    )
    const disabledSettings = normalizeNewTabModuleSettings({
      ...enabledSettings,
      [dockKey]: false
    })
    assert.equal(
      getNewTabUtilityModulesSignature(disabledSettings),
      baselineSignature,
      `Disabling dock module ${dockKey} must restore the baseline shell signature`
    )
  }

  const reversedOrderSignature = getNewTabUtilityModulesSignature({
    ...DEFAULT_NEW_TAB_MODULE_SETTINGS,
    order: [...DEFAULT_NEW_TAB_MODULE_SETTINGS.order].reverse()
  })
  assert.notEqual(
    reversedOrderSignature,
    baselineSignature,
    'Changing module order must invalidate the shell signature'
  )

  const movedZoneSignature = getNewTabUtilityModulesSignature({
    ...DEFAULT_NEW_TAB_MODULE_SETTINGS,
    placement: {
      ...DEFAULT_NEW_TAB_MODULE_SETTINGS.placement,
      notes: 'above'
    }
  })
  assert.notEqual(
    movedZoneSignature,
    baselineSignature,
    'Changing dock module placement zone must invalidate the shell signature'
  )
})

test('v1 module settings migrate cleanly into v2 consolidated modules and sub-tab hints', () => {
  const fromSpeedDial = normalizeNewTabModuleSettings({ speedDial: true })
  assert.equal(fromSpeedDial.version, 2)
  assert.equal(fromSpeedDial.spaces, true)
  assert.deepEqual(deriveInitialSubTabHintsFromRawModuleSettings({ speedDial: true }), {
    spaces: '__pinned__'
  })

  const fromReadLater = normalizeNewTabModuleSettings({ readLater: true })
  assert.equal(fromReadLater.spaces, true)
  assert.deepEqual(deriveInitialSubTabHintsFromRawModuleSettings({ readLater: true }), {
    spaces: '__read_later__'
  })

  const fromInboxAndSnippets = normalizeNewTabModuleSettings({
    inboxGlance: true,
    snippets: true,
    habits: true
  })
  assert.equal(fromInboxAndSnippets.digest, true)
  assert.equal(fromInboxAndSnippets.notes, true)
  assert.equal(fromInboxAndSnippets.focus, true)
  assert.deepEqual(
    deriveInitialSubTabHintsFromRawModuleSettings({
      inboxGlance: true,
      snippets: true,
      habits: true
    }),
    {
      digest: 'inbox',
      notes: 'snippets',
      focus: 'habits'
    }
  )

  const fromFrequent = normalizeNewTabModuleSettings({ frequentSites: true })
  assert.equal(fromFrequent.digest, true)
  assert.deepEqual(deriveInitialSubTabHintsFromRawModuleSettings({ frequentSites: true }), {
    digest: 'frequent'
  })

  const explicitV2 = normalizeNewTabModuleSettings({
    version: 2,
    spaces: false,
    speedDial: true,
    readLater: true
  })
  assert.equal(explicitV2.spaces, false)
  assert.deepEqual(
    deriveInitialSubTabHintsFromRawModuleSettings({
      version: 2,
      speedDial: true
    }),
    {}
  )
})

test('zone placement, cross-zone moves, and widget drag geometry resolve deterministically', () => {
  const initial = normalizeNewTabModuleSettings({
    spaces: true,
    notes: true,
    focus: true,
    quote: true
  })
  assert.deepEqual(getVisibleNewTabDockKeysByZone(initial), {
    above: [],
    below: ['spaces', 'focus', 'notes'],
    footer: ['quote']
  })

  const movedUp = moveEnabledNewTabDockModule(initial, 'notes', 'up')
  assert.deepEqual(
    getVisibleNewTabDockKeysByZone({ ...initial, order: movedUp }).below,
    ['spaces', 'notes', 'focus']
  )

  const movedToAbove = moveNewTabDockModuleToZone(initial, 'notes', 'above', 0)
  assert.deepEqual(getVisibleNewTabDockKeysByZone({ ...initial, ...movedToAbove }), {
    above: ['notes'],
    below: ['spaces', 'focus'],
    footer: ['quote']
  })

  const acrossUp = moveNewTabDockModuleAcrossZone(initial, 'quote', 'up')
  assert.equal(acrossUp.changed, true)
  assert.equal(acrossUp.targetZone, 'below')
  assert.deepEqual(getVisibleNewTabDockKeysByZone({ ...initial, ...acrossUp }), {
    above: [],
    below: ['spaces', 'focus', 'notes', 'quote'],
    footer: []
  })

  const zoneRects: WidgetDropZoneRects = {
    above: { top: 80, bottom: 200, left: 0, right: 1000, width: 1000, height: 120 },
    primary: { top: 220, bottom: 520, left: 0, right: 1000, width: 1000, height: 300 },
    below: { top: 540, bottom: 780, left: 0, right: 1000, width: 1000, height: 240 },
    footer: { top: 860, bottom: 940, left: 140, right: 860, width: 720, height: 80 }
  }
  assert.equal(resolveWidgetDropZone(120, 'below', zoneRects), 'above')
  assert.equal(resolveWidgetDropZone(640, 'above', zoneRects), 'below')
  assert.equal(resolveWidgetDropZone(900, 'below', zoneRects), 'footer')
  assert.equal(resolveWidgetDropZone(40, 'below', zoneRects), 'above')
  assert.equal(resolveWidgetDropZone(980, 'below', zoneRects), 'footer')

  const siblings: WidgetSiblingGeometry[] = [
    { key: 'spaces', orderIndex: 0, rect: { top: 540, bottom: 700, left: 0, right: 480, width: 480, height: 160 } },
    { key: 'focus', orderIndex: 1, rect: { top: 540, bottom: 700, left: 500, right: 980, width: 480, height: 160 } },
    { key: 'notes', orderIndex: 2, rect: { top: 720, bottom: 880, left: 0, right: 480, width: 480, height: 160 } }
  ]
  assert.equal(resolveWidgetDropIndexInZone(100, 500, siblings, 2), 0)
  assert.equal(resolveWidgetDropIndexInZone(120, 620, siblings, -1), 0)
  assert.equal(resolveWidgetDropIndexInZone(420, 620, siblings, -1), 1)
  assert.equal(resolveWidgetDropIndexInZone(820, 620, siblings, -1), 2)
  assert.equal(resolveWidgetDropIndexInZone(400, 800, siblings, -1), 3)
  assert.equal(resolveWidgetDropIndexInZone(200, 930, siblings, 0), 3)
})

test('toggling all 5 time-and-focus widgets sequentially updates shell signature, persists across reloads, and syncs across tabs', async () => {
  const fixture = createModuleStorageFixture()
  const primaryTab = fixture.connectTab()
  const secondaryTab = fixture.connectTab()
  await primaryTab.hydrate()
  await secondaryTab.hydrate()

  let lastShellSignature = getNewTabUtilityModulesSignature(primaryTab.getSettings())
  const seenSignatures = new Set<string>([lastShellSignature])
  let shellRebuildCount = 0

  const unregister = registerNewtabModuleSettingsActions({
    onToggle: (moduleKey, enabled) => {
      void primaryTab.toggle(moduleKey, enabled)
      const nextSettings = primaryTab.getSettings()
      const nextSignature = getNewTabUtilityModulesSignature(nextSettings)
      if (nextSignature !== lastShellSignature) {
        shellRebuildCount += 1
        lastShellSignature = nextSignature
      }
      dispatchNewtabModuleSettingsView({
        rows: buildNewTabModuleSettingRows(nextSettings)
      })
    }
  })

  try {
    for (const moduleKey of TIME_AND_FOCUS_KEYS) {
      dispatchNewtabModuleSettingToggle(moduleKey, true)
      const nextSignature = getNewTabUtilityModulesSignature(primaryTab.getSettings())
      assert.equal(seenSignatures.has(nextSignature), false)
      seenSignatures.add(nextSignature)
    }
    await new Promise((resolve) => setTimeout(resolve, 0))
    assert.equal(shellRebuildCount, TIME_AND_FOCUS_KEYS.length)

    for (const moduleKey of TIME_AND_FOCUS_KEYS) {
      assert.equal(primaryTab.getSettings()[moduleKey], true)
      assert.equal(secondaryTab.getSettings()[moduleKey], true)
    }
    assert.equal(hasVisibleNewTabDockModules(primaryTab.getSettings()), true)

    const reloadedTab = fixture.connectTab()
    const reloadedSettings = await reloadedTab.hydrate()
    for (const moduleKey of TIME_AND_FOCUS_KEYS) {
      assert.equal(
        reloadedSettings[moduleKey],
        true,
        `Reloaded tab must preserve enabled state for ${moduleKey}`
      )
    }

    for (const moduleKey of TIME_AND_FOCUS_KEYS) {
      dispatchNewtabModuleSettingToggle(moduleKey, false)
    }
    await new Promise((resolve) => setTimeout(resolve, 0))
    assert.equal(shellRebuildCount, TIME_AND_FOCUS_KEYS.length * 2)
    assert.equal(hasVisibleNewTabDockModules(primaryTab.getSettings()), false)
    assert.deepEqual(getVisibleNewTabModules(primaryTab.getSettings()), [])

    const reloadedAfterDisable = fixture.connectTab()
    const reloadedOffSettings = await reloadedAfterDisable.hydrate()
    assert.deepEqual(getVisibleNewTabModules(reloadedOffSettings), [])

    reloadedTab.disconnect()
    reloadedAfterDisable.disconnect()
  } finally {
    unregister()
    primaryTab.disconnect()
    secondaryTab.disconnect()
  }
})

test('all 12 switches survive immediate exit recovery and reload hydration', async () => {
  const fixture = createModuleStorageFixture()
  const tab = fixture.connectTab()
  await tab.hydrate()

  for (const moduleKey of EXPECTED_ALL_MODULE_KEYS) {
    await tab.toggle(moduleKey, true)
  }

  const persistedTab = fixture.connectTab()
  const hydratedAllOn = await persistedTab.hydrate()
  for (const moduleKey of EXPECTED_ALL_MODULE_KEYS) {
    assert.equal(hydratedAllOn[moduleKey], true, `Expected ${moduleKey} to persist as enabled`)
  }

  tab.stageAndFlushOnExit('weather', false)
  const recoveredTab = fixture.connectTab()
  const recoveredSettings = await recoveredTab.hydrate()
  assert.equal(recoveredSettings.weather, false)
  assert.equal(recoveredSettings.clock, true)
  assert.equal(recoveredSettings.worldClock, true)

  tab.disconnect()
  persistedTab.disconnect()
  recoveredTab.disconnect()
})

test('cold v1 module settings do not resurrect consolidated modules after disable + immediate exit', async () => {
  const fixture = createModuleStorageFixture({
    [STORAGE_KEYS.newTabModuleSettings]: {
      readLater: true,
      speedDial: true,
      snippets: true,
      habits: true,
      inboxGlance: true
    }
  })
  const tab = fixture.connectTab()
  const hydrated = await tab.hydrate()
  assert.equal(hydrated.spaces, true)
  assert.equal(hydrated.notes, true)
  assert.equal(hydrated.focus, true)
  assert.equal(hydrated.digest, true)

  // Disable consolidated modules and exit immediately before any prior v2 write
  tab.stageAndFlushOnExit('spaces', false)
  tab.stageAndFlushOnExit('notes', false)
  tab.stageAndFlushOnExit('focus', false)

  const reopenedTab = fixture.connectTab()
  const recovered = await reopenedTab.hydrate()
  assert.equal(recovered.version, 2)
  assert.equal(recovered.spaces, false, 'Disabled spaces must not resurrect from legacy v1 readLater/speedDial keys')
  assert.equal(recovered.notes, false, 'Disabled notes must not resurrect from legacy v1 snippets key')
  assert.equal(recovered.focus, false, 'Disabled focus must not resurrect from legacy v1 habits key')
  assert.equal(recovered.digest, true, 'Untouched migrated digest module must remain enabled')

  tab.disconnect()
  reopenedTab.disconnect()
})

test('layout resize notifications and vertical-center collision math keep bookmarks clear of widgets', () => {
  let notificationCount = 0
  const unsubscribe = subscribeNewtabContentLayoutResize(() => {
    notificationCount += 1
  })
  notifyNewtabContentLayoutResize()
  notifyNewtabContentLayoutResize()
  assert.equal(notificationCount, 2)
  unsubscribe()
  notifyNewtabContentLayoutResize()
  assert.equal(notificationCount, 2)

  const collisionOffset = getVerticalCenterCollisionOffset({
    utilityBottom: 620,
    contentTop: 280
  })
  assert.ok(collisionOffset >= 352)
})

test('custom widget sizes normalize, snap, invalidate shell signature, and never shrink the primary bookmarks slot', () => {
  const normalized = normalizeNewTabModuleSettings({
    version: 2,
    spaces: true,
    reminders: true,
    size: {
      spaces: 'lg',
      reminders: 'full',
      rss: 'invalid-size'
    }
  })
  assert.equal(normalized.size.spaces, 'lg')
  assert.equal(normalized.size.reminders, 'full')
  assert.equal(normalized.size.rss, DEFAULT_NEW_TAB_MODULE_SIZE.rss)

  const resized = normalizeNewTabModuleSettings({
    ...normalized,
    size: setNewTabModuleSize(normalized, 'spaces', 'sm')
  })
  assert.equal(resized.size.spaces, 'sm')
  assert.notEqual(
    getNewTabUtilityModulesSignature(normalized),
    getNewTabUtilityModulesSignature(resized),
    'Changing widget size must invalidate the shell signature'
  )

  const rows = buildNewTabModuleSettingRows(resized)
  const spacesRow = rows.find((row) => row.key === 'spaces')
  const clockRow = rows.find((row) => row.key === 'clock')
  assert.equal(spacesRow?.size, 'sm')
  assert.equal(clockRow?.size, undefined)

  assert.equal(resolveWidgetSizeFromWidthRatio(0.33), 'sm')
  assert.equal(resolveWidgetSizeFromWidthRatio(0.5), 'md')
  assert.equal(resolveWidgetSizeFromWidthRatio(0.68), 'lg')
  assert.equal(resolveWidgetSizeFromWidthRatio(0.95), 'full')
  assert.equal(getNextWidgetSize('sm', 1), 'md')
  assert.equal(getNextWidgetSize('full', 1), 'sm')
  assert.equal(getNextWidgetSize('sm', -1), 'full')

  const layoutClasses = readFileSync('src/newtab/components/newtabLayoutClasses.ts', 'utf8')
  const contentHost = readFileSync('src/newtab/components/NewtabContentHost.tsx', 'utf8')
  assert.ok(
    layoutClasses.includes("const NEWTAB_PRIMARY_SLOT_FLOW_CLASS = 'shrink-0'") &&
      !layoutClasses.includes("const NEWTAB_PRIMARY_SLOT_BASE_CLASS = 'newtab-primary-slot grid min-h-0"),
    'Primary bookmarks slot in normal flow must never use min-h-0 with flex-shrink collapse'
  )
  assert.ok(
    contentHost.includes('!hasVisibleBelowWidgets &&') &&
      contentHost.includes('!hasVisibleFooterWidgets') &&
      !/const effectiveIconVerticalCenter =[\s\S]*?dragUi\.widgetDragging/.test(contentHost.slice(0, contentHost.indexOf('const flowVerticalCenter'))),
    'Absolute vertical-center positioning must disable whenever below or footer widgets are visible'
  )
})

test('controller, settings drawer, and content host wire all 12 v2 module toggles, zones, and drag reordering end-to-end', () => {
  const settingsDrawer = readFileSync('src/newtab/components/SettingsDrawer.tsx', 'utf8')
  const controller = readFileSync('src/newtab/newtab-controller.ts', 'utf8')
  const contentHost = readFileSync('src/newtab/components/NewtabContentHost.tsx', 'utf8')

  for (const moduleKey of EXPECTED_ALL_MODULE_KEYS) {
    assert.ok(
      settingsDrawer.includes(`'${moduleKey}'`),
      `SettingsDrawer must list module switch '${moduleKey}'`
    )
  }

  for (const [dockKey, showProp] of Object.entries(DOCK_MODULE_SHOW_PROP_BY_KEY)) {
    assert.ok(
      controller.includes(`${showProp}: state.moduleSettings.${dockKey}`),
      `newtab-controller must forward ${showProp} for ${dockKey}`
    )
    assert.ok(
      contentHost.includes(`extended.${showProp}`),
      `NewtabContentHost must read extended.${showProp} for ${dockKey}`
    )
    assert.ok(
      contentHost.includes(`case '${dockKey}':`),
      `NewtabContentHost must render case '${dockKey}'`
    )
  }

  assert.ok(
    settingsDrawer.includes('data-module-zone-group') &&
      settingsDrawer.includes('dispatchNewtabModuleZoneChange') &&
      settingsDrawer.includes('data-module-size-group') &&
      settingsDrawer.includes('dispatchNewtabModuleSizeChange') &&
      contentHost.includes('data-widget-resize-handle'),
    'SettingsDrawer and NewtabContentHost must expose per-widget zone and custom size controls wired end-to-end'
  )

  assert.ok(
    /function getNewTabShellSignature\(\): string[\s\S]*?state\.utilitySettingsHydrated[\s\S]*?getNewTabUtilityModulesSignature\(state\.moduleSettings\)/.test(
      controller
    ),
    'getNewTabShellSignature must track utilitySettingsHydrated and utility/dock module settings so bookmark fast-path never drops module toggles'
  )
  assert.ok(
    controller.includes('syncRenderedWidgetsDockProps()') &&
      controller.includes('hasVisibleNewTabDockModules(state.moduleSettings)') &&
      controller.includes('subscribeNewtabContentLayoutResize(scheduleAdaptiveNewTabLayoutUpdate)') &&
      controller.includes('invalidateNewTabLayoutStartupCaches()'),
    'newtab-controller must sync dock props on fast-path, use unified dock visibility check, subscribe to utility resize events, and invalidate startup layout caches on toggle'
  )
  assert.ok(
    !controller.includes('newtab-speed-dial-store') &&
      !controller.includes('dispatchNewtabSpeedDialView') &&
      !controller.includes('NewtabSpeedDialPanel') &&
      !contentHost.includes('NewtabSpeedDialPanel'),
    'Dead v1 SpeedDial panel, store, and drag plumbing must stay completely removed after consolidation into Spaces'
  )
  assert.ok(
    controller.includes('const rawStoredModuleSettings =') &&
      controller.includes('deriveInitialSubTabHintsFromRawModuleSettings(rawStoredModuleSettings)') &&
      controller.indexOf('const rawStoredModuleSettings =') < controller.indexOf('settingsPersistence.hydrate('),
    'newtab-controller must derive v1 sub-tab migration hints before settingsPersistence.hydrate() normalizes storage to v2'
  )
  assert.ok(
    contentHost.includes('useUtilityModuleResizeObserver') &&
      contentHost.includes('EmptyWidgetZoneDropOverlay') &&
      contentHost.includes('data-widget-uniform-height="true"') &&
      contentHost.includes('WidgetZoneSection') &&
      contentHost.includes('notifyNewtabContentLayoutResize()') &&
      contentHost.includes("module.kind === 'clock'") &&
      contentHost.includes('handleWidgetCardPointerDown') &&
      controller.includes('configureNewtabWidgetDragHost') &&
      controller.includes('...(setting.size ? { size: setting.size } : {})') &&
      controller.includes('if (getNewtabDragUiView().widgetDragging)'),
    'NewtabContentHost and newtab-controller must wire uniform-height zones, zero-reflow drag overlays, drag layout freeze, size view-model forwarding, and resize observation'
  )
})

test('closed-form search auto-vertical-centering stays centered with below/footer or above widgets without feedback drift', () => {
  const flowCentered = getFlowCenteredSearchOffsetY({
    baseSearchTop: 46,
    availableTop: 46,
    baseFreeSpace: 215,
    minOffsetY: -34,
    maxOffsetY: 240
  })
  assert.equal(flowCentered, 72)

  const flowOverflow = getFlowCenteredSearchOffsetY({
    baseSearchTop: 46,
    availableTop: 46,
    baseFreeSpace: 0,
    minOffsetY: -34,
    maxOffsetY: 240
  })
  assert.equal(flowOverflow, 0)

  const blockFits = getBlockCenteredSearchOffsetY({
    baseSearchTop: 46,
    blockHeight: 200,
    availableTop: 46,
    availableBottom: 366,
    minOffsetY: -34,
    maxOffsetY: 240
  })
  assert.equal(blockFits, 60)

  const blockTight = getBlockCenteredSearchOffsetY({
    baseSearchTop: 46,
    blockHeight: 300,
    availableTop: 46,
    availableBottom: 280,
    minOffsetY: -34,
    maxOffsetY: 240
  })
  assert.equal(blockTight, 0)

  const settingsAfterResize = normalizeNewTabModuleSettings({
    ...DEFAULT_NEW_TAB_MODULE_SETTINGS,
    spaces: true,
    size: setNewTabModuleSize(DEFAULT_NEW_TAB_MODULE_SETTINGS, 'spaces', 'lg')
  })
  const rowsResized = buildNewTabModuleSettingRows(settingsAfterResize)
  const spacesRowLg = rowsResized.find((row) => row.key === 'spaces')
  assert.equal(spacesRowLg?.size, 'lg')

  const settingsBackToDefault = normalizeNewTabModuleSettings({
    ...settingsAfterResize,
    size: setNewTabModuleSize(settingsAfterResize, 'spaces', DEFAULT_NEW_TAB_MODULE_SIZE.spaces)
  })
  const rowsDefault = buildNewTabModuleSettingRows(settingsBackToDefault)
  const spacesRowDefault = rowsDefault.find((row) => row.key === 'spaces')
  assert.equal(spacesRowDefault?.size, DEFAULT_NEW_TAB_MODULE_SIZE.spaces)
})
