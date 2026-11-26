import { createUiViewStoreSlice, useUiViewStoreSlice } from '../shared/ui-view-store.js'
import type { NewTabDockModuleSettingKey, NewTabWidgetZone } from './module-settings.js'

export interface NewtabDragUiView {
  bookmarkPendingId: string
  bookmarkDragging: boolean
  folderPendingId: string
  folderOrderDragging: boolean
  previewInitializing: boolean
  widgetPendingKey: NewTabDockModuleSettingKey | ''
  widgetDraggingKey: NewTabDockModuleSettingKey | ''
  widgetDragging: boolean
  widgetSourceZone: NewTabWidgetZone | null
  widgetDropZone: NewTabWidgetZone | null
  widgetDropIndex: number
}

const EMPTY_VIEW: NewtabDragUiView = {
  bookmarkPendingId: '',
  bookmarkDragging: false,
  folderPendingId: '',
  folderOrderDragging: false,
  previewInitializing: false,
  widgetPendingKey: '',
  widgetDraggingKey: '',
  widgetDragging: false,
  widgetSourceZone: null,
  widgetDropZone: null,
  widgetDropIndex: -1
}

const dragUiStore = createUiViewStoreSlice('newtab', 'drag-ui', EMPTY_VIEW)

export function getNewtabDragUiView(): NewtabDragUiView {
  return dragUiStore.getState()
}

export function dispatchNewtabDragUiView(nextView: Partial<NewtabDragUiView>): void {
  const dragUiView = dragUiStore.getState()
  const mergedView = {
    ...dragUiView,
    ...nextView
  }
  if (
    mergedView.bookmarkPendingId === dragUiView.bookmarkPendingId &&
    mergedView.bookmarkDragging === dragUiView.bookmarkDragging &&
    mergedView.folderPendingId === dragUiView.folderPendingId &&
    mergedView.folderOrderDragging === dragUiView.folderOrderDragging &&
    mergedView.previewInitializing === dragUiView.previewInitializing &&
    mergedView.widgetPendingKey === dragUiView.widgetPendingKey &&
    mergedView.widgetDraggingKey === dragUiView.widgetDraggingKey &&
    mergedView.widgetDragging === dragUiView.widgetDragging &&
    mergedView.widgetSourceZone === dragUiView.widgetSourceZone &&
    mergedView.widgetDropZone === dragUiView.widgetDropZone &&
    mergedView.widgetDropIndex === dragUiView.widgetDropIndex
  ) {
    return
  }
  dragUiStore.setState(mergedView)
}

export function useNewtabDragUiView(): NewtabDragUiView {
  return useUiViewStoreSlice(dragUiStore)
}
