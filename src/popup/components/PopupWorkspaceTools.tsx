import { scrollAreaRef } from '../../ui/base/scroll-area'
import { useState } from 'react'
import { Button } from '../../ui/base/Button'
import { CloseButton } from '../../ui/base/CloseButton'
import { OptionActionsMenu, type OptionMenuAction } from '../../ui/base/OptionActionsMenu'
import { Tooltip } from '../../ui/base/Tooltip'
import { DialogBackdrop, DialogOverlay, DialogPanel, DialogTitle } from '../../ui/base/Dialog'
import { cx } from '../../ui/base/utils'
import { Icon } from '../../ui/icons/Icon'
import {
  closeTransientPopup,
  isOptionsSurface,
  isSidePanelSurface,
  openBookmarkManagerWorkspace,
  openBookmarkSidePanel,
  openBundleArchiveWorkspace,
  openExtensionManagement,
  openPageArchiveWorkspace
} from '../../shared/extension-surfaces'
import { getPopupCurrentBookmarkManagerTarget, openCurrentPopupViewAiContextPack } from '../popup-controller'
import { preloadPopupAiContextPack } from '../popup-ai-context-preload'
import { closePopupAiContextPack, usePopupAiContextPackOpen } from '../popup-ai-context-store'
import { setPopupKeyboardHelpOpen, usePopupKeyboardHelpOpen } from '../popup-workspace-state'

export const HERO_NARROW_HIDDEN_CLASS = '@max-[390px]/popup:hidden'
const HERO_COMPACT_HIDDEN_CLASS = '@max-[440px]/popup:hidden'
const HERO_COMPACT_MENU_CLASS = 'hidden @max-[440px]/popup:flex @max-[390px]/popup:hidden'
const HERO_NARROW_MENU_CLASS = 'hidden @max-[390px]/popup:flex'
const HERO_MENU_WIDTH_CLASS = 'w-[min(220px,calc(100vw_-_24px))]'

const shortcutGroups = [
  {
    title: '主搜索',
    rows: [
      ['↓', '进入书签结果'],
      ['←（空输入）', '进入文件夹筛选'],
      ['Ctrl / ⌘ K', '聚焦主搜索']
    ]
  },
  {
    title: '文件夹筛选',
    rows: [
      ['↑（空输入）', '回到主搜索'],
      ['↓（空输入）', '进入文件夹树'],
      ['↑ / ↓（有输入）', '移动匹配高亮，保留输入焦点'],
      ['Enter', '应用高亮文件夹'],
      ['Ctrl / ⌘ F', '聚焦文件夹筛选']
    ]
  },
  {
    title: '文件夹树与书签',
    rows: [
      ['↑ / ↓', '在当前列表中移动'],
      ['← / →', '返回文件夹 / 进入书签列表'],
      ['Enter', '打开选中的书签'],
      ['Ctrl / ⌘ Enter', '后台打开'],
      ['Alt Enter', '在当前标签页打开'],
      ['F2', '编辑选中书签 / 重命名选中文件夹'],
      ['Alt I', '速览当前书签摘要与笔记'],
      ['T', '快速编辑当前书签标签'],
      ['Space / Shift 点选', '多选模式下勾选或连选书签'],
      ['Ctrl / ⌘ A', '多选模式下全选当前列表'],
      ['G', '多选模式下在标签页组中打开已选书签']
    ]
  },
  {
    title: '随时可用',
    rows: [
      ['Alt B', '打开或收起待整理分拣台'],
      ['Alt O', '打开或收起当前窗口标签页台'],
      ['Alt L', '当前页加入或移出稍后阅读'],
      ['Alt S', '按当前页域名筛选同站书签'],
      ['Esc', '退出多选/排序或逐层返回；输入框内先清空'],
      ['? / Ctrl / ⌘ /', '显示键盘帮助（? 用于输入框外）']
    ]
  }
]

