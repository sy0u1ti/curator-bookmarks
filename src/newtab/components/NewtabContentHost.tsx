import {
  Component,
  Fragment,
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ErrorInfo,
  type FormEvent,
  type ReactNode,
  type RefObject
} from 'react'
import { Button } from '../../ui/base/Button'
import { ErrorState } from '../../ui/base/ErrorState'
import { Input } from '../../ui/base/Input'
import { StableLabel, StatusMessage } from '../../ui/base/StatusMessage'
import { cx } from '../../ui/base/utils'
import { Icon } from '../../ui/icons/Icon'
import {
  type NewTabContentView,
  type NewTabMissingFolderModule,
  type NewTabOnboardingModule,
  type NewTabPageModule
} from '../content-state'
import {
  notifyNewtabContentLayoutResize,
  setNewtabContentLayoutNodes,
  useNewtabContentView
} from '../newtab-content-store'
import { useNewtabSearchWidgetView } from '../newtab-search-widget-store'
import { hideNewtabBookmarkPreboot } from '../newtab-bookmark-preboot'
import { isPrivacySensitiveNewTabModule } from '../newtab-privacy'
import { useNewtabPrivacyMode } from '../newtab-privacy-store'
import { NewtabBookmarkContent } from './NewtabBookmarkContent'
import { NewtabBookmarkStack } from './NewtabBookmarkEmptyState'
import { NewtabSearchWidget } from './NewtabSearchWidget'
import {
  getNewtabPageClass,
  getNewtabPrimarySlotClass,
  getNewtabUtilityStackClass
} from './newtabLayoutClasses'
import { getNewtabButtonClass } from './newtabButtonClass'
import { NewtabGlassSurface } from './NewtabGlassSurface'

const LazyNewtabClockModule = lazy(() =>
  import('./NewtabClockModule').then((module) => ({ default: module.NewtabClockModule }))
)

// Empty/missing states use the same GlassSurface material as the rest of the
// page, with the panel tone keeping copy readable over bright wallpapers.
const STATE_BASE_CLASS = 'newtab-state grid justify-items-center gap-4 rounded-ds-dialog px-6 py-7 text-center'
const STATE_HAS_SEARCH_CLASS = 'mt-2.5'
const STATE_DEFAULT_WIDTH_CLASS = 'w-[min(520px,100%)]'
const STATE_MISSING_CLASS = 'folder-missing w-[min(456px,100%)] min-w-0 grid-cols-[minmax(0,1fr)]'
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

  const publishLayoutNodes = useCallback(() => {
    const primaryElement = primarySlotRef.current?.firstElementChild
    setNewtabContentLayoutNodes({
      page: pageRef.current,
      primaryContent: primaryElement instanceof HTMLElement ? primaryElement : null,
      primarySlot: primarySlotRef.current,
      shell: shellRef.current,
      utilityStack: utilityStackRef.current
    })
  }, [shellRef])

  const topUtilityModules = view.modules.filter((module) => module.placement === 'utility')
  const [primaryModule] = view.modules.filter((module) => module.placement === 'primary')
  const iconVerticalCenter = view.iconVerticalCenter === 'true'
  const hasAnyUtilityContent = topUtilityModules.length > 0

  const pageClassName = getNewtabPageClass({ hasSearch: view.hasSearch })
  const pageStyle = {
    '--primary-collision-offset-y': `${view.primaryCollisionOffsetY}px`
  } as CSSProperties

  useLayoutEffect(() => {
    const shell = shellRef.current
    publishLayoutNodes()
    return () => {
      setNewtabContentLayoutNodes({
        page: null,
        primaryContent: null,
        primarySlot: null,
        shell,
        utilityStack: null
      })
    }
  }, [
    iconVerticalCenter,
    privacyMode,
    primaryModule?.kind,
    publishLayoutNodes,
    shellRef,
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
      aria-busy={primaryModule?.kind === 'loading'}
      data-content-state={view.contentState}
      data-icon-vertical-center={view.iconVerticalCenter}
      data-effective-icon-vertical-center={iconVerticalCenter ? 'true' : 'false'}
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
      </div>
      <PrimarySlotContent
        contentState={view.contentState}
        hasSearch={view.hasSearch}
        iconVerticalCenter={iconVerticalCenter}
        module={primaryModule}
        privacyMode={privacyMode}
        primarySlotRef={primarySlotRef}
      />
    </main>
  )
}

interface NewtabClockErrorBoundaryProps {
  children: ReactNode
}

interface NewtabClockErrorBoundaryState {
  hasError: boolean
  retryCount: number
}

class NewtabClockErrorBoundary extends Component<
  NewtabClockErrorBoundaryProps,
  NewtabClockErrorBoundaryState
