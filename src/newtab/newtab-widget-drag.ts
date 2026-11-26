import type {
  KeyboardEvent as ReactKeyboardEvent,
  PointerEvent as ReactPointerEvent
} from 'react'
import {
  getMotionDurationMs,
  getMotionEasing,
  prefersReducedMotion
} from '../shared/motion.js'
import {
  NEW_TAB_WIDGET_ZONES,
  dispatchNewtabModuleOrderMove,
  dispatchNewtabModuleZoneChange,
  isNewTabDockModuleKey,
  isNewTabWidgetZone,
  type NewTabDockModuleSettingKey,
  type NewTabWidgetZone
} from './module-settings.js'
import {
  NEW_TAB_WIDGET_ZONE_LABELS,
  getNewTabWidgetLayoutProfile
} from './newtab-widget-layout.js'
import { getNewtabContentLayoutNodes } from './newtab-content-store.js'
import {
  dispatchWidgetDragGhostView,
  patchWidgetDragGhostView,
  requestNewtabDeferredHosts
} from './newtab-drag-layer-store.js'
import {
  dispatchNewtabDragUiView,
  getNewtabDragUiView
} from './newtab-drag-ui-store.js'
import { getNewtabPrivacyMode } from './newtab-privacy-store.js'
import { getNewtabZenMode } from './newtab-zen-store.js'

export const WIDGET_DRAG_HANDLE_MOVE_THRESHOLD_PX = 6
export const WIDGET_DRAG_HANDLE_HOLD_MS = 140
export const WIDGET_DRAG_BODY_HOLD_MS = 240
export const WIDGET_DRAG_BODY_MOUSE_CANCEL_PX = 8
export const WIDGET_DRAG_TOUCH_CANCEL_PX = 10
export const WIDGET_DRAG_PENDING_FEEDBACK_DELAY_MS = 60
export const WIDGET_DRAG_GHOST_MAX_WIDTH_PX = 300
export const WIDGET_DRAG_GHOST_HEIGHT_PX = 64
export const WIDGET_DRAG_GHOST_POINTER_OFFSET_Y = 24
export const WIDGET_DRAG_ZONE_TOLERANCE_PX = 24
export const WIDGET_DRAG_SLOT_HYSTERESIS_PX = 8
export const WIDGET_DRAG_EDGE_SCROLL_ZONE_PX = 64
export const WIDGET_DRAG_EDGE_SCROLL_MIN_STEP_PX = 4
export const WIDGET_DRAG_EDGE_SCROLL_MAX_STEP_PX = 18
export const WIDGET_DRAG_CLICK_SUPPRESS_MS = 280

const WIDGET_DRAG_EXCLUDED_SELECTOR = [
  'button',
  'a[href]',
  'input',
  'textarea',
  'select',
  'option',
  'label',
  'summary',
  '[role="button"]',
  '[role="link"]',
  '[role="slider"]',
  '[role="switch"]',
  '[role="tab"]',
  '[role="menuitem"]',
  '[role="checkbox"]',
  '[role="combobox"]',
  '[role="listbox"]',
  '[role="textbox"]',
  '[contenteditable="true"]',
  '[contenteditable=""]',
  '[data-widget-no-drag]'
].join(', ')

export interface WidgetDragRectLike {
  top: number
  bottom: number
  left: number
  right: number
  width: number
  height: number
}

export interface WidgetDropZoneRects {
  above: WidgetDragRectLike | null
  below: WidgetDragRectLike | null
  footer: WidgetDragRectLike | null
  primary: WidgetDragRectLike | null
}

export interface WidgetSiblingGeometry {
  key: NewTabDockModuleSettingKey
  orderIndex: number
  rect: WidgetDragRectLike
}

export interface NewtabWidgetDragHostCallbacks {
  commitMove: (
    draggedKey: NewTabDockModuleSettingKey,
    targetZone: NewTabWidgetZone,
    targetIndex: number
  ) => void
  reorderInZone?: (
    moduleKey: NewTabDockModuleSettingKey,
    direction: 'up' | 'down'
  ) => void
  moveAcrossZone?: (
    moduleKey: NewTabDockModuleSettingKey,
    direction: 'up' | 'down'
  ) => void
  isInteractionBlocked?: () => boolean
  requestDeferredHosts?: () => void
  getZoneModuleKeys?: (zone: NewTabWidgetZone) => readonly NewTabDockModuleSettingKey[]
}

interface WidgetDragPointerSample {
  clientX?: number
  clientY?: number
  offsetX?: number
  offsetY?: number
}

interface WidgetDragSession {
  phase: 'pending' | 'dragging'
  pointerId: number
  pointerType: string
  moduleKey: NewTabDockModuleSettingKey
  sourceZone: NewTabWidgetZone
  sourceIndex: number
  sourceWidth: number
  fromHandle: boolean
  startX: number
  startY: number
  currentX: number
  currentY: number
  ghostWidth: number
  targetZone: NewTabWidgetZone
  targetIndex: number
  pendingFeedbackTimer: number
  holdActivateTimer: number
  ghostMoveFrame: number
  edgeScrollFrame: number
  lastFlipX: number
  lastFlipY: number
  initialScrollTop: number
  zoneSlotSnapshots: Partial<Record<NewTabWidgetZone, { scrollTop: number; siblings: WidgetSiblingGeometry[] }>>
}

let hostCallbacks: Partial<NewtabWidgetDragHostCallbacks> = {}
let activeSession: WidgetDragSession | null = null
let suppressClickUntil = 0
let clickSuppressListenerBound = false
let settleGeneration = 0

