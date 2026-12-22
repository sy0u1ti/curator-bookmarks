import { useScrollAreaRef } from '../ui/base/scroll-area'
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ComponentType,
  type MouseEvent
} from 'react'
import { Button } from '../ui/base/Button'
import { CloseButton } from '../ui/base/CloseButton'
import { CollapsiblePanel, CollapsibleRoot } from '../ui/base/Collapsible'
import {
  DialogBackdrop,
  DialogClose,
  DialogOverlay,
  DialogPanel,
  DialogTitle
} from '../ui/base/Dialog'
import { DotMatrixLoader } from '../ui/base/DotMatrixLoader'
import { Icon } from '../ui/icons/Icon'
import { RollingNumber } from '../ui/motion/RollingNumber'
import type { IconName } from '../ui/icons/icon-map'
import { ThemeProvider } from '../ui/theme/ThemeProvider'
import { getMotionAwareScrollBehavior } from '../shared/motion'
import { runIdle } from '../shared/idle'
import { GeneralPanel } from './components/GeneralPanel'
import { SectionIconContext } from './components/OptionPanelHeader'
import { useInboxReviewData } from './components/inbox-review-store'
import { useOptionsModalsState } from './components/options-modals-store'
import { OptionsUndoToast } from './components/OptionsUndoToast'
import { OptionsScrollToTop } from './components/OptionsScrollToTop'
import {
  getOptionsSectionNavigationFromLink,
  type OptionsSectionKey
} from './options-section-store'
import {
  handleOptionsBookmarkTreeChanged,
  handleOptionsWindowSectionChange,
  subscribeToOptionsStorageEvents,
  useOptionsController
} from './options-controller'
import {
  navClass,
  navCollapsibleClass,
  navGroupClass,
  navGroupTriggerClass,
  navActiveIndicatorClass,
  navSubIndicatorClass,
  navLinkIconClass,
  navLinkLabelClass,
  navLinkLabelTextClass,
  navLinkClass,
  navSubitemClass,
  navSublistClass,
  optionsBrandClassBase,
  optionsBrandCopyClass,
  optionsBrandMarkClass,
  optionsBrandMarkImageClass,
  optionsHeaderClass,
  optionsLayoutClass,
  optionsMainClass,
  optionsMobileNavBackdropClass,
  optionsMobileNavCloseClass,
  optionsMobileNavHeaderClass,
  optionsMobileNavOverlayClass,
  optionsMobileNavPanelClass,
  optionsMobileNavTitleClass,
  optionsMobileNavTriggerClass,
  optionsMobileSidebarClass,
  optionsShellClassBase,
  optionsSkipLinkClass,
  optionsSidebarClass,
  optionsSidebarDividerClass,
  optionsSidebarLabelClass
} from './components/options-chrome-classes'
import { useOptionsSectionChrome } from './useOptionsSectionChrome'
import { attachSidebarMotion } from './options-sidebar-motion'
import { InputCaretHost } from '../ui/input-caret/InputCaretHost'
import { SettingsSearch } from './components/SettingsSearch'
import { useSettingsSearchTarget } from './useSettingsSearchTarget'
import { useOptionsReadingPosition } from './useOptionsReadingPosition'

// A native promise suspends once even after it has settled, and React holds the
// retried commit back for its 300ms fallback throttle, landing it mid-slide. A
// loaded chunk therefore resolves synchronously, which renders without suspending.
function preloadablePanel<T extends ComponentType<any>>(load: () => Promise<T>) {
  let loaded: { default: T } | null = null
  let pending: Promise<{ default: T }> | null = null
  const preload = () => {
    pending ||= load().then(
      (component) => (loaded = { default: component }),
      (error) => {
        pending = null
        throw error
      }
    )
    return pending
  }
  const Panel = lazy<T>(() => loaded
    ? { then: (resolve: (module: { default: T }) => void) => resolve(loaded!) } as unknown as Promise<{ default: T }>
    : preload())
  return { Panel, preload }
}

