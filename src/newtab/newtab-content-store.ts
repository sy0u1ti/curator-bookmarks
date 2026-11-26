import {
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent
} from 'react'
import { createUiViewStoreSlice, useUiViewStoreSlice } from '../shared/ui-view-store.js'
import type { NewTabWorkspaceSettings } from '../shared/newtab-workspace-settings.js'
import type {
  NewTabBookmarkItem,
  NewTabRecordOpenHandler
} from './components/widgets/types.js'
import type { NewTabContentView } from './content-state.js'
import type {
  NewTabConsolidatedModuleKey,
  NewTabMigratedSubTabHints,
  NewTabModuleSettingKey,
  NewTabWidgetPlacementMap,
  NewTabWidgetSizeMap
} from './module-settings.js'

export interface NewtabContentLayoutNodes {
  aboveZoneRef: HTMLElement | null
  belowZoneRef: HTMLElement | null
  footerZoneRef: HTMLElement | null
  page: HTMLElement | null
  primaryContent: HTMLElement | null
  primarySlot: HTMLElement | null
  shell: HTMLElement | null
  utilityStack: HTMLElement | null
}

export interface NewtabContentHostProps {
  clock?: boolean
  spaces: boolean
  digest: boolean
  reminders: boolean
  rss: boolean
  focus: boolean
  countdown: boolean
  worldClock: boolean
  weather: boolean
  notes: boolean
  calculator: boolean
  quote: boolean
  order?: readonly NewTabModuleSettingKey[]
  placement?: Partial<NewTabWidgetPlacementMap>
  size?: Partial<NewTabWidgetSizeMap>
  initialSubTabHints?: NewTabMigratedSubTabHints
  onConsumeInitialTabHint?: (module: NewTabConsolidatedModuleKey) => void
  sharedBookmarks?: readonly NewTabBookmarkItem[]
  spaceBookmarks?: readonly NewTabBookmarkItem[]
  digestBookmarks?: readonly NewTabBookmarkItem[]
  openInNewTab?: boolean
  openSpaceInNewTab?: boolean
  openDigestInNewTab?: boolean
  openRssInNewTab?: boolean
  openRemindersInNewTab?: boolean
  workspaceSettings?: NewTabWorkspaceSettings
  onOpenBookmarkMenu?: (
    bookmark: NewTabBookmarkItem,
    event: ReactMouseEvent<HTMLElement>
  ) => void
  onRecordOpen?: NewTabRecordOpenHandler
  onBookmarkCreated?: () => void
  onOpenInbox?: () => void
}

export interface NewtabContentShellActions {
  onContextMenu: (event: ReactMouseEvent<HTMLDivElement>) => void
  onPointerDownCapture: (event: ReactPointerEvent<HTMLDivElement>) => void
}

const EMPTY_SHELL_ACTIONS: NewtabContentShellActions = {
  onContextMenu: () => {},
  onPointerDownCapture: () => {}
}

const newtabContentStore = createUiViewStoreSlice<NewTabContentView | null>(
  'newtab',
  'content',
  null
)
const newtabWidgetsDockStore = createUiViewStoreSlice<NewtabContentHostProps | null>(
  'newtab',
  'widgets-dock',
  null
)
let newtabContentLayoutNodes: NewtabContentLayoutNodes = createEmptyNewtabContentLayoutNodes()
let newtabContentShellActions: NewtabContentShellActions = EMPTY_SHELL_ACTIONS

const layoutNodeListeners = new Set<() => void>()
const layoutResizeListeners = new Set<() => void>()

function emitNewtabContentLayoutNodesChange(): void {
  layoutNodeListeners.forEach((listener) => listener())
}

export function notifyNewtabContentLayoutResize(): void {
  layoutResizeListeners.forEach((listener) => listener())
}

export function dispatchNewtabContentView(view: NewTabContentView): void {
  newtabContentStore.setState(view)
}

export function patchNewtabContentView(
  patcher: (view: NewTabContentView) => NewTabContentView
): void {
  const newtabContentView = newtabContentStore.getState()
  if (!newtabContentView) {
    return
  }
  newtabContentStore.setState(patcher(newtabContentView))
}

export function getNewtabContentView(): NewTabContentView | null {
  return newtabContentStore.getState()
}

export function dispatchNewtabWidgetsDockProps(props: NewtabContentHostProps | null): void {
  newtabWidgetsDockStore.setState(props)
}

export function getNewtabWidgetsDockProps(): NewtabContentHostProps | null {
  return newtabWidgetsDockStore.getState()
}

export function useNewtabWidgetsDockProps(): NewtabContentHostProps | null {
  return useUiViewStoreSlice(newtabWidgetsDockStore)
}

export function registerNewtabContentShellActions(actions: NewtabContentShellActions): () => void {
  newtabContentShellActions = actions
  return () => {
    if (newtabContentShellActions === actions) {
      newtabContentShellActions = EMPTY_SHELL_ACTIONS
    }
  }
}

export function dispatchNewtabContentShellContextMenu(
  event: ReactMouseEvent<HTMLDivElement>
): void {
  newtabContentShellActions.onContextMenu(event)
}

export function dispatchNewtabContentShellPointerDownCapture(
  event: ReactPointerEvent<HTMLDivElement>
): void {
  newtabContentShellActions.onPointerDownCapture(event)
}

export function createEmptyNewtabContentLayoutNodes(): NewtabContentLayoutNodes {
  return {
    aboveZoneRef: null,
    belowZoneRef: null,
    footerZoneRef: null,
    page: null,
    primaryContent: null,
    primarySlot: null,
    shell: null,
    utilityStack: null
  }
}

export function setNewtabContentLayoutNodes(nodes: NewtabContentLayoutNodes): void {
  newtabContentLayoutNodes = { ...nodes }
  emitNewtabContentLayoutNodesChange()
}

export function setNewtabContentShellNode(shell: HTMLElement | null): void {
  if (newtabContentLayoutNodes.shell === shell) {
    return
  }
  newtabContentLayoutNodes = {
    ...newtabContentLayoutNodes,
    shell
  }

  if (typeof window !== 'undefined') {
    window.queueMicrotask(emitNewtabContentLayoutNodesChange)
    return
  }

  emitNewtabContentLayoutNodesChange()
}

export function getNewtabContentLayoutNodes(): NewtabContentLayoutNodes {
  return newtabContentLayoutNodes
}

export function subscribeNewtabContentLayoutNodes(listener: () => void): () => void {
  layoutNodeListeners.add(listener)
  return () => {
    layoutNodeListeners.delete(listener)
  }
}

export function subscribeNewtabContentLayoutResize(listener: () => void): () => void {
  layoutResizeListeners.add(listener)
  return () => {
    layoutResizeListeners.delete(listener)
  }
}

export function useNewtabContentView(): NewTabContentView | null {
  return useUiViewStoreSlice(newtabContentStore)
}
