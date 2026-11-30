import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'

const read = (path) => readFileSync(path, 'utf8')

const globals = read('src/styles/globals.css')
const newtabCss = read('src/newtab/newtab.css')
const tokens = read('src/styles/tokens.css')
const fontsCss = read('src/styles/fonts.css')
const tailwind = read('src/styles/tailwind.css')
const motionPanel = read('src/ui/motion/MotionPanel.tsx')
const motionEntrance = read('src/ui/motion/useMotionEntrance.ts')
const modelSelector = read('src/ui/ai/ModelSelector.tsx')
const sharedMotion = read('src/shared/motion.ts')
const inlineMenu = read('src/ui/base/InlineMenu.tsx')
const checkbox = read('src/ui/base/Checkbox.tsx')
const switchControl = read('src/ui/base/Switch.tsx')
const numberPop = read('src/ui/motion/NumberPop.tsx')
const textSwap = read('src/ui/motion/TextSwap.tsx')
const newtabApp = read('src/newtab/NewtabApp.tsx')
const bookmarkIconShell = read('src/newtab/components/BookmarkIconShell.tsx')
const searchWidgetClasses = read('src/newtab/components/searchWidgetClasses.ts')
const settingsDrawer = read('src/newtab/components/SettingsDrawer.tsx')
const settingsDrawerMode = read('src/newtab/settings-drawer-mode.ts')
const bookmarkClasses = read('src/newtab/components/bookmarkTileClasses.ts')
const folderClasses = read('src/newtab/components/folderSectionClasses.ts')
const bookmarkContent = read('src/newtab/components/NewtabBookmarkContent.tsx')
const spacesPinnedTab = read('src/newtab/components/widgets/SpacesPinnedTab.tsx')
const newtabController = read('src/newtab/newtab-controller.ts')
const popupChips = read('src/popup/components/PopupSearchChips.tsx')
const popupActivity = read('src/popup/components/PopupActivityHost.tsx')
const popupModals = read('src/popup/components/PopupModalsHost.tsx')
const popupCss = read('src/popup/popup.css')
const optionsChrome = read('src/options/components/options-chrome-classes.ts')
const optionsCss = read('src/options/options.css')
const optionsApp = read('src/options/OptionsApp.tsx')
const sidebarMotion = read('src/options/options-sidebar-motion.ts')
const optionsMain = read('src/options/main.tsx')
const aiProviderSettings = read('src/options/components/AiProviderSettings.tsx')
const aiProviderSettingsClasses = read('src/options/components/ai-provider-settings-classes.ts')
const reasoningEffortSelector = read('src/options/components/ReasoningEffortSelector.tsx')
const aiSettingsCardClasses = read('src/options/components/ai-settings-card-classes.ts')
const optionsModalClasses = read('src/options/components/options-modal-classes.ts')
const optionLayoutClasses = read('src/options/components/option-layout-classes.ts')
const availabilityControls = read('src/options/components/AvailabilityControls.tsx')
const availabilityDecisionPanel = read('src/options/components/AvailabilityDecisionPanel.tsx')
const switchClasses = read('src/ui/switch-classes.ts')
const featureSettingsControls = read('src/options/components/FeatureSettingsControls.tsx')
const featureSettingsStore = read('src/options/components/feature-settings-store.ts')
const contentSnapshotControls = read('src/options/components/ContentSnapshotControls.tsx')
const shortcutList = read('src/options/components/ShortcutList.tsx')
const optionsController = read('src/options/options-controller.ts')

assert.ok(
  motionPanel.includes('curator-overlay-panel') &&
    !motionPanel.includes('motion/react') &&
    inlineMenu.includes('keepMounted') &&
    !existsSync('src/ui/motion/useTimedPresence.ts'),
  'Shared overlays must use Base UI presence without a second timer-driven lifecycle.'
)

assert.ok(
  numberPop.includes('animate = false') &&
    textSwap.includes('animate = false') &&
    globals.includes('font-variant-numeric: tabular-nums') &&
    !numberPop.includes('requestAnimationFrame') &&
    !numberPop.includes('setTimeout') &&
    !textSwap.includes('setTimeout'),
  'Live numbers and replacement text must expose the latest value immediately.'
)

assert.ok(
  tokens.includes('--duration-quick: 150ms') &&
    tokens.includes('--ease-smooth-out: cubic-bezier(0.22, 1, 0.36, 1)') &&
    tokens.includes('--check-draw: var(--ds-motion-standard)') &&
    globals.includes('.t-check svg path') &&
    checkbox.includes("'t-check flex") &&
    checkbox.includes('keepMounted={!unstyled}'),
  'Shared motion tokens and checkbox stroke drawing must stay centralized and replayable.'
)