const aiSettingsPanel = preloadablePanel(() => import('./components/AiSettingsPanel').then((module) => module.AiSettingsPanel))
const bookmarksPanel = preloadablePanel(() => import('./components/BookmarksManagerPanel').then((module) => module.BookmarksManagerPanel))
const inboxPanel = preloadablePanel(() => import('./components/InboxPanel').then((module) => module.InboxPanel))
const availabilityPanel = preloadablePanel(() => import('./components/AvailabilityPanel').then((module) => module.AvailabilityPanel))
const aiAnalysisPanel = preloadablePanel(() => import('./components/AiAnalysisPanel').then((module) => module.AiAnalysisPanel))
// These panels share one chunk. Reuse its resolved lazy boundary so moving to
// another task panel does not suspend again after that chunk has loaded.
const taskPanel = preloadablePanel(() => import('./components/TaskPanels').then((module) => module.TaskPanel))
const tagManagerPanel = preloadablePanel(() => import('./components/TagManagerPanel').then((module) => module.TagManagerSectionPanel))
const urlCleanerPanel = preloadablePanel(() => import('./components/UrlCleanerSection').then((module) => module.UrlCleanerPanel))
const domainRulesPanel = preloadablePanel(() => import('./components/DomainRulesSection').then((module) => module.DomainRulesPanel))
const AiSettingsPanel = aiSettingsPanel.Panel
const BookmarksManagerPanel = bookmarksPanel.Panel
const InboxPanel = inboxPanel.Panel
const AvailabilityPanel = availabilityPanel.Panel
const AiAnalysisPanel = aiAnalysisPanel.Panel
const TaskPanel = taskPanel.Panel
const TagManagerSectionPanel = tagManagerPanel.Panel
const UrlCleanerPanel = urlCleanerPanel.Panel
const DomainRulesPanel = domainRulesPanel.Panel

const preloadableSectionPanels: Partial<Record<string, { preload: () => Promise<unknown> }>> = {
  bookmarks: bookmarksPanel,
  'ai-settings': aiSettingsPanel,
  inbox: inboxPanel,
  availability: availabilityPanel,
  ai: aiAnalysisPanel,
  history: taskPanel,
  backup: taskPanel,
  redirects: taskPanel,
  duplicates: taskPanel,
  ignore: taskPanel,
  recycle: taskPanel,
  tags: tagManagerPanel,
  'url-cleaner': urlCleanerPanel,
  rules: domainRulesPanel
}

function preloadSectionOnIntent(section: string) {
  const target = preloadableSectionPanels[section]
  if (target) {
    void target.preload().catch(() => undefined)
  }
}

function preloadOptionsPanels() {
  for (const panel of [bookmarksPanel, aiSettingsPanel, inboxPanel, availabilityPanel, aiAnalysisPanel, taskPanel]) {
    // A failed preload stays retryable: navigating loads it again and reports the error.
    void panel.preload().catch(() => undefined)
  }
}

type OptionsModalsComponent = (typeof import('./components/OptionsModals'))['OptionsModals']

let optionsModalsComponent: OptionsModalsComponent | null = null
let optionsModalsPromise: Promise<OptionsModalsComponent> | null = null

function loadOptionsModals(): Promise<OptionsModalsComponent> {
  if (optionsModalsComponent) {
    return Promise.resolve(optionsModalsComponent)
  }
  optionsModalsPromise ||= import('./components/OptionsModals').then((module) => {
    optionsModalsComponent = module.OptionsModals
    return module.OptionsModals
  })
  return optionsModalsPromise
}

interface NavLink {
  section: string
  href: string
  icon: IconName
  label: string
  variant?: 'subitem'
}

interface NavGroup {
  labelId: string
  label: string
  links?: NavLink[]
  collapsible?: {
    key: string
    icon: IconName
    trigger: string
    panelId: string
    links: NavLink[]
  }
  trailingLinks?: NavLink[]
}

const settingsLinks: NavLink[] = [
  { section: 'general', href: '#general', icon: 'Settings', label: '通用设置' },
  { section: 'backup', href: '#backup', icon: 'Save', label: '数据与备份' }
]