export function configureNewtabWidgetDragHost(
  callbacks: Partial<NewtabWidgetDragHostCallbacks>
): () => void {
  const nextCallbacks = { ...callbacks }
  hostCallbacks = nextCallbacks
  return () => {
    if (hostCallbacks === nextCallbacks) {
      hostCallbacks = {}
    }
  }
}

export function isWidgetDragActive(): boolean {
  return activeSession !== null && activeSession.phase === 'dragging'
}

export function shouldSuppressWidgetDragClick(): boolean {
  return Date.now() < suppressClickUntil
}

export function isWidgetDragExcludedTarget(
  target: EventTarget | null,
  cardRoot: HTMLElement,
  pointer?: WidgetDragPointerSample
): boolean {
  const element = resolveElementFromTarget(target)
  if (!element || !cardRoot.contains(element)) {
    return true
  }

  let current: Element | null = element
  while (current && current !== cardRoot) {
    if (current.matches(WIDGET_DRAG_EXCLUDED_SELECTOR)) {
      return true
    }
    if (current instanceof HTMLElement && current.isContentEditable) {
      return true
    }
    if (pointer && isPointerOnScrollbarTrack(current, pointer, current === element)) {
      return true
    }
    current = current.parentElement
  }

  if (pointer && isPointerOnScrollbarTrack(cardRoot, pointer, cardRoot === element)) {
    return true
  }

  return false
}

export function resolveWidgetDropZone(
  clientY: number,
  currentZone: NewTabWidgetZone,
  rects: WidgetDropZoneRects
): NewTabWidgetZone {
  const candidates: Array<{
    zone: NewTabWidgetZone
    insideRaw: boolean
    distance: number
  }> = []

  for (const zone of NEW_TAB_WIDGET_ZONES) {
    const rect = rects[zone]
    if (!rect || (rect.width <= 0 && rect.height <= 0)) {
      continue
    }
    const expandedTop = rect.top - WIDGET_DRAG_ZONE_TOLERANCE_PX
    const expandedBottom = rect.bottom + WIDGET_DRAG_ZONE_TOLERANCE_PX
    if (clientY >= expandedTop && clientY <= expandedBottom) {
      const insideRaw = clientY >= rect.top && clientY <= rect.bottom
      const distance = insideRaw
        ? 0
        : clientY < rect.top
          ? rect.top - clientY
          : clientY - rect.bottom
      candidates.push({ zone, insideRaw, distance })
    }
  }

  if (candidates.length === 1) {
    return candidates[0].zone
  }
  if (candidates.length > 1) {
    const rawMatches = candidates.filter((candidate) => candidate.insideRaw)
    if (rawMatches.length === 1) {
      return rawMatches[0].zone
    }
    candidates.sort((left, right) => {
      const leftScore = left.distance - (left.zone === currentZone ? WIDGET_DRAG_SLOT_HYSTERESIS_PX : 0)
      const rightScore = right.distance - (right.zone === currentZone ? WIDGET_DRAG_SLOT_HYSTERESIS_PX : 0)
      return leftScore - rightScore
    })
    return candidates[0].zone
  }

  const primaryRect = rects.primary
  if (primaryRect && primaryRect.height > 0 && clientY >= primaryRect.top && clientY <= primaryRect.bottom) {
    const rawMidY = primaryRect.top + primaryRect.height / 2
    const thresholdY =
      currentZone === 'above'
        ? rawMidY + WIDGET_DRAG_SLOT_HYSTERESIS_PX
        : currentZone === 'below'
          ? rawMidY - WIDGET_DRAG_SLOT_HYSTERESIS_PX
          : rawMidY
    return clientY < thresholdY ? 'above' : 'below'
  }

  if (rects.above && clientY < rects.above.top) {
    return 'above'
  }
  if (rects.footer && clientY > rects.footer.bottom) {
    return 'footer'
  }

  if (primaryRect && clientY < primaryRect.top) {
    return 'above'
  }

  if (rects.footer) {
    const upperAnchor = rects.below?.bottom ?? primaryRect?.bottom ?? rects.above?.bottom
    if (typeof upperAnchor === 'number') {
      const splitY = (upperAnchor + rects.footer.top) / 2
      const thresholdY =
        currentZone === 'below'
          ? splitY + WIDGET_DRAG_SLOT_HYSTERESIS_PX
          : currentZone === 'footer'
            ? splitY - WIDGET_DRAG_SLOT_HYSTERESIS_PX
            : splitY
      if (clientY >= thresholdY) {
        return 'footer'
      }
    }
  }

  if (rects.below) {
    return 'below'
  }

  let nearestZone: NewTabWidgetZone = currentZone
  let nearestDistance = Number.POSITIVE_INFINITY
  for (const zone of NEW_TAB_WIDGET_ZONES) {
    const rect = rects[zone]
    if (!rect || (rect.width <= 0 && rect.height <= 0)) {
      continue
    }
    const centerY = rect.top + rect.height / 2
    const distance = Math.abs(clientY - centerY)
    if (distance < nearestDistance) {
      nearestDistance = distance
      nearestZone = zone
    }
  }
  return nearestZone
}

