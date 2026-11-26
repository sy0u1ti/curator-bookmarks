import { Fragment } from 'react'
import { CloseButton } from '../../ui/base/CloseButton'
import { DialogBackdrop, DialogOverlay, DialogPanel } from '../../ui/base/Dialog'
import { Icon, type IconName } from '../../ui/icons/Icon'
import {
  closeNewtabShortcutsModal,
  useNewtabShortcutsOpen
} from '../newtab-shortcuts-store'
import { NewtabDialogGlassSurface } from './NewtabDialogGlassSurface'

interface ShortcutEntry {
  id: string
  keys: readonly string[]
  joiner?: '+' | '/'
  description: string
}

interface ShortcutSection {
  id: string
  title: string
  icon: IconName
  columns: 1 | 2
  entries: readonly ShortcutEntry[]
}

const SHORTCUT_SECTIONS: readonly ShortcutSection[] = [
  {
    id: 'newtab-keys',
    title: '新标签页快捷键',
    icon: 'Keyboard',
    columns: 2,
    entries: [
      { id: 'focus-search', keys: ['/'], description: '聚焦搜索栏' },
      { id: 'toggle-zen', keys: ['Alt', 'Z'], joiner: '+', description: '切换禅意壁纸模式' },
      { id: 'toggle-privacy', keys: ['Alt', 'P'], joiner: '+', description: '切换演示隐私护盾' },
      { id: 'peek-bookmark', keys: ['Alt', 'I'], joiner: '+', description: '速览聚焦书签摘要与笔记' },
      { id: 'open-tabs-lens', keys: ['Alt', 'O'], joiner: '+', description: '检索、切换或归档当前窗口标签页' },
      { id: 'quick-bookmark', keys: ['Alt', '1~9'], joiner: '+', description: '快速打开可见书签' },
      { id: 'switch-workspace', keys: ['Alt', 'Shift', '1~6'], joiner: '+', description: '切换场景工作区' },
      {
        id: 'reorder-widgets',
        keys: ['长按拖拽', 'Alt+方向键', 'Alt+Shift+↑↓'],
        joiner: '/',
        description: '小组件跨区排序，聚焦标题栏支持键盘排序与换区'
      },
      { id: 'toggle-shortcuts', keys: ['?'], description: '打开或关闭本速查表' },
      { id: 'dismiss-overlay', keys: ['Esc'], description: '关闭浮层或清空搜索' }
    ]
  },
  {
    id: 'instant-tools',
    title: '搜索栏即时工具',
    icon: 'Search',
    columns: 1,
    entries: [
      {
        id: 'command-palette',
        keys: ['>', '/tabs', '/reminders', '/snippets'],
        joiner: '/',
        description: '打开命令面板，或直达回访提醒与常用片段（在「便签与片段」中）'
      },
      { id: 'site-bangs', keys: ['!gh', '!zh', '!mdn'], joiner: '/', description: '站内直搜（支持自定义）' },
      { id: 'math-unit-color', keys: ['128 * 3.5', '10km to mi', '#3b82f6'], joiner: '/', description: '计算与换算' },
      { id: 'time-date', keys: ['ts', 'days 2026-12-31', 'date +30d'], joiner: '/', description: '时间与日期' },
      { id: 'uuid-password', keys: ['uuid', 'pwd 20'], joiner: '/', description: '随机标识与强密码' },
      { id: 'codec-len', keys: ['b64', 'b64d', 'url', 'urld', 'len'], joiner: '/', description: '文本编解码' }
    ]
  },
  {
    id: 'global-efficiency',
    title: '全局书签效率',
    icon: 'Sparkles',
    columns: 1,
    entries: [
      { id: 'omnibox-search', keys: ['cb '], description: '地址栏输入 cb 全局拼音与备注搜书签' },
      { id: 'popup-filters', keys: ['site:', 'tag:', 'has:notes', 'after:7d'], joiner: '/', description: '弹窗支持多维语法筛选' },
      { id: 'bookmark-context', keys: ['书签右键'], description: '一键加入稍后阅读、设置定期提醒或生成二维码' },
      { id: 'selection-quote', keys: ['划词右键'], description: '网页划词右键一键摘录原文到书签备注' }
    ]
  }
]

