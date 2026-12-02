import {
  Component,
  type ComponentType,
  Fragment,
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ErrorInfo,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject
} from 'react'
import { Button } from '../../ui/base/Button'
import { ErrorState } from '../../ui/base/ErrorState'
import { cx } from '../../ui/base/utils'
import { useGridLayoutFlip } from '../../ui/motion/useGridLayoutFlip'
import type { NewTabWorkspaceSettings } from '../../shared/newtab-workspace-settings'
import type {
  NewTabBookmarkItem,
  NewTabRecordOpenHandler
} from './widgets/types'
import {
  type NewTabContentView,
  type NewTabMissingFolderModule,
  type NewTabOnboardingModule,
  type NewTabPageModule,
  type NewTabWidgetsDockModule
} from '../content-state'
import {
  DEFAULT_NEW_TAB_MODULE_PLACEMENT,
  DEFAULT_NEW_TAB_MODULE_SETTINGS,
  DEFAULT_NEW_TAB_MODULE_SIZE,
  NEW_TAB_DOCK_MODULE_KEYS,
  NEW_TAB_WIDGET_SIZES,
  dispatchNewtabModuleSizeChange,
  getVisibleNewTabDockKeysByZone,
  isNewTabWidgetSize,
  isNewTabWidgetZone,
  normalizeNewTabModuleSettings,
  type NewTabConsolidatedModuleKey,
  type NewTabDockModuleSettingKey,
  type NewTabMigratedSubTabHints,
  type NewTabModuleSettingKey,
  type NewTabModuleSettings,
  type NewTabWidgetPlacementMap,
  type NewTabWidgetSize,
  type NewTabWidgetSizeMap,
  type NewTabWidgetZone
} from '../module-settings'
import {
  NEW_TAB_WIDGET_SIZE_LABELS,
  NEW_TAB_WIDGET_SIZE_SHORT_LABELS,
  NEW_TAB_WIDGET_ZONE_DROP_HINTS,
  NEW_TAB_WIDGET_ZONE_LABELS,
  NewtabWidgetZoneContext,
  getNewTabWidgetLayoutProfile,
  getNewTabWidgetSizeLayout,
  getNextWidgetSize,
  resolveWidgetSizeFromWidthRatio,
  type NewTabWidgetLayoutProfile
} from '../newtab-widget-layout'
import type { NewtabDigestBookmarkLike } from '../newtab-widgets-data'
import {
  type NewtabContentHostProps,
  notifyNewtabContentLayoutResize,
  setNewtabContentLayoutNodes,
  useNewtabContentView,
  useNewtabWidgetsDockProps
} from '../newtab-content-store'
import { useNewtabDragUiView, type NewtabDragUiView } from '../newtab-drag-ui-store'
import {
  handleWidgetCardPointerDown,
  handleWidgetDragKeyDown,
  shouldSuppressWidgetDragClick
} from '../newtab-widget-drag'
import { useNewtabSearchWidgetView } from '../newtab-search-widget-store'
import { hideNewtabBookmarkPreboot } from '../newtab-bookmark-preboot'
import { isPrivacySensitiveNewTabModule } from '../newtab-privacy'
import { hasBlockingNewtabOverlay } from '../newtab-overlay-guard'
import { useNewtabPrivacyMode } from '../newtab-privacy-store'
import { NewtabBookmarkContent } from './NewtabBookmarkContent'
import { NewtabSearchWidget } from './NewtabSearchWidget'
import {
  getNewtabPageClass,
  getNewtabPrimarySlotClass,
  getNewtabUtilityStackClass
} from './newtabLayoutClasses'
import { getNewtabButtonClass } from './newtabButtonClass'
import { NewtabGlassSurface } from './NewtabGlassSurface'

type SpacesDockWidgetProps = {
  bookmarks?: readonly NewTabBookmarkItem[]
  openInNewTab?: boolean
  initialTabHint?: NewTabMigratedSubTabHints['spaces'] | null
  onConsumeInitialTabHint?: () => void
  workspaceSettings?: NewTabWorkspaceSettings
  onOpenBookmarkMenu?: (
    bookmark: NewTabBookmarkItem,
    event: ReactMouseEvent<HTMLElement>
  ) => void
  onRecordOpen?: NewTabRecordOpenHandler
}

type DigestDockWidgetProps = {
  bookmarks?: readonly NewTabBookmarkItem[]
  openInNewTab?: boolean
  initialTabHint?: NewTabMigratedSubTabHints['digest'] | null
  onConsumeInitialTabHint?: () => void
  onOpenInbox?: () => void
  onRecordOpen?: NewTabRecordOpenHandler
  onBookmarkCreated?: () => void
}

type BookmarkAwareDockWidgetProps = {
  bookmarks?: readonly NewtabDigestBookmarkLike[]
  openInNewTab?: boolean
  onRecordOpen?: NewTabRecordOpenHandler
}

type NotesDockWidgetProps = {
  initialTabHint?: NewTabMigratedSubTabHints['notes'] | null
  onConsumeInitialTabHint?: () => void
}

type FocusDockWidgetProps = {
  initialTabHint?: NewTabMigratedSubTabHints['focus'] | null
  onConsumeInitialTabHint?: () => void
}

const LazyNewtabClockModule = lazy(() =>
  import('./NewtabClockModule').then((module) => ({ default: module.NewtabClockModule }))
)
const LazyNewtabWorldClockModule = lazy(() =>
  import('./NewtabWorldClockModule').then((module) => ({ default: module.NewtabWorldClockModule }))
)
const LazyNewtabWeatherModule = lazy(() =>
  import('./NewtabWeatherModule').then((module) => ({ default: module.NewtabWeatherModule }))
)
const LazyNewtabSpacesModule = lazy<ComponentType<SpacesDockWidgetProps>>(() =>
  import('./NewtabSpacesModule').then((module) => ({
    default: module.NewtabSpacesModule as ComponentType<SpacesDockWidgetProps>
  }))
)
const LazyNewtabNotesModule = lazy<ComponentType<NotesDockWidgetProps>>(() =>
  import('./NewtabNotesModule').then((module) => ({
    default: module.NewtabNotesModule as ComponentType<NotesDockWidgetProps>
  }))
)
const LazyNewtabFocusModule = lazy<ComponentType<FocusDockWidgetProps>>(() =>
  import('./NewtabFocusModule').then((module) => ({
    default: module.NewtabFocusModule as ComponentType<FocusDockWidgetProps>
  }))
)
const LazyNewtabCountdownModule = lazy(() =>
  import('./NewtabCountdownModule').then((module) => ({ default: module.NewtabCountdownModule }))
)
const LazyNewtabDigestModule = lazy<ComponentType<DigestDockWidgetProps>>(() =>
  import('./NewtabDigestModule').then((module) => ({
    default: module.NewtabDigestModule as ComponentType<DigestDockWidgetProps>
  }))
)
const LazyNewtabRssModule = lazy<ComponentType<BookmarkAwareDockWidgetProps>>(() =>
  import('./NewtabRssModule').then((module) => ({
    default: module.NewtabRssModule as ComponentType<BookmarkAwareDockWidgetProps>
  }))
)
const LazyNewtabRemindersModule = lazy<ComponentType<BookmarkAwareDockWidgetProps>>(() =>
  import('./NewtabRemindersModule').then((module) => ({
    default: module.NewtabRemindersModule as ComponentType<BookmarkAwareDockWidgetProps>
  }))
)
const LazyNewtabQuoteModule = lazy(() =>
  import('./NewtabQuoteModule').then((module) => ({ default: module.NewtabQuoteModule }))
)
const LazyNewtabCalculatorModule = lazy(() =>
  import('./NewtabCalculatorModule').then((module) => ({ default: module.NewtabCalculatorModule }))
)

