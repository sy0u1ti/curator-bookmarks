import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { Button } from '../ui/base/Button'
import { cx } from '../ui/base/utils'
import { Icon } from '../ui/icons/Icon'
import { ThemeProvider } from '../ui/theme/ThemeProvider'
import { SurfaceMaterialProvider } from '../ui/base/SurfaceMaterial'
import { NewtabFloatingSurface, NewtabGlassSurface } from './components/NewtabGlassSurface'
import { runIdle } from '../shared/idle'
import { NewtabBackgroundLayer } from './components/NewtabBackgroundLayer'
import { useNewtabAppChromeAttributes } from './components/NewtabBodyClassesHost'
import { NewtabContentHost } from './components/NewtabContentHost'
import { NewtabInstantWallpaperHost } from './components/NewtabInstantWallpaperHost'
import { NewtabScrollToTop } from './components/NewtabScrollToTop'
import {
  dispatchNewtabBookmarkChanged,
  dispatchNewtabBookmarkChildrenReordered,
  dispatchNewtabBookmarkCreated,
  dispatchNewtabBookmarkMoved,
  dispatchNewtabBookmarkRemoved
} from './newtab-bookmark-events-store'
import {
  dispatchNewtabContentShellContextMenu,
  dispatchNewtabContentShellPointerDownCapture,
  setNewtabContentShellNode
} from './newtab-content-store'
import {
  registerNewtabDeferredHostsWarmup,
  requestNewtabDeferredHosts,
  useNewtabDeferredHostsRequested
} from './newtab-drag-layer-store'
import { dispatchNewtabDocumentKeyDown } from './newtab-keyboard-store'
import {
  dispatchNewtabPageHide,
  dispatchNewtabVisibilityChange
} from './newtab-lifecycle-store'
import {
  dispatchNewtabWindowResize
} from './newtab-window-store'
import {
  dispatchNewtabSettingsDrawerOpenChange,
  setNewtabSettingsDrawerNodes,
  useNewtabSettingsDrawerOpen,
  useNewtabSettingsDrawerRequested
} from './newtab-settings-drawer-store'
import { useSettingsDrawerModalMode } from './settings-drawer-mode'
import { InputCaretHost } from '../ui/input-caret/InputCaretHost'
import {
  dispatchNewtabApplyGalleryWallpaper,
  dispatchNewtabRevertGalleryWallpaper,
  useNewtabBackgroundSettingsView
} from './newtab-background-settings-store'
import {
  useNewtabDeleteToastView,
  useNewtabNoticeToastView
} from './newtab-delete-toast-store'
import {
  requestMuteNewtabFocusAudio,
  useNewtabFocusAudio
} from './focus-audio-store'
import { useNewtabInstantWallpaperView } from './newtab-instant-wallpaper-store'
import { useNewtabFolderSourceView } from './newtab-folder-source-store'
import { setNewtabZenMode, useNewtabZenMode } from './newtab-zen-store'
import { hydrateBookmarkPeekEnabled } from '../ui/components/bookmark-peek-enabled-store'
import {
  hydrateNewtabPrivacyMode,
  setNewtabPrivacyMode,
  useNewtabPrivacyMode
} from './newtab-privacy-store'
import { useNewtabShortcutsOpen } from './newtab-shortcuts-store'
import { useWallpaperGalleryModalView } from './wallpaper-gallery-store'
import { applyWallpaperAdjustments, getEffectiveWallpaperAdjustments } from './wallpaper-adjustments'

const NewtabTextureLayer = lazy(() => import('./components/NewtabTextureLayer'))

const SOLID_BACKGROUND_NOISE_CLASS = 'newtab-solid-background-noise fixed inset-0 z-0 pointer-events-none overflow-hidden'
const DYNAMIC_BACKGROUND_STAGE_CLASS = 'newtab-dynamic-background-stage fixed inset-0 z-0 h-full w-full overflow-hidden pointer-events-none isolate [contain:strict] [transform:translateZ(0)]'
const NEWTAB_REDUCED_MOTION_DESCENDANTS_CLASS = [
  'motion-reduce:[&_*]:![animation:none]',
  'motion-reduce:[&_*::before]:![animation:none]',
  'motion-reduce:[&_*::after]:![animation:none]',
  'motion-reduce:[&_*]:![transform:none]',
  'motion-reduce:[&_*::before]:![transform:none]',
  'motion-reduce:[&_*::after]:![transform:none]'
].join(' ')
const NEWTAB_REDUCED_MOTION_SELF_CLASS =
  'motion-reduce:![animation:none] motion-reduce:![transform:none]'