export function resolveWidgetDropIndexInZone(
  clientX: number,
  clientY: number,
  siblings: readonly WidgetSiblingGeometry[],
  currentIndex: number
): number {
  if (siblings.length === 0) {
    return 0
  }

  interface RowBand {
    anchorTop: number
    anchorHeight: number
    top: number
    bottom: number
    items: WidgetSiblingGeometry[]
  }

  const rows: RowBand[] = []
  for (const sibling of siblings) {
    const previousRow = rows[rows.length - 1]
    const lastInRow = previousRow ? previousRow.items[previousRow.items.length - 1] : null
    const sameRow =
      previousRow &&
      lastInRow &&
      Math.abs(sibling.rect.top - previousRow.anchorTop) <
        Math.min(sibling.rect.height, previousRow.anchorHeight) * 0.55 &&
      sibling.rect.left >= lastInRow.rect.left - 4

    if (sameRow && previousRow) {
      previousRow.items.push(sibling)
      previousRow.top = Math.min(previousRow.top, sibling.rect.top)
      previousRow.bottom = Math.max(previousRow.bottom, sibling.rect.bottom)
    } else {
      rows.push({
        anchorTop: sibling.rect.top,
        anchorHeight: Math.max(sibling.rect.height, 1),
        top: sibling.rect.top,
        bottom: sibling.rect.bottom,
        items: [sibling]
      })
    }
  }

  const currentRowIndex = resolveCurrentRowIndex(rows, currentIndex)
  let targetRowIndex = 0

  if (clientY < rows[0].top - (currentIndex === 0 ? 0 : WIDGET_DRAG_SLOT_HYSTERESIS_PX)) {
    return 0
  }
  const lastRow = rows[rows.length - 1]
  if (
    clientY >
    lastRow.bottom + (currentIndex === siblings.length ? 0 : WIDGET_DRAG_SLOT_HYSTERESIS_PX)
  ) {
    return siblings.length
  }

  for (let rowIndex = 0; rowIndex < rows.length; rowIndex += 1) {
    const row = rows[rowIndex]
    const nextRow = rows[rowIndex + 1]
    if (!nextRow) {
      targetRowIndex = rowIndex
      break
    }
    const splitY = (row.bottom + nextRow.top) / 2
    const thresholdY =
      currentRowIndex === rowIndex
        ? splitY + WIDGET_DRAG_SLOT_HYSTERESIS_PX
        : currentRowIndex === rowIndex + 1
          ? splitY - WIDGET_DRAG_SLOT_HYSTERESIS_PX
          : splitY
    if (clientY <= thresholdY) {
      targetRowIndex = rowIndex
      break
    }
  }

  const targetRow = rows[targetRowIndex]
  let candidateIndex = targetRow.items[0].orderIndex
  for (const item of targetRow.items) {
    const midX = item.rect.left + item.rect.width / 2
    let isAfterItem: boolean
    if (currentIndex >= 0) {
      if (currentIndex <= item.orderIndex) {
        isAfterItem = clientX > midX + WIDGET_DRAG_SLOT_HYSTERESIS_PX
      } else {
        isAfterItem = clientX >= midX - WIDGET_DRAG_SLOT_HYSTERESIS_PX
      }
    } else {
      isAfterItem = clientX > midX
    }
    if (isAfterItem) {
      candidateIndex = item.orderIndex + 1
    } else {
      break
    }
  }

  return Math.max(0, Math.min(candidateIndex, siblings.length))
}

export function handleWidgetCardPointerDown(
  event: ReactPointerEvent<HTMLElement>,
  moduleKey: NewTabDockModuleSettingKey,
  sourceZone: NewTabWidgetZone
): void {
  if (typeof window === 'undefined') {
    return
  }
  if (event.button !== 0 || !event.isPrimary) {
    return
  }
  if (event.pointerType === 'mouse' && (event.ctrlKey || event.metaKey)) {
    return
  }
  if (activeSession || isExternallyBlocked()) {
    return
  }

  const cardRoot = event.currentTarget
  const nativeEvent = event.nativeEvent
  if (
    isWidgetDragExcludedTarget(event.target, cardRoot, {
      clientX: event.clientX,
      clientY: event.clientY,
      offsetX: nativeEvent.offsetX,
      offsetY: nativeEvent.offsetY
    })
  ) {
    return
  }

  const targetElement = resolveElementFromTarget(event.target)
  const handleElement = targetElement?.closest('[data-widget-drag-handle]')
  const fromHandle = Boolean(handleElement && cardRoot.contains(handleElement))
  const rect = cardRoot.getBoundingClientRect()
  const sourceWidth = Math.max(160, Math.round(rect.width || 280))
  const ghostWidth = Math.round(Math.min(sourceWidth, WIDGET_DRAG_GHOST_MAX_WIDTH_PX))
  const sourceIndex = readCurrentSiblingIndex(moduleKey, sourceZone)

  warmUpDeferredHosts()

  const session: WidgetDragSession = {
    phase: 'pending',
    pointerId: event.pointerId,
    pointerType: event.pointerType || 'mouse',
    moduleKey,
    sourceZone,
    sourceIndex,
    sourceWidth,
    fromHandle,
    startX: event.clientX,
    startY: event.clientY,
    currentX: event.clientX,
    currentY: event.clientY,
    ghostWidth,
    targetZone: sourceZone,
    targetIndex: sourceIndex,
    pendingFeedbackTimer: 0,
    holdActivateTimer: 0,
    ghostMoveFrame: 0,
    edgeScrollFrame: 0,
    lastFlipX: event.clientX,
    lastFlipY: event.clientY,
    initialScrollTop: 0,
    zoneSlotSnapshots: {}
  }

  activeSession = session
  bindWindowListeners()

  session.pendingFeedbackTimer = window.setTimeout(() => {
    if (activeSession !== session || session.phase !== 'pending') {
      return
    }
    session.pendingFeedbackTimer = 0
    dispatchNewtabDragUiView({ widgetPendingKey: session.moduleKey })
  }, WIDGET_DRAG_PENDING_FEEDBACK_DELAY_MS)

  const holdMs =
    session.pointerType === 'mouse' && session.fromHandle
      ? WIDGET_DRAG_HANDLE_HOLD_MS
      : WIDGET_DRAG_BODY_HOLD_MS

  session.holdActivateTimer = window.setTimeout(() => {
    if (activeSession !== session || session.phase !== 'pending') {
      return
    }
    session.holdActivateTimer = 0
    activateDragSession(session)
  }, holdMs)
}