// Empty/missing states use the same GlassSurface material as the rest of the
// page, with the panel tone keeping copy readable over bright wallpapers.
const STATE_BASE_CLASS = 'newtab-state grid justify-items-center gap-4 rounded-ds-dialog px-6 py-7 text-center'
const STATE_HAS_SEARCH_CLASS = 'mt-2.5'
const STATE_DEFAULT_WIDTH_CLASS = 'w-[min(520px,100%)]'
const STATE_MISSING_CLASS = 'folder-missing w-[min(560px,100%)]'
const STATE_ACTIONS_CLASS = 'newtab-state-actions flex flex-wrap justify-center gap-2.5'
const STATE_TITLE_CLASS = 'm-0 text-xl font-bold leading-[1.25] text-[var(--ui-text-primary)]'
const STATE_COPY_CLASS = 'm-0 max-w-[440px] text-sm leading-[1.7] text-ds-text-secondary [text-wrap:pretty]'
const ONBOARDING_STRIP_CLASS = 'newtab-onboarding-strip grid w-[min(100%,680px)] grid-cols-[minmax(0,1fr)_auto] items-center gap-3 rounded-ds-lg border border-[var(--newtab-glass-stroke)] [border-width:var(--newtab-glass-stroke-width)] bg-[var(--newtab-glass-bg-fill)] px-4 py-2 text-ds-text-primary shadow-none [filter:var(--newtab-glass-drop)] [-webkit-backdrop-filter:var(--newtab-glass-backdrop-filter)] [backdrop-filter:var(--newtab-glass-backdrop-filter)] max-[640px]:grid-cols-[minmax(0,1fr)]'
const ONBOARDING_COPY_CLASS = 'newtab-onboarding-copy grid min-w-0 gap-1'
const ONBOARDING_TITLE_CLASS = 'overflow-hidden text-ellipsis whitespace-nowrap text-[13px] font-medium leading-[1.3] text-ds-text-primary max-[640px]:whitespace-normal'
const ONBOARDING_ACTIONS_CLASS = 'newtab-onboarding-actions flex flex-wrap justify-end gap-2 max-[640px]:justify-start'
const ONBOARDING_BUTTON_CLASS = 'min-h-[30px] rounded-ds-sm border border-ds-border bg-ds-hover px-2.5 text-xs font-[680] text-ds-text-primary hover:border-ds-border-hover hover:bg-ds-active focus-visible:border-ds-border-hover focus-visible:bg-ds-active'
const ONBOARDING_SECONDARY_BUTTON_CLASS = 'text-ds-text-secondary hover:text-ds-text-primary'

export function NewtabContentHost({
  shellRef
}: {
  shellRef: RefObject<HTMLDivElement | null>
}) {
  const view = useNewtabContentView()
  const privacyMode = useNewtabPrivacyMode()

  useEffect(() => {
    if (privacyMode) {
      hideNewtabBookmarkPreboot({ clearSnapshot: true })
      return
    }
    if (!view) {
      return
    }
    if (view.type === 'state') {
      hideNewtabBookmarkPreboot({ clearSnapshot: true })
      return
    }
    const primaryModule = view.modules.find((module) => module.placement === 'primary')
    if (primaryModule?.kind === 'missing-folder') {
      hideNewtabBookmarkPreboot({ clearSnapshot: true })
    }
  }, [privacyMode, view])

  if (!view) {
    return null
  }

  if (view.type === 'state') {
    return <GenericState action={view.action} actionLabel={view.actionLabel} message={view.message} />
  }

  return <NewTabPage shellRef={shellRef} view={view} privacyMode={privacyMode} />
}

function NewTabPage({
  shellRef,
  view,
  privacyMode
}: {
  shellRef: RefObject<HTMLDivElement | null>
  view: Extract<NewTabContentView, { type: 'page' }>
  privacyMode: boolean
}) {
  const pageRef = useRef<HTMLElement | null>(null)
  const utilityStackRef = useRef<HTMLDivElement | null>(null)
  const primarySlotRef = useRef<HTMLDivElement | null>(null)
  const aboveZoneRef = useRef<HTMLElement | null>(null)
  const belowZoneRef = useRef<HTMLElement | null>(null)
  const footerZoneRef = useRef<HTMLElement | null>(null)
  const storeDockProps = useNewtabWidgetsDockProps()
  const dragUi = useNewtabDragUiView()

  const publishLayoutNodes = useCallback(() => {
    const primaryElement = primarySlotRef.current?.firstElementChild
    setNewtabContentLayoutNodes({
      aboveZoneRef: aboveZoneRef.current,
      belowZoneRef: belowZoneRef.current,
      footerZoneRef: footerZoneRef.current,
      page: pageRef.current,
      primaryContent: primaryElement instanceof HTMLElement ? primaryElement : null,
      primarySlot: primarySlotRef.current,
      shell: shellRef.current,
      utilityStack: utilityStackRef.current
    })
  }, [shellRef])

  const rawUtilityModules = view.modules.filter((module) => module.placement === 'utility')
  const dockModuleFromView = rawUtilityModules.find(
    (module): module is NewTabWidgetsDockModule => module.kind === 'widgets-dock'
  )
  const topUtilityModules = rawUtilityModules.filter((module) => module.kind !== 'widgets-dock')
  const hasClockInUtilityModules = topUtilityModules.some((module) => module.kind === 'clock')
  const [primaryModule] = view.modules.filter((module) => module.placement === 'primary')

  const activeDockProps = useMemo(
    () => resolveActiveDockProps(dockModuleFromView, storeDockProps),
    [dockModuleFromView, storeDockProps]
  )
  const showExtraClock =
    !hasClockInUtilityModules &&
    Boolean(activeDockProps?.clock) &&
    (!privacyMode || !isPrivacySensitiveNewTabModule('clock'))

  const visibleByZone = useMemo(
    () => resolveVisibleDockKeysByZone(activeDockProps, privacyMode),
    [activeDockProps, privacyMode]
  )
  const aboveKeys = visibleByZone.above
  const belowKeys = visibleByZone.below
  const footerKeys = visibleByZone.footer

  const hasVisibleAboveWidgets = aboveKeys.length > 0
  const hasVisibleBelowWidgets = belowKeys.length > 0
  const hasVisibleFooterWidgets = footerKeys.length > 0

  const iconVerticalCenter = view.iconVerticalCenter === 'true'
  const effectiveIconVerticalCenter =
    iconVerticalCenter &&
    !hasVisibleBelowWidgets &&
    !hasVisibleFooterWidgets
  const flowVerticalCenter = iconVerticalCenter && !effectiveIconVerticalCenter
  const hasAdjacentWidgets = hasVisibleBelowWidgets || hasVisibleFooterWidgets
  const hasAnyUtilityContent =
    topUtilityModules.length > 0 || showExtraClock || hasVisibleAboveWidgets

  const [dragOverlayOffsets, setDragOverlayOffsets] = useState<{
    aboveTop: number
    belowTop: number
  } | null>(null)

  useLayoutEffect(() => {
    if (!dragUi.widgetDragging) {
      setDragOverlayOffsets(null)
      return
    }
    const page = pageRef.current
    if (!page) return
    const pageRect = page.getBoundingClientRect()
    const utilityRect = utilityStackRef.current?.getBoundingClientRect()
    const primaryEl = primarySlotRef.current?.firstElementChild
    const primaryRect = (primaryEl instanceof HTMLElement ? primaryEl : primarySlotRef.current)?.getBoundingClientRect()
    const shellRect = shellRef.current?.getBoundingClientRect()
    const visibleBottomInPage = (shellRect?.bottom ?? window.innerHeight) - pageRect.top
    const aboveTop = utilityRect && utilityRect.height > 0
      ? Math.max(0, Math.round(utilityRect.bottom - pageRect.top + 8))
      : 0
    const footerReserve = hasVisibleFooterWidgets ? 68 : 124
    const rawBelowTop = primaryRect && primaryRect.height > 0
      ? Math.round(primaryRect.bottom - pageRect.top + 12)
      : Math.max(aboveTop + 72, Math.round(visibleBottomInPage - footerReserve))
    const maxVisibleBelowTop = Math.max(aboveTop + 68, Math.round(visibleBottomInPage - footerReserve))
    const belowTop = Math.max(0, Math.min(rawBelowTop, maxVisibleBelowTop))
    setDragOverlayOffsets({ aboveTop, belowTop })
  }, [dragUi.widgetDragging, hasVisibleFooterWidgets, shellRef])

  const pageClassName = getNewtabPageClass({ hasSearch: view.hasSearch })
  const pageStyle = {
    '--primary-collision-offset-y': `${view.primaryCollisionOffsetY}px`
  } as CSSProperties

  useLayoutEffect(() => {
    const shell = shellRef.current
    publishLayoutNodes()
    return () => {
      setNewtabContentLayoutNodes({
        aboveZoneRef: null,
        belowZoneRef: null,
        footerZoneRef: null,
        page: null,
        primaryContent: null,
        primarySlot: null,
        shell,
        utilityStack: null
      })
    }
  }, [
    aboveKeys.length,
    belowKeys.length,
    dragOverlayOffsets,
    dragUi.widgetDragging,
    effectiveIconVerticalCenter,
    footerKeys.length,
    privacyMode,
    primaryModule?.kind,
    publishLayoutNodes,
    shellRef,
    showExtraClock,
    topUtilityModules.length,
    view.contentState,
    view.hasSearch,
    view.iconVerticalCenter
  ])

  return (
    <main
      className={pageClassName}
      ref={pageRef}
      style={pageStyle}
      data-content-state={view.contentState}
      data-icon-vertical-center={view.iconVerticalCenter}
      data-effective-icon-vertical-center={effectiveIconVerticalCenter ? 'true' : 'false'}
      data-privacy-mode={privacyMode ? 'true' : 'false'}
    >
      <div
        className={cx(
          getNewtabUtilityStackClass(view.hasSearch),
          !view.hasSearch && hasAnyUtilityContent && 'mb-[var(--newtab-utility-gap)] empty:mb-0'
        )}
        ref={utilityStackRef}
      >
        {topUtilityModules.map((module) => (
          <TopUtilityModule module={module} privacyMode={privacyMode} key={module.id} />
        ))}
        {showExtraClock ? <ClockModuleSlot /> : null}
        <AboveWidgetsZone dock={activeDockProps} dragUi={dragUi} keys={aboveKeys} zoneRef={aboveZoneRef} />
      </div>
      <PrimarySlotContent
        contentState={view.contentState}
        flowVerticalCenter={flowVerticalCenter}
        hasAdjacentWidgets={hasAdjacentWidgets}
        hasSearch={view.hasSearch}
        iconVerticalCenter={effectiveIconVerticalCenter}
        module={primaryModule}
        privacyMode={privacyMode}
        primarySlotRef={primarySlotRef}
      />
      <BelowWidgetsZone
        dock={activeDockProps}
        dragUi={dragUi}
        flowVerticalCenter={flowVerticalCenter}
        hasFooterZone={hasVisibleFooterWidgets}
        keys={belowKeys}
        zoneRef={belowZoneRef}
      />
      <FooterWidgetsZone
        dock={activeDockProps}
        dragUi={dragUi}
        flowVerticalCenter={flowVerticalCenter}
        keys={footerKeys}
        zoneRef={footerZoneRef}
      />
      {dragUi.widgetDragging && dragOverlayOffsets ? (
        <>
          {!hasVisibleAboveWidgets ? (
            <EmptyWidgetZoneDropOverlay
              zone="above"
              dragUi={dragUi}
              zoneRef={aboveZoneRef}
              style={{ top: `${dragOverlayOffsets.aboveTop}px` }}
            />
          ) : null}
          {!hasVisibleBelowWidgets ? (
            <EmptyWidgetZoneDropOverlay
              zone="below"
              dragUi={dragUi}
              zoneRef={belowZoneRef}
              style={{ top: `${dragOverlayOffsets.belowTop}px` }}
            />
          ) : null}
          {!hasVisibleFooterWidgets ? (
            <EmptyWidgetZoneDropOverlay
              zone="footer"
              dragUi={dragUi}
              zoneRef={footerZoneRef}
              fixedBottom
            />
          ) : null}
        </>
      ) : null}
    </main>
  )
}