const availabilityLinks: NavLink[] = [
  { section: 'availability', href: '#availability', icon: 'Gauge', label: '失效书签检测', variant: 'subitem' },
  { section: 'redirects', href: '#redirects', icon: 'RefreshCw', label: '网址更新', variant: 'subitem' },
  { section: 'history', href: '#history', icon: 'ArchiveRestore', label: '检测历史', variant: 'subitem' },
  { section: 'ignore', href: '#ignore', icon: 'CircleHelp', label: '忽略规则', variant: 'subitem' }
]

const bookmarkPrimaryLinks: NavLink[] = [
  { section: 'bookmarks', href: '#bookmarks', icon: 'Bookmark', label: '全部书签' },
  { section: 'inbox', href: '#inbox', icon: 'Inbox', label: '待整理' },
  { section: 'tags', href: '#tags', icon: 'Tag', label: '标签管理' },
  { section: 'rules', href: '#rules', icon: 'ListChecks', label: '自动归类规则' }
]

const bookmarkLinks: NavLink[] = [
  { section: 'duplicates', href: '#duplicates', icon: 'Copy', label: '重复书签检测' },
  { section: 'url-cleaner', href: '#url-cleaner', icon: 'Sparkles', label: '链接与目录净化' },
  { section: 'recycle', href: '#recycle', icon: 'Trash2', label: '回收站' }
]

const aiLinks: NavLink[] = [
  { section: 'ai-settings', href: '#ai-settings', icon: 'Settings', label: 'AI 服务配置' },
  { section: 'ai', href: '#ai', icon: 'Bot', label: '书签智能分析' }
]

const availabilitySectionKeys = new Set(availabilityLinks.map((link) => link.section))
const sectionIcons = new Map(
  [...settingsLinks, ...bookmarkPrimaryLinks, ...availabilityLinks, ...bookmarkLinks, ...aiLinks]
    .map(link => [link.section, link.icon] as const)
)

const navGroups: NavGroup[] = [
  {
    labelId: 'options-settings-nav-label',
    label: '设置分类',
    links: settingsLinks
  },
  {
    labelId: 'options-bookmark-nav-label',
    label: '书签管理',
    links: bookmarkPrimaryLinks,
    collapsible: {
      key: 'availability-tools',
      icon: 'CheckCircle2',
      trigger: '可用性管理',
      panelId: 'availability-tools-nav',
      links: availabilityLinks
    },
    trailingLinks: bookmarkLinks
  },
  {
    labelId: 'options-ai-nav-label',
    label: 'AI 功能',
    links: aiLinks
  }
]

type SectionLinkClickHandler = (event: MouseEvent<HTMLAnchorElement>) => void

function OptionsNavLink({
  href,
  icon,
  section,
  label,
  variant,
  motionIndex = 0,
  activeSectionKey,
  onNavigate
}: NavLink & {
  activeSectionKey: OptionsSectionKey
  onNavigate: SectionLinkClickHandler
  motionIndex?: number
}) {
  const active = activeSectionKey === section
  const className = variant === 'subitem' ? navSubitemClass : ''

  return (
    <a
      className={[navLinkClass, className].filter(Boolean).join(' ')}
      href={href}
      aria-current={active ? 'page' : undefined}
      data-options-section={section}
      data-nav-level={variant === 'subitem' ? 'secondary' : 'primary'}
      style={{ '--nav-item-index': motionIndex } as CSSProperties}
      onClick={onNavigate}
      onMouseEnter={() => preloadSectionOnIntent(section)}
      onFocus={() => preloadSectionOnIntent(section)}
    >
      <span className="options-nav-content relative z-[1] flex min-w-0 items-center gap-[inherit]">
        <span className={navLinkIconClass} aria-hidden="true">
          <Icon name={icon} size={15} />
        </span>
        <span className={navLinkLabelClass} data-text={label}>
          <span className={navLinkLabelTextClass}>{label}</span>
        </span>
      </span>
      {section === 'inbox' ? <InboxPendingCount /> : null}
    </a>
  )
}

