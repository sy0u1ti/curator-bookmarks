import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import './newtab-settings-policy.test.js'
import './browser-search.test.js'
import {
  NEWTAB_BACKGROUND_TYPE_OPTIONS,
  normalizeNewtabBackgroundType
} from './newtab-background-types.js'
import {
  DEFAULT_NEW_TAB_MODULE_SETTINGS,
  moveEnabledNewTabDockModule,
  moveNewTabDockModuleAcrossZone,
  moveNewTabDockModuleToZone,
  normalizeNewTabModuleSettings,
  type NewTabModuleSettingKey
} from './module-settings.js'
import { PRIVACY_SENSITIVE_MODULES } from './newtab-privacy.js'

const newtabCss = readFileSync('src/newtab/newtab.css', 'utf8')
const globalsCss = readFileSync('src/styles/globals.css', 'utf8')
const bookmarkContent = readFileSync('src/newtab/components/NewtabBookmarkContent.tsx', 'utf8')
const bookmarkFolderCard = readFileSync('src/newtab/components/NewtabBookmarkFolderCard.tsx', 'utf8')
const searchWidget = readFileSync('src/newtab/components/NewtabSearchWidget.tsx', 'utf8')
const searchWidgetClasses = readFileSync('src/newtab/components/searchWidgetClasses.ts', 'utf8')
const glassCss = readFileSync('src/newtab/glass-surface.css', 'utf8')
const glassSettings = readFileSync('src/newtab/glass-settings.ts', 'utf8')
const spacesPinnedTab = readFileSync('src/newtab/components/widgets/SpacesPinnedTab.tsx', 'utf8')
const widgetTypes = readFileSync('src/newtab/components/widgets/types.ts', 'utf8')
const bookmarkIconShell = readFileSync('src/newtab/components/BookmarkIconShell.tsx', 'utf8')
const activeFavicon = readFileSync('src/newtab/active-favicon.ts', 'utf8')
const bookmarkPreboot = readFileSync('src/newtab/newtab-bookmark-preboot.ts', 'utf8')
const newtabApp = readFileSync('src/newtab/NewtabApp.tsx', 'utf8')
const newtabMain = readFileSync('src/newtab/main.tsx', 'utf8')
const newtabStartupData = readFileSync('src/newtab/newtab-startup-data.ts', 'utf8')
const bookmarkEventStore = readFileSync('src/newtab/newtab-bookmark-events-store.ts', 'utf8')
const controller = readFileSync('src/newtab/newtab-controller.ts', 'utf8')
const settingsDrawer = readFileSync('src/newtab/components/SettingsDrawer.tsx', 'utf8')
const settingsDrawerStore = readFileSync('src/newtab/newtab-settings-drawer-store.ts', 'utf8')
const newtabBodyClasses = readFileSync('src/newtab/components/NewtabBodyClassesHost.tsx', 'utf8')
const wallpaperAdjustments = readFileSync('src/newtab/wallpaper-adjustments.ts', 'utf8')
const viteConfig = readFileSync('vite.config.ts', 'utf8')
const selectSource = readFileSync('src/ui/base/Select.tsx', 'utf8')
const instantWallpaperBoot = readFileSync('src/newtab/instant-wallpaper-boot.ts', 'utf8')
const instantWallpaper = readFileSync('src/newtab/instant-wallpaper.ts', 'utf8')
const newtabHtml = readFileSync('src/newtab/newtab.html', 'utf8')
const bookmarkTileClasses = readFileSync('src/newtab/components/bookmarkTileClasses.ts', 'utf8')
const backgroundLayer = readFileSync('src/newtab/components/NewtabBackgroundLayer.tsx', 'utf8')
const newtabButtonClasses = readFileSync('src/newtab/components/newtabButtonClass.ts', 'utf8')
const wallpaperGalleryModal = readFileSync('src/newtab/components/WallpaperGalleryModal.tsx', 'utf8')
const shortcutsModal = readFileSync('src/newtab/components/NewtabShortcutsModal.tsx', 'utf8')
const dialogGlassSurface = readFileSync('src/newtab/components/NewtabDialogGlassSurface.tsx', 'utf8')
const bookmarkMenusHost = readFileSync('src/newtab/components/BookmarkMenusHost.tsx', 'utf8')
const bookmarkPeekHost = readFileSync('src/newtab/components/NewtabBookmarkPeekHost.tsx', 'utf8')
const customBangsSection = readFileSync('src/newtab/components/CustomBangsSection.tsx', 'utf8')
const contentHost = readFileSync('src/newtab/components/NewtabContentHost.tsx', 'utf8')

assert.deepEqual(
  NEWTAB_BACKGROUND_TYPE_OPTIONS.map(([value]) => value),
  ['image', 'video', 'urls', 'color'],
  'Retired gallery and texture backgrounds must not remain selectable.'
)
for (const retiredType of ['featured', 'texture']) {
  assert.equal(
    normalizeNewtabBackgroundType(retiredType),
    'color',
    `${retiredType} must fall back to solid color so stored selections never leave an empty select.`
  )
}
assert.ok(
  settingsDrawer.includes('options={[...NEWTAB_BACKGROUND_TYPE_OPTIONS]}') &&
    !settingsDrawer.includes("['featured', '精选图库']") &&
    !settingsDrawer.includes("['texture', '纹理']"),
  'Background settings must render only the supported background choices.'
)

assert.equal(
  DEFAULT_NEW_TAB_MODULE_SETTINGS.spaces,
  false,
  'A fresh profile should start with Spaces hidden.'
)
assert.equal(
  normalizeNewTabModuleSettings(undefined).spaces,
  false,
  'Missing module settings should use the new-user default.'
)
assert.equal(
  normalizeNewTabModuleSettings({ speedDial: true }).spaces,
  true,
  'A legacy speedDial preference must migrate into Spaces.'
)
assert.equal(
  normalizeNewTabModuleSettings({ workspaces: true }).spaces,
  true,
  'A legacy stored workspace preference must migrate into Spaces.'
)
assert.equal(
  normalizeNewTabModuleSettings({ speedDial: false }).spaces,
  false,
  'An existing explicit off preference must stay off.'
)
assert.equal(
  normalizeNewTabModuleSettings({ version: 2, spaces: false, speedDial: true }).spaces,
  false,
  'An explicit v2 settings payload must not be overridden by legacy keys.'
)