interface NewtabWidgetErrorBoundaryProps {
  widgetLabel: string
  className?: string
  minHeightClass?: string
  children: ReactNode
}

interface NewtabWidgetErrorBoundaryState {
  hasError: boolean
  retryCount: number
}

class NewtabWidgetErrorBoundary extends Component<
  NewtabWidgetErrorBoundaryProps,
  NewtabWidgetErrorBoundaryState
> {
  state: NewtabWidgetErrorBoundaryState = {
    hasError: false,
    retryCount: 0
  }

  static getDerivedStateFromError(): Partial<NewtabWidgetErrorBoundaryState> {
    return { hasError: true }
  }

  componentDidCatch(error: Error, errorInfo: ErrorInfo): void {
    console.warn(`小组件渲染失败（${this.props.widgetLabel}）`, error, errorInfo)
  }

  handleRetry = (): void => {
    this.setState((previousState) => ({
      hasError: false,
      retryCount: previousState.retryCount + 1
    }))
  }

  render() {
    if (!this.state.hasError) {
      return <Fragment key={this.state.retryCount}>{this.props.children}</Fragment>
    }

    const { widgetLabel, className, minHeightClass = '' } = this.props
    return (
      <NewtabGlassSurface
        as="section"
        tone="surface"
        role="alert"
        aria-label={`${widgetLabel}暂时无法显示`}
        className={cx(
          'newtab-widget-card flex h-full w-full min-w-0 flex-col items-center justify-center gap-3 rounded-ds-lg border p-4 text-center text-ds-text-primary',
          minHeightClass,
          className
        )}
      >
        <span className="min-w-0 truncate text-xs font-medium leading-5 text-ds-text-secondary">
          {`${widgetLabel}暂时无法显示`}
        </span>
        <Button
          type="button"
          unstyled
          onClick={this.handleRetry}
          className="inline-flex h-6 shrink-0 cursor-pointer items-center justify-center rounded-ds-sm border border-ds-accent-line bg-ds-accent-soft px-2.5 text-xs font-medium leading-none text-ds-accent-text transition-colors duration-ds-fast ease-ds-standard hover:bg-ds-active focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)]"
        >
          重试
        </Button>
      </NewtabGlassSurface>
    )
  }
}

function TopUtilityModule({
  module,
  privacyMode
}: {
  module: NewTabPageModule
  privacyMode: boolean
}) {
  if (module.kind === 'onboarding') {
    if (privacyMode) {
      return null
    }
    return <OnboardingStrip module={module} />
  }

  if (module.kind === 'clock') {
    if (privacyMode && isPrivacySensitiveNewTabModule('clock')) {
      return null
    }
    return <ClockModuleSlot />
  }

  if (module.kind === 'search') {
    return <SearchModule />
  }

  return null
}

function useUtilityModuleResizeObserver(
  elementRef: RefObject<HTMLElement | null>,
  enabled: boolean
): void {
  useEffect(() => {
    const element = elementRef.current
    if (!enabled || !element || typeof ResizeObserver === 'undefined') {
      return
    }
    let lastMeasuredHeight = Math.round(element.getBoundingClientRect().height)
    const observer = new ResizeObserver(() => {
      const nextHeight = Math.round(element.getBoundingClientRect().height)
      if (nextHeight === lastMeasuredHeight) {
        return
      }
      lastMeasuredHeight = nextHeight
      notifyNewtabContentLayoutResize()
    })
    observer.observe(element)
    return () => {
      observer.disconnect()
    }
  }, [elementRef, enabled])
}

function ClockModuleSlot() {
  const slotRef = useRef<HTMLDivElement | null>(null)
  useUtilityModuleResizeObserver(slotRef, true)
  return (
    <div ref={slotRef} className="flex w-full min-w-0 justify-center">
      <NewtabWidgetErrorBoundary
        widgetLabel="时钟"
        className="mx-auto w-[min(320px,100%)]"
        minHeightClass="min-h-[120px]"
      >
        <Suspense fallback={<ClockPlaceholder />}>
          <LazyNewtabClockModule />
        </Suspense>
      </NewtabWidgetErrorBoundary>
    </div>
  )
}