function InboxPendingCount() {
  const { data } = useInboxReviewData()
  if (!data || data.pending.length === 0) return null
  return (
    <span
      className="options-nav-count ml-auto inline-flex h-5 min-w-5 items-center justify-center rounded-full border border-ds-border-subtle bg-ds-surface-2 px-1.5 text-[11px] font-semibold leading-none tabular-nums text-ds-text-primary"
      aria-label={`${data.pending.length} 条待整理`}
    >
      <RollingNumber text={data.pending.length} />
    </span>
  )
}

function OptionsHeader({
  activeSectionKey,
  mobileNavigationOpen,
  onMobileNavigationOpenChange,
  onNavigate,
  onSearchNavigate
}: {
  activeSectionKey: OptionsSectionKey
  mobileNavigationOpen: boolean
  onMobileNavigationOpenChange: (open: boolean) => void
  onNavigate: SectionLinkClickHandler
  onSearchNavigate: (hash: string) => void
}) {
  const active = activeSectionKey === 'general'

  return (
    <header className={optionsHeaderClass}>
      <a
        className={optionsBrandClassBase}
        href="#general"
        aria-label="跳转到通用设置"
        aria-current={active ? 'page' : undefined}
        onClick={onNavigate}
      >
        <span className={optionsBrandMarkClass} aria-hidden="true">
          <img className={optionsBrandMarkImageClass} src="../assets/icon128.png" alt="" width={34} height={34} />
        </span>
        <span className={optionsBrandCopyClass}>
          <strong className="block whitespace-nowrap text-[15px] font-[650] leading-none tracking-[-0.01em] text-ds-text-primary">
            Curator
          </strong>
        </span>
      </a>
      <SettingsSearch onNavigate={onSearchNavigate} />
      <Button
        id="options-mobile-nav-trigger"
        size="icon-lg"
        className={optionsMobileNavTriggerClass}
        type="button"
        variant="ghost"
        aria-controls="options-mobile-navigation"
        aria-expanded={mobileNavigationOpen}
        aria-label="打开设置导航"
        title="打开设置导航"
        onClick={() => onMobileNavigationOpenChange(true)}
      >
        <Icon name="Menu" size={20} aria-hidden="true" />
      </Button>
    </header>
  )
}