export function cancelWidgetDrag(): boolean {
  const session = activeSession
  if (!session) {
    return false
  }
  const wasDragging = session.phase === 'dragging'
  const savedScrollTop = session.initialScrollTop
  teardownSession(session)
  if (wasDragging) {
    const scrollHost = getNewtabContentLayoutNodes().shell ?? document.getElementById('newtab-root')
    if (scrollHost && scrollHost.scrollTop !== savedScrollTop) {
      scrollHost.scrollTop = savedScrollTop
    }
  }
  if (wasDragging) {
    armPostDragClickSuppression()
  }
  dispatchWidgetDragGhostView(null)
  resetWidgetDragUiState()
  return true
}

export function handleWidgetDragKeyDown(
  event: KeyboardEvent | ReactKeyboardEvent<HTMLElement>,
  moduleKey: NewTabDockModuleSettingKey
): boolean {
  const isComposing = 'nativeEvent' in event ? event.nativeEvent.isComposing : event.isComposing
  if (event.defaultPrevented || isComposing || !event.altKey || event.ctrlKey || event.metaKey) {
    return false
  }
  const keyTarget = resolveElementFromTarget(event.target)
  if (
    keyTarget instanceof HTMLInputElement ||
    keyTarget instanceof HTMLTextAreaElement ||
    keyTarget instanceof HTMLSelectElement ||
    (keyTarget instanceof HTMLElement && keyTarget.isContentEditable) ||
    Boolean(keyTarget?.closest('input, textarea, select, [contenteditable="true"], [contenteditable=""], [role="combobox"], [role="textbox"]'))
  ) {
    return false
  }
  if (isExternallyBlocked()) {
    return false
  }

  const key = event.key
  if (event.shiftKey) {
    if (key !== 'ArrowUp' && key !== 'ArrowDown') {
      return false
    }
    const direction: 'up' | 'down' = key === 'ArrowUp' ? 'up' : 'down'
    event.preventDefault()
    event.stopPropagation()
    performAcrossZoneKeyboardMove(moduleKey, direction)
    restoreWidgetFocusAfterFrame(moduleKey)
    return true
  }

  if (key === 'ArrowLeft' || key === 'ArrowUp') {
    event.preventDefault()
    event.stopPropagation()
    if (hostCallbacks.reorderInZone) {
      hostCallbacks.reorderInZone(moduleKey, 'up')
    } else {
      dispatchNewtabModuleOrderMove(moduleKey, 'up')
    }
    restoreWidgetFocusAfterFrame(moduleKey)
    return true
  }

  if (key === 'ArrowRight' || key === 'ArrowDown') {
    event.preventDefault()
    event.stopPropagation()
    if (hostCallbacks.reorderInZone) {
      hostCallbacks.reorderInZone(moduleKey, 'down')
    } else {
      dispatchNewtabModuleOrderMove(moduleKey, 'down')
    }
    restoreWidgetFocusAfterFrame(moduleKey)
    return true
  }

  return false
}

function resolveElementFromTarget(target: EventTarget | null): Element | null {
  if (typeof Element !== 'undefined' && target instanceof Element) {
    return target
  }
  if (typeof Node !== 'undefined' && target instanceof Node) {
    return target.parentElement
  }
  return null
}

function isPointerOnScrollbarTrack(
  element: Element,
  pointer: WidgetDragPointerSample,
  isDirectTarget: boolean
): boolean {
  if (typeof HTMLElement === 'undefined' || !(element instanceof HTMLElement)) {
    return false
  }
  const hasVerticalScroll = element.scrollHeight > element.clientHeight + 1
  const hasHorizontalScroll = element.scrollWidth > element.clientWidth + 1
  if (!hasVerticalScroll && !hasHorizontalScroll) {
    return false
  }
  if (isDirectTarget) {
    if (
      hasVerticalScroll &&
      typeof pointer.offsetX === 'number' &&
      element.clientWidth > 0 &&
      pointer.offsetX > element.clientWidth
    ) {
      return true
    }
    if (
      hasHorizontalScroll &&
      typeof pointer.offsetY === 'number' &&
      element.clientHeight > 0 &&
      pointer.offsetY > element.clientHeight
    ) {
      return true
    }
  }
  if (typeof pointer.clientX === 'number' && typeof pointer.clientY === 'number') {
    const rect = element.getBoundingClientRect()
    const localX = pointer.clientX - rect.left - element.clientLeft
    const localY = pointer.clientY - rect.top - element.clientTop
    if (
      hasVerticalScroll &&
      element.offsetWidth > element.clientWidth &&
      element.clientWidth > 0 &&
      localX > element.clientWidth
    ) {
      return true
    }
    if (
      hasHorizontalScroll &&
      element.offsetHeight > element.clientHeight &&
      element.clientHeight > 0 &&
      localY > element.clientHeight
    ) {
      return true
    }
  }
  return false
}