const stableNewtabFontStack = '"Helix Mono", "Maple Mono CJK", "Curator Mono Fallback", "Curator CJK Fallback", "SFMono-Regular", "SF Pro Text", -apple-system, BlinkMacSystemFont, "Segoe UI Variable Text", "Segoe UI", system-ui, "PingFang SC", "Microsoft YaHei UI", "Microsoft YaHei", "Hiragino Sans GB", "Helvetica Neue", Arial, sans-serif'
const reducedTransparencyMaskRule = newtabCss.match(
  /@media \(prefers-reduced-transparency: reduce\)[\s\S]*?#newtab-wallpaper-dim\s*\{([^}]*)\}/
)?.[1] || ''
const startupReducedTransparencyMaskRule = newtabHtml.match(
  /@media \(prefers-reduced-transparency: reduce\)[\s\S]*?#newtab-wallpaper-dim\s*\{([^}]*)\}/
)?.[1] || ''
const searchSurfaceRule = newtabCss.match(/\.newtab-search\s*\{([^}]*)\}/s)?.[1] || ''
const bookmarkTileRule = newtabCss.match(/\.bookmark-tile(?:,\s*\.bookmark-tile-preview)?\s*\{([^}]*)\}/s)?.[1] || ''
const reducedTransparencyOpaqueSelectors = [globalsCss, newtabCss]
  .flatMap((source) => [...source.matchAll(/:where\(\s*([^)]*?)\s*\)\s*\{[^}]*background-color:\s*#161616\s*!important;/g)])
  .map((match) => match[1])
  .join('\n')
const unifiedGlassTokens = newtabCss.match(/:root\s*\{([^}]*)\}/s)?.[1] || ''
const activeSettingsGroupSwitch = controller.slice(
  controller.indexOf('function setActiveSettingsGroup'),
  controller.indexOf('function closeSettingsDrawer')
)

assert.ok(
  newtabHtml.includes(`--newtab-font-sans: ${stableNewtabFontStack}`) &&
    newtabCss.includes(`--newtab-font-sans: ${stableNewtabFontStack}`) &&
    bookmarkPreboot.includes(`font-family: ${stableNewtabFontStack}`) &&
    newtabHtml.includes('font-synthesis: none') &&
    newtabCss.includes('font-synthesis: none') &&
    bookmarkPreboot.includes('font-synthesis: none'),
  'Critical HTML, React New Tab, and bookmark preboot must share one stable font stack and disable synthesized faces.'
)

assert.ok(
  newtabHtml.includes('id="newtab-wallpaper-stage"') &&
    newtabHtml.includes('var(--newtab-runtime-wallpaper-image, var(--instant-wallpaper-image, none))') &&
    newtabHtml.includes('transform: translateZ(0)') &&
    backgroundLayer.includes("RUNTIME_WALLPAPER_IMAGE_PROPERTY = '--newtab-runtime-wallpaper-image'") &&
    !backgroundLayer.includes('data-transitioning="true"') &&
    !backgroundLayer.includes('IMAGE_REVEAL_MS') &&
    !newtabHtml.includes('body::before') &&
    !newtabCss.includes('.newtab-app::before') &&
    !/\.newtab-background-image\s*\{[^}]*will-change:/s.test(newtabCss),
  'Wallpaper rendering must keep one persistent first-frame layer instead of cross-fading and replacing compositor nodes after hydration.'
)

assert.ok(
  /\.newtab-background-video\s*\{[^{}]*max-width:\s*none;/s.test(newtabHtml),
  'Overscanned background videos must not be clamped to the viewport by the responsive media reset.'
)

assert.ok(
  newtabCss.includes('@media (prefers-reduced-motion: reduce)') &&
    newtabCss.includes('@media (prefers-contrast: more)') &&
    newtabCss.includes('#newtab-settings-drawer button') &&
    newtabCss.includes(':not(:disabled):not([aria-disabled="true"]):not([data-disabled]):active') &&
    /@media \(prefers-reduced-motion: reduce\)[\s\S]*?#newtab-settings-drawer \.settings-drawer-panel\[data-starting-style\][\s\S]*?transform:\s*none !important/.test(newtabCss) &&
    newtabButtonClasses.includes('transition-[background-color,border-color,color,opacity,transform]') &&
    newtabButtonClasses.includes('active:duration-[var(--ds-motion-feedback)]') &&
    newtabButtonClasses.includes('motion-reduce:active:scale-100'),
  'New Tab controls should respond on pointer-down while honoring reduced motion, mask transparency preferences, and increased contrast.'
)

assert.ok(
  !reducedTransparencyMaskRule.includes('backdrop-filter: none') &&
    !startupReducedTransparencyMaskRule.includes('backdrop-filter: none') &&
    !reducedTransparencyMaskRule.includes('background-color') &&
    !reducedTransparencyMaskRule.includes('background-image') &&
    !startupReducedTransparencyMaskRule.includes('background-color') &&
    !startupReducedTransparencyMaskRule.includes('background-image') &&
    !/@media \(prefers-contrast: more\)[\s\S]*?#newtab-startup-wallpaper-adjustments/.test(newtabHtml),
  'Explicit wallpaper blur and overlay strength must survive OS transparency preferences from startup through hydration.'
)

assert.ok(
  newtabCss.includes('--newtab-glass-bg-hero: var(--newtab-glass-bg-fill)') &&
    !newtabCss.includes('.newtab-app[data-background-media="true"]'),
  'Newtab glass surfaces should share one wallpaper-independent material instead of per-background variants.'
)

assert.ok(
  instantWallpaperBoot.includes('applyStartupAdjustments(texture ? null : targetRecord, Boolean(texture))') &&
    instantWallpaperBoot.includes('applyWallpaperAdjustments(document.documentElement, adjustments)') &&
    newtabHtml.includes('id="newtab-startup-wallpaper-adjustments-style"') &&
    newtabHtml.includes('id="newtab-wallpaper-dim"') &&
    !newtabHtml.includes('id="newtab-wallpaper-grain"') &&
    newtabHtml.includes('opacity: var(--wallpaper-dim, 0)') &&
    newtabHtml.includes('filter: var(--wallpaper-filter, none)') &&
    !newtabHtml.includes('backdrop-filter: var(--wallpaper') &&
    controller.includes('let backgroundSettingsHydrated = false') &&
    controller.includes('ready: backgroundSettingsHydrated') &&
    controller.includes('const shouldSyncBackgroundUi = backgroundSettingsHydrated && !backgroundUiAlreadyApplied') &&
    newtabApp.includes('if (!backgroundSettings.ready) return') &&
    newtabApp.includes("getElementById('newtab-wallpaper-dim')") &&
    newtabApp.includes('applyWallpaperAdjustments(document.documentElement, getEffectiveWallpaperAdjustments(backgroundSettings))'),
  'Wallpaper adjustments must keep the same DOM layers from synchronous startup through React settings hydration.'
)

assert.ok(
  instantWallpaper.includes('export function saveWallpaperAdjustmentsSnapshot') &&
    instantWallpaper.includes("WALLPAPER_ADJUSTMENTS_SNAPSHOT_KEY = 'curatorNewTabWallpaperAdjustments'") &&
    controller.includes('saveWallpaperAdjustmentsSnapshot(getEffectiveWallpaperAdjustments(settings))') &&
    instantWallpaperBoot.includes('readRecord<Record<string, unknown>>(adjustmentsSnapshotKey)') &&
    instantWallpaperBoot.includes('readRecord<Record<string, unknown>>(legacyMaskSnapshotKey)'),
  'A dedicated adjustments snapshot must be persisted for every background type so the boot script paints it on the first frame, migrating legacy mask snapshots.'
)

assert.ok(
  newtabHtml.includes('<div id="newtab-wallpaper-dim"') &&
    !newtabApp.includes('id="newtab-wallpaper-dim"') &&
    !/newtab-wallpaper-dim[^']*transition:/.test(newtabApp),
  'Wallpaper adjustment layers must be persistent non-animated HTML layers, not startup nodes replaced by React.'
)

assert.ok(
  selectSource.includes("base-select-popup t-dropdown overflow-y-auto overscroll-contain") &&
    selectSource.includes('max-h-64 min-w-[var(--anchor-width)] overflow-y-auto overscroll-contain'),
  'Long select popups should keep their height constraint and expose a wheel-scrollable overflow container.'
)

assert.ok(
  settingsDrawer.includes('data-starting-style:[transform:translateX(100%)]') &&
    settingsDrawer.includes('data-ending-style:[transform:translateX(100%)]') &&
    settingsDrawer.includes('[transform:translateX(var(--drawer-swipe-movement-x))]') &&
    !controller.includes('primeSettingsDrawerOpenTransition') &&
    !controller.includes('panel.getBoundingClientRect()'),
  'The settings drawer should use Base UI starting and ending styles instead of measuring a hidden popup.'
)

assert.ok(
  settingsDrawerStore.includes('useNewtabSettingsDrawerOpen(): boolean') &&
    settingsDrawerStore.includes('useUiViewStoreSlice(settingsDrawerStore, (view) => view.open)') &&
    newtabApp.includes('useNewtabSettingsDrawerOpen') &&
    !newtabApp.includes('useNewtabSettingsDrawerView') &&
    newtabBodyClasses.includes('useNewtabSettingsDrawerOpen') &&
    !newtabBodyClasses.includes('useNewtabSettingsDrawerView') &&
    activeSettingsGroupSwitch.includes("dispatchNewtabSettingsDrawerScrollTop('auto')") &&
    !activeSettingsGroupSwitch.includes('syncActiveSettingsGroupControls') &&
    /id="folder-candidates-panel"[\s\S]*?keepMounted=\{false\}/.test(settingsDrawer) &&
    settingsDrawer.includes('data-squircle-subtree="off"') &&
    /\.folder-candidate-card\s*\{[^}]*content-visibility:\s*auto;[^}]*contain-intrinsic-size:\s*auto 56px;/s.test(newtabCss),
  'Settings tab changes must avoid app-wide subscriptions, repeated control reconstruction, smooth scrolling, and mounted hidden candidates.'
)

assert.ok(
  ['wallpaperDim', 'wallpaperBlur'].every((field) => wallpaperAdjustments.includes(field)) &&
    !existsSync('src/newtab/background-mask-settings.ts') &&
    !existsSync('src/newtab/components/NewtabWallpaperFilterLayer.tsx') &&
    !existsSync('src/newtab/components/NewtabPaperShaderLayer.tsx') &&
    ['id="wallpaper-dim"', 'id="wallpaper-blur"'].every((id) => settingsDrawer.includes(id)) &&
    !settingsDrawer.includes('id="wallpaper-grain"') &&
    settingsDrawer.includes('背景蒙版') &&
    settingsDrawer.includes('蒙版样式') &&
    settingsDrawer.includes('WALLPAPER_MASK_STYLES.map') &&
    !newtabApp.includes('WallpaperFilterLayer'),
  'Readability presets must share the same wallpaper adjustment controls and CSS renderer.'
)

const focusRingDeclaration = newtabCss.match(/--newtab-focus-ring:[^;]+;/)?.[0] || ''
assert.ok(
  focusRingDeclaration.includes('rgba(245, 245, 247') &&
    !focusRingDeclaration.includes('71, 168, 255'),
  'Newtab focus feedback should stay inside the neutral gray-white palette.'
)

assert.ok(
  searchWidget.includes('data-panel-open') &&
    searchWidget.includes('view.panel.panelVisible && SEARCH_FORM_PANEL_OPEN_CLASS') &&
    searchWidgetClasses.includes("SEARCH_FORM_PANEL_OPEN_CLASS = 'is-panel-open'") &&
    searchWidget.includes('<BaseCollapsible.Root') &&
    searchWidget.includes('className="newtab-search-surface"') &&
    searchWidget.includes('data-squircle-subtree="off"') &&
    !searchWidgetClasses.includes('focus-within:[outline:'),
  'Search and recommendations must share one native glass surface without an extra focus frame.'
)

assert.ok(
  searchWidgetClasses.includes("SEARCH_SHELL_CLASS = 'newtab-search-shell relative mx-auto w-[var(--search-effective-width)]'") &&
    searchWidgetClasses.includes("SEARCH_FORM_CLASS = 'newtab-search group relative z-[1] flex h-[var(--search-height)] w-full") &&
    searchWidgetClasses.includes("SEARCH_PANEL_CLASS = 'newtab-search-suggestions-panel relative z-[1] grid min-w-0 w-full'") &&
    newtabCss.includes('grid-template-rows: 0fr') &&
    !searchWidgetClasses.includes('-translate-x-1/2') &&
    !/\.newtab-search-suggestions-panel:not\(\[hidden\]\)\s*\{[^}]*translate:/s.test(newtabCss),
  'Search and suggestions must share one positioned shell instead of centering through an animation-sensitive translate.'
)

assert.ok(
  searchWidgetClasses.includes('[&.active]:bg-[var(--newtab-glass-slider-fill)]') &&
    searchWidgetClasses.includes('[&.active]:shadow-[inset_0_0_0_1px_var(--newtab-glass-slider-fill)]') &&
    searchWidgetClasses.includes('[&.active:hover]:bg-[var(--newtab-glass-slider-fill)]') &&
    searchWidgetClasses.includes('[&_.newtab-search-suggestion-meta]:text-[rgba(245,245,247,0.86)]'),
  'The active search suggestion should reuse the unified 16% slider-fill token for its selected surface and outline.'
)

assert.ok(
  newtabCss.includes('background: var(--newtab-glass-surface-fill, var(--newtab-glass-bg-hero))') &&
    !searchWidget.includes('--search-bg-alpha') &&
    newtabCss.includes('.newtab-search-surface {') &&
    newtabCss.includes('background: var(--newtab-glass-surface-fill, var(--newtab-glass-bg-popup') &&
    newtabCss.includes('backdrop-filter: var(--newtab-glass-filter-popup') &&
    searchSurfaceRule.includes('background: transparent') &&
    !reducedTransparencyOpaqueSelectors.includes('.newtab-search') &&
    !reducedTransparencyOpaqueSelectors.includes('.newtab-search-suggestions-panel') &&
    !reducedTransparencyOpaqueSelectors.includes('.newtab-search-engine-menu') &&
    !newtabCss.includes('--newtab-glass-bg-fill: #161616') &&
    !globalsCss.includes('--newtab-glass-bg-fill: #161616'),
  'The primary search utility should retain the explicitly selected glass material instead of being replaced by an OS-level opaque fallback.'
)

assert.ok(
  !existsSync('src/newtab/time-settings.ts') &&
    !existsSync('src/newtab/components/ClockWidgetContent.tsx') &&
    !newtabCss.includes('.newtab-clock') &&
    !settingsDrawer.includes('settings-time-title'),
  'The retired New Tab clock and time-and-date settings must not remain.'
)

assert.ok(
  unifiedGlassTokens.includes('--newtab-glass-bg-fill: rgba(0, 0, 0, 0.13)') &&
    unifiedGlassTokens.includes('--newtab-glass-slider-fill: rgba(255, 255, 255, 0.16)') &&
    unifiedGlassTokens.includes('--newtab-glass-stroke: rgba(255, 255, 255, 0.18)') &&
    unifiedGlassTokens.includes('--newtab-glass-stroke-width: 1px') &&
    unifiedGlassTokens.includes('--newtab-glass-background-blur: 12px') &&
    unifiedGlassTokens.includes('--newtab-glass-backdrop-filter: blur(var(--newtab-glass-background-blur))') &&
    unifiedGlassTokens.includes('--newtab-glass-drop-shadow: 0 8px 24px -8px rgba(0, 0, 0, 0.24)') &&
    unifiedGlassTokens.includes('--newtab-glass-bg-popup: var(--newtab-glass-bg-fill)') &&
    unifiedGlassTokens.includes('--newtab-glass-filter-popup: var(--newtab-glass-backdrop-filter)'),
  'New Tab modules must share the light tint, adjustable 12px frost, and restrained elevation.'
)

assert.ok(
  glassSettings.includes('tint: [0, 60, 1]') &&
    !searchWidget.includes('NEWTAB_SEARCH_BACKGROUND_MIN / 100') &&
    settingsDrawer.includes('data-settings-group="glass"') &&
    settingsDrawer.includes('newtab-glass-controls') &&
    glassCss.includes('--color-ds-surface-1: var(--ds-surface-1)'),
  'Glass controls must be grouped independently, with no hidden search tint floor or opaque nested theme aliases.'
)

assert.ok(
  controller.includes('getNewtabSearchFocusIntent') &&
    controller.includes('shouldToggleSearchFocusFromPointerDown'),
  'Typing and blank-surface pointer input should focus newtab search.'
)

assert.ok(
  controller.includes('restoreBookmarkFromRecycleEntryLazy(') &&
    !controller.includes('removeRecycleEntryLazy('),
  'New Tab undo must consume the recycle entry through the shared rollback-safe restore transaction.'
)

assert.ok(
  controller.includes('chrome.storage.onChanged.addListener(handleNewTabStorageChanged)') &&
    /changes\[STORAGE_KEYS\.aiProviderSettings\][\s\S]*?newTabNaturalSearchSettingsGeneration \+= 1[\s\S]*?abortNewTabNaturalSearchRequest\(\)[\s\S]*?naturalSearchSuggestionCache\.clear\(\)[\s\S]*?naturalSearchPlanCache\.clear\(\)[\s\S]*?refreshNewTabSearchSuggestionsAfterAiSettingsChange\?\.\(\)/.test(controller),
  'Changing the AI provider or reasoning effort should invalidate New Tab requests/caches and immediately rerun visible suggestions.'
)

const newtabNaturalSearchSuggestions = controller.slice(
  controller.indexOf('function getNaturalSearchBookmarkSuggestions'),
  controller.indexOf('async function resolveNewTabNaturalSearchPlan')
)
const newtabNaturalSearchPlanResolver = controller.slice(
  controller.indexOf('async function resolveNewTabNaturalSearchPlan'),
  controller.indexOf('function getSearchSuggestionCacheEntry')
)
const newtabPlanRequestIndex = newtabNaturalSearchPlanResolver.indexOf(
  'const plan = await naturalSearchAi.requestNaturalSearchAiPlan'
)
const newtabPlanPostRequestGuardIndex = newtabNaturalSearchPlanResolver.indexOf(
  'throwIfNewTabNaturalSearchRequestStale(settingsGeneration, controller.signal)',
  newtabPlanRequestIndex
)
const newtabPlanCacheWriteIndex = newtabNaturalSearchPlanResolver.indexOf(
  'state.naturalSearchPlanCache.set(planCacheKey, plan)',
  newtabPlanRequestIndex
)
const newtabPlanErrorWriteIndex = newtabNaturalSearchPlanResolver.indexOf(
  'state.naturalSearchError = naturalSearchAi.normalizeNaturalSearchAiError(error)',
  newtabPlanRequestIndex
)
assert.ok(
  newtabPlanRequestIndex >= 0 &&
    newtabPlanPostRequestGuardIndex > newtabPlanRequestIndex &&
    newtabPlanPostRequestGuardIndex < newtabPlanCacheWriteIndex &&
    newtabNaturalSearchPlanResolver.lastIndexOf(
      'throwIfNewTabNaturalSearchRequestStale(settingsGeneration, controller.signal)',
      newtabPlanErrorWriteIndex
    ) > newtabPlanCacheWriteIndex,
  'A superseded New Tab reasoning-settings request must not commit its plan cache or error state.'
)
assert.ok(
  (newtabNaturalSearchSuggestions.match(/throwIfNewTabNaturalSearchRequestStale\(settingsGeneration\)/g) || []).length >= 2,
  'New Tab natural-search suggestions must verify the reasoning-settings generation before and after result computation.'
)
assert.ok(
  /function isNewTabNaturalSearchAbortError\(error: unknown\)[\s\S]*?name\?: unknown \}\)\.name === 'AbortError'[\s\S]*?kind\?: unknown \}\)\.kind === 'abort'/.test(controller),
  'New Tab cancellation must recognize both DOM AbortError and AiRuntimeError(kind=abort).'
)