function OptionsSidebar({
  activeSectionKey,
  onNavigate,
  variant = 'desktop',
  visible = true
}: {
  activeSectionKey: OptionsSectionKey
  onNavigate: SectionLinkClickHandler
  variant?: 'desktop' | 'mobile'
  visible?: boolean
}) {
  const availabilityOpen = availabilitySectionKeys.has(activeSectionKey)
  const lastAvailabilitySection = useRef<OptionsSectionKey>('availability')
  useLayoutEffect(() => {
    if (availabilityOpen) lastAvailabilitySection.current = activeSectionKey
  }, [activeSectionKey, availabilityOpen])
  const idPrefix = variant === 'mobile' ? 'mobile-' : ''
  const sidebarRef = useRef<HTMLElement | null>(null)
  const sidebarScrollRef = useScrollAreaRef(sidebarRef)
  const activeIndicatorRef = useRef<HTMLSpanElement | null>(null)
  const sidebarMotionRef = useRef<ReturnType<typeof attachSidebarMotion> | null>(null)

  useLayoutEffect(() => {
    const sidebar = sidebarRef.current
    const indicator = activeIndicatorRef.current
    if (!sidebar || !indicator || !visible) {
      if (indicator) indicator.hidden = true
      return
    }
    const motion = attachSidebarMotion(sidebar, indicator)
    sidebarMotionRef.current = motion
    return () => {
      motion.dispose()
      sidebarMotionRef.current = null
    }
  }, [variant, visible])

  useLayoutEffect(() => {
    sidebarMotionRef.current?.sync()
  }, [activeSectionKey, availabilityOpen, variant, visible])

  return (
    <aside
      className={variant === 'mobile' ? optionsMobileSidebarClass : optionsSidebarClass}
      aria-label={variant === 'mobile' ? '移动端设置导航' : '设置导航'}
      ref={sidebarScrollRef}
    >
      <span className={navActiveIndicatorClass} ref={activeIndicatorRef} aria-hidden="true" />
      {navGroups.map((group, groupIndex) => (
        <div
          className={[navGroupClass, groupIndex > 0 ? 'mt-[18px]' : ''].filter(Boolean).join(' ')}
          key={group.labelId}
        >
          <p id={`${idPrefix}${group.labelId}`} className={optionsSidebarLabelClass}>
            {group.label}
          </p>
          <nav className={navClass} aria-labelledby={`${idPrefix}${group.labelId}`}>
            {group.links?.map((link) => (
              <OptionsNavLink
                key={link.section}
                activeSectionKey={activeSectionKey}
                onNavigate={onNavigate}
                {...link}
              />
            ))}
            {group.collapsible ? (
              <CollapsibleRoot
                className={navCollapsibleClass}
                open={availabilityOpen}
              >
                <a
                  className={navGroupTriggerClass}
                  href={`#${availabilityOpen ? activeSectionKey : lastAvailabilitySection.current}`}
                  data-options-nav-group={group.collapsible.key}
                  data-active={availabilityOpen || undefined}
                  data-panel-open={availabilityOpen ? '' : undefined}
                  aria-current={availabilityOpen ? 'true' : undefined}
                  aria-expanded={availabilityOpen}
                  aria-controls={`${idPrefix}${group.collapsible.panelId}`}
                  onClick={onNavigate}
                  onMouseEnter={() => {
                    preloadSectionOnIntent(availabilityOpen ? activeSectionKey : lastAvailabilitySection.current)
                    preloadSectionOnIntent('availability')
                    preloadSectionOnIntent('history')
                  }}
                  onFocus={() => {
                    preloadSectionOnIntent(availabilityOpen ? activeSectionKey : lastAvailabilitySection.current)
                    preloadSectionOnIntent('availability')
                    preloadSectionOnIntent('history')
                  }}
                >
                  <span className="relative z-[1] flex min-w-0 items-center gap-[inherit]">
                    <span className={navLinkIconClass} aria-hidden="true">
                      <Icon name={group.collapsible.icon} size={15} />
                    </span>
                    <span className={navLinkLabelClass} data-text={group.collapsible.trigger}>
                      <span className={navLinkLabelTextClass}>{group.collapsible.trigger}</span>
                    </span>
                  </span>
                </a>
                <CollapsiblePanel
                  id={`${idPrefix}${group.collapsible.panelId}`}
                  className={navSublistClass}
                  inert={!availabilityOpen}
                  aria-hidden={!availabilityOpen || undefined}
                >
                  <span className={navSubIndicatorClass} hidden aria-hidden="true" />
                  {group.collapsible.links.map((link, index) => (
                    <OptionsNavLink
                      key={link.section}
                      motionIndex={index}
                      activeSectionKey={activeSectionKey}
                      onNavigate={onNavigate}
                      {...link}
                    />
                  ))}
                </CollapsiblePanel>
              </CollapsibleRoot>
            ) : null}
            {group.trailingLinks?.map((link) => (
              <OptionsNavLink
                key={link.section}
                activeSectionKey={activeSectionKey}
                onNavigate={onNavigate}
                {...link}
              />
            ))}
          </nav>
        </div>
      ))}
    </aside>
  )
}