function isExternallyBlocked(): boolean {
  if (hostCallbacks.isInteractionBlocked?.()) {
    return true
  }
  if (getNewtabZenMode() || getNewtabPrivacyMode()) {
    return true
  }
  const dragUi = getNewtabDragUiView()
  if (
    dragUi.bookmarkDragging ||
    dragUi.folderOrderDragging
  ) {
    return true
  }
  return false
}

function warmUpDeferredHosts(): void {
  requestNewtabDeferredHosts()
  hostCallbacks.requestDeferredHosts?.()
}

function resolveCurrentRowIndex(
  rows: readonly { items: readonly WidgetSiblingGeometry[] }[],
  currentIndex: number
): number {
  if (currentIndex < 0) {
    return -1
  }
  for (let rowIndex = 0; rowIndex < rows.length; rowIndex += 1) {
    const items = rows[rowIndex].items
    const minOrder = items[0].orderIndex
    const maxOrder = items[items.length - 1].orderIndex + 1
    if (currentIndex >= minOrder && currentIndex <= maxOrder) {
      return rowIndex
    }
  }
  return -1
}

function activateDragSession(session: WidgetDragSession): void {
  if (activeSession !== session || session.phase !== 'pending') {
    return
  }
  if (isExternallyBlocked()) {
    cancelWidgetDrag()
    return
  }

  clearSessionTimers(session)
  session.phase = 'dragging'
  settleGeneration += 1

  if (typeof window !== 'undefined') {
    window.getSelection?.()?.removeAllRanges()
    window.addEventListener('touchmove', handleWindowTouchMove, { passive: false })
  }

  const profile = getNewTabWidgetLayoutProfile(session.moduleKey)
  const ghostLeft = Math.round(session.currentX - session.ghostWidth / 2)
  const ghostTop = Math.round(session.currentY - WIDGET_DRAG_GHOST_POINTER_OFFSET_Y)

  const scrollHost = getNewtabContentLayoutNodes().shell ?? document.getElementById('newtab-root')
  const currentScrollTop = scrollHost ? scrollHost.scrollTop : 0
  session.initialScrollTop = currentScrollTop
  session.zoneSlotSnapshots[session.sourceZone] = {
    scrollTop: currentScrollTop,
    siblings: readZoneSiblingGeometries(session.sourceZone, session.moduleKey)
  }

  dispatchNewtabDragUiView({
    widgetPendingKey: '',
    widgetDraggingKey: session.moduleKey,
    widgetDragging: true,
    widgetSourceZone: session.sourceZone,
    widgetDropZone: session.targetZone,
    widgetDropIndex: session.targetIndex
  })

  dispatchWidgetDragGhostView({
    moduleKey: session.moduleKey,
    label: profile.label,
    targetZone: session.targetZone,
    targetZoneLabel: NEW_TAB_WIDGET_ZONE_LABELS[session.targetZone],
    width: session.ghostWidth,
    height: WIDGET_DRAG_GHOST_HEIGHT_PX,
    transform: `translate3d(${ghostLeft}px, ${ghostTop}px, 0)`,
    visible: true
  })

  updateDropTarget(session)
  startEdgeAutoScrollLoop(session)
}

function handleWindowPointerMove(event: PointerEvent): void {
  const session = activeSession
  if (!session || event.pointerId !== session.pointerId) {
    return
  }

  session.currentX = event.clientX
  session.currentY = event.clientY

  if (session.phase === 'pending') {
    const distance = Math.hypot(
      event.clientX - session.startX,
      event.clientY - session.startY
    )
    if (session.pointerType === 'mouse' && session.fromHandle) {
      if (distance >= WIDGET_DRAG_HANDLE_MOVE_THRESHOLD_PX) {
        activateDragSession(session)
      }
      return
    }
    const cancelThreshold =
      session.pointerType === 'mouse'
        ? WIDGET_DRAG_BODY_MOUSE_CANCEL_PX
        : WIDGET_DRAG_TOUCH_CANCEL_PX
    if (distance >= cancelThreshold) {
      cancelWidgetDrag()
    }
    return
  }

  if (event.cancelable) {
    event.preventDefault()
  }
  scheduleGhostTransformUpdate(session)
  updateDropTarget(session)
}

function handleWindowPointerUp(event: PointerEvent): void {
  const session = activeSession
  if (!session || event.pointerId !== session.pointerId) {
    return
  }

  if (session.phase !== 'dragging') {
    cancelWidgetDrag()
    return
  }

  session.currentX = event.clientX
  session.currentY = event.clientY
  updateDropTarget(session)

  const { moduleKey, sourceZone, sourceIndex, targetZone, targetIndex } = session
  teardownSession(session)
  armPostDragClickSuppression()
  resetWidgetDragUiState()

  const didChange = targetZone !== sourceZone || targetIndex !== sourceIndex
  if (!didChange) {
    const scrollHost = getNewtabContentLayoutNodes().shell ?? document.getElementById('newtab-root')
    if (scrollHost && scrollHost.scrollTop !== session.initialScrollTop) {
      scrollHost.scrollTop = session.initialScrollTop
    }
  }
  if (didChange) {
    if (hostCallbacks.commitMove) {
      hostCallbacks.commitMove(moduleKey, targetZone, targetIndex)
    } else if (targetZone !== sourceZone) {
      dispatchNewtabModuleZoneChange(moduleKey, targetZone)
    }
  }

  void settleWidgetDragGhost(moduleKey)
}