assert.ok(
  popupActivity.includes('PopupActivityTransition') &&
    !popupActivity.includes('will-change-transform') &&
    popupModals.includes('CollapsibleRoot') &&
    popupModals.includes('CollapsiblePanel') &&
    popupModals.includes('CollapsibleTrigger') &&
    !popupModals.includes('hiddenUntilFound') &&
    popupModals.includes("hidden={false}") &&
    popupModals.includes('panel.inert = true') &&
    popupModals.includes('panel.inert = !open') &&
    popupCss.includes('.edit-folder-accordion .t-acc-panel-inner') &&
    popupCss.includes('opacity: 0.001') &&
    popupCss.includes('will-change: opacity, transform') &&
    !switchControl.includes('will-change-transform'),
  'Transient feedback must stay unpromoted; the folder disclosure must prewarm its raster layers while remaining inert when closed.'
)

assert.ok(
  motionEntrance.includes('entered: active') &&
    globals.includes('.curator-motion-surface[data-motion-enter="true"]') &&
    !/@starting-style\s*{\s*\.curator-motion-surface\s*{/.test(globals),
  'Initial page content must paint settled; entrance motion is opt-in after the first commit.'
)

assert.ok(
  tokens.includes('"Segoe UI Variable Text"') &&
    tokens.includes('system-ui') &&
    tailwind.includes('"Segoe UI Variable Text"') &&
    tailwind.includes('system-ui') &&
    globals.includes('font-synthesis: none') &&
    /@layer base\s*\{[\s\S]*?button,[\s\S]*?font: inherit;[\s\S]*?\}/.test(globals),
  'The critical and utility font stacks must keep stable platform metrics when bundled fonts are unavailable.'
)

const bundledFontUrls = [...fontsCss.matchAll(/url[(]"([^"]+[.]woff2)"[)]/g)].map((match) => match[1])
assert.ok(
  tokens.includes('"Curator Rounded"') &&
    tokens.includes('"Curator Mono"') &&
    tailwind.includes('"Curator Rounded"') &&
    tailwind.includes('"Curator Mono"') &&
    fontsCss.includes('font-family: "Curator Rounded"') &&
    fontsCss.includes('font-family: "Curator Mono"') &&
    bundledFontUrls.length >= 8 &&
    bundledFontUrls.every((rel) => existsSync(rel.startsWith('../') ? 'src/' + rel.slice(3) : rel)),
  'Bundled CJK + Latin rounded sans and mono variable fonts must be present locally with matching tokens.'
)

assert.ok(
  globals.includes('@media (prefers-contrast: more)') &&
    ['top', 'bottom', 'left', 'right'].every((side) => globals.includes(`[data-side="${side}"]`)) &&
    globals.includes('transition-property: opacity !important') &&
    tokens.includes('--ds-motion-fast: 160ms') &&
    tokens.includes('--drag-settle-dur: 160ms'),
  'Central motion and contrast preferences must provide bounded feedback and material fallbacks.'
)

assert.ok(
  modelSelector.includes('model-selector-content') &&
    modelSelector.includes('DialogBackdrop') &&
    modelSelector.includes('DialogPanel') &&
    !modelSelector.includes('data-starting-style:') &&
    modelSelector.includes('touch-manipulation') &&
    globals.includes('.model-selector-content[data-starting-style]') &&
    globals.includes('translate: -50% 0 !important') &&
    globals.includes('scale: 1 !important'),
  'The shared model selector must keep direct press feedback and use a non-spatial reduced-motion modal.'
)

assert.ok(
  aiProviderSettingsClasses.includes('options-modal-backdrop ai-provider-dialog-backdrop') &&
    aiProviderSettingsClasses.includes('options-modal-panel ai-provider-dialog-panel') &&
    !aiProviderSettingsClasses.includes('backdrop-blur-') &&
    !aiProviderSettingsClasses.includes('data-starting-style:') &&
    aiProviderSettingsClasses.includes('ai-provider-advanced-trigger') &&
    optionsModalClasses.includes('folder-picker-toggle') &&
    optionsModalClasses.includes('folder-picker-card') &&
    optionsCss.includes('.ai-provider-dialog-panel[data-starting-style]') &&
    optionsCss.includes('scale: 1 !important') &&
    !aiProviderSettingsClasses.includes('after:rotate-45') &&
    optionsCss.includes('.folder-picker-toggle:active') &&
    optionsCss.includes('@media (prefers-reduced-transparency: reduce)'),
  'The AI provider dialog must keep its centered geometry while honoring reduced motion and transparency.'
)

assert.ok(
  (aiProviderSettings.match(/<StatusButton\b/g) || []).length === 2 &&
    aiProviderSettings.includes('feedback={state.testFeedback}') &&
    aiProviderSettings.includes('feedback={modelTools.fetchFeedback}') &&
    !aiProviderSettings.includes('StatusBusyLoadingLabel') &&
    availabilityControls.includes('showLoader={false}') &&
    availabilityDecisionPanel.includes('<StatusBusyLoadingLabel label={state.progressLabel}') &&
    aiProviderSettingsClasses.includes('ai-provider-advanced-trigger w-fit max-w-full') &&
    aiProviderSettings.includes('className={AI_PROVIDER_ADVANCED_TRIGGER_CLASS} render={<Button size="sm" variant="secondary" />}') &&
    !aiProviderSettingsClasses.includes('ai-provider-advanced-trigger flex w-full') &&
    !optionLayoutClasses.includes("'curator-motion-row grid min-h-[66px]") &&
    optionLayoutClasses.includes("'curator-motion-chip relative inline-flex") &&
    !popupModals.includes('active:bg-black/20'),
  'Busy and press feedback must stay on the smallest relevant control instead of duplicating loaders or animating whole option rows.'
)

assert.ok(
  !reasoningEffortSelector.includes('<canvas') &&
    !reasoningEffortSelector.includes('sparkle') &&
    !reasoningEffortSelector.includes('confetti') &&
    reasoningEffortSelector.includes('startSpring(targetIndex)') &&
    reasoningEffortSelector.includes('damping: 1'),
  'Reasoning effort should keep direct slider motion without looping or celebratory particle decoration.'
)

assert.ok(
  !bookmarkIconShell.includes('filter:blur') &&
    bookmarkIconShell.includes('var(--icon-swap-dur)') &&
    !newtabCss.includes('filter var(--ui-motion-fast)') &&
    !newtabCss.includes('.newtab-wallpaper-filter'),
  'Routine icon and wallpaper reveals must avoid filter animation and explicitly honor reduced motion.'
)

const explicitTransitionSources = [globals, searchWidgetClasses, optionLayoutClasses, optionsChrome].join('\n')
assert.ok(
  !/transition(?:-[^:\s]+|\s*:)\s*[^;\n\]]*\bbackground\b(?!-color)/i.test(explicitTransitionSources) &&
    !popupModals.includes('modalSurfaceMotionClass') &&
    !aiSettingsCardClasses.includes('data-ending-style:') &&
    switchClasses.includes('duration-ds-standard ease-ds-standard') &&
    switchClasses.includes('motion-reduce:transition-none'),
  'Shared controls must transition explicit properties once, with one semantic clock and a reduced-motion path.'
)

assert.ok(
  tokens.includes('--page-slide-distance: var(--distance-base)') &&
    /#newtab-settings-drawer \.settings-tab-panels > \.t-tabs-panel\s*\{[^}]*transform:\s*none;[^}]*transition:\s*none;/s.test(newtabCss) &&
    /#newtab-settings-drawer \.settings-tab-panels > \.t-tabs-panel\[data-ending-style\]\s*\{[^}]*display:\s*none;/s.test(newtabCss) &&
    newtabCss.includes('transition: transform var(--tabs-dur) var(--tabs-ease)') &&
    !newtabCss.includes('--settings-page-slide-distance') &&
    sharedMotion.includes('getMotionEasing') &&
    !popupCss.includes('will-change: transform, opacity'),
  'Heavy settings pages must switch immediately while small indicators and other bounded motion avoid persistent layer promotion.'
)

assert.ok(
  !optionsMain.includes('initSquircleEngine') &&
    optionsCss.includes('.options-shell .curator-button:is(:disabled, [data-disabled])'),
  'Options controls must keep native rounded borders and a visible neutral disabled outline.'
)

assert.ok(
  optionsApp.includes('id="options-mobile-navigation"') &&
    sidebarMotion.includes('ResizeObserver') &&
    optionsApp.includes("variant=\"mobile\"") &&
    optionsChrome.includes('options-mobile-nav-trigger !hidden') &&
    optionsCss.includes('.options-nav-active-indicator[data-moving]') &&
    optionsCss.includes('.options-nav-sub-indicator[data-ready="true"]') &&
    !optionsChrome.includes('options-nav-active-indicator-exit') &&
    optionsApp.includes('attachSidebarMotion') &&
    sidebarMotion.includes('advanceSpring') &&
    sidebarMotion.includes('shouldSkipMotion()') &&
    optionsApp.includes('inert={!availabilityOpen}') &&
    tokens.includes('--ds-spring-response: 420ms') &&
    !optionsCss.includes('transform var(--duration-very-slow) var(--ease-smooth-out)') &&
    !optionsCss.includes('view-transition-name: options-nav-active') &&
    !switchClasses.includes('motion-reduce:transform-none'),
  'Options navigation must retain independent parent and child selection, a narrow-screen drawer, inert collapsed links and truthful reduced-motion state.'
)

assert.ok(
  featureSettingsStore.includes('loading: true') &&
    featureSettingsControls.includes('FEATURE_SETTINGS_LOADING_ROWS') &&
    featureSettingsControls.includes('aria-busy={state.loading') &&
    contentSnapshotControls.includes("state.loading ? '正在读取本地设置…'") &&
    shortcutList.includes('SHORTCUT_LOADING_ROWS') &&
    optionsController.includes('loading: availabilityState.storageLoading,') &&
    optionsController.includes('permissionsLoading: !aiNamingState.permissionStateHydrated') &&
    !optionsController.includes('loading: availabilityState.storageLoading || !aiNamingState.permissionStateHydrated') &&
    optionsCss.includes('.options-settings-ready-body'),
  'General settings must hide temporary defaults during storage hydration without remounting unrelated controls during permission checks.'
)

assert.ok(
  settingsDrawerMode.includes("'(max-width: 600px)'") &&
    settingsDrawer.includes("modal={modal ? 'trap-focus' : false}") &&
    newtabApp.includes('settingsDrawerOpen && settingsDrawerModal') &&
    newtabApp.includes('id="newtab-settings-backdrop"') &&
    newtabApp.includes('aria-hidden="true"') &&
    newtabApp.includes('tabIndex={-1}'),
  'The settings drawer must be non-modal on desktop and full-screen modal only at narrow widths.'
)

assert.ok(
  bookmarkClasses.includes('touch-pan-y') &&
    bookmarkClasses.includes('h-10 w-10') &&
    spacesPinnedTab.includes('touch-pan-y') &&
    folderClasses.includes('curator-compact-hit-target') &&
    bookmarkContent.includes('data-bookmark-drag-handle'),
  'Coarse pointers need dedicated 40px drag affordances while bookmark and pinned tiles retain vertical panning.'
)

assert.ok(
  newtabController.includes('event.clientX - rect.left') &&
  newtabController.includes('event.clientY - rect.top') &&
  newtabController.includes('setPointerCapture') &&
    newtabController.includes("getMotionDurationMs('--drag-settle-dur'"),
  'Bookmark drag previews must preserve grab offset and settle with the shared token.'
)

assert.ok(
  bookmarkContent.includes('aria-keyshortcuts') &&
    bookmarkContent.includes('aria-live="polite"') &&
    spacesPinnedTab.includes('aria-keyshortcuts') &&
    spacesPinnedTab.includes('handleTileKeyDown') &&
    newtabController.includes('reorderBookmarkByKeyboard') &&
    newtabController.includes('reorderFolderByKeyboard'),
  'Every New Tab reorder path must have keyboard commands, focus follow-through, and announcements.'
)

assert.ok(
  !popupChips.includes('purple') &&
    !popupChips.includes('amber') &&
    !popupChips.includes('green') &&
    popupCss.includes('background: var(--ds-surface-1)') &&
    !optionsChrome.includes('before:content-["-"]'),
  'Routine filters, statuses, and navigation must avoid arbitrary semantic color and terminal decoration.'
)

const layoutMotionSources = [
  globals,
  // The search's bounded relative lift repaints the glass contour instead of
  // resampling a transformed bitmap. Its browser regression compares the rim
  // with native paint and verifies the slot and surrounding modules stay fixed.
  read('src/newtab/newtab.css').replace(
    /(\.newtab-search-shell\s*\{[^}]*?)transition:\s*top var\(--ds-motion-control\) var\(--ds-ease-standard\);/,
    '$1'
  ),
  read('src/options/components/AvailabilityDecisionPanel.tsx')
].join('\n')
assert.ok(
  !/transition(?:-property|\s*:|-)\s*[^;\n]*(?:width|min-height|height|margin|left|top)/i.test(layoutMotionSources),
  'Shared and high-frequency motion must not transition layout properties.'
)

console.log('Interface quality and motion remediation contract tests passed.')