function OptionsMobileNavigation({
  activeSectionKey,
  onNavigate,
  onOpenChange,
  open
}: {
  activeSectionKey: OptionsSectionKey
  onNavigate: SectionLinkClickHandler
  onOpenChange: (open: boolean) => void
  open: boolean
}) {
  const handleNavigate: SectionLinkClickHandler = (event) => {
    const shouldClose =
      event.button === 0 &&
      !event.metaKey &&
      !event.altKey &&
      !event.ctrlKey &&
      !event.shiftKey &&
      !event.currentTarget.hasAttribute('data-options-nav-group')
    onNavigate(event)
    if (shouldClose) {
      onOpenChange(false)
    }
  }

  return (
    <DialogOverlay
      id="options-mobile-navigation"
      className={`${optionsMobileNavOverlayClass} ${open ? 'pointer-events-auto' : 'pointer-events-none'}`}
      open={open}
      onOpenChange={onOpenChange}
      triggerId="options-mobile-nav-trigger"
      aria-hidden={open ? 'false' : 'true'}
      inert={!open}
      tabIndex={-1}
    >
      <DialogBackdrop className={optionsMobileNavBackdropClass} />
      <DialogPanel
        className={optionsMobileNavPanelClass}
        motionVariant="drawer"
        data-side="left"
        aria-labelledby="options-mobile-navigation-title"
        finalFocus={() => document.getElementById('options-mobile-nav-trigger')}
      >
        <div className={optionsMobileNavHeaderClass}>
          <DialogTitle id="options-mobile-navigation-title" className={optionsMobileNavTitleClass}>
            设置导航
          </DialogTitle>
          <DialogClose
            render={
              <CloseButton
                className={optionsMobileNavCloseClass}
                type="button"
                label="关闭设置导航"
                size="icon-lg"
                variant="ghost"
              />
            }
          />
        </div>
        <OptionsSidebar
          activeSectionKey={activeSectionKey}
          onNavigate={handleNavigate}
          variant="mobile"
          visible={open}
        />
      </DialogPanel>
    </DialogOverlay>
  )
}

function subscribeToOptionsBookmarkEvents(): () => void {
  const bookmarks = typeof chrome === 'undefined' ? null : chrome.bookmarks
  if (!bookmarks) {
    return () => undefined
  }

  bookmarks.onCreated.addListener(handleOptionsBookmarkTreeChanged)
  bookmarks.onRemoved.addListener(handleOptionsBookmarkTreeChanged)
  bookmarks.onChanged.addListener(handleOptionsBookmarkTreeChanged)
  bookmarks.onMoved.addListener(handleOptionsBookmarkTreeChanged)
  bookmarks.onChildrenReordered.addListener(handleOptionsBookmarkTreeChanged)
  bookmarks.onImportEnded.addListener(handleOptionsBookmarkTreeChanged)
  return () => {
    bookmarks.onCreated.removeListener(handleOptionsBookmarkTreeChanged)
    bookmarks.onRemoved.removeListener(handleOptionsBookmarkTreeChanged)
    bookmarks.onChanged.removeListener(handleOptionsBookmarkTreeChanged)
    bookmarks.onMoved.removeListener(handleOptionsBookmarkTreeChanged)
    bookmarks.onChildrenReordered.removeListener(handleOptionsBookmarkTreeChanged)
    bookmarks.onImportEnded.removeListener(handleOptionsBookmarkTreeChanged)
  }
}