const DEFERRED_HOSTS_IDLE_LOAD_DELAY_MS = 250
const LOADING_VISIBILITY_CLASS = 'opacity-100 visible [transition:opacity_var(--ui-motion-standard)_var(--ui-ease-standard),visibility_0s_linear_0s]'
const SETTINGS_TRIGGER_ZONE_BASE_CLASS = `settings-trigger-zone group/settings-trigger-zone fixed top-0 right-0 z-30 h-24 w-[min(360px,calc(100vw-18px))] ${LOADING_VISIBILITY_CLASS} ${NEWTAB_REDUCED_MOTION_SELF_CLASS}`
const SETTINGS_TRIGGER_ZONE_VISIBLE_CLASS = 'pointer-events-none'
const SETTINGS_TRIGGER_ZONE_AUTO_HIDE_CLASS = 'pointer-events-auto'
const SETTINGS_TRIGGER_BUTTON_BASE_CLASS = `settings-trigger absolute top-[18px] right-[18px] inline-flex h-10 min-h-[34px] w-10 min-w-10 cursor-pointer items-center justify-center rounded-[var(--ui-radius-control)] border border-[var(--newtab-glass-stroke)] [border-width:var(--newtab-glass-stroke-width)] bg-[var(--newtab-glass-bg-fill)] p-0 text-center leading-none text-[var(--ui-text-secondary)] shadow-none outline-none pointer-events-auto [filter:var(--newtab-glass-drop)] [transition:opacity_var(--ui-motion-standard)_var(--ui-ease-standard),background-color_var(--ui-motion-standard)_var(--ui-ease-standard),border-color_var(--ui-motion-standard)_var(--ui-ease-standard),color_var(--ui-motion-standard)_var(--ui-ease-standard),transform_var(--ui-motion-standard)_var(--ui-ease-standard)] [-webkit-backdrop-filter:var(--newtab-glass-backdrop-filter)] [backdrop-filter:var(--newtab-glass-backdrop-filter)] hover:border-[var(--newtab-glass-slider-fill)] hover:text-[var(--ui-text-primary)] focus-visible:border-[var(--newtab-glass-slider-fill)] focus-visible:text-[var(--ui-text-primary)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[3px] focus-visible:outline-[rgba(245,245,247,0.34)] aria-expanded:border-[var(--newtab-glass-slider-fill)] aria-expanded:text-[var(--ui-text-primary)] active:[transform:scale(var(--ui-press-scale))] motion-reduce:transition-none motion-reduce:transform-none [&_svg]:h-5 [&_svg]:w-5 [&_svg]:flex-none [&_svg]:fill-none [&_svg]:stroke-current [&_svg]:stroke-[1.8] [&_svg]:[stroke-linecap:round] [&_svg]:[stroke-linejoin:round] ${NEWTAB_REDUCED_MOTION_SELF_CLASS}`
const SETTINGS_TRIGGER_BUTTON_VISIBLE_CLASS = 'opacity-100'
const SETTINGS_TRIGGER_BUTTON_AUTO_HIDE_CLASS = 'translate-x-2 -translate-y-2 scale-[0.98] opacity-0 group-hover/settings-trigger-zone:translate-x-0 group-hover/settings-trigger-zone:translate-y-0 group-hover/settings-trigger-zone:scale-100 group-hover/settings-trigger-zone:opacity-100 group-focus-within/settings-trigger-zone:translate-x-0 group-focus-within/settings-trigger-zone:translate-y-0 group-focus-within/settings-trigger-zone:scale-100 group-focus-within/settings-trigger-zone:opacity-100 aria-expanded:translate-x-0 aria-expanded:translate-y-0 aria-expanded:scale-100 aria-expanded:opacity-100 [@media(hover:none)]:translate-x-0 [@media(hover:none)]:translate-y-0 [@media(hover:none)]:scale-100 [@media(hover:none)]:opacity-100'
const SETTINGS_BACKDROP_BASE_CLASS = 'settings-backdrop fixed inset-0 z-[10015] bg-transparent pointer-events-none'
const WALLPAPER_LOADING_INDICATOR_CLASS = 'wallpaper-loading-indicator fixed inset-0 z-[2] grid place-items-center p-6 pointer-events-none'
const WALLPAPER_LOADING_INDICATOR_HIDDEN_CLASS = 'opacity-0 invisible translate-y-1 scale-[0.98] [transition:opacity_var(--ui-motion-standard)_var(--ui-ease-standard),transform_var(--ui-motion-standard)_var(--ui-ease-standard),visibility_0s_linear_var(--ui-motion-standard)]'
const WALLPAPER_LOADING_INDICATOR_VISIBLE_CLASS = 'opacity-100 visible translate-y-0 scale-100 [transition:opacity_var(--ui-motion-standard)_var(--ui-ease-standard),transform_var(--ui-motion-standard)_var(--ui-ease-standard),visibility_0s_linear_0s]'
const WALLPAPER_LOADING_CARD_CLASS = 'wallpaper-loading-card grid h-12 w-12 place-items-center rounded-ds-sm border border-[rgba(245,245,247,0.14)] bg-[rgba(18,18,19,0.9)] text-[rgba(245,245,247,0.78)]'
const WALLPAPER_LOADING_LOADER_CLASS = 'wallpaper-loading-loader inline-flex h-3.5 w-[30px] items-center gap-1'
const WALLPAPER_LOADING_DOT_CLASS = 'block h-1.5 w-1.5 rounded-full bg-current opacity-[0.32] animate-[wallpaper-loading-loader-pulse_900ms_var(--ui-ease-standard)_infinite_both] motion-reduce:animate-none'
const ZEN_PILL_BUTTON_CLASS =
  'inline-flex shrink-0 items-center gap-2 whitespace-nowrap px-4 py-2 rounded-full text-xs font-medium text-ds-text-primary cursor-pointer transition-opacity duration-ds-fast ease-ds-standard hover:opacity-100 opacity-85 focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ds-focus)] motion-reduce:transition-none'