interface ExtendedWidgetsDockModule extends NewTabWidgetsDockModule {
  showClock?: boolean
  widgetPlacement?: Partial<NewTabWidgetPlacementMap>
  widgetSize?: Partial<NewTabWidgetSizeMap>
  initialSubTabHints?: NewTabMigratedSubTabHints
  onConsumeInitialTabHint?: (module: NewTabConsolidatedModuleKey) => void
  workspaceSettings?: NewTabWorkspaceSettings
  openInNewTab?: boolean
  onOpenBookmarkMenu?: (
    bookmark: NewTabBookmarkItem,
    event: ReactMouseEvent<HTMLElement>
  ) => void
  onRecordOpen?: NewTabRecordOpenHandler
  onBookmarkCreated?: () => void
}

function resolveActiveDockProps(
  dockModuleFromView: NewTabWidgetsDockModule | undefined,
  storeDockProps: NewtabContentHostProps | null
): NewtabContentHostProps | null {
  if (storeDockProps) {
    return storeDockProps
  }
  if (!dockModuleFromView) {
    return null
  }
  const extended = dockModuleFromView as ExtendedWidgetsDockModule
  const placementOverride = extractPlacementOverride(extended)
  const sizeOverride = extractSizeOverride(extended)
  const legacyRecordDigestOpen = extended.onRecordDigestOpen
  const resolvedRecordOpen: NewTabRecordOpenHandler | undefined =
    extended.onRecordOpen ??
    (legacyRecordDigestOpen
      ? (bookmark) => {
          legacyRecordDigestOpen(bookmark.id)
        }
      : undefined)
  return {
    clock: Boolean(extended.showClock),
    spaces: Boolean(extended.showSpaces),
    digest: Boolean(extended.showDigest),
    reminders: Boolean(extended.showReminders),
    rss: Boolean(extended.showRss),
    focus: Boolean(extended.showFocus),
    countdown: Boolean(extended.showCountdown),
    worldClock: Boolean(extended.showWorldClock),
    weather: Boolean(extended.showWeather),
    notes: Boolean(extended.showNotes),
    calculator: Boolean(extended.showCalculator),
    quote: Boolean(extended.showQuote),
    order: extended.moduleOrder,
    placement: placementOverride,
    size: sizeOverride,
    initialSubTabHints: extended.initialSubTabHints,
    onConsumeInitialTabHint: extended.onConsumeInitialTabHint,
    sharedBookmarks: extended.sharedBookmarks,
    spaceBookmarks: extended.spaceBookmarks,
    digestBookmarks: extended.digestBookmarks,
    openInNewTab: extended.openInNewTab,
    openSpaceInNewTab: extended.openSpaceInNewTab,
    openDigestInNewTab: extended.openDigestInNewTab,
    openRssInNewTab: extended.openRssInNewTab,
    openRemindersInNewTab: extended.openRemindersInNewTab,
    workspaceSettings: extended.workspaceSettings,
    onOpenBookmarkMenu: extended.onOpenBookmarkMenu,
    onRecordOpen: resolvedRecordOpen,
    onBookmarkCreated: extended.onBookmarkCreated,
    onOpenInbox: extended.onOpenInbox
  }
}

function extractPlacementOverride(
  dockModule: ExtendedWidgetsDockModule
): Partial<NewTabWidgetPlacementMap> | undefined {
  if (dockModule.widgetPlacement && typeof dockModule.widgetPlacement === 'object') {
    return dockModule.widgetPlacement
  }
  const rawPlacement = dockModule.placement as unknown
  if (rawPlacement && typeof rawPlacement === 'object' && !Array.isArray(rawPlacement)) {
    const record = rawPlacement as Record<string, unknown>
    const parsed: Partial<NewTabWidgetPlacementMap> = {}
    for (const key of NEW_TAB_DOCK_MODULE_KEYS) {
      const zone = record[key]
      if (isNewTabWidgetZone(zone)) {
        parsed[key] = zone
      }
    }
    return parsed
  }
  return undefined
}

function extractSizeOverride(
  dockModule: ExtendedWidgetsDockModule
): Partial<NewTabWidgetSizeMap> | undefined {
  if (dockModule.widgetSize && typeof dockModule.widgetSize === 'object') {
    return dockModule.widgetSize
  }
  return undefined
}

function resolveEffectiveWidgetSizes(
  dock: NewtabContentHostProps | null
): NewTabWidgetSizeMap {
  const sizes: NewTabWidgetSizeMap = { ...DEFAULT_NEW_TAB_MODULE_SIZE }
  if (dock?.size) {
    for (const key of NEW_TAB_DOCK_MODULE_KEYS) {
      const candidate = dock.size[key]
      if (isNewTabWidgetSize(candidate)) {
        sizes[key] = candidate
      }
    }
  }
  return sizes
}

function resolveVisibleDockKeysByZone(
  dock: NewtabContentHostProps | null,
  privacyMode: boolean
): Record<NewTabWidgetZone, NewTabDockModuleSettingKey[]> {
  if (!dock) {
    return {
      above: [],
      below: [],
      footer: []
    }
  }

  const isVisible = (key: NewTabDockModuleSettingKey, enabled: boolean): boolean =>
    enabled && (!privacyMode || !isPrivacySensitiveNewTabModule(key))

  const placement: NewTabWidgetPlacementMap = {
    ...DEFAULT_NEW_TAB_MODULE_PLACEMENT
  }
  if (dock.placement) {
    for (const key of NEW_TAB_DOCK_MODULE_KEYS) {
      const candidate = dock.placement[key]
      if (isNewTabWidgetZone(candidate)) {
        placement[key] = candidate
      }
    }
  }

  const effectiveSettings: NewTabModuleSettings = normalizeNewTabModuleSettings({
    version: 2,
    clock: Boolean(dock.clock),
    spaces: isVisible('spaces', dock.spaces),
    digest: isVisible('digest', dock.digest),
    reminders: isVisible('reminders', dock.reminders),
    rss: isVisible('rss', dock.rss),
    focus: isVisible('focus', dock.focus),
    countdown: isVisible('countdown', dock.countdown),
    worldClock: isVisible('worldClock', dock.worldClock),
    weather: isVisible('weather', dock.weather),
    notes: isVisible('notes', dock.notes),
    calculator: isVisible('calculator', dock.calculator),
    quote: isVisible('quote', dock.quote),
    order: dock.order ? [...dock.order] : [...DEFAULT_NEW_TAB_MODULE_SETTINGS.order],
    placement
  })

  return getVisibleNewTabDockKeysByZone(effectiveSettings)
}

function isEditableWidgetShortcutTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false
  if (
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement
  ) {
    return true
  }
  if (target instanceof HTMLElement && target.isContentEditable) return true
  return Boolean(
    target.closest('input, textarea, select, [contenteditable="true"], [contenteditable=""], [role="combobox"], [role="textbox"]')
  )
}

function EmptyWidgetZoneDropOverlay({
  zone,
  dragUi,
  zoneRef,
  style,
  fixedBottom = false
}: {
  zone: NewTabWidgetZone
  dragUi: NewtabDragUiView
  zoneRef: RefObject<HTMLElement | null>
  style?: CSSProperties
  fixedBottom?: boolean
}) {
  const isDropZone = dragUi.widgetDragging && dragUi.widgetDropZone === zone
  const dropHint = NEW_TAB_WIDGET_ZONE_DROP_HINTS[zone]

  return (
    <section
      ref={zoneRef}
      data-widget-zone={zone}
      data-widget-zone-empty="true"
      data-drop-active={isDropZone ? 'true' : 'false'}
      style={style}
      className={cx(
        'newtab-widget-zone pointer-events-none z-[25]',
        fixedBottom
          ? 'fixed bottom-3 left-1/2 w-[min(1280px,calc(100vw-2*clamp(14px,5vw,72px)))] -translate-x-1/2'
          : 'absolute inset-x-0 w-full'
      )}
      aria-label={NEW_TAB_WIDGET_ZONE_LABELS[zone]}
    >
      <NewtabGlassSurface
        as="div"
        tone="panel"
        className="newtab-widget-zone-drop-guide flex h-[52px] w-full items-center justify-center rounded-ds-lg border border-dashed px-4 text-xs font-medium transition-colors duration-ds-fast ease-ds-standard"
        data-widget-empty-drop-guide={zone}
        data-drop-active={isDropZone ? 'true' : 'false'}
      >
        <span>{isDropZone ? dropHint.active : dropHint.idle}</span>
      </NewtabGlassSurface>
    </section>
  )
}