const KEYCAP_CLASS =
  'inline-flex max-w-full items-center break-all rounded-ds-sm border border-ds-border-subtle bg-ds-surface-2/90 px-1.5 py-0.5 font-mono text-[11px] font-medium leading-4 text-ds-text-primary shadow-[inset_0_-1px_0_var(--ds-border)]'

function ShortcutKeyGroup({ keys, joiner }: Pick<ShortcutEntry, 'keys' | 'joiner'>) {
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-1">
      {keys.map((keyLabel, index) => (
        <Fragment key={`${keyLabel}-${index}`}>
          {index > 0 && joiner ? (
            <span className="text-[11px] text-ds-text-muted" aria-hidden="true">
              {joiner}
            </span>
          ) : null}
          <kbd className={KEYCAP_CLASS}>{keyLabel}</kbd>
        </Fragment>
      ))}
    </span>
  )
}

export function NewtabShortcutsModal() {
  const open = useNewtabShortcutsOpen()

  return (
    <NewtabDialogGlassSurface>
      <DialogOverlay
        open={open}
        modal
        onOpenChange={(nextOpen) => {
          if (!nextOpen) {
            closeNewtabShortcutsModal()
          }
        }}
        keepMounted={false}
        className="fixed inset-0 z-[10100] flex items-center justify-center p-3 sm:p-4"
      >
        <DialogBackdrop className="absolute inset-0 bg-black/45" />
        <DialogPanel
          id="newtab-shortcuts-dialog"
          role="dialog"
          aria-modal="true"
          aria-label="快捷键与效率指令速查"
          className="relative z-10 flex w-[min(94vw,740px)] max-h-[82vh] flex-col overflow-hidden rounded-ds-dialog border text-ds-text-primary shadow-ds-dialog outline-none"
        >
        <header className="flex shrink-0 items-center justify-between gap-3 border-b border-ds-border-subtle px-4 py-3.5 sm:px-5 sm:py-4">
          <div className="flex min-w-0 items-center gap-2.5">
            <Icon name="Keyboard" size={16} className="shrink-0 text-ds-text-secondary" aria-hidden="true" />
            <h2
              id="newtab-shortcuts-title"
              className="m-0 truncate text-base font-semibold tracking-tight text-ds-text-primary"
            >
              快捷键与效率指令速查
            </h2>
          </div>
          <CloseButton
            id="newtab-shortcuts-close"
            label="关闭快捷键速查表"
            variant="ghost"
            size="icon-sm"
            onClick={closeNewtabShortcutsModal}
          />
        </header>

        <div className="ds-scrollbar min-h-0 flex-1 divide-y divide-ds-border-subtle overflow-y-auto px-4 py-2 sm:px-5">
          {SHORTCUT_SECTIONS.map((section) => (
            <section
              key={section.id}
              aria-labelledby={`shortcuts-section-${section.id}`}
              className="py-3.5 first:pt-2 last:pb-2"
            >
              <div className="mb-3 flex items-center gap-2">
                <Icon
                  name={section.icon}
                  size={14}
                  className="shrink-0 text-ds-text-secondary"
                  aria-hidden="true"
                />
                <h3
                  id={`shortcuts-section-${section.id}`}
                  className="m-0 text-xs font-semibold tracking-wide text-ds-text-secondary"
                >
                  {section.title}
                </h3>
              </div>

              <ul
                className={
                  section.columns === 2
                    ? 'm-0 grid list-none grid-cols-1 gap-1.5 p-0 sm:grid-cols-2'
                    : 'm-0 grid list-none grid-cols-1 gap-1.5 p-0'
                }
              >
                {section.entries.map((entry) => (
                  <li
                    key={entry.id}
                    className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1.5 rounded-ds-sm border border-ds-border-subtle/60 bg-ds-surface-2/45 px-3 py-2"
                  >
                    <ShortcutKeyGroup keys={entry.keys} joiner={entry.joiner} />
                    <span className="min-w-0 break-words text-xs leading-5 text-ds-text-secondary">
                      {entry.description}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>

        <footer className="flex shrink-0 items-center justify-between gap-3 border-t border-ds-border-subtle px-4 py-2.5 sm:px-5">
          <span className="text-xs text-ds-text-muted">按 ? 随时切换</span>
        </footer>
        </DialogPanel>
      </DialogOverlay>
    </NewtabDialogGlassSurface>
  )
}