> {
  state: NewtabClockErrorBoundaryState = {
    hasError: false,
    retryCount: 0
  }

  static getDerivedStateFromError(): Partial<NewtabClockErrorBoundaryState> {
    return { hasError: true }
  }

  componentDidCatch(error: Error, errorInfo: ErrorInfo): void {
    console.warn('时钟模块渲染失败', error, errorInfo)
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

    return (
      <NewtabGlassSurface
        as="section"
        tone="surface"
        role="alert"
        aria-label="时钟暂时无法显示"
        className="mx-auto flex min-h-[104px] w-[min(320px,100%)] flex-col items-center justify-center gap-3 rounded-ds-lg border p-4 text-center text-ds-text-primary"
      >
        <span className="min-w-0 truncate text-xs font-medium leading-5 text-ds-text-secondary">
          时钟暂时无法显示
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
      <NewtabClockErrorBoundary>
        <Suspense fallback={<ClockPlaceholder />}>
          <LazyNewtabClockModule />
        </Suspense>
      </NewtabClockErrorBoundary>
    </div>
  )
}

function ClockPlaceholder() {
  return (
    <div
      aria-hidden="true"
      data-clock-ready="false"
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
      <div className="mt-1.5 h-7" />
    </div>
  )
}

function PrimarySlot({
  children,
  contentState,
  iconVerticalCenter,
  primarySlotRef
}: {
  children?: ReactNode
  contentState: 'bookmarks' | 'empty'
  iconVerticalCenter: boolean
  primarySlotRef: RefObject<HTMLDivElement | null>
}) {
  return (
    <div
      className={getNewtabPrimarySlotClass({
        contentState,
        iconVerticalCenter,
        flowVerticalCenter: false,
        hasAdjacentWidgets: false
      })}
      ref={primarySlotRef}
    >
      {children}
    </div>
  )
}

function PrimarySlotContent({
  contentState,
  hasSearch,
  iconVerticalCenter,
  module,
  privacyMode,
  primarySlotRef
}: {
  contentState: 'bookmarks' | 'empty'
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
        iconVerticalCenter={iconVerticalCenter}
        primarySlotRef={primarySlotRef}
      />
    )
  }

  if (!module) {
    return (
      <PrimarySlot
        contentState={contentState}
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
        <strong className={ONBOARDING_TITLE_CLASS}>已载入浏览器书签，选择常用文件夹放在新标签页</strong>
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

function FirstBookmarkForm({ onSave, onChoose }: {
  onSave: NonNullable<NewTabMissingFolderModule['onSaveFirstBookmark']>
  onChoose: () => void
}) {
  const urlRef = useRef<HTMLInputElement>(null)
  const [url, setUrl] = useState('')
  const [title, setTitle] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy || !url.trim()) return
    setBusy(true)
    setError('')
    try {
      await onSave(url, title)
    } catch (cause) {
      setBusy(false)
      setError(cause instanceof Error ? cause.message : '保存失败，请重试。')
      urlRef.current?.focus()
    }
  }

  return (
    <form className="grid w-full min-w-0 max-w-[344px] gap-2" onSubmit={submit} aria-labelledby="newtab-missing-folder-title">
      <Input
        id="newtab-first-bookmark-url"
        aria-label="书签网址"
        aria-describedby={error ? 'newtab-first-bookmark-error' : undefined}
        aria-invalid={Boolean(error)}
        autoComplete="off"
        inputMode="url"
        placeholder="粘贴网址，也可以一次粘贴多行"
        readOnly={busy}
        ref={urlRef}
        spellCheck={false}
        value={url}
        onValueChange={(value) => {
          setUrl(value)
          setError('')
        }}
      />
      <Input
        aria-label="书签标题（选填）"
        autoComplete="off"
        placeholder="标题（选填）"
        readOnly={busy}
        value={title}
        onValueChange={setTitle}
      />
      <StatusMessage
        id="newtab-first-bookmark-error"
        tone="error"
        lines={1}
        className="m-0 text-left text-xs"
      >
        {error}
      </StatusMessage>
      <div className="mt-2 flex flex-wrap items-center justify-center gap-2">
        <Button type="submit" variant="primary" disabled={!url.trim() || busy}>
          <Icon name="BookmarkPlus" aria-hidden="true" />
          <StableLabel text={busy ? '正在保存' : '保存书签'} reserve={['正在保存', '保存书签']} />
        </Button>
        <Button type="button" variant="ghost" disabled={busy} onClick={onChoose}>选择文件夹</Button>
      </div>
    </form>
  )
}

function MissingFolderState({ hasSearch, module }: { hasSearch: boolean; module: NewTabMissingFolderModule }) {
  const unavailable = module.reason === 'selected-unavailable'
  return (
    <NewtabGlassSurface as="section" tone="panel" className={cx(STATE_BASE_CLASS, STATE_MISSING_CLASS, hasSearch && STATE_HAS_SEARCH_CLASS)} aria-labelledby="newtab-missing-folder-title">
      <NewtabBookmarkStack />
      <div className="grid gap-2">
        <h1 id="newtab-missing-folder-title" className={STATE_TITLE_CLASS}>
          {module.onSaveFirstBookmark ? '收藏第一个网页' : unavailable ? '找不到原来的文件夹' : '选择要显示的书签'}
        </h1>
        <p className={STATE_COPY_CLASS}>
          {module.onSaveFirstBookmark
            ? '保存到书签栏，下次打开新标签页就能看到。'
            : unavailable
              ? '原来的书签来源已失效。选择另一个文件夹继续。'
              : '把常用文件夹放在新标签页，随时打开里面的网页。'}
        </p>
      </div>
      {module.onSaveFirstBookmark ? (
        <FirstBookmarkForm onSave={module.onSaveFirstBookmark} onChoose={module.onOpenFolderSettings} />
      ) : (
        <div className={STATE_ACTIONS_CLASS}>
          <Button variant="primary" type="button" onClick={module.onOpenFolderSettings}>
            <Icon name="FolderOpen" aria-hidden="true" />
            选择文件夹
          </Button>
          <Button
            className={getNewtabButtonClass('secondary')}
            type="button"
            disabled={module.creatingFolder}
            onClick={module.onCreateFolder}
            unstyled
          >
            <StableLabel text={module.creatingFolder ? '正在创建' : '新建专用文件夹'} reserve={['正在创建', '新建专用文件夹']} />
          </Button>
        </div>
      )}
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