function AboveWidgetsZone({
  dock,
  dragUi,
  keys,
  zoneRef
}: {
  dock: NewtabContentHostProps | null
  dragUi: NewtabDragUiView
  keys: readonly NewTabDockModuleSettingKey[]
  zoneRef: RefObject<HTMLElement | null>
}) {
  if (keys.length === 0) return null
  return (
    <WidgetZoneSection
      zone="above"
      keys={keys}
      dock={dock}
      dragUi={dragUi}
      zoneRef={zoneRef}
      className="newtab-widget-zone relative z-[1] shrink-0 w-full"
      notifyLayoutResize
    />
  )
}

function BelowWidgetsZone({
  dock,
  dragUi,
  flowVerticalCenter,
  hasFooterZone,
  keys,
  zoneRef
}: {
  dock: NewtabContentHostProps | null
  dragUi: NewtabDragUiView
  flowVerticalCenter: boolean
  hasFooterZone: boolean
  keys: readonly NewTabDockModuleSettingKey[]
  zoneRef: RefObject<HTMLElement | null>
}) {
  if (keys.length === 0) return null
  return (
    <WidgetZoneSection
      zone="below"
      keys={keys}
      dock={dock}
      dragUi={dragUi}
      zoneRef={zoneRef}
      className={cx(
        'newtab-widget-zone relative z-[1] shrink-0 mt-5 w-full max-w-[1280px]',
        flowVerticalCenter && !hasFooterZone && 'mb-auto'
      )}
      notifyLayoutResize={flowVerticalCenter}
    />
  )
}

function FooterWidgetsZone({
  dock,
  dragUi,
  flowVerticalCenter,
  keys,
  zoneRef
}: {
  dock: NewtabContentHostProps | null
  dragUi: NewtabDragUiView
  flowVerticalCenter: boolean
  keys: readonly NewTabDockModuleSettingKey[]
  zoneRef: RefObject<HTMLElement | null>
}) {
  if (keys.length === 0) return null
  return (
    <WidgetZoneSection
      zone="footer"
      keys={keys}
      dock={dock}
      dragUi={dragUi}
      zoneRef={zoneRef}
      className="newtab-widget-zone relative z-[1] shrink-0 mt-auto pt-5 w-full max-w-[1280px] max-[960px]:pb-12"
      notifyLayoutResize={flowVerticalCenter}
    />
  )
}