export function PopupKeyboardHelpDialog() {
  const open = usePopupKeyboardHelpOpen()
  return (
    <DialogOverlay open={open} onOpenChange={setPopupKeyboardHelpOpen} keepMounted={false} className="fixed inset-0 z-[200] grid place-items-center p-3">
      <DialogBackdrop className="absolute inset-0 bg-ds-overlay" />
      <DialogPanel id="popup-keyboard-help-dialog" className="ds-modal-surface relative flex max-h-[min(504px,calc(100dvh-24px))] w-full max-w-[480px] flex-col overflow-hidden rounded-ds-modal text-ds-text-primary" initialFocus={() => document.getElementById('popup-keyboard-help-title')}>
        <header className="flex shrink-0 items-center justify-between gap-3 px-4 pt-3 pb-2">
          <DialogTitle id="popup-keyboard-help-title" tabIndex={-1} className="m-0 flex items-center gap-2 text-base font-semibold outline-none">
            <Icon name="Keyboard" size={17} aria-hidden="true" />
            键盘操作
          </DialogTitle>
          <CloseButton label="关闭键盘帮助" size="icon-sm" variant="ghost" iconSize={16} onClick={() => setPopupKeyboardHelpOpen(false)} />
        </header>
        <div ref={scrollAreaRef} className="popup-kbd-help-body ds-scrollbar min-h-0 flex-1 overflow-y-auto overscroll-contain px-4">
          <div className="grid divide-y divide-ds-border-subtle">
            {shortcutGroups.map((group) => (
              <section className="grid gap-1 py-3 first:pt-1" key={group.title} aria-label={group.title}>
                <h3 className="m-0 text-xs font-semibold tracking-[0.02em] text-ds-text-muted">{group.title}</h3>
                <dl className="m-0 text-[13px]">
                  {group.rows.map(([key, label]) => (
                    <div key={key} className="grid min-h-8 grid-cols-[minmax(0,0.72fr)_minmax(0,1fr)] items-center gap-3 py-1">
                      <dt className="min-w-0">
                        <kbd className="inline-flex max-w-full items-center rounded-ds-xs border border-ds-border-subtle bg-ds-app px-1.5 py-0.5 font-mono text-[11px] font-medium leading-4 text-ds-text-primary">{key}</kbd>
                      </dt>
                      <dd className="m-0 text-ds-text-secondary">{label}</dd>
                    </div>
                  ))}
                </dl>
              </section>
            ))}
          </div>
        </div>
        <footer className="flex shrink-0 items-center justify-between gap-3 border-t border-ds-border-subtle px-4 py-3">
          <p className="m-0 text-xs text-ds-text-muted">全局快捷键可在设置页“快捷键”中调整。</p>
          <Button size="sm" variant="secondary" onClick={() => setPopupKeyboardHelpOpen(false)}>关闭帮助</Button>
        </footer>
      </DialogPanel>
    </DialogOverlay>
  )
}

export function PopupKeyboardHelpButton({ className }: { className?: string } = {}) {
  return (
    <>
      <Tooltip content="键盘帮助" side="bottom">
        <Button
          id="popup-keyboard-help"
          className={className}
          size="icon-sm"
          variant="ghost"
          aria-label="查看键盘帮助"
          aria-haspopup="dialog"
          onClick={() => setPopupKeyboardHelpOpen(true)}
        >
          <Icon name="Keyboard" size={16} />
        </Button>
      </Tooltip>
      <PopupKeyboardHelpDialog />
    </>
  )
}