function handleWindowPointerCancel(event: PointerEvent): void {
  const session = activeSession
  if (!session || event.pointerId !== session.pointerId) {
    return
  }
  cancelWidgetDrag()
}

function handleWindowTouchMove(event: TouchEvent): void {
  if (activeSession?.phase === 'dragging' && event.cancelable) {
    event.preventDefault()
  }
}

function handleWindowBlur(): void {
  cancelWidgetDrag()
}

function handleWindowResize(): void {
  cancelWidgetDrag()
}

function handleWindowKeyDown(event: KeyboardEvent): void {
  if (event.key === 'Escape' && activeSession) {
    event.preventDefault()
    event.stopPropagation()
    event.stopImmediatePropagation()
    cancelWidgetDrag()
  }
}

function scheduleGhostTransformUpdate(session: WidgetDragSession): void {
  if (session.ghostMoveFrame) {
    return
  }
  session.ghostMoveFrame = window.requestAnimationFrame(() => {
    session.ghostMoveFrame = 0
    if (activeSession !== session || session.phase !== 'dragging') {
      return
    }
    const ghostLeft = Math.round(session.currentX - session.ghostWidth / 2)
    const ghostTop = Math.round(session.currentY - WIDGET_DRAG_GHOST_POINTER_OFFSET_Y)
    patchWidgetDragGhostView((current) => ({
      ...current,
      transform: `translate3d(${ghostLeft}px, ${ghostTop}px, 0)`
    }))
  })
}

function updateDropTarget(session: WidgetDragSession): void {
  const zoneRects = readZoneRects()
  const nextZone = resolveWidgetDropZone(session.currentY, session.targetZone, zoneRects)
  const scrollHost = getNewtabContentLayoutNodes().shell ?? document.getElementById('newtab-root')
  const currentScrollTop = scrollHost ? scrollHost.scrollTop : 0
  let snapshot = session.zoneSlotSnapshots[nextZone]
  if (!snapshot) {
    snapshot = {
      scrollTop: currentScrollTop,
      siblings: readZoneSiblingGeometries(nextZone, session.moduleKey)
    }
    session.zoneSlotSnapshots[nextZone] = snapshot
  }
  const scrollDeltaY = currentScrollTop - snapshot.scrollTop
  const siblings = scrollDeltaY === 0
    ? snapshot.siblings
    : snapshot.siblings.map((entry) => ({
        ...entry,
        rect: {
          ...entry.rect,
          top: entry.rect.top - scrollDeltaY,
          bottom: entry.rect.bottom - scrollDeltaY
        }
      }))
  const prevIndexForZone = nextZone === session.targetZone ? session.targetIndex : -1
  const nextIndex = resolveWidgetDropIndexInZone(
    session.currentX,
    session.currentY,
    siblings,
    prevIndexForZone
  )

  const zoneChanged = nextZone !== session.targetZone
  const indexChanged = nextIndex !== session.targetIndex
  if (!zoneChanged && !indexChanged) {
    return
  }

  if (
    !zoneChanged &&
    Math.hypot(session.currentX - session.lastFlipX, session.currentY - session.lastFlipY) <
      WIDGET_DRAG_SLOT_HYSTERESIS_PX
  ) {
    return
  }

  session.targetZone = nextZone
  session.targetIndex = nextIndex
  session.lastFlipX = session.currentX
  session.lastFlipY = session.currentY

  dispatchNewtabDragUiView({
    widgetDropZone: nextZone,
    widgetDropIndex: nextIndex
  })

  if (zoneChanged) {
    patchWidgetDragGhostView((current) => ({
      ...current,
      targetZone: nextZone,
      targetZoneLabel: NEW_TAB_WIDGET_ZONE_LABELS[nextZone]
    }))
  }
}

function startEdgeAutoScrollLoop(session: WidgetDragSession): void {
  if (session.edgeScrollFrame) {
    return
  }

  const tick = () => {
    session.edgeScrollFrame = 0
    if (activeSession !== session || session.phase !== 'dragging') {
      return
    }

    const scrollContainer =
      getNewtabContentLayoutNodes().shell ?? document.getElementById('newtab-root')
    if (scrollContainer) {
      const rect = scrollContainer.getBoundingClientRect()
      const topDistance = session.currentY - rect.top
      const bottomDistance = rect.bottom - session.currentY
      let delta = 0

      if (topDistance < WIDGET_DRAG_EDGE_SCROLL_ZONE_PX) {
        const ratio = clamp01(
          (WIDGET_DRAG_EDGE_SCROLL_ZONE_PX - topDistance) / WIDGET_DRAG_EDGE_SCROLL_ZONE_PX
        )
        delta = -(
          WIDGET_DRAG_EDGE_SCROLL_MIN_STEP_PX +
          ratio * (WIDGET_DRAG_EDGE_SCROLL_MAX_STEP_PX - WIDGET_DRAG_EDGE_SCROLL_MIN_STEP_PX)
        )
      } else if (bottomDistance < WIDGET_DRAG_EDGE_SCROLL_ZONE_PX) {
        const ratio = clamp01(
          (WIDGET_DRAG_EDGE_SCROLL_ZONE_PX - bottomDistance) / WIDGET_DRAG_EDGE_SCROLL_ZONE_PX
        )
        delta =
          WIDGET_DRAG_EDGE_SCROLL_MIN_STEP_PX +
          ratio * (WIDGET_DRAG_EDGE_SCROLL_MAX_STEP_PX - WIDGET_DRAG_EDGE_SCROLL_MIN_STEP_PX)
      }

      if (delta !== 0) {
        const previousScrollTop = scrollContainer.scrollTop
        scrollContainer.scrollTop += delta
        if (scrollContainer.scrollTop !== previousScrollTop) {
          updateDropTarget(session)
        }
      }
    }

    session.edgeScrollFrame = window.requestAnimationFrame(tick)
  }

  session.edgeScrollFrame = window.requestAnimationFrame(tick)
}