function WidgetZoneSection({
  zone,
  keys,
  dock,
  dragUi,
  zoneRef,
  className,
  notifyLayoutResize
}: {
  zone: NewTabWidgetZone
  keys: readonly NewTabDockModuleSettingKey[]
  dock: NewtabContentHostProps | null
  dragUi: NewtabDragUiView
  zoneRef: RefObject<HTMLElement | null>
  className?: string
  notifyLayoutResize: boolean
}) {
  const gridRef = useRef<HTMLDivElement | null>(null)
  const resizeCleanupRef = useRef<(() => void) | null>(null)
  const suppressResizeClickKeyRef = useRef<NewTabDockModuleSettingKey | null>(null)
  const [resizingState, setResizingState] = useState<{
    key: NewTabDockModuleSettingKey
    previewSize: NewTabWidgetSize
  } | null>(null)

  useEffect(() => {
    return () => {
      resizeCleanupRef.current?.()
      resizeCleanupRef.current = null
    }
  }, [])

  const effectiveSizes = useMemo(() => resolveEffectiveWidgetSizes(dock), [dock])
  const resolveEffectiveSize = (key: NewTabDockModuleSettingKey): NewTabWidgetSize =>
    resizingState?.key === key ? resizingState.previewSize : effectiveSizes[key]

  const draggedKey = dragUi.widgetDraggingKey
  const isDropZone = dragUi.widgetDragging && dragUi.widgetDropZone === zone
  const isSameZonePreview =
    isDropZone && Boolean(draggedKey) && dragUi.widgetSourceZone === zone
  const showCrossZonePlaceholder =
    isDropZone && Boolean(draggedKey) && dragUi.widgetSourceZone !== zone && keys.length > 0

  const visualKeys: NewTabDockModuleSettingKey[] = showCrossZonePlaceholder && draggedKey
    ? [...keys, draggedKey]
    : [...keys]
  const visualCount = visualKeys.length
  useUtilityModuleResizeObserver(zoneRef, notifyLayoutResize)

  const widgetLayoutKey = useMemo(
    () => keys.map((key) => `${key}:${resolveEffectiveSize(key)}`).join('|'),
    [effectiveSizes, keys, resizingState]
  )
  useGridLayoutFlip(gridRef, {
    idAttribute: 'data-widget-module',
    itemSelector: ':scope > [data-widget-module]',
    layoutKey: widgetLayoutKey,
    disabled: dragUi.widgetDragging || dragUi.bookmarkDragging || dragUi.folderOrderDragging,
    duration: 240,
    keyboardDuration: 150,
    rowThresholdPx: 36,
    crossRowWrapOffsetPx: 32
  })

  const handleResizePointerDown = useCallback(
    (event: ReactPointerEvent<HTMLButtonElement>, key: NewTabDockModuleSettingKey) => {
      if (event.button !== 0 || dragUi.widgetDragging || dragUi.bookmarkDragging || dragUi.folderOrderDragging || hasBlockingNewtabOverlay({ ignoreNonModalSettingsDrawer: true })) {
        return
      }
      event.preventDefault()
      event.stopPropagation()

      const gridItem = event.currentTarget.closest<HTMLElement>('.newtab-widget-grid-item')
      const zoneHost = zoneRef.current ?? gridRef.current
      if (!gridItem || !zoneHost) {
        return
      }

      resizeCleanupRef.current?.()
      const pointerId = event.pointerId
      const startX = event.clientX
      const startWidth = gridItem.getBoundingClientRect().width
      const zoneWidth = Math.max(360, zoneHost.getBoundingClientRect().width)
      const initialSize = effectiveSizes[key]
      const symmetricScale = visualCount === 1 ? 2 : 1
      let activeSize: NewTabWidgetSize = initialSize
      let moved = false

      document.body.dataset.newtabWidgetResizing = 'true'
      setResizingState({ key, previewSize: initialSize })

      const finish = (commit: boolean) => {
        cleanup()
        setResizingState(null)
        suppressResizeClickKeyRef.current = key
        window.setTimeout(() => {
          if (suppressResizeClickKeyRef.current === key) suppressResizeClickKeyRef.current = null
        }, 0)
        if (!commit) {
          return
        }
        const nextSize = moved ? activeSize : getNextWidgetSize(initialSize, 1)
        if (nextSize !== initialSize) {
          dispatchNewtabModuleSizeChange(key, nextSize)
        }
      }

      const handlePointerMove = (moveEvent: PointerEvent) => {
        if (moveEvent.pointerId !== pointerId) {
          return
        }
        const dx = moveEvent.clientX - startX
        if (!moved && Math.abs(dx) >= 6) {
          moved = true
        }
        if (!moved) {
          return
        }
        const candidateWidth = Math.max(240, Math.min(zoneWidth, startWidth + dx * symmetricScale))
        const nextPreview = resolveWidgetSizeFromWidthRatio(candidateWidth / zoneWidth)
        if (nextPreview !== activeSize) {
          activeSize = nextPreview
          setResizingState({ key, previewSize: nextPreview })
        }
      }

      const handlePointerUp = (upEvent: PointerEvent) => {
        if (upEvent.pointerId !== pointerId) {
          return
        }
        finish(true)
      }

      const handlePointerCancel = (cancelEvent: PointerEvent) => {
        if (cancelEvent.pointerId !== pointerId) {
          return
        }
        finish(false)
      }

      const handleKeyDown = (keyEvent: KeyboardEvent) => {
        if (keyEvent.key === 'Escape') {
          keyEvent.preventDefault()
          keyEvent.stopPropagation()
          keyEvent.stopImmediatePropagation()
          finish(false)
        }
      }

      const handleBlur = () => {
        finish(false)
      }

      const cleanup = () => {
        delete document.body.dataset.newtabWidgetResizing
        window.removeEventListener('pointermove', handlePointerMove)
        window.removeEventListener('pointerup', handlePointerUp)
        window.removeEventListener('pointercancel', handlePointerCancel)
        window.removeEventListener('keydown', handleKeyDown, true)
        window.removeEventListener('blur', handleBlur)
        resizeCleanupRef.current = null
      }

      resizeCleanupRef.current = cleanup
      window.addEventListener('pointermove', handlePointerMove)
      window.addEventListener('pointerup', handlePointerUp)
      window.addEventListener('pointercancel', handlePointerCancel)
      window.addEventListener('keydown', handleKeyDown, true)
      window.addEventListener('blur', handleBlur)
    },
    [dragUi.bookmarkDragging, dragUi.folderOrderDragging, dragUi.widgetDragging, effectiveSizes, visualCount, zoneRef]
  )

  const singleSizeLayout = visualCount === 1
    ? getNewTabWidgetSizeLayout(resolveEffectiveSize(visualKeys[0]))
    : null

  const gridClassName =
    visualCount === 1
      ? cx(
          'w-full mx-auto grid grid-cols-1 gap-3',
          singleSizeLayout?.singleMaxWidthClass
        )
      : 'w-full max-w-[1280px] mx-auto grid grid-cols-1 md:grid-cols-6 lg:grid-cols-12 gap-3 items-stretch'

  const nonDraggedKeys = isSameZonePreview
    ? keys.filter((key) => key !== draggedKey)
    : keys
  const clampedSameZoneDrop = isSameZonePreview
    ? Math.max(0, Math.min(dragUi.widgetDropIndex, Math.max(0, keys.length - 1)))
    : -1
  const clampedCrossZoneDrop = showCrossZonePlaceholder
    ? Math.max(0, Math.min(dragUi.widgetDropIndex, keys.length))
    : -1

  const resolveSlotColSpanClass = (key: NewTabDockModuleSettingKey): string => {
    if (visualCount === 1) {
      return ''
    }
    const sizeLayout = getNewTabWidgetSizeLayout(resolveEffectiveSize(key))
    return cx(sizeLayout.tabletColSpanClass, sizeLayout.desktopColSpanClass)
  }

  const resolveCardVisualOrder = (key: NewTabDockModuleSettingKey, index: number): number | undefined => {
    if (isSameZonePreview) {
      if (key === draggedKey) {
        return clampedSameZoneDrop
      }
      const siblingIndex = nonDraggedKeys.indexOf(key)
      if (siblingIndex < 0) {
        return index
      }
      return siblingIndex < clampedSameZoneDrop ? siblingIndex : siblingIndex + 1
    }
    if (showCrossZonePlaceholder) {
      return index < clampedCrossZoneDrop ? index : index + 1
    }
    return undefined
  }

  const draggedProfile =
    showCrossZonePlaceholder && draggedKey
      ? getNewTabWidgetLayoutProfile(draggedKey)
      : null

  return (
    <NewtabWidgetZoneContext.Provider value={zone}>
      <section
        ref={zoneRef}
        id={zone === 'below' ? 'newtab-widgets-dock' : undefined}
        data-widget-zone={zone}
        data-drop-active={isDropZone ? 'true' : 'false'}
        className={className}
        aria-label={NEW_TAB_WIDGET_ZONE_LABELS[zone]}
      >
        <div
          ref={gridRef}
          data-widget-uniform-height="true"
          className={gridClassName}
        >
          {keys.map((key, index) => {
            const profile = getNewTabWidgetLayoutProfile(key)
            const effectiveSize = resolveEffectiveSize(key)
            const isResizing = resizingState?.key === key
            const visualOrder = resolveCardVisualOrder(key, index)
            const isPending = dragUi.widgetPendingKey === key
            const isDraggingAway = dragUi.widgetDragging && dragUi.widgetDraggingKey === key
            const itemStyle = visualOrder !== undefined ? ({ order: visualOrder } as CSSProperties) : undefined

            return (
              <div
                key={key}
                className={cx(
                  'newtab-widget-grid-item group/widget-item relative h-[var(--newtab-widget-card-height)] min-w-0 rounded-ds-card outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ds-accent)]',
                  resolveSlotColSpanClass(key)
                )}
                style={itemStyle}
                tabIndex={-1}
                data-widget-module={key}
                data-widget-zone-item={zone}
                data-widget-size={effectiveSize}
                data-widget-resizing={isResizing ? 'true' : undefined}
                data-widget-drag-pending={isPending ? 'true' : undefined}
                data-widget-dragging-away={isDraggingAway ? 'true' : undefined}
                onPointerDown={(event) => handleWidgetCardPointerDown(event, key, zone)}
                onKeyDown={(event) => {
                  if (!event.defaultPrevented && !event.nativeEvent.isComposing && event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && (event.key === '[' || event.key === ']')) {
                    if (isEditableWidgetShortcutTarget(event.target) || dragUi.widgetDragging || dragUi.bookmarkDragging || dragUi.folderOrderDragging || hasBlockingNewtabOverlay({ ignoreNonModalSettingsDrawer: true })) {
                      return
                    }
                    const currentIndex = NEW_TAB_WIDGET_SIZES.indexOf(effectiveSizes[key])
                    const delta = event.key === ']' ? 1 : -1
                    const clampedIndex = Math.max(
                      0,
                      Math.min(NEW_TAB_WIDGET_SIZES.length - 1, currentIndex + delta)
                    )
                    if (clampedIndex !== currentIndex) {
                      event.preventDefault()
                      event.stopPropagation()
                      dispatchNewtabModuleSizeChange(key, NEW_TAB_WIDGET_SIZES[clampedIndex])
                    }
                    return
                  }
                  handleWidgetDragKeyDown(event, key)
                }}
                onClickCapture={(event) => {
                  if (shouldSuppressWidgetDragClick()) {
                    event.preventDefault()
                    event.stopPropagation()
                  }
                }}
              >
                <div className="newtab-widget-measure-inner h-full w-full min-w-0">
                  {renderDockWidget(key, profile, dock)}
                </div>
                <button
                  type="button"
                  data-widget-resize-handle={key}
                  data-widget-no-drag="true"
                  aria-label={`调整${profile.label}宽度（当前 ${NEW_TAB_WIDGET_SIZE_LABELS[effectiveSize]}，拖拽或点击切换）`}
                  title={`拖拽调整宽度 · 点击切换（${NEW_TAB_WIDGET_SIZE_LABELS[effectiveSize]}）`}
                  onPointerDown={(event) => handleResizePointerDown(event, key)}
                  onClick={(event) => {
                    event.stopPropagation()
                    if (suppressResizeClickKeyRef.current === key) {
                      suppressResizeClickKeyRef.current = null
                      return
                    }
                    if (dragUi.widgetDragging) return
                    dispatchNewtabModuleSizeChange(key, getNextWidgetSize(effectiveSizes[key], 1))
                  }}
                  onKeyDown={(event) => {
                    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
                    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
                      event.preventDefault()
                      event.stopPropagation()
                      const currentIndex = NEW_TAB_WIDGET_SIZES.indexOf(effectiveSizes[key])
                      const nextIndex = Math.max(
                        0,
                        Math.min(
                          NEW_TAB_WIDGET_SIZES.length - 1,
                          currentIndex + (event.key === 'ArrowRight' ? 1 : -1)
                        )
                      )
                      if (nextIndex !== currentIndex) {
                        dispatchNewtabModuleSizeChange(key, NEW_TAB_WIDGET_SIZES[nextIndex])
                      }
                    }
                  }}
                  className={cx(
                    'group/resize-handle absolute inset-y-3 -right-1.5 z-[3] hidden w-3 cursor-ew-resize items-center justify-center rounded-full border-0 bg-transparent p-0 outline-none transition-opacity duration-ds-fast focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-[var(--ds-accent)] md:flex',
                    isResizing
                      ? 'opacity-100'
                      : 'opacity-0 hover:opacity-100 group-hover/widget-item:opacity-100 group-focus-within/widget-item:opacity-100'
                  )}
                >
                  <span
                    aria-hidden="true"
                    className={cx(
                      'block w-[3px] rounded-full transition-[background-color,height] duration-ds-fast',
                      isResizing
                        ? 'h-10 bg-ds-accent-text'
                        : 'h-7 bg-ds-border-hover group-hover/resize-handle:h-9 group-hover/resize-handle:bg-ds-accent-text'
                    )}
                  />
                </button>
                {isResizing ? (
                  <span
                    role="status"
                    aria-live="polite"
                    className="pointer-events-none absolute top-2.5 right-2.5 z-[4] inline-flex h-5 items-center rounded-full border border-ds-accent-line bg-[var(--newtab-panel-bg-raised)] px-2 text-[11px] font-semibold leading-none text-ds-text-primary shadow-ds-popover"
                  >
                    {NEW_TAB_WIDGET_SIZE_SHORT_LABELS[effectiveSize]}
                  </span>
                ) : null}
              </div>
            )
          })}
          {draggedProfile ? (
            <WidgetDropPlaceholder
              key={`drop-placeholder-${draggedProfile.key}`}
              colSpanClass={resolveSlotColSpanClass(draggedProfile.key)}
              order={clampedCrossZoneDrop}
              profile={draggedProfile}
              zone={zone}
            />
          ) : null}
        </div>
      </section>
    </NewtabWidgetZoneContext.Provider>
  )
}