const CORNER_PILL_BUTTON_CLASS =
  'inline-flex min-h-9 shrink-0 cursor-pointer items-center gap-2 whitespace-nowrap rounded-full border border-[var(--newtab-glass-stroke)] px-3.5 text-xs font-medium text-ds-text-primary transition-opacity duration-ds-fast ease-ds-standard opacity-90 hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ds-focus)] motion-reduce:transition-none'
const NEWTAB_SHELL_CLASS = `newtab-shell relative z-[1] grid h-screen h-dvh grid-rows-[minmax(100%,auto)] items-start justify-items-center overflow-x-hidden overflow-y-auto [scrollbar-gutter:stable_both-edges] px-[clamp(14px,5vw,72px)] pt-[clamp(18px,5vh,46px)] pb-[clamp(24px,6vh,64px)] select-none [-webkit-user-select:none] [line-break:strict] [hanging-punctuation:allow-end] [text-spacing-trim:trim-start] [text-autospace:normal] [&_:where(input,textarea,button,code,kbd,pre,samp,.bookmark-url,.newtab-search-input)]:[line-break:auto] [&_:where(input,textarea,button,code,kbd,pre,samp,.bookmark-url,.newtab-search-input)]:[hanging-punctuation:none] [&_:where(input,textarea,button,code,kbd,pre,samp,.bookmark-url,.newtab-search-input)]:[text-spacing-trim:space-all] [&_:where(input,textarea,button,code,kbd,pre,samp,.bookmark-url,.newtab-search-input)]:[text-autospace:no-autospace] [&_a]:[-webkit-user-drag:none] [&_img]:[-webkit-user-drag:none] [&::-webkit-scrollbar]:w-2 [&::-webkit-scrollbar-button]:hidden [&::-webkit-scrollbar-track]:bg-transparent [&::-webkit-scrollbar-thumb]:rounded-full [&::-webkit-scrollbar-thumb]:border-2 [&::-webkit-scrollbar-thumb]:border-transparent [&::-webkit-scrollbar-thumb]:bg-[rgba(245,245,247,0.18)] [&::-webkit-scrollbar-thumb]:bg-clip-padding ${LOADING_VISIBILITY_CLASS} ${NEWTAB_REDUCED_MOTION_DESCENDANTS_CLASS}`

export { requestNewtabDeferredHosts }

type SettingsDrawerHostComponent = (typeof import('./components/SettingsDrawer'))['SettingsDrawerHost']
type NewtabDeferredHostsComponent = (typeof import('./components/NewtabDeferredHosts'))['NewtabDeferredHosts']
type WallpaperGalleryModalComponent = (typeof import('./components/WallpaperGalleryModal'))['WallpaperGalleryModal']
type NewtabShortcutsModalComponent = (typeof import('./components/NewtabShortcutsModal'))['NewtabShortcutsModal']

