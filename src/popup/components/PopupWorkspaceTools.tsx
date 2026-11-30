import { useState } from 'react'
import { Button } from '../../ui/base/Button'
import { Tooltip } from '../../ui/base/Tooltip'
import { DialogBackdrop, DialogOverlay, DialogPanel, DialogTitle } from '../../ui/base/Dialog'
import { Icon } from '../../ui/icons/Icon'
import {
  closeTransientPopup,
  isOptionsSurface,
  isSidePanelSurface,
  openBookmarkManagerWorkspace,
  openBookmarkSidePanel,
  openExtensionManagement,
  openPageArchiveWorkspace
} from '../../shared/extension-surfaces'
import { getPopupCurrentBookmarkManagerTarget } from '../popup-controller'
import { setPopupKeyboardHelpOpen, usePopupKeyboardHelpOpen } from '../popup-workspace-state'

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
      <DialogBackdrop className="absolute inset-0 bg-black/70" />
      <DialogPanel id="popup-keyboard-help-dialog" className="relative max-h-[calc(100dvh-24px)] w-full max-w-lg overflow-y-auto rounded-ds-card border border-ds-border bg-ds-surface-2 ds-inset-card text-ds-text-primary" initialFocus={() => document.getElementById('popup-keyboard-help-title')}>
        <DialogTitle id="popup-keyboard-help-title" tabIndex={-1} className="text-base font-semibold outline-none">键盘操作</DialogTitle>
        <div className="my-4 grid gap-4">
          {shortcutGroups.map((group) => (
            <section className="grid gap-2" key={group.title} aria-label={group.title}>
              <h3 className="m-0 text-sm font-semibold text-ds-text-secondary">{group.title}</h3>
              <dl className="m-0 grid gap-2 text-sm">
                {group.rows.map(([key, label]) => <div key={key} className="grid grid-cols-[minmax(110px,0.7fr)_minmax(0,1fr)] gap-3 border-b border-ds-border-subtle py-2"><dt><kbd className="font-mono text-xs">{key}</kbd></dt><dd className="text-ds-text-secondary">{label}</dd></div>)}
              </dl>
            </section>
          ))}
        </div>
        <p className="mb-4 text-xs text-ds-text-secondary">浏览器全局快捷键可在设置页的“快捷键”中查看和调整。</p>
        <Button variant="secondary" onClick={() => setPopupKeyboardHelpOpen(false)}>关闭帮助</Button>
      </DialogPanel>
    </DialogOverlay>
  )
}

export function PopupKeyboardHelpButton() {
  return (
    <>
      <Tooltip content="键盘帮助" side="bottom">
        <Button
          id="popup-keyboard-help"
          size="icon-sm"
          variant="ghost"
          aria-label="查看键盘帮助"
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

  return <>
    <div className="relative flex items-center gap-1">
      <Tooltip content="键盘帮助" side="bottom"><Button id="popup-keyboard-help" size="icon-sm" variant="ghost" aria-label="查看键盘帮助" onClick={() => setPopupKeyboardHelpOpen(true)}><Icon name="Keyboard" size={16} /></Button></Tooltip>
      <Tooltip content="存档当前页面" side="bottom"><Button id="open-page-archive" size="icon-sm" variant="ghost" aria-label="存档当前页面" onClick={() => { setError(null); void openPageArchiveWorkspace().catch(reason => setError({ message: reason.message })) }}><Icon name="Save" size={16} /></Button></Tooltip>
      {!isSidePanelSurface() && <Tooltip content="打开常驻书签侧栏" side="bottom"><Button id="open-side-panel" size="icon-sm" variant="ghost" aria-label="打开常驻书签侧栏" disabled={opening} onClick={() => void openPanel()}><Icon name="PanelRight" size={16} /></Button></Tooltip>}
      {!isOptionsSurface() && <Tooltip content="全页书签管理" side="bottom"><Button id="open-bookmark-manager" size="icon-sm" variant="ghost" aria-label="在全页管理书签" onClick={() => void openFullManager()}><Icon name="Maximize2" size={15} /></Button></Tooltip>}
      {error && <div className="absolute right-0 top-full z-[120] mt-2 w-[300px] max-w-[calc(100vw-28px)] rounded-ds-lg border border-ds-danger/35 bg-ds-surface-2 ds-inset-panel text-xs text-ds-text-primary [filter:var(--ds-filter-popover)]" role="alert">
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
    <PopupKeyboardHelpDialog />
  </>
}