function WidgetDropPlaceholder({
  colSpanClass,
  order,
  profile,
  zone
}: {
  colSpanClass: string
  order: number
  profile: NewTabWidgetLayoutProfile
  zone: NewTabWidgetZone
}) {
  const style = { order } as CSSProperties

  return (
    <div
      className={cx('newtab-widget-grid-item h-[var(--newtab-widget-card-height)] min-w-0', colSpanClass)}
      style={style}
      aria-hidden="true"
    >
      <div className="newtab-widget-measure-inner h-full w-full min-w-0">
        <NewtabGlassSurface
          as="div"
          tone="surface"
          className="newtab-widget-drop-placeholder flex h-full w-full min-w-0 items-center justify-center rounded-ds-lg border border-dashed px-4 text-xs font-medium"
          data-widget-drop-placeholder={profile.key}
          data-drop-active="true"
        >
          <span>{NEW_TAB_WIDGET_ZONE_DROP_HINTS[zone].active}</span>
        </NewtabGlassSurface>
      </div>
    </div>
  )
}

function renderDockWidget(
  key: NewTabDockModuleSettingKey,
  profile: NewTabWidgetLayoutProfile,
  dock: NewtabContentHostProps | null
): ReactNode {
  const sharedBookmarks = dock?.sharedBookmarks ?? dock?.spaceBookmarks ?? dock?.digestBookmarks
  const openInNewTabFallback = dock?.openInNewTab
  const placeholder = <DockWidgetPlaceholder />

  switch (key) {
    case 'spaces':
      return (
        <NewtabWidgetErrorBoundary
          widgetLabel={profile.label}
          minHeightClass={profile.placeholderMinHeightClass}
        >
          <Suspense fallback={placeholder}>
            <LazyNewtabSpacesModule
              bookmarks={dock?.spaceBookmarks ?? sharedBookmarks}
              openInNewTab={dock?.openSpaceInNewTab ?? openInNewTabFallback}
              initialTabHint={dock?.initialSubTabHints?.spaces ?? null}
              onConsumeInitialTabHint={
                dock?.onConsumeInitialTabHint
                  ? () => dock.onConsumeInitialTabHint?.('spaces')
                  : undefined
              }
              workspaceSettings={dock?.workspaceSettings}
              onOpenBookmarkMenu={dock?.onOpenBookmarkMenu}
              onRecordOpen={dock?.onRecordOpen}
            />
          </Suspense>
        </NewtabWidgetErrorBoundary>
      )
    case 'digest':
      return (
        <NewtabWidgetErrorBoundary
          widgetLabel={profile.label}
          minHeightClass={profile.placeholderMinHeightClass}
        >
          <Suspense fallback={placeholder}>
            <LazyNewtabDigestModule
              bookmarks={dock?.digestBookmarks ?? sharedBookmarks}
              openInNewTab={dock?.openDigestInNewTab ?? openInNewTabFallback}
              initialTabHint={dock?.initialSubTabHints?.digest ?? null}
              onConsumeInitialTabHint={
                dock?.onConsumeInitialTabHint
                  ? () => dock.onConsumeInitialTabHint?.('digest')
                  : undefined
              }
              onOpenInbox={dock?.onOpenInbox}
              onRecordOpen={dock?.onRecordOpen}
              onBookmarkCreated={dock?.onBookmarkCreated}
            />
          </Suspense>
        </NewtabWidgetErrorBoundary>
      )
    case 'reminders':
      return (
        <NewtabWidgetErrorBoundary
          widgetLabel={profile.label}
          minHeightClass={profile.placeholderMinHeightClass}
        >
          <Suspense fallback={placeholder}>
            <LazyNewtabRemindersModule
              bookmarks={sharedBookmarks}
              openInNewTab={dock?.openRemindersInNewTab ?? openInNewTabFallback}
              onRecordOpen={dock?.onRecordOpen}
            />
          </Suspense>
        </NewtabWidgetErrorBoundary>
      )
    case 'rss':
      return (
        <NewtabWidgetErrorBoundary
          widgetLabel={profile.label}
          minHeightClass={profile.placeholderMinHeightClass}
        >
          <Suspense fallback={placeholder}>
            <LazyNewtabRssModule
              bookmarks={sharedBookmarks}
              openInNewTab={dock?.openRssInNewTab ?? openInNewTabFallback}
              onRecordOpen={dock?.onRecordOpen}
            />
          </Suspense>
        </NewtabWidgetErrorBoundary>
      )
    case 'focus':
      return (
        <NewtabWidgetErrorBoundary
          widgetLabel={profile.label}
          minHeightClass={profile.placeholderMinHeightClass}
        >
          <Suspense fallback={placeholder}>
            <LazyNewtabFocusModule
              initialTabHint={dock?.initialSubTabHints?.focus ?? null}
              onConsumeInitialTabHint={
                dock?.onConsumeInitialTabHint
                  ? () => dock.onConsumeInitialTabHint?.('focus')
                  : undefined
              }
            />
          </Suspense>
        </NewtabWidgetErrorBoundary>
      )
    case 'countdown':
      return (
        <NewtabWidgetErrorBoundary
          widgetLabel={profile.label}
          minHeightClass={profile.placeholderMinHeightClass}
        >
          <Suspense fallback={placeholder}>
            <LazyNewtabCountdownModule />
          </Suspense>
        </NewtabWidgetErrorBoundary>
      )
    case 'worldClock':
      return (
        <NewtabWidgetErrorBoundary
          widgetLabel={profile.label}
          minHeightClass={profile.placeholderMinHeightClass}
        >
          <Suspense fallback={placeholder}>
            <LazyNewtabWorldClockModule />
          </Suspense>
        </NewtabWidgetErrorBoundary>
      )
    case 'weather':
      return (
        <NewtabWidgetErrorBoundary
          widgetLabel={profile.label}
          minHeightClass={profile.placeholderMinHeightClass}
        >
          <Suspense fallback={placeholder}>
            <LazyNewtabWeatherModule />
          </Suspense>
        </NewtabWidgetErrorBoundary>
      )
    case 'notes':
      return (
        <NewtabWidgetErrorBoundary
          widgetLabel={profile.label}
          minHeightClass={profile.placeholderMinHeightClass}
        >
          <Suspense fallback={placeholder}>
            <LazyNewtabNotesModule
              initialTabHint={dock?.initialSubTabHints?.notes ?? null}
              onConsumeInitialTabHint={
                dock?.onConsumeInitialTabHint
                  ? () => dock.onConsumeInitialTabHint?.('notes')
                  : undefined
              }
            />
          </Suspense>
        </NewtabWidgetErrorBoundary>
      )
    case 'calculator':
      return (
        <NewtabWidgetErrorBoundary
          widgetLabel={profile.label}
          minHeightClass={profile.placeholderMinHeightClass}
        >
          <Suspense fallback={placeholder}>
            <LazyNewtabCalculatorModule />
          </Suspense>
        </NewtabWidgetErrorBoundary>
      )
    case 'quote':
      return (
        <NewtabWidgetErrorBoundary
          widgetLabel={profile.label}
          minHeightClass={profile.placeholderMinHeightClass}
        >
          <Suspense fallback={placeholder}>
            <LazyNewtabQuoteModule />
          </Suspense>
        </NewtabWidgetErrorBoundary>
      )
  }
}