let settingsDrawerHostComponent: SettingsDrawerHostComponent | null = null
let settingsDrawerHostPromise: Promise<SettingsDrawerHostComponent> | null = null
let newtabDeferredHostsComponent: NewtabDeferredHostsComponent | null = null
let newtabDeferredHostsPromise: Promise<NewtabDeferredHostsComponent> | null = null
let wallpaperGalleryModalComponent: WallpaperGalleryModalComponent | null = null
let wallpaperGalleryModalPromise: Promise<WallpaperGalleryModalComponent> | null = null
let newtabShortcutsModalComponent: NewtabShortcutsModalComponent | null = null
let newtabShortcutsModalPromise: Promise<NewtabShortcutsModalComponent> | null = null

function loadSettingsDrawerHost(): Promise<SettingsDrawerHostComponent> {
  if (settingsDrawerHostComponent) {
    return Promise.resolve(settingsDrawerHostComponent)
  }
  settingsDrawerHostPromise ||= import('./components/SettingsDrawer').then((module) => {
    settingsDrawerHostComponent = module.SettingsDrawerHost
    return module.SettingsDrawerHost
  })
  return settingsDrawerHostPromise
}

function loadNewtabDeferredHosts(): Promise<NewtabDeferredHostsComponent> {
  if (newtabDeferredHostsComponent) {
    return Promise.resolve(newtabDeferredHostsComponent)
  }
  newtabDeferredHostsPromise ||= import('./components/NewtabDeferredHosts').then((module) => {
    newtabDeferredHostsComponent = module.NewtabDeferredHosts
    return module.NewtabDeferredHosts
  })
  return newtabDeferredHostsPromise
}

registerNewtabDeferredHostsWarmup(() => {
  void loadNewtabDeferredHosts()
})

function loadWallpaperGalleryModal(): Promise<WallpaperGalleryModalComponent> {
  if (wallpaperGalleryModalComponent) {
    return Promise.resolve(wallpaperGalleryModalComponent)
  }
  wallpaperGalleryModalPromise ||= import('./components/WallpaperGalleryModal').then((module) => {
    wallpaperGalleryModalComponent = module.WallpaperGalleryModal
    return module.WallpaperGalleryModal
  })
  return wallpaperGalleryModalPromise
}

function loadNewtabShortcutsModal(): Promise<NewtabShortcutsModalComponent> {
  if (newtabShortcutsModalComponent) {
    return Promise.resolve(newtabShortcutsModalComponent)
  }
  newtabShortcutsModalPromise ||= import('./components/NewtabShortcutsModal').then((module) => {
    newtabShortcutsModalComponent = module.NewtabShortcutsModal
    return module.NewtabShortcutsModal
  })
  return newtabShortcutsModalPromise
}

function subscribeToNewtabBookmarkEvents(): () => void {
  const bookmarks = typeof chrome === 'undefined' ? null : chrome.bookmarks
  if (!bookmarks) {
    return () => undefined
  }

  bookmarks.onCreated.addListener(dispatchNewtabBookmarkCreated)
  bookmarks.onRemoved.addListener(dispatchNewtabBookmarkRemoved)
  bookmarks.onChanged.addListener(dispatchNewtabBookmarkChanged)
  bookmarks.onMoved.addListener(dispatchNewtabBookmarkMoved)
  bookmarks.onChildrenReordered.addListener(dispatchNewtabBookmarkChildrenReordered)
  return () => {
    bookmarks.onCreated.removeListener(dispatchNewtabBookmarkCreated)
    bookmarks.onRemoved.removeListener(dispatchNewtabBookmarkRemoved)
    bookmarks.onChanged.removeListener(dispatchNewtabBookmarkChanged)
    bookmarks.onMoved.removeListener(dispatchNewtabBookmarkMoved)
    bookmarks.onChildrenReordered.removeListener(dispatchNewtabBookmarkChildrenReordered)
  }
}

export function NewtabApp({ onOpenSettings }: { onOpenSettings: () => void }) {
  return (
    <ThemeProvider>
      <InputCaretHost />
      <SurfaceMaterialProvider component={NewtabFloatingSurface}>
        <NewtabShell onOpenSettings={onOpenSettings} />
      </SurfaceMaterialProvider>
    </ThemeProvider>
  )
}

