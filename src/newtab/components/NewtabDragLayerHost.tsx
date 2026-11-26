import { NewtabGlassSurface } from './NewtabGlassSurface'
import type { CSSProperties } from 'react'
import {
  useNewtabDragLayerView,
  type BookmarkDragGhostView,
  type FolderDragGhostView,
  type WidgetDragGhostView
} from '../newtab-drag-layer-store'
import { Icon } from '../../ui/icons/Icon'
import { NumberPop } from '../../ui/motion/NumberPop'
import { BookmarkIconShell } from './BookmarkIconShell'
import {
  BOOKMARK_FOLDER_CARD_COUNT_CLASS,
  BOOKMARK_FOLDER_CARD_GRID_CLASS,
  BOOKMARK_FOLDER_CARD_ICON_CLASS,
  getBookmarkTileClass,
  getBookmarkTitleClass
} from './bookmarkTileClasses'

const DRAG_LAYER_CLASS = 'newtab-drag-layer fixed inset-0 z-[120] pointer-events-none'
const WIDGET_GHOST_CLASS =
  'widget-drag-ghost fixed top-0 left-0 flex items-center justify-between gap-2.5 overflow-hidden rounded-ds-lg border border-ds-accent-line px-3.5 text-ds-text-primary pointer-events-none select-none'
const WIDGET_GHOST_TITLE_GROUP_CLASS = 'flex min-w-0 items-center gap-2'
const WIDGET_GHOST_TITLE_CLASS = 'min-w-0 truncate text-sm font-semibold leading-5 text-ds-text-primary'
const WIDGET_GHOST_ZONE_BADGE_CLASS =
  'inline-flex h-6 shrink-0 items-center rounded-ds-sm border border-ds-accent-line bg-ds-accent-soft px-2 text-xs font-medium leading-none text-ds-accent-text whitespace-nowrap'

export function NewtabDragLayerHost() {
  const view = useNewtabDragLayerView()

  return (
    <div id="newtab-drag-layer" className={DRAG_LAYER_CLASS} aria-hidden="true">
      {view.bookmarkGhost ? <BookmarkDragGhost view={view.bookmarkGhost} /> : null}
      {view.folderGhost ? <FolderDragGhost view={view.folderGhost} /> : null}
      {view.widgetGhost ? <WidgetDragGhost view={view.widgetGhost} /> : null}
    </div>
  )
}

function BookmarkDragGhost({ view }: { view: BookmarkDragGhostView }) {
  const style = {
    ...view.style,
    width: `${view.width}px`,
    height: `${view.height}px`,
    transform: view.transform,
    visibility: view.visible ? 'visible' : 'hidden'
  } as CSSProperties

  return (
    <NewtabGlassSurface as="div" className={getBookmarkTileClass({ ghost: true, showTitles: view.showTitles })} style={style} aria-hidden="true">
      <BookmarkIconShell
        customIcon={view.customIcon}
        fallbackLabel={view.fallbackLabel}
        favicon={view.favicon}
      />
      <span className={getBookmarkTitleClass()} hidden={!view.showTitles}>{view.title}</span>
    </NewtabGlassSurface>
  )
}

// 文件夹拖拽 ghost：与导航模式的文件夹卡片同款玻璃卡片（图标外壳 + 名称 + 计数），
// 复用书签拖拽 ghost 的 fixed/drop-shadow 形态 —— 两种模式的拖拽观感由此统一。
// 类名保留 folder-drag-ghost 供 settleNewtabDragGhost 落位动画选择器使用。
function FolderDragGhost({ view }: { view: FolderDragGhostView }) {
  const style = {
    ...view.style,
    width: `${view.width}px`,
    height: `${view.height}px`,
    transform: view.transform
  } as CSSProperties

  return (
    <NewtabGlassSurface as="div"
      className={`${getBookmarkTileClass({ ghost: true, showTitles: true })} ${BOOKMARK_FOLDER_CARD_GRID_CLASS} folder-drag-ghost`}
      style={style}
      aria-hidden="true"
    >
      <span className={BOOKMARK_FOLDER_CARD_ICON_CLASS} aria-hidden="true">
        <Icon name="Folder" size={20} />
      </span>
      <span className={getBookmarkTitleClass()}>{view.title || '未命名文件夹'}</span>
      <span className={BOOKMARK_FOLDER_CARD_COUNT_CLASS} aria-hidden="true">
        <NumberPop text={view.bookmarkCount} />
      </span>
    </NewtabGlassSurface>
  )
}

function WidgetDragGhost({ view }: { view: WidgetDragGhostView }) {
  const style = {
    ...view.style,
    width: `${view.width}px`,
    height: `${view.height}px`,
    transform: view.transform,
    visibility: view.visible ? 'visible' : 'hidden'
  } as CSSProperties

  return (
    <NewtabGlassSurface
      as="div"
      tone="panel"
      className={WIDGET_GHOST_CLASS}
      data-widget-drag-ghost={view.moduleKey}
      data-widget-target-zone={view.targetZone}
      style={style}
      aria-hidden="true"
    >
      <span className={WIDGET_GHOST_TITLE_GROUP_CLASS}>
        <Icon name="GripVertical" size={15} className="shrink-0 text-ds-text-secondary" aria-hidden="true" />
        <span className={WIDGET_GHOST_TITLE_CLASS}>{view.label}</span>
      </span>
      <span className={WIDGET_GHOST_ZONE_BADGE_CLASS}>{view.targetZoneLabel}</span>
    </NewtabGlassSurface>
  )
}