async function settleWidgetDragGhost(moduleKey: NewTabDockModuleSettingKey): Promise<void> {
  const currentGeneration = ++settleGeneration
  if (typeof window === 'undefined' || prefersReducedMotion()) {
    dispatchWidgetDragGhostView(null)
    return
  }

  await new Promise<void>((resolve) => {
    window.requestAnimationFrame(() => resolve())
  })

  if (currentGeneration !== settleGeneration || activeSession) {
    return
  }

  const ghost = document.querySelector<HTMLElement>('.widget-drag-ghost')
  const targetCard = document.querySelector<HTMLElement>(`[data-widget-module="${moduleKey}"]`)
  if (!ghost || !targetCard) {
    dispatchWidgetDragGhostView(null)
    return
  }

  const targetRect = targetCard.getBoundingClientRect()
  const ghostRect = ghost.getBoundingClientRect()
  const targetLeft = Math.round(targetRect.left + Math.max(0, (targetRect.width - ghostRect.width) / 2))
  const targetTop = Math.round(targetRect.top)
  const currentTransform = getComputedStyle(ghost).transform

  for (const existing of ghost.getAnimations()) {
    existing.cancel()
  }

  const animation = ghost.animate(
    [
      {
        transform: currentTransform === 'none' ? ghost.style.transform : currentTransform,
        opacity: 1
      },
      {
        transform: `translate3d(${targetLeft}px, ${targetTop}px, 0) scale(0.96)`,
        opacity: 0
      }
    ],
    {
      duration: getMotionDurationMs('--drag-settle-dur', 160),
      easing: getMotionEasing('--ds-ease-settle', 'cubic-bezier(0.32, 0.72, 0, 1)'),
      fill: 'forwards'
    }
  )

  try {
    await animation.finished
  } catch {
    // Ignore cancelled settle animation when a new drag begins.
  }

  if (currentGeneration === settleGeneration && !activeSession) {
    dispatchWidgetDragGhostView(null)
  }
}

function readZoneRects(): WidgetDropZoneRects {
  const layoutNodes = getNewtabContentLayoutNodes()
  const aboveElement =
    layoutNodes.aboveZoneRef ?? document.querySelector<HTMLElement>('[data-widget-zone="above"]')
  const belowElement =
    layoutNodes.belowZoneRef ?? document.querySelector<HTMLElement>('[data-widget-zone="below"]')
  const footerElement =
    layoutNodes.footerZoneRef ?? document.querySelector<HTMLElement>('[data-widget-zone="footer"]')
  const primaryElement = layoutNodes.primaryContent ?? layoutNodes.primarySlot

  return {
    above: aboveElement ? aboveElement.getBoundingClientRect() : null,
    below: belowElement ? belowElement.getBoundingClientRect() : null,
    footer: footerElement ? footerElement.getBoundingClientRect() : null,
    primary: primaryElement ? primaryElement.getBoundingClientRect() : null
  }
}

function readZoneElement(zone: NewTabWidgetZone): HTMLElement | null {
  const layoutNodes = getNewtabContentLayoutNodes()
  if (zone === 'above') {
    return layoutNodes.aboveZoneRef ?? document.querySelector<HTMLElement>('[data-widget-zone="above"]')
  }
  if (zone === 'below') {
    return layoutNodes.belowZoneRef ?? document.querySelector<HTMLElement>('[data-widget-zone="below"]')
  }
  return layoutNodes.footerZoneRef ?? document.querySelector<HTMLElement>('[data-widget-zone="footer"]')
}

function readZoneSiblingGeometries(
  zone: NewTabWidgetZone,
  draggedKey: NewTabDockModuleSettingKey
): WidgetSiblingGeometry[] {
  const zoneElement = readZoneElement(zone)
  if (!zoneElement) {
    return []
  }

  const cards = Array.from(zoneElement.querySelectorAll<HTMLElement>('[data-widget-module]'))
  const orderedKeys = hostCallbacks.getZoneModuleKeys?.(zone)
  const cardByKey = new Map<NewTabDockModuleSettingKey, HTMLElement>()
  const domKeys: NewTabDockModuleSettingKey[] = []

  for (const card of cards) {
    const rawKey = card.dataset.widgetModule
    if (!isNewTabDockModuleKey(rawKey) || rawKey === draggedKey) {
      continue
    }
    cardByKey.set(rawKey, card)
    domKeys.push(rawKey)
  }

  const sourceKeys = orderedKeys
    ? orderedKeys.filter((key) => key !== draggedKey && cardByKey.has(key))
    : domKeys

  const siblings: WidgetSiblingGeometry[] = []
  for (let orderIndex = 0; orderIndex < sourceKeys.length; orderIndex += 1) {
    const key = sourceKeys[orderIndex]
    const element = cardByKey.get(key)
    if (!element) {
      continue
    }
    siblings.push({
      key,
      orderIndex,
      rect: element.getBoundingClientRect()
    })
  }
  return siblings
}