function NewtabShell({ onOpenSettings }: { onOpenSettings: () => void }) {
  const backgroundSettings = useNewtabBackgroundSettingsView()
  const folderSource = useNewtabFolderSourceView()
  const instantWallpaper = useNewtabInstantWallpaperView()
  const settingsDrawerOpen = useNewtabSettingsDrawerOpen()
  const settingsDrawerRequested = useNewtabSettingsDrawerRequested()
  const settingsDrawerModal = useSettingsDrawerModalMode()
  const appChromeAttributes = useNewtabAppChromeAttributes()
  const zenMode = useNewtabZenMode()
  const privacyMode = useNewtabPrivacyMode()
  const focusAudio = useNewtabFocusAudio()
  const deleteToast = useNewtabDeleteToastView()
  const noticeToast = useNewtabNoticeToastView()
  const wallpaperGalleryView = useWallpaperGalleryModalView()
  const shortcutsOpen = useNewtabShortcutsOpen()
  const autoHideSettingsTrigger = folderSource.general.hideSettingsTrigger
  const shellRef = useRef<HTMLDivElement | null>(null)
  const wallpaperAdjustmentsHostRef = useRef<HTMLDivElement | null>(null)
  const backgroundStageRef = useRef<HTMLDivElement | null>(null)
  const settingsBackdropRef = useRef<HTMLButtonElement | null>(null)
  const settingsTriggerRef = useRef<HTMLButtonElement | null>(null)
  const settingsTriggerZoneRef = useRef<HTMLDivElement | null>(null)
  const zenExitButtonRef = useRef<HTMLButtonElement | null>(null)
  const zenPreviousFocusRef = useRef<HTMLElement | null>(null)
  const wasZenModeRef = useRef(false)
  const [settingsDrawerHostRequested, setSettingsDrawerHostRequested] = useState(false)
  const [wallpaperGalleryRequested, setWallpaperGalleryRequested] = useState(false)
  const [shortcutsRequested, setShortcutsRequested] = useState(false)
  const hideMainShell = zenMode || (settingsDrawerOpen && settingsDrawerModal)
  const activeFocusAudioLabel = focusAudio.soundLabel || '专注声场'
  const focusAudioMuteAriaLabel = `暂停背景音（${activeFocusAudioLabel}）`
  const showCornerFocusAudioPill =
    focusAudio.playing &&
    !zenMode &&
    !settingsDrawerOpen &&
    !deleteToast &&
    !noticeToast
  const settingsBackgroundProps = settingsDrawerOpen && settingsDrawerModal
    ? {
        'aria-hidden': true,
        inert: true
      }
    : {}

  const handleMuteFocusAudio = (
    restoreZenExitFocus: boolean,
    triggerButton: HTMLButtonElement
  ) => {
    const shouldRestoreFocus =
      restoreZenExitFocus &&
      document.activeElement === triggerButton &&
      triggerButton.matches(':focus-visible')
    requestMuteNewtabFocusAudio()
    if (shouldRestoreFocus) {
      zenExitButtonRef.current?.focus()
    }
  }

  useEffect(() => {
    void hydrateNewtabPrivacyMode()
    void hydrateBookmarkPeekEnabled()
  }, [])

  useEffect(() => {
    if (wallpaperGalleryView.open && !wallpaperGalleryRequested) {
      setWallpaperGalleryRequested(true)
    }
  }, [wallpaperGalleryView.open, wallpaperGalleryRequested])

  useEffect(() => {
    if (shortcutsOpen && !shortcutsRequested) {
      setShortcutsRequested(true)
    }
  }, [shortcutsOpen, shortcutsRequested])

  useLayoutEffect(() => {
    setNewtabContentShellNode(shellRef.current)
    return () => {
      setNewtabContentShellNode(null)
    }
  }, [])

  useLayoutEffect(() => {
    const wallpaper = document.getElementById('newtab-wallpaper-stage')
    const stage = backgroundStageRef.current
    if (wallpaper && stage && wallpaper.parentElement !== stage) {
      stage.prepend(wallpaper)
    }
    const texture = document.getElementById('newtab-texture-stage')
    if (texture && stage && texture.parentElement !== stage) {
      stage.append(texture)
    }
    const host = wallpaperAdjustmentsHostRef.current
    const layer = document.getElementById('newtab-wallpaper-dim')
    if (layer && host && layer.parentElement !== host) {
      host.append(layer)
    }
  }, [])

  useLayoutEffect(() => {
    setNewtabSettingsDrawerNodes({
      backdrop: settingsBackdropRef.current,
      trigger: settingsTriggerRef.current
    })
    return () => {
      setNewtabSettingsDrawerNodes({
        backdrop: null,
        trigger: null
      })
    }
  }, [])

  useLayoutEffect(() => {
    if (!backgroundSettings.ready) return
    applyWallpaperAdjustments(document.documentElement, getEffectiveWallpaperAdjustments(backgroundSettings))
  }, [
    backgroundSettings.ready,
    backgroundSettings.type,
    backgroundSettings.wallpaperEnabled,
    backgroundSettings.wallpaperStyle,
    backgroundSettings.wallpaperBlur,
    backgroundSettings.wallpaperDim
  ])

  useEffect(() => {
    const handleVisibilityChange = () => {
      dispatchNewtabVisibilityChange(document.visibilityState)
    }
    const unsubscribeBookmarkEvents = subscribeToNewtabBookmarkEvents()

    document.addEventListener('keydown', dispatchNewtabDocumentKeyDown)
    document.addEventListener('visibilitychange', handleVisibilityChange)
    window.addEventListener('pagehide', dispatchNewtabPageHide)
    window.addEventListener('resize', dispatchNewtabWindowResize)
    return () => {
      unsubscribeBookmarkEvents()
      document.removeEventListener('keydown', dispatchNewtabDocumentKeyDown)
      document.removeEventListener('visibilitychange', handleVisibilityChange)
      window.removeEventListener('pagehide', dispatchNewtabPageHide)
      window.removeEventListener('resize', dispatchNewtabWindowResize)
    }
  }, [])

  useLayoutEffect(() => {
    if (zenMode && !wasZenModeRef.current) {
      wasZenModeRef.current = true
      const activeElement = document.activeElement instanceof HTMLElement ? document.activeElement : null
      zenPreviousFocusRef.current =
        activeElement &&
        activeElement !== document.body &&
        !zenExitButtonRef.current?.contains(activeElement)
          ? activeElement
          : null
      if (shellRef.current) {
        shellRef.current.inert = hideMainShell
      }
      if (settingsTriggerZoneRef.current) {
        settingsTriggerZoneRef.current.inert = zenMode
      }
      const exitButton = zenExitButtonRef.current ?? document.getElementById('newtab-zen-exit')
      if (exitButton instanceof HTMLElement) {
        exitButton.focus()
      } else {
        activeElement?.blur()
      }
      return
    }

    if (shellRef.current) {
      shellRef.current.inert = hideMainShell
    }
    if (settingsTriggerZoneRef.current) {
      settingsTriggerZoneRef.current.inert = zenMode
    }

    if (!zenMode && wasZenModeRef.current) {
      wasZenModeRef.current = false
      const previousFocus = zenPreviousFocusRef.current
      zenPreviousFocusRef.current = null
      if (previousFocus && previousFocus.isConnected && !previousFocus.closest('[inert]')) {
        previousFocus.focus()
      } else if (settingsTriggerRef.current && settingsTriggerRef.current.isConnected && !settingsDrawerOpen) {
        settingsTriggerRef.current.focus()
      }
    }
  }, [hideMainShell, settingsDrawerOpen, zenMode])

  return (
    <div {...appChromeAttributes} onPointerDownCapture={dispatchNewtabContentShellPointerDownCapture}>
      <NewtabInstantWallpaperHost />
      <div id="newtab-dynamic-background-stage" ref={backgroundStageRef} className={DYNAMIC_BACKGROUND_STAGE_CLASS} aria-hidden="true">
        <NewtabBackgroundLayer loadingWallpaper={instantWallpaper.loading} />
        <SolidBackgroundNoiseLayer active={backgroundSettings.type === 'color'} />
        {backgroundSettings.type === 'texture' ? (
          <Suspense fallback={null}><NewtabTextureLayer /></Suspense>
        ) : null}
        <div
          id="newtab-wallpaper-adjustments-host"
          className="contents"
          ref={wallpaperAdjustmentsHostRef}
          aria-hidden="true"
        ></div>
      </div>
      <WallpaperLoadingIndicator />

      <div
        ref={settingsTriggerZoneRef}
        className={cx(
          SETTINGS_TRIGGER_ZONE_BASE_CLASS,
          autoHideSettingsTrigger ? SETTINGS_TRIGGER_ZONE_AUTO_HIDE_CLASS : SETTINGS_TRIGGER_ZONE_VISIBLE_CLASS,
          zenMode && 'opacity-0 pointer-events-none'
        )}
        aria-hidden={zenMode || undefined}
      >
        <NewtabGlassSurface as={Button}
          id="newtab-settings-trigger"
          className={getSettingsTriggerButtonClass(autoHideSettingsTrigger)}
          ref={settingsTriggerRef}
          type="button"
          aria-label="打开设置"
          aria-controls="newtab-settings-drawer"
          aria-expanded={settingsDrawerOpen ? 'true' : 'false'}
          aria-hidden={settingsDrawerOpen || zenMode || undefined}
          tabIndex={settingsDrawerOpen || zenMode ? -1 : 0}
          {...settingsBackgroundProps}
          onClick={() => {
            setSettingsDrawerHostRequested(true)
            onOpenSettings()
          }}
          unstyled
        >
          <Icon name="Settings" size={18} aria-hidden="true" />
        </NewtabGlassSurface>
      </div>

      <Button
        id="newtab-settings-backdrop"
        className={SETTINGS_BACKDROP_BASE_CLASS}
        ref={settingsBackdropRef}
        type="button"
        aria-label="关闭设置"
        aria-hidden="true"
        tabIndex={-1}
        data-close-settings
        onClick={() => dispatchNewtabSettingsDrawerOpenChange(false)}
        unstyled
      />
      <div
        id="newtab-root"
        className={cx(
          NEWTAB_SHELL_CLASS,
          'transition-[opacity,transform] duration-ds-standard ease-ds-standard motion-reduce:transition-none',
          zenMode && 'opacity-0 pointer-events-none scale-[0.985] motion-reduce:scale-100'
        )}
        ref={shellRef}
        onContextMenu={dispatchNewtabContentShellContextMenu}
        aria-hidden={hideMainShell || undefined}
      >
        <NewtabContentHost shellRef={shellRef} />
      </div>
      {zenMode ? (
        <div className="fixed bottom-6 left-1/2 -translate-x-1/2 z-[180] flex max-w-[calc(100vw-24px)] flex-wrap items-center justify-center gap-2">
          <NewtabGlassSurface
            as={Button}
            id="newtab-zen-exit"
            ref={zenExitButtonRef}
            tone="chip"
            type="button"
            className={ZEN_PILL_BUTTON_CLASS}
            onClick={() => setNewtabZenMode(false)}
            aria-label="退出专注壁纸模式"
            unstyled
          >
            <Icon name="Eye" size={14} aria-hidden="true" />
            <span>退出专注壁纸模式 · Alt+Z</span>
          </NewtabGlassSurface>
          {focusAudio.playing ? (
            <NewtabGlassSurface
              as={Button}
              id="newtab-zen-audio-mute"
              tone="chip"
              type="button"
              className={ZEN_PILL_BUTTON_CLASS}
              onClick={(event) => handleMuteFocusAudio(true, event.currentTarget)}
              aria-label={focusAudioMuteAriaLabel}
              title={focusAudioMuteAriaLabel}
              unstyled
            >
              <Icon name="Volume2" size={14} className="shrink-0 text-ds-accent-text" aria-hidden="true" />
              <span>{activeFocusAudioLabel}</span>
            </NewtabGlassSurface>
          ) : null}
        </div>
      ) : null}
      {privacyMode && !zenMode && !settingsDrawerOpen ? (
        <div className="fixed top-[18px] left-[18px] z-[40]">
          <NewtabGlassSurface
            as={Button}
            id="newtab-privacy-exit-pill"
            tone="chip"
            type="button"
            className={CORNER_PILL_BUTTON_CLASS}
            onClick={() => {
              void setNewtabPrivacyMode(false)
            }}
            aria-label="退出隐私护盾（快捷键 Alt+P）"
            title="点击或按 Alt+P 退出隐私护盾"
            unstyled
          >
            <Icon name="EyeOff" size={14} className="text-ds-accent-text" aria-hidden="true" />
            <span>退出隐私护盾 · Alt+P</span>
          </NewtabGlassSurface>
        </div>
      ) : null}
      {showCornerFocusAudioPill ? (
        <div className="fixed bottom-[18px] left-[18px] z-30">
          <NewtabGlassSurface
            as={Button}
            id="newtab-focus-audio-pill"
            tone="chip"
            type="button"
            className={CORNER_PILL_BUTTON_CLASS}
            onClick={(event) => handleMuteFocusAudio(false, event.currentTarget)}
            aria-label={focusAudioMuteAriaLabel}
            title={focusAudioMuteAriaLabel}
            unstyled
          >
            <Icon name="Volume2" size={14} className="shrink-0 text-ds-accent-text" aria-hidden="true" />
            <span>{activeFocusAudioLabel}</span>
          </NewtabGlassSurface>
        </div>
      ) : null}
      <NewtabScrollToTop shellRef={shellRef} suppressed={settingsDrawerOpen || zenMode} />
      <DeferredSettingsDrawerHost requested={settingsDrawerHostRequested || settingsDrawerRequested || settingsDrawerOpen} />
      <DeferredWallpaperGalleryHost requested={wallpaperGalleryRequested || wallpaperGalleryView.open} />
      <DeferredShortcutsModalHost requested={shortcutsRequested || shortcutsOpen} />
      <DeferredNewtabHosts />
    </div>
  )
}