export function OptionsApp() {
  useOptionsController()
  const {
    sectionAnchor,
    sectionKey,
    sectionRevision,
    shouldRevealTarget,
    navigateToSectionHash
  } = useOptionsSectionChrome({ onSectionChange: handleOptionsWindowSectionChange })
  const optionsShellRef = useRef<HTMLDivElement | null>(null)
  const shellScrollRef = useScrollAreaRef(optionsShellRef)
  const optionsMainRef = useRef<HTMLElement | null>(null)
  const mainScrollRef = useScrollAreaRef(optionsMainRef)
  const aiProviderAnchorRef = useRef<HTMLDivElement | null>(null)
  const [aiProviderAttentionRequestId, setAiProviderAttentionRequestId] = useState(0)
  const [mobileNavigationOpen, setMobileNavigationOpen] = useState(false)
  useOptionsReadingPosition(sectionKey, sectionAnchor, optionsMainRef, optionsShellRef)
  useSettingsSearchTarget(sectionKey, sectionAnchor, sectionRevision, optionsMainRef, shouldRevealTarget)
  useEffect(() => {
    if (!('scrollRestoration' in window.history)) {
      return
    }

    const previousScrollRestoration = window.history.scrollRestoration
    window.history.scrollRestoration = 'manual'
    return () => {
      window.history.scrollRestoration = previousScrollRestoration
    }
  }, [])

  useEffect(() => {
    return subscribeToOptionsBookmarkEvents()
  }, [])

  useEffect(subscribeToOptionsStorageEvents, [])

  useEffect(() => {
    runIdle(preloadOptionsPanels, { timeout: 2000 })
  }, [])

  useLayoutEffect(() => {
    const main = optionsMainRef.current
    if (!main) return
    let lastScrolled = main.scrollTop > 12
    main.dataset.scrolled = lastScrolled ? 'true' : 'false'
    const onScroll = () => {
      const next = main.scrollTop > 12
      if (next !== lastScrolled) {
        lastScrolled = next
        main.dataset.scrolled = next ? 'true' : 'false'
      }
    }
    main.addEventListener('scroll', onScroll, { passive: true })
    return () => main.removeEventListener('scroll', onScroll)
  }, [sectionKey])

  useEffect(() => {
    const desktopQuery = window.matchMedia('(min-width: 921px)')
    const closeMobileNavigation = () => {
      if (desktopQuery.matches) {
        setMobileNavigationOpen(false)
      }
    }
    closeMobileNavigation()
    desktopQuery.addEventListener('change', closeMobileNavigation)
    return () => desktopQuery.removeEventListener('change', closeMobileNavigation)
  }, [])

  useLayoutEffect(() => {
    const shell = optionsShellRef.current
    const root = document.getElementById('options-root')
    root?.setAttribute('data-options-ready', 'true')
    if (!shell) {
      return
    }

    let secondFrame = 0
    const firstFrame = window.requestAnimationFrame(() => {
      secondFrame = window.requestAnimationFrame(() => {
        if (optionsShellRef.current === shell) {
          shell.classList.add('options-motion-ready')
        }
      })
    })

    return () => {
      window.cancelAnimationFrame(firstFrame)
      if (secondFrame) {
        window.cancelAnimationFrame(secondFrame)
      }
      shell.classList.remove('options-motion-ready')
      root?.removeAttribute('data-options-ready')
    }
  }, [])

  useLayoutEffect(() => {
    if (sectionKey !== 'ai-settings' || sectionAnchor !== 'ai-provider' || !shouldRevealTarget) {
      return
    }

    const target = aiProviderAnchorRef.current
    if (!target) {
      return
    }

    const frame = window.requestAnimationFrame(() => {
      if (aiProviderAnchorRef.current !== target) {
        return
      }

      const scrollHost = optionsMainRef.current
      if (scrollHost && scrollHost.scrollHeight > scrollHost.clientHeight) {
        const hostRect = scrollHost.getBoundingClientRect()
        const targetRect = target.getBoundingClientRect()
        const top = scrollHost.scrollTop + targetRect.top - hostRect.top - 24
        scrollHost.scrollTo({
          top: Math.max(0, Math.min(top, scrollHost.scrollHeight - scrollHost.clientHeight)),
          behavior: getMotionAwareScrollBehavior('smooth')
        })
      } else {
        target.scrollIntoView({
          block: 'start',
          behavior: getMotionAwareScrollBehavior('smooth')
        })
      }
      setAiProviderAttentionRequestId((requestId) => requestId + 1)
    })
    return () => window.cancelAnimationFrame(frame)
  }, [sectionKey, sectionAnchor, sectionRevision, shouldRevealTarget])

  const handleAiProviderAnchorRef = useCallback((node: HTMLDivElement | null) => {
    aiProviderAnchorRef.current = node
  }, [])

  const handleSectionNavigationClick = (event: MouseEvent<HTMLAnchorElement>) => {
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.altKey ||
      event.ctrlKey ||
      event.shiftKey
    ) {
      return
    }

    const navigation = getOptionsSectionNavigationFromLink(event.currentTarget)
    if (!navigation) {
      return
    }

    event.preventDefault()
    if (navigation.key === sectionKey) {
      return
    }
    navigateToSectionHash(navigation.hash)
  }

  return (
    <ThemeProvider>
      <InputCaretHost />
      <div className={optionsShellClassBase} ref={shellScrollRef}>
        <a className={optionsSkipLinkClass} href="#options-main">跳到主要内容</a>
        <div className={optionsSidebarDividerClass} aria-hidden="true"></div>
        <OptionsHeader
          activeSectionKey={sectionKey}
          mobileNavigationOpen={mobileNavigationOpen}
          onMobileNavigationOpenChange={setMobileNavigationOpen}
          onNavigate={handleSectionNavigationClick}
          onSearchNavigate={navigateToSectionHash}
        />
        <div className={optionsLayoutClass}>
          <OptionsSidebar activeSectionKey={sectionKey} onNavigate={handleSectionNavigationClick} />
          <main
            id="options-main"
            className={optionsMainClass}
            data-section-key={sectionKey}
            ref={mainScrollRef}
            tabIndex={-1}
          >
            <Suspense fallback={<OptionsPanelLoading />}>
              <SectionIconContext.Provider value={sectionIcons.get(sectionKey)}>
                <ActiveOptionsPanel
                  aiProviderAnchorRef={handleAiProviderAnchorRef}
                  aiProviderAttentionRequestId={aiProviderAttentionRequestId}
                  sectionAnchor={sectionAnchor}
                  sectionKey={sectionKey}
                  sectionRevision={sectionRevision}
                />
              </SectionIconContext.Provider>
            </Suspense>
          </main>
        </div>
      </div>
      <OptionsMobileNavigation
        activeSectionKey={sectionKey}
        onNavigate={handleSectionNavigationClick}
        onOpenChange={setMobileNavigationOpen}
        open={mobileNavigationOpen}
      />
      <DeferredOptionsModals />
      <OptionsScrollToTop
        mainRef={optionsMainRef}
        shellRef={optionsShellRef}
        sectionKey={sectionKey}
        suppressed={mobileNavigationOpen || sectionKey === 'bookmarks'}
      />
      <OptionsUndoToast />
    </ThemeProvider>
  )
}