function readCurrentSiblingIndex(
  moduleKey: NewTabDockModuleSettingKey,
  zone: NewTabWidgetZone
): number {
  const configuredKeys = hostCallbacks.getZoneModuleKeys?.(zone)
  if (configuredKeys) {
    const foundIndex = configuredKeys.indexOf(moduleKey)
    if (foundIndex >= 0) {
      return foundIndex
    }
  }
  const zoneElement = readZoneElement(zone)
  if (!zoneElement) {
    return 0
  }
  const cards = Array.from(zoneElement.querySelectorAll<HTMLElement>('[data-widget-module]'))
  const index = cards.findIndex((card) => card.dataset.widgetModule === moduleKey)
  return Math.max(0, index)
}

function performAcrossZoneKeyboardMove(
  moduleKey: NewTabDockModuleSettingKey,
  direction: 'up' | 'down'
): void {
  if (hostCallbacks.moveAcrossZone) {
    hostCallbacks.moveAcrossZone(moduleKey, direction)
    return
  }

  const currentCard = document.querySelector<HTMLElement>(`[data-widget-module="${moduleKey}"]`)
  const zoneAttr = currentCard?.closest<HTMLElement>('[data-widget-zone]')?.dataset.widgetZone
  const currentZone: NewTabWidgetZone = isNewTabWidgetZone(zoneAttr) ? zoneAttr : 'below'
  const currentZoneIndex = NEW_TAB_WIDGET_ZONES.indexOf(currentZone)
  const nextZoneIndex = direction === 'up' ? currentZoneIndex - 1 : currentZoneIndex + 1
  if (nextZoneIndex < 0 || nextZoneIndex >= NEW_TAB_WIDGET_ZONES.length) {
    return
  }
  const targetZone = NEW_TAB_WIDGET_ZONES[nextZoneIndex]
  if (hostCallbacks.commitMove) {
    const targetSiblings = readZoneSiblingGeometries(targetZone, moduleKey)
    hostCallbacks.commitMove(moduleKey, targetZone, targetSiblings.length)
    return
  }
  dispatchNewtabModuleZoneChange(moduleKey, targetZone)
}

function restoreWidgetFocusAfterFrame(moduleKey: NewTabDockModuleSettingKey): void {
  if (typeof window === 'undefined') {
    return
  }
  window.requestAnimationFrame(() => {
    const target = document.querySelector<HTMLElement>(`[data-widget-module="${moduleKey}"]`)
    if (!target) {
      return
    }
    if (document.activeElement && target.contains(document.activeElement)) {
      return
    }
    target.focus({ preventScroll: false })
  })
}

function bindWindowListeners(): void {
  if (typeof window === 'undefined') {
    return
  }
  window.addEventListener('pointermove', handleWindowPointerMove, { passive: false })
  window.addEventListener('pointerup', handleWindowPointerUp)
  window.addEventListener('pointercancel', handleWindowPointerCancel)
  window.addEventListener('blur', handleWindowBlur)
  window.addEventListener('resize', handleWindowResize)
  window.addEventListener('keydown', handleWindowKeyDown, true)
}

function unbindWindowListeners(): void {
  if (typeof window === 'undefined') {
    return
  }
  window.removeEventListener('pointermove', handleWindowPointerMove)
  window.removeEventListener('pointerup', handleWindowPointerUp)
  window.removeEventListener('pointercancel', handleWindowPointerCancel)
  window.removeEventListener('touchmove', handleWindowTouchMove)
  window.removeEventListener('blur', handleWindowBlur)
  window.removeEventListener('resize', handleWindowResize)
  window.removeEventListener('keydown', handleWindowKeyDown, true)
}

function clearSessionTimers(session: WidgetDragSession): void {
  if (session.pendingFeedbackTimer) {
    window.clearTimeout(session.pendingFeedbackTimer)
    session.pendingFeedbackTimer = 0
  }
  if (session.holdActivateTimer) {
    window.clearTimeout(session.holdActivateTimer)
    session.holdActivateTimer = 0
  }
  if (session.ghostMoveFrame) {
    window.cancelAnimationFrame(session.ghostMoveFrame)
    session.ghostMoveFrame = 0
  }
  if (session.edgeScrollFrame) {
    window.cancelAnimationFrame(session.edgeScrollFrame)
    session.edgeScrollFrame = 0
  }
}

function teardownSession(session: WidgetDragSession): void {
  clearSessionTimers(session)
  unbindWindowListeners()
  if (activeSession === session) {
    activeSession = null
  }
}

function resetWidgetDragUiState(): void {
  dispatchNewtabDragUiView({
    widgetPendingKey: '',
    widgetDraggingKey: '',
    widgetDragging: false,
    widgetSourceZone: null,
    widgetDropZone: null,
    widgetDropIndex: -1
  })
}

function armPostDragClickSuppression(): void {
  suppressClickUntil = Date.now() + WIDGET_DRAG_CLICK_SUPPRESS_MS
  if (typeof window === 'undefined' || clickSuppressListenerBound) {
    return
  }
  clickSuppressListenerBound = true
  const handlePostDragClick = (event: MouseEvent) => {
    clickSuppressListenerBound = false
    window.removeEventListener('click', handlePostDragClick, true)
    if (Date.now() < suppressClickUntil) {
      event.preventDefault()
      event.stopPropagation()
    }
  }
  window.addEventListener('click', handlePostDragClick, true)
  window.setTimeout(() => {
    if (!clickSuppressListenerBound) {
      return
    }
    clickSuppressListenerBound = false
    window.removeEventListener('click', handlePostDragClick, true)
  }, WIDGET_DRAG_CLICK_SUPPRESS_MS + 20)
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value))
}