function DeferredNewtabHosts() {
  const [Host, setHost] = useState<NewtabDeferredHostsComponent | null>(newtabDeferredHostsComponent)
  const requested = useNewtabDeferredHostsRequested()

  useEffect(() => {
    if (Host) {
      return
    }

    let active = true
    if (requested) {
      void loadNewtabDeferredHosts().then((Component) => {
        if (active) {
          setHost(() => Component)
        }
      })
      return () => {
        active = false
      }
    }

    const delayTimer = window.setTimeout(() => {
      runIdle(() => {
        void loadNewtabDeferredHosts().then((Component) => {
          if (active) {
            setHost(() => Component)
          }
        })
      }, { timeout: 1200 })
    }, DEFERRED_HOSTS_IDLE_LOAD_DELAY_MS)
    return () => {
      active = false
      window.clearTimeout(delayTimer)
    }
  }, [Host, requested])

  return Host ? <Host /> : null
}

function DeferredSettingsDrawerHost({ requested }: { requested: boolean }) {
  const [Host, setHost] = useState<SettingsDrawerHostComponent | null>(settingsDrawerHostComponent)

  useEffect(() => {
    if (Host || !requested) {
      return
    }

    let active = true
    void loadSettingsDrawerHost().then((Component) => {
      if (active) {
        setHost(() => Component)
      }
    })

    return () => {
      active = false
    }
  }, [Host, requested])

  return Host ? <Host /> : null
}