function ClockPlaceholder() {
  return (
    <div
      aria-hidden="true"
      className="mx-auto flex w-[min(480px,100%)] max-w-full flex-col items-center text-center"
    >
      <div className="flex min-h-[clamp(44px,7vw,76px)] items-center justify-center">
        <NewtabGlassSurface
          as="div"
          tone="chip"
          className="h-11 w-40 rounded-ds-lg border border-[var(--newtab-glass-stroke)] opacity-45"
        />
      </div>
      <div className="mt-2 flex h-5 items-center justify-center">
        <NewtabGlassSurface
          as="div"
          tone="chip"
          className="h-4 w-32 rounded-full border border-[var(--newtab-glass-stroke)] opacity-35"
        />
      </div>
      <div className="mt-2 h-8" />
      <div className="mt-1.5 h-7" />
    </div>
  )
}

function DockWidgetPlaceholder() {
  return (
    <NewtabGlassSurface
      as="div"
      tone="surface"
      aria-hidden="true"
      className="newtab-widget-card h-full w-full min-w-0 rounded-ds-lg border p-3.5 opacity-65"
    />
  )
}

function PrimarySlot({
  children,
  contentState,
  flowVerticalCenter,
  hasAdjacentWidgets,
  iconVerticalCenter,
  primarySlotRef
}: {
  children?: ReactNode
  contentState: 'bookmarks' | 'empty'
  flowVerticalCenter: boolean
  hasAdjacentWidgets: boolean
  iconVerticalCenter: boolean
  primarySlotRef: RefObject<HTMLDivElement | null>
}) {
  return (
    <div
      className={getNewtabPrimarySlotClass({
        contentState,
        iconVerticalCenter,
        flowVerticalCenter,
        hasAdjacentWidgets
      })}
      ref={primarySlotRef}
    >
      {children}
    </div>
  )
}

function PrimarySlotContent({
  contentState,
  flowVerticalCenter,
  hasAdjacentWidgets,
  hasSearch,
  iconVerticalCenter,
  module,
  privacyMode,
  primarySlotRef
}: {
  contentState: 'bookmarks' | 'empty'
  flowVerticalCenter: boolean
  hasAdjacentWidgets: boolean
  hasSearch: boolean
  iconVerticalCenter: boolean
  module: NewTabPageModule | undefined
  privacyMode: boolean
  primarySlotRef: RefObject<HTMLDivElement | null>
}) {
  if (privacyMode) {
    return (
      <PrimarySlot
        contentState="empty"
        flowVerticalCenter={flowVerticalCenter}
        hasAdjacentWidgets={hasAdjacentWidgets}
        iconVerticalCenter={iconVerticalCenter}
        primarySlotRef={primarySlotRef}
      />
    )
  }

  if (!module) {
    return (
      <PrimarySlot
        contentState={contentState}
        flowVerticalCenter={flowVerticalCenter}
        hasAdjacentWidgets={hasAdjacentWidgets}
        iconVerticalCenter={iconVerticalCenter}
        primarySlotRef={primarySlotRef}
      />
    )
  }

  if (module.kind === 'loading') {
    return <LoadingState hasSearch={hasSearch} label={module.label} />
  }

  if (module.kind === 'missing-folder') {
    return (
      <PrimarySlot
        contentState={contentState}
        flowVerticalCenter={flowVerticalCenter}
        hasAdjacentWidgets={hasAdjacentWidgets}
        iconVerticalCenter={iconVerticalCenter}
        primarySlotRef={primarySlotRef}
      >
        <MissingFolderState hasSearch={hasSearch} module={module} />
      </PrimarySlot>
    )
  }

  if (module.kind === 'bookmarks') {
    return (
      <PrimarySlot
        contentState={contentState}
        flowVerticalCenter={flowVerticalCenter}
        hasAdjacentWidgets={hasAdjacentWidgets}
        iconVerticalCenter={iconVerticalCenter}
        primarySlotRef={primarySlotRef}
      >
        <NewtabBookmarkContent hasSearch={hasSearch} />
      </PrimarySlot>
    )
  }

  return (
    <PrimarySlot
      contentState={contentState}
      flowVerticalCenter={flowVerticalCenter}
      hasAdjacentWidgets={hasAdjacentWidgets}
      iconVerticalCenter={iconVerticalCenter}
      primarySlotRef={primarySlotRef}
    />
  )
}

function SearchModule() {
  const view = useNewtabSearchWidgetView()
  if (!view) {
    return null
  }

  return <NewtabSearchWidget view={view} />
}

function OnboardingStrip({ module }: { module: NewTabOnboardingModule }) {
  return (
    <NewtabGlassSurface as="section" tone="panel" className={ONBOARDING_STRIP_CLASS} aria-label="Curator 首次使用引导">
      <div className={ONBOARDING_COPY_CLASS}>
        <strong className={ONBOARDING_TITLE_CLASS}>Curator 已将新标签页设为书签搜索和快捷入口</strong>
      </div>
      <div className={ONBOARDING_ACTIONS_CLASS}>
        <Button className={ONBOARDING_BUTTON_CLASS} type="button" onClick={module.onOpenFolderSettings} unstyled>
          选择来源
        </Button>
        <Button className={cx(ONBOARDING_BUTTON_CLASS, ONBOARDING_SECONDARY_BUTTON_CLASS)} type="button" onClick={module.onSkip} unstyled>
          我知道了
        </Button>
      </div>
    </NewtabGlassSurface>
  )
}

function LoadingState({ hasSearch, label }: { hasSearch: boolean; label: string }) {
  void hasSearch
  return (
    <section className="sr-only" aria-label={label}>
      {label}
    </section>
  )
}

function MissingFolderState({ hasSearch, module }: { hasSearch: boolean; module: NewTabMissingFolderModule }) {
  return (
    <NewtabGlassSurface as="section" tone="panel" className={cx(STATE_BASE_CLASS, STATE_MISSING_CLASS, hasSearch && STATE_HAS_SEARCH_CLASS)} aria-labelledby="newtab-missing-folder-title">
      <h1 id="newtab-missing-folder-title" className={STATE_TITLE_CLASS}>
        {module.reason === 'selected-unavailable' ? '已选书签来源不可用' : '当前没有显示来源'}
      </h1>
      <p className={STATE_COPY_CLASS}>
        {module.reason === 'selected-unavailable'
          ? '之前选择的文件夹可能已被删除或移动。请打开设置里的“书签来源”，重新选择要显示的文件夹。'
          : '没有找到可直接展示的非空文件夹。你可以选择已有来源，或新建专用文件夹后添加书签。'}
      </p>
      <div className={STATE_ACTIONS_CLASS}>
        <Button className={getNewtabButtonClass()} type="button" onClick={module.onOpenFolderSettings} unstyled>
          选择现有来源
        </Button>
        <Button
          className={getNewtabButtonClass('secondary')}
          type="button"
          disabled={module.creatingFolder}
          onClick={module.onCreateFolder}
          unstyled
        >
          {module.creatingFolder ? '正在创建' : '新建专用文件夹'}
        </Button>
      </div>
    </NewtabGlassSurface>
  )
}

function GenericState({
  action,
  actionLabel = '',
  message
}: {
  action?: () => void
  actionLabel?: string
  message: string
}) {
  return (
    <NewtabGlassSurface
      as="section"
      tone="panel"
      className={cx(STATE_BASE_CLASS, STATE_DEFAULT_WIDTH_CLASS)}
      aria-labelledby="newtab-error-state-title"
    >
      <ErrorState
        className="p-0"
        titleAs="h1"
        titleId="newtab-error-state-title"
        title="无法读取书签"
        detail={message}
        actions={actionLabel && action ? (
          <Button className={getNewtabButtonClass()} type="button" onClick={action} unstyled>
            {actionLabel}
          </Button>
        ) : undefined}
      />
    </NewtabGlassSurface>
  )
}