assert.ok(
    spacesPinnedTab.includes('暂无固定入口') &&
    spacesPinnedTab.includes('设为固定入口') &&
    spacesPinnedTab.includes('data-pinned-tile-id'),
  'The consolidated Spaces pinned-entry tab should provide a compact guidance state and pinned tile hooks.'
)

assert.ok(
    newtabMain.includes("from './newtab-controller'") &&
    newtabMain.includes("from './newtab-startup-data'") &&
    newtabMain.includes('prefetchNewtabStartupData()') &&
    !newtabMain.includes("import('./newtab-controller')") &&
    newtabMain.includes('createRoot(root).render') &&
    // Data and the cached surface start in a classic script. The interactive
    // entry loads its controller without another dynamic-import waterfall.
    newtabMain.indexOf('markNewTabStartupBaseline()') < newtabMain.indexOf('createRoot(root).render') &&
    newtabMain.includes("performance.mark('newtab.domContentLoaded')") &&
    newtabMain.indexOf('createRoot(root).render') <
      newtabMain.indexOf('scheduleNewTabControllerStart()') &&
    /window\.setTimeout\(\(\) => \{\s*startNewTabController\(\)/.test(newtabMain) &&
    !newtabApp.includes('useNewtabController') &&
    newtabApp.includes('onOpenSettings()') &&
    newtabMain.indexOf('startNewTabController()') < newtabMain.indexOf('dispatchNewtabSettingsDrawerToggleRequest()') &&
    viteConfig.includes('manualChunks(id)') &&
    viteConfig.includes("id.includes('/src/newtab/content-state.ts')") &&
    viteConfig.includes("indexOf('<link rel=\"stylesheet\"')") &&
    viteConfig.includes('stylesheetLineStart') &&
    controller.includes("performance.getEntriesByName('newtab.domContentLoaded', 'mark')") &&
    controller.includes('consumeNewtabStartupData()') &&
    newtabStartupData.includes('STORAGE_KEYS.newTabBackgroundSettings') &&
    instantWallpaperBoot.includes('prefetchNewtabStartupData()') &&
    newtabStartupData.includes('prefetchStartupData(STARTUP_DATA_KEY, loadNewtabStartupData') &&
    controller.includes("from './speed-dial.js'") &&
    !controller.includes("import('./speed-dial.js')"),
  'Newtab should prefetch data before React and load its essential controller with the interactive entry.'
)

assert.ok(
  /bindBookmarkEvents\(\)\s+void refreshNewTab\(\)/.test(controller) &&
    controller.includes('const bookmarkEventVersionAtStart = bookmarkTreeEventVersion') &&
    controller.includes('bookmarkTreeEventVersion !== bookmarkEventVersionAtStart) scheduleBookmarkChangeRefresh()') &&
    controller.includes('const alreadyInTree = existingChildren.some') &&
    controller.includes('if (alreadyInSection)') &&
    controller.includes('alreadyInTree ? section.totalBookmarkCount : section.totalBookmarkCount + 1') &&
    bookmarkEventStore.includes('pendingNewtabBookmarkEvents') &&
    bookmarkEventStore.includes('dispatchPendingNewtabBookmarkEvent(actions, event)'),
  'Bookmark events must bind before hydration, trigger a reconciled refresh when startup overlaps an event, and remain idempotent when the tree already contains the change.'
)

assert.ok(
  /const \[startup, customIcons\] = await Promise\.all\(\[\s*consumeNewtabStartupData\(\)/.test(controller) &&
    controller.includes('const stored = settingsPersistence.hydrate({ ...startup.stored, ...newTabRefreshStorageChanges })') &&
    newtabStartupData.indexOf('reconcilePendingNewtabSettings()') < newtabStartupData.indexOf('.then(() => getLocalStorage') &&
    controller.includes('preloadBackgroundSettings(stored[STORAGE_KEYS.newTabBackgroundSettings])') &&
    /useLayoutEffect\(\(\) => \{\s*return scheduleNewtabBookmarkPrebootHandoff\(\{[\s\S]+?onFinish:/.test(bookmarkContent) &&
    bookmarkPreboot.includes('measureNewtabBookmarkPrebootHandoff') &&
    bookmarkContent.includes("prebootHandoffStatus !== 'ready'") &&
    /useEffect\(\(\) => \{[\s\S]+?writeNewtabBookmarkPrebootSnapshotFromView/.test(bookmarkContent),
  'The final newtab surface should wait for the saved background and keep bookmark preboot until live geometry is stable.'
)

assert.ok(
  newtabApp.includes("import('./components/SettingsDrawer')") &&
    !newtabApp.includes("from './components/SettingsDrawer'") &&
    newtabApp.includes('if (Host || !requested)') &&
    !newtabApp.includes('SETTINGS_DRAWER_IDLE_LOAD_DELAY_MS') &&
    controller.includes('requestNewtabSettingsDrawer()'),
  'The settings drawer should load on request, including requests from keyboard commands and folder actions.'
)

assert.ok(
  newtabApp.includes("import('./components/NewtabDeferredHosts')") &&
    !newtabApp.includes("from './components/BookmarkMenusHost'") &&
    !newtabApp.includes("from './components/NewtabDeleteToastHost'") &&
    !newtabApp.includes("from './components/NewtabDragLayerHost'") &&
    newtabApp.includes('<DeferredNewtabHosts />'),
  'Closed menus, drag ghosts, and delete toast should stay outside the first-paint bundle.'
)

const autoCenteredLayoutReadyAssignments = [
  ...controller.matchAll(/layoutReady:\s*([^,\r\n]+)/g)
].map((match) => match[1]?.trim())
assert.ok(
  autoCenteredLayoutReadyAssignments.includes('!settings.autoVerticalCenter || cachedAutoOffsetY !== null') &&
    controller.includes('return `${AUTO_SEARCH_OFFSET_CACHE_KEY}:${window.innerWidth}x${window.innerHeight}`'),
  'Auto-centered search should trust a viewport-keyed cached offset for first paint instead of hiding behind the measurement gate.'
)
assert.ok(
  controller.includes('const AUTO_SEARCH_LAYOUT_STABLE_FRAME_COUNT = 0'),
  'Auto-centered search should reveal after the first current-layout measurement instead of waiting through extra frames.'
)
assert.ok(
  controller.includes("const AUTO_SEARCH_LAYOUT_PENDING_ATTRIBUTE = 'data-newtab-search-layout-pending'") &&
    controller.includes('getRevealedAutoSearchShell() === null && readCachedAutoSearchOffsetYValue() === null') &&
    controller.includes('scheduleAutoSearchLayoutReveal()') &&
    newtabCss.includes('html[data-newtab-search-layout-pending] .newtab-search-slot'),
  'The document should keep only uncached auto-centered search hidden until the measured shell state has reached the DOM.'
)
const autoCenterSlotTransition = newtabCss.match(
  /\.newtab-search-slot\[data-search-auto-vertical-center="true"\]\s*\{([^}]*)\}/
)?.[1] || ''
assert.ok(
  !autoCenterSlotTransition.includes('opacity') &&
    !autoCenterSlotTransition.includes('margin'),
  'Auto-centered search must reveal at final opacity and must not animate its offset; either transition produces a visible startup flash or wandering measurements.'
)
assert.ok(
  controller.includes('nodes.slot === lastMeasuredSearchSlot') &&
    controller.includes('settledVerticalCenterContent !== primaryContent'),
  'Search layout must re-measure only for a new slot element and only after the vertically centered content block has painted once.'
)

assert.ok(
  !newtabCss.includes('--newtab-wallpaper-focus-duration') &&
    !newtabHtml.includes('transition: opacity 280ms') &&
    !newtabCss.includes('.newtab-background-image[data-transitioning="true"]'),
  'The persistent wallpaper source must not run an opacity handoff underneath backdrop-filter surfaces.'
)

assert.ok(
  bookmarkPreboot.includes('line-break: strict;') &&
    bookmarkPreboot.includes('text-spacing-trim: trim-start;') &&
    bookmarkPreboot.includes('text-autospace: normal;') &&
    bookmarkPreboot.includes('hanging-punctuation: allow-end;') &&
    bookmarkPreboot.includes('roundPrebootLength'),
  'The bookmark preboot snapshot must match live shell CJK typography and keep sub-pixel geometry so the handoff does not shift text.'
)

assert.ok(
  bookmarkPreboot.includes('areNewtabBookmarkIconCornersAligned(prebootTile, liveTile)') &&
    bookmarkPreboot.includes('prebootStyle.borderRadius === liveStyle.borderRadius') &&
    bookmarkPreboot.includes("prebootStyle.getPropertyValue('corner-shape') === liveStyle.getPropertyValue('corner-shape')") &&
    !bookmarkPreboot.includes('content.clipPaths'),
  'The bookmark snapshot and live icon must share native corners before the handoff, without cached clipping paths.'
)

assert.ok(
  !bookmarkIconShell.includes('squircle-engine') &&
    !bookmarkIconShell.includes('applySquircleClipBeforePaint') &&
    !bookmarkIconShell.includes('ResizeObserver') &&
    !bookmarkPreboot.includes('.style.clipPath'),
  'Icon corners must paint immediately in CSS without measuring or scheduling a second contour.'
)

const cachedAutoOffsetWrites = [...controller.matchAll(/writeCachedAutoSearchOffsetY\(/g)].length
assert.ok(
  controller.includes('writeCachedAutoSearchOffsetY(view.shell.offsetY)') &&
    cachedAutoOffsetWrites === 2,
  'The first-paint offset cache should only record DOM-confirmed positions (single write in the reveal path plus its definition).'
)

assert.ok(
  !newtabHtml.includes('newtab-glass-booting') &&
    !newtabCss.includes('html.newtab-glass-booting :where(') &&
    !newtabCss.includes('will-change: backdrop-filter') &&
    !newtabCss.includes('newtab-utility-module-enter') &&
    !/\.newtab-search-slot\[data-search-auto-vertical-center="true"\]\s*\{[^}]*transition:\s*opacity/s.test(newtabCss) &&
    !newtabApp.includes("STARTUP_GLASS_BOOT_CLASS = 'newtab-glass-booting'") &&
    !newtabApp.includes('STARTUP_GLASS_SURFACE_SELECTOR'),
  'First-viewport glass must mount at final opacity without adding and later removing per-surface compositor hints.'
)

assert.ok(
  !bookmarkTileClasses.includes('backdrop-filter:blur') &&
    !spacesPinnedTab.includes('backdrop-filter:blur') &&
    bookmarkTileRule.includes('-webkit-backdrop-filter: var(--newtab-glass-filter)') &&
    bookmarkTileRule.includes('backdrop-filter: var(--newtab-glass-filter)'),
  'Bookmark cards should use the unified glass blur in their resting state instead of appearing only translucent.'
)

assert.ok(
  bookmarkTileClasses.includes("const BOOKMARK_TILE_PREVIEW_INITIALIZING_CLASS = '[--bookmark-tile-transition:none]'") &&
    !/\.bookmark-tile\s*\{[^}]*--bookmark-tile-transition\s*:/s.test(newtabCss),
  'Bookmark drag commits must be able to disable transform transitions without a later .bookmark-tile rule overriding the drag-state custom property.'
)

assert.ok(
  viteConfig.includes('NEWTAB_BOOKMARK_PREBOOT_ROUTE') &&
    viteConfig.includes('NEWTAB_BOOKMARK_PREBOOT_ENTRY') &&
    viteConfig.includes('removeCrossWorldNewtabModulePreloads(transformedHtml)') &&
    viteConfig.includes('NEWTAB_MODULE_PRELOAD_TAG_PATTERN') &&
    viteConfig.includes('`    <script src="${INSTANT_WALLPAPER_BOOT_ROUTE}"></script>\\n  </head>`') &&
    viteConfig.includes('`<body>\\n    <script src="${NEWTAB_BOOKMARK_PREBOOT_ROUTE}"></script>`'),
  'Newtab should discard cross-world module preloads, restore the wallpaper synchronously, then install its stable bookmark snapshot before the React root is parsed.'
)

assert.ok(
  bookmarkContent.includes('writeNewtabBookmarkPrebootSnapshotFromView') &&
    bookmarkContent.includes('hideNewtabBookmarkPreboot('),
  'Live bookmark content should hand off from the snapshot and keep an icon fallback until favicons load.'
)

assert.ok(
  bookmarkIconShell.includes('onLoad=') &&
    bookmarkIconShell.includes('data-favicon-ready') &&
    bookmarkIconShell.includes('data-[favicon-ready=true]:opacity-100') &&
    bookmarkIconShell.includes('data-[favicon-ready=true]:opacity-0') &&
    !bookmarkIconShell.includes('BOOKMARK_FALLBACK_HIDDEN_CLASS'),
  'A loaded favicon should hide its fallback through a state selector that wins the CSS cascade.'
)

assert.ok(
  bookmarkPreboot.includes('markNewtabFaviconReady(image.src)') &&
    bookmarkIconShell.includes('isNewtabFaviconReady(favicon.src)') &&
    bookmarkIconShell.includes('markNewtabFaviconReady(favicon.src)'),
  'The preboot snapshot should transfer favicon readiness to the live bookmark icon without showing the fallback again.'
)

assert.ok(
  activeFavicon.includes("'/favicon.ico'") &&
    activeFavicon.includes("'/apple-touch-icon.png'") &&
    activeFavicon.includes('matchesChromeDefaultFavicon') &&
    bookmarkIconShell.includes('resolveActiveFaviconForChromeSource') &&
    bookmarkIconShell.includes('clearActiveFaviconSource'),
  'When the browser favicon database has no icon, the bookmark icon must actively read the site icon instead of staying on the default placeholder.'
)

assert.ok(
  controller.includes('getActiveFaviconSource(url)') &&
    controller.includes('loadActiveFaviconStore()') &&
    controller.includes('clearActiveFaviconSource(String(bookmark.url') &&
    spacesPinnedTab.includes('buildWidgetBookmarkFavicon(item.url') &&
    widgetTypes.includes('pageUrl,') &&
    controller.includes('pageUrl: url'),
  'The bookmark controller must prefer cached active site icons and refresh them with the icon refresh action.'
)

const backgroundMaskStyles = newtabHtml.match(/<style id="newtab-startup-wallpaper-adjustments-style">([\s\S]*?)<\/style>/)?.[1] || ''
assert.ok(
  backgroundMaskStyles &&
    !/\b(?:transition|animation)\s*:/.test(backgroundMaskStyles) &&
    !backgroundMaskStyles.includes('backdrop-filter:'),
  'Persistent wallpaper adjustments must not animate or rebuild its compositor layer during startup.'
)

assert.ok(
  newtabCss.includes('@media (max-height: 800px)') &&
    newtabCss.includes('@media (max-height: 680px)') &&
    newtabCss.includes('@media (max-width: 520px) and (max-height: 800px)'),
  'Newtab should adapt density for short desktop viewports.'
)

const bookmarkHoverRule = newtabCss.match(
  /\.bookmark-tile:not\(\.curator-motion-disabled\):not\(\.dragging\):hover\s*\{([^}]*)\}/s
)?.[1] || ''
const bookmarkFocusRule = newtabCss.match(/\.bookmark-tile:focus-visible[^{]*\{([^}]*)\}/s)?.[1] || ''
const bookmarkSectionVisibilityToggle = /\.bookmark-folder-section:(?:hover|focus-within)[^{]*\{[^}]*content-visibility\s*:/s

assert.ok(
  !bookmarkContent.includes('content-visibility:auto') &&
    !bookmarkContent.includes('contain-intrinsic-size') &&
    !bookmarkSectionVisibilityToggle.test(newtabCss),
  'Bookmark sections must not use content-visibility/contain-intrinsic-size: the placeholder height collapses on the frame after paint and reflows the whole page, deforming cards. Incremental chunk rendering is the virtualization layer.'
)

assert.ok(
  bookmarkHoverRule.includes('top: var(--newtab-bookmark-hover-lift)') &&
    bookmarkHoverRule.includes('--newtab-bookmark-current-shadow: var(--newtab-bookmark-hover-shadow)') &&
    !bookmarkHoverRule.replace(/-?\bbackdrop-filter:/g, '').includes('filter:') &&
    newtabCss.includes('.bookmark-tile:not(.curator-motion-disabled):not(.dragging):hover::before'),
  'Bookmark hover should use the Lumno-inspired lift, layered shadow, and glass-tinted overlay; only backdrop-filter is allowed (a clip-path-clipped drop-shadow filter is not).'
)

assert.ok(
  !bookmarkHoverRule.includes('transform:') &&
    bookmarkTileClasses.includes('top_var(--bookmark-hover-duration,var(--ds-motion-feedback))') &&
    !/\.bookmark-tile[^{}]* \.bookmark-title\s*\{[^}]*will-change:/s.test(newtabCss),
  'The small bookmark hover lift must use relative positioning, not a transform or a separate glyph layer that re-snaps text at fractional DPI.'
)

const bookmarkIconHoverRule = newtabCss.match(
  /\.bookmark-tile:not\(\.curator-motion-disabled\):not\(\.dragging\):hover :is\(\.bookmark-icon-shell, \.bookmark-folder-card-icon\)\s*\{([^}]*)\}/s
)?.[1] || ''

assert.ok(
  /--newtab-bookmark-hover-lift:\s*-?\d+px;/.test(newtabCss) &&
    bookmarkIconShell.includes('round(nearest,calc(var(--icon-shell-size)_*_0.16),1px)') &&
    bookmarkPreboot.includes('round(nearest, calc(var(--icon-shell-size) * 0.16), 1px)') &&
    !bookmarkIconShell.includes('var(--icon-shell-size)*0.68') &&
    !bookmarkPreboot.includes('var(--icon-shell-size) * 0.68') &&
    bookmarkIconHoverRule.includes('box-shadow: inset ') &&
    !bookmarkIconHoverRule.includes('0 5px 10px'),
  'Bookmark hover lift and favicon insets must stay on integer pixels with a flush inset icon shell so icons never stretch or detach during hover.'
)

assert.ok(
  !bookmarkTileClasses.includes('--bookmark-card-rgb') &&
    !spacesPinnedTab.includes('--bookmark-card-rgb') &&
    !bookmarkIconShell.includes('--bookmark-card-rgb') &&
    !bookmarkPreboot.includes('--bookmark-card-rgb') &&
    !newtabCss.includes('--bookmark-card-rgb') &&
    !controller.includes('newTabFaviconAccentCache') &&
    !controller.includes('getHostnameAccentColor') &&
    !controller.includes('getCachedFaviconAccentCssRgb'),
  'New Tab bookmark and pinned-entry cards should use one neutral glass treatment without website-derived theme colors.'
)

assert.ok(
  bookmarkContent.includes("state.browseMode === 'navigation'") &&
    bookmarkContent.includes('BookmarkNavigationView') &&
    bookmarkContent.includes('BookmarkFolderCard') &&
    controller.includes('createBookmarkNavigationModule') &&
    controller.includes("browseMode === 'navigation'"),
  'The bookmark surface must dispatch between the expanded (grouped) and navigation (flat + folder cards) browse modes.'
)

assert.ok(
  /function BookmarkFolderCard[\s\S]+?getBookmarkTileClass\(/.test(bookmarkFolderCard),
  'Navigation-mode folder cards must reuse the shared glass bookmark tile treatment for a unified look.'
)

assert.ok(
  bookmarkContent.includes("state.browseMode === 'navigation'") &&
    bookmarkContent.includes('clearNewtabBookmarkPrebootSnapshot()') &&
    controller.includes('clearNewtabBookmarkPrebootSnapshot()'),
  'Navigation mode must not persist an expanded-grid preboot snapshot, and switching modes must clear it so a refresh does not replay a stale structure.'
)

assert.ok(
  !bookmarkIconShell.includes('filter:blur') &&
    bookmarkIconShell.includes('var(--icon-swap-dur)') &&
    bookmarkIconShell.includes('data-[favicon-ready=true]:[transform:scale(1)]'),
  'Bookmark favicons should cross-fade on compositor properties without a per-card blur rasterization.'
)

assert.ok(
  bookmarkPreboot.includes('image.complete') &&
    bookmarkPreboot.includes('image.naturalWidth') &&
    bookmarkPreboot.includes('queueMicrotask(revealImageIfDecoded)'),
  'Cached preboot favicons should commit before the first painted refresh frame instead of cross-fading from fallback content.'
)

assert.ok(
  bookmarkFocusRule.includes('transform: none') &&
    newtabCss.includes('.bookmark-tile:focus-visible::before') &&
    newtabCss.includes('--newtab-bookmark-focus-inset') &&
    glassCss.includes(':is(.bookmark-tile, .newtab-quick-link).newtab-glass:focus-visible') &&
    newtabCss.includes('.bookmark-tile:not(.curator-motion-disabled):not(.dragging):active :is(.bookmark-icon-shell, .bookmark-folder-card-icon)'),
  'Bookmark keyboard focus should use an unclipped inset treatment without moving the card.'
)

assert.ok(
  newtabApp.includes('z-[10015]') &&
    settingsDrawer.includes('z-[10020]') &&
    wallpaperGalleryModal.includes('z-[10100]') &&
    !wallpaperGalleryModal.includes('z-[220]') &&
    shortcutsModal.includes('z-[10100]') &&
    !shortcutsModal.includes('z-[220]') &&
    /\.newtab-delete-toast\s*\{[\s\S]*?z-index:\s*10200;/.test(newtabCss),
  'New Tab overlay z-index hierarchy must layer backdrop (10015) -> settings drawer (10020) -> modals (10100) -> delete/notice toast (10200).'
)

assert.ok(
  shortcutsModal.includes('bg-black/45') &&
    !shortcutsModal.includes('backdrop-blur') &&
    shortcutsModal.includes('NewtabDialogGlassSurface') &&
    bookmarkMenusHost.includes('NewtabDialogGlassSurface') &&
    bookmarkPeekHost.includes('NewtabDialogGlassSurface') &&
    dialogGlassSurface.includes('NewtabGlassSurface') &&
    !shortcutsModal.includes('bg-ds-surface-1/90') &&
    !shortcutsModal.includes('点击空白处或按 Esc 关闭') &&
    !wallpaperGalleryModal.includes('点击应用 · Esc 关闭') &&
    customBangsSection.includes('rounded-ds-xs border border-ds-border-subtle bg-ds-surface-1') &&
    !contentHost.includes('newtab-privacy-shield-card') &&
    newtabApp.includes('newtab-privacy-exit-pill'),
  'New Tab modals and privacy shield must obey the single-lens glass, concentric radius, and Razor contracts.'
)

assert.ok(
  controller.includes('function getActiveCustomSearchBangs()') &&
    controller.includes('getNewtabPrivacyMode() ? [] : state.customSearchBangs') &&
    controller.includes('hasBlockingNewtabOverlay') &&
    controller.includes('closeWallpaperGalleryModal()') &&
    controller.includes('restoreFocusElement(returnFocusElement)') &&
    controller.includes('sharedBookmarks') &&
    /<LazyNewtabSpacesModule[\s\S]*?bookmarks=\{dock\?\.spaceBookmarks \?\? sharedBookmarks\}/.test(contentHost) &&
    /<LazyNewtabDigestModule[\s\S]*?bookmarks=\{dock\?\.digestBookmarks \?\? sharedBookmarks\}/.test(contentHost) &&
    /<LazyNewtabRssModule\s+bookmarks=\{sharedBookmarks\}/.test(contentHost) &&
    /<LazyNewtabRemindersModule\s+bookmarks=\{sharedBookmarks\}/.test(contentHost) &&
    controller.includes("publishNewTabNotice('随机切换壁纸失败'"),
  'New Tab controller must isolate custom bangs in privacy mode, centralize overlay blocking and Escape focus restore, share one bookmark snapshot to bookmark-aware dock widgets, and surface random wallpaper errors.'
)

{
  const sensitiveToggleCommands: Array<[string, NewTabModuleSettingKey]> = [
    ['toggle-notes-widget', 'notes'],
    ['toggle-focus-widget', 'focus'],
    ['toggle-countdown-widget', 'countdown'],
    ['toggle-rss-widget', 'rss'],
    ['toggle-reminders-widget', 'reminders'],
    ['toggle-quote-widget', 'quote'],
    ['toggle-calculator-widget', 'calculator'],
    ['toggle-digest-widget', 'digest'],
    ['toggle-spaces-widget', 'spaces'],
    ['toggle-weather-widget', 'weather']
  ]
  for (const [commandId, moduleKey] of sensitiveToggleCommands) {
    assert.equal(
      PRIVACY_SENSITIVE_MODULES.has(moduleKey),
      true,
      `${moduleKey} must be in PRIVACY_SENSITIVE_MODULES`
    )
    const commandBlockPattern = new RegExp(`id:\\s*'${commandId}'[\\s\\S]{0,400}?privacySensitive:\\s*true`)
    assert.ok(
      commandBlockPattern.test(controller),
      `Command ${commandId} must set privacySensitive: true`
    )
  }
}

{
  const initialSettings = normalizeNewTabModuleSettings({
    notes: true,
    focus: true,
    rss: true
  })
  const movedUpOrder = moveEnabledNewTabDockModule(initialSettings, 'notes', 'up')
  assert.equal(movedUpOrder.length, DEFAULT_NEW_TAB_MODULE_SETTINGS.order.length)
  assert.ok(
    movedUpOrder.indexOf('notes') < movedUpOrder.indexOf('focus'),
    'Moving an enabled dock widget up must swap past disabled widgets to precede the previous enabled dock widget.'
  )
  const movedBackOrder = moveEnabledNewTabDockModule(
    { ...initialSettings, order: movedUpOrder },
    'notes',
    'down'
  )
  assert.ok(
    movedBackOrder.indexOf('notes') > movedBackOrder.indexOf('focus'),
    'Moving an enabled dock widget down must swap it after the next enabled dock widget.'
  )
  assert.deepEqual(
    moveEnabledNewTabDockModule(initialSettings, 'rss', 'up'),
    initialSettings.order,
    'Moving the first enabled dock widget up must be a no-op.'
  )
  const movedAcross = moveNewTabDockModuleAcrossZone(initialSettings, 'notes', 'down')
  assert.equal(movedAcross.changed, true)
  assert.equal(movedAcross.targetZone, 'footer')
  const movedExplicit = moveNewTabDockModuleToZone(initialSettings, 'focus', 'above', 0)
  assert.equal(movedExplicit.placement.focus, 'above')
  assert.ok(
    settingsDrawer.includes('data-module-zone-group') &&
      settingsDrawer.includes('dispatchNewtabModuleZoneChange') &&
      contentHost.includes('handleWidgetCardPointerDown') &&
      controller.includes('configureNewtabWidgetDragHost'),
    'SettingsDrawer must expose per-widget zone selectors and NewtabContentHost must wire direct long-press widget dragging.'
  )
}

console.log('newtab UI contract tests passed')