function handleApplyGalleryWallpaper(item: { fullUrl: string; title: string }) {
  dispatchNewtabApplyGalleryWallpaper(item.fullUrl, item.title)
}

function handleRevertGalleryWallpaper(snapshot: { type: string; url: string }) {
  dispatchNewtabRevertGalleryWallpaper(snapshot)
}

function DeferredWallpaperGalleryHost({ requested }: { requested: boolean }) {
  const [Host, setHost] = useState<WallpaperGalleryModalComponent | null>(wallpaperGalleryModalComponent)

  useEffect(() => {
    if (Host || !requested) {
      return
    }

    let active = true
    void loadWallpaperGalleryModal().then((Component) => {
      if (active) {
        setHost(() => Component)
      }
    })

    return () => {
      active = false
    }
  }, [Host, requested])

  return Host ? (
    <Host
      onApplyWallpaper={handleApplyGalleryWallpaper}
      onRevertWallpaper={handleRevertGalleryWallpaper}
    />
  ) : null
}

function DeferredShortcutsModalHost({ requested }: { requested: boolean }) {
  const [Host, setHost] = useState<NewtabShortcutsModalComponent | null>(newtabShortcutsModalComponent)

  useEffect(() => {
    if (Host || !requested) {
      return
    }

    let active = true
    void loadNewtabShortcutsModal().then((Component) => {
      if (active) {
        setHost(() => Component)
      }
    })

    return () => {
      active = false
    }
  }, [Host, requested])

  return Host ? <Host /> : null
}