export function PopupWorkspaceTools() {
  const aiContextPackOpen = usePopupAiContextPackOpen()
  const [opening, setOpening] = useState(false)
  const [error, setError] = useState<{ message: string; manageExtension?: boolean } | null>(null)
  async function openPanel() {
    if (opening) return
    setError(null)
    setOpening(true)
    try {
      await openBookmarkSidePanel()
      closeTransientPopup()
    } catch (reason) {
      setError({ message: reason instanceof Error ? reason.message : '侧栏打开失败，请重新加载扩展后重试。', manageExtension: true })
    } finally {
      setOpening(false)
    }
  }
  async function manageExtension() {
    try { await openExtensionManagement() }
    catch { setError({ message: '无法打开扩展管理。请在地址栏输入 chrome://extensions，找到 Curator 并点击“重新加载”。' }) }
  }
  async function openFullManager() {
    setError(null)
    try {
      await openBookmarkManagerWorkspace(getPopupCurrentBookmarkManagerTarget())
    } catch (reason) {
      setError({ message: reason instanceof Error ? reason.message : '无法打开全页书签管理，请稍后重试。' })
    }
  }
  function openArchive() {
    setError(null)
    void openPageArchiveWorkspace().catch(reason => setError({ message: reason.message }))
  }
  function openBundleArchive() {
    setError(null)
    void openBundleArchiveWorkspace().catch(reason => setError({ message: reason.message }))
  }
  function toggleAiContextPack() {
    setError(null)
    if (aiContextPackOpen) {
      closePopupAiContextPack()
      return
    }
    openCurrentPopupViewAiContextPack()
  }
  const toolActions: OptionMenuAction[] = [
    { id: 'ai-context-pack', label: aiContextPackOpen ? '返回书签列表' : '打包当前列表给 AI', icon: 'Package', onSelect: toggleAiContextPack },
    { id: 'archive', label: '存档当前页面', icon: 'Save', onSelect: openArchive },
    { id: 'bundle-archive', label: '多页带目录打包', icon: 'Layers', onSelect: openBundleArchive },
    ...(isOptionsSurface() ? [] : [{ id: 'full-manager', label: '全页书签管理', icon: 'Maximize2' as const, onSelect: () => void openFullManager() }])
  ]
  const narrowActions: OptionMenuAction[] = [
    { id: 'keyboard-help', label: '键盘帮助', icon: 'Keyboard', onSelect: () => setPopupKeyboardHelpOpen(true) },
    ...toolActions
  ]

  return (
    <div className="relative flex items-center gap-1">
      <Tooltip content={aiContextPackOpen ? '返回书签列表' : '打包当前列表给 AI'} side="bottom">
        <Button
          id="open-ai-context-pack"
          className={cx(
            HERO_COMPACT_HIDDEN_CLASS,
            aiContextPackOpen && 'bg-ds-accent-soft text-ds-accent-text hover:bg-ds-accent-soft hover:text-ds-accent-text'
          )}
          size="icon-sm"
          variant="ghost"
          aria-pressed={aiContextPackOpen}
          aria-label={aiContextPackOpen ? '返回书签列表' : '打包当前列表给 AI'}
          onPointerEnter={preloadPopupAiContextPack}
          onFocus={preloadPopupAiContextPack}
          onClick={toggleAiContextPack}
        >
          <Icon name="Package" size={16} />
        </Button>
      </Tooltip>
      <Tooltip content="存档当前页面" side="bottom"><Button id="open-page-archive" className={HERO_COMPACT_HIDDEN_CLASS} size="icon-sm" variant="ghost" aria-label="存档当前页面" onClick={openArchive}><Icon name="Save" size={16} /></Button></Tooltip>
      {!isSidePanelSurface() && <Tooltip content="打开常驻书签侧栏" side="bottom"><Button id="open-side-panel" size="icon-sm" variant="ghost" aria-label="打开常驻书签侧栏" disabled={opening} onClick={() => void openPanel()}><Icon name="PanelRight" size={16} /></Button></Tooltip>}
      {!isOptionsSurface() && <Tooltip content="全页书签管理" side="bottom"><Button id="open-bookmark-manager" className={HERO_COMPACT_HIDDEN_CLASS} size="icon-sm" variant="ghost" aria-label="在全页管理书签" onClick={() => void openFullManager()}><Icon name="Maximize2" size={15} /></Button></Tooltip>}
      <span className={HERO_COMPACT_MENU_CLASS}>
        <OptionActionsMenu iconOnly label="更多工具" triggerId="popup-more-tools" actions={toolActions} popupWidthClass={HERO_MENU_WIDTH_CLASS} />
      </span>
      <span className={HERO_NARROW_MENU_CLASS}>
        <OptionActionsMenu iconOnly label="更多工具" triggerId="popup-more-tools-narrow" actions={narrowActions} popupWidthClass={HERO_MENU_WIDTH_CLASS} />
      </span>
      {error && <div className="ds-popover-surface absolute right-0 top-full z-[120] mt-2 w-[300px] max-w-[calc(100vw-28px)] rounded-ds-menu ds-inset-panel text-xs text-ds-text-primary" role="alert">
        <div className="flex items-start gap-2.5">
          <span className="mt-0.5 grid size-6 flex-none place-items-center rounded-full bg-ds-danger-soft text-ds-danger-text" aria-hidden="true">
            <Icon name="AlertTriangle" size={13} />
          </span>
          <div className="min-w-0 flex-1">
            <p className="m-0 leading-relaxed text-ds-text-primary [overflow-wrap:anywhere]">{error.message}</p>
            <div className="mt-2.5 flex flex-wrap justify-end gap-1.5">
              <Button size="sm" variant="ghost" onClick={() => setError(null)}>关闭</Button>
              {error.manageExtension && <Button size="sm" variant="primary" onClick={() => void manageExtension()}>打开扩展管理</Button>}
            </div>
          </div>
        </div>
      </div>}
    </div>
  )
}