function ActiveOptionsPanel({
  aiProviderAnchorRef,
  aiProviderAttentionRequestId,
  sectionAnchor,
  sectionKey,
  sectionRevision
}: {
  aiProviderAnchorRef: (node: HTMLDivElement | null) => void
  aiProviderAttentionRequestId: number
  sectionAnchor: string
  sectionKey: OptionsSectionKey
  sectionRevision: number
}) {
  if (sectionKey === 'bookmarks') {
    return <BookmarksManagerPanel sectionAnchor={sectionAnchor} sectionRevision={sectionRevision} />
  }
  if (sectionKey === 'general') {
    return <GeneralPanel hidden={false} />
  }
  if (sectionKey === 'ai-settings') return <AiSettingsPanel anchorRef={aiProviderAnchorRef} attentionRequestId={aiProviderAttentionRequestId} />
  if (sectionKey === 'inbox') return <InboxPanel />
  if (sectionKey === 'availability') return <AvailabilityPanel hidden={false} />
  if (sectionKey === 'ai') return <AiAnalysisPanel hidden={false} />
  if (sectionKey === 'tags') return <TagManagerSectionPanel hidden={false} />
  if (sectionKey === 'url-cleaner') return <UrlCleanerPanel hidden={false} />
  if (sectionKey === 'rules') return <DomainRulesPanel hidden={false} />
  return <TaskPanel hidden={false} sectionKey={sectionKey} />
}

function OptionsPanelLoading() {
  return (
    <output
      className="flex min-h-40 items-center justify-center gap-2.5 text-[13px] text-ds-text-muted"
      aria-live="polite"
    >
      <DotMatrixLoader className="size-5" variant="bar" />
      <span>正在载入…</span>
    </output>
  )
}

function DeferredOptionsModals() {
  const modals = useOptionsModalsState()
  const open = modals.confirm.open || modals.move.open || modals.scope.open
  const [Modals, setModals] = useState<OptionsModalsComponent | null>(() => optionsModalsComponent)

  useEffect(() => {
    if (Modals || !open) {
      return
    }

    let active = true
    void loadOptionsModals().then((Component) => {
      if (active) {
        setModals(() => Component)
      }
    })

    return () => {
      active = false
    }
  }, [Modals, open])

  return Modals ? <Modals /> : null
}