function SolidBackgroundNoiseLayer({ active }: { active: boolean }) {
  return (
    <div
      id="newtab-solid-background-noise"
      className={SOLID_BACKGROUND_NOISE_CLASS}
      data-active={active ? 'true' : 'false'}
      aria-hidden="true"
    />
  )
}

function getSettingsTriggerButtonClass(autoHide: boolean, className = ''): string {
  return cx(
    SETTINGS_TRIGGER_BUTTON_BASE_CLASS,
    autoHide ? SETTINGS_TRIGGER_BUTTON_AUTO_HIDE_CLASS : SETTINGS_TRIGGER_BUTTON_VISIBLE_CLASS,
    className
  )
}

function WallpaperLoadingIndicator() {
  const instantWallpaper = useNewtabInstantWallpaperView()
  const visible = instantWallpaper.loading && instantWallpaper.loaderVisible

  return (
    <output
      className={cx(
        WALLPAPER_LOADING_INDICATOR_CLASS,
        visible ? WALLPAPER_LOADING_INDICATOR_VISIBLE_CLASS : WALLPAPER_LOADING_INDICATOR_HIDDEN_CLASS
      )}
      aria-live="polite"
      aria-label="正在加载背景图"
    >
      <div className={WALLPAPER_LOADING_CARD_CLASS}>
        <div className={WALLPAPER_LOADING_LOADER_CLASS} aria-hidden="true">
          <span className={WALLPAPER_LOADING_DOT_CLASS}></span>
          <span className={cx(WALLPAPER_LOADING_DOT_CLASS, '[animation-delay:120ms]')}></span>
          <span className={cx(WALLPAPER_LOADING_DOT_CLASS, '[animation-delay:240ms]')}></span>
        </div>
      </div>
    </output>
  )
}
