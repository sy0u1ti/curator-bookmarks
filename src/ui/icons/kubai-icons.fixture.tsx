import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { ActionFeedbackIcon } from '../actions/ActionFeedback'
import { Button } from '../base/Button'
import { Checkbox } from '../base/Checkbox'
import { EmptyState } from '../base/EmptyState'
import { ScrollToTopButton } from '../base/ScrollToTopButton'
import { Icon, type IconName } from './Icon'
import { iconMap } from './icon-map'
import type { ActionStatus } from '../../shared/action-feedback'

const ALL_ICON_NAMES = Object.keys(iconMap) as IconName[]

function KubaiIconsQaApp() {
  const [theme, setTheme] = useState<'dark' | 'light'>('dark')
  const [checked, setChecked] = useState(false)
  const [visiblePassword, setVisiblePassword] = useState(false)
  const [feedbackStatus, setFeedbackStatus] = useState<ActionStatus>('idle')
  const [clickCount, setClickCount] = useState(0)

  const toggleTheme = (next: 'dark' | 'light') => {
    setTheme(next)
    document.documentElement.dataset.theme = next
    document.documentElement.classList.toggle('dark', next === 'dark')
  }

  return (
    <main className="curator-react-root min-h-screen bg-ds-page p-6 text-ds-text-primary">
      <div className="mx-auto max-w-[1160px] space-y-5">
        <header className="flex flex-wrap items-center justify-between gap-4 rounded-ds-lg border border-ds-border bg-ds-surface-1 px-5 py-4">
          <div className="flex items-center gap-3">
            <span id="qa-standalone-emblem" className="options-section-emblem inline-flex size-9 items-center justify-center rounded-ds-sm border border-ds-border-subtle bg-ds-surface-2 text-ds-text-primary">
              <Icon name="ArchiveRestore" size={19} />
            </span>
            <div>
              <h1 className="text-base font-semibold">Curator Kubai Line Icons QA ({ALL_ICON_NAMES.length} icons)</h1>
              <p className="text-xs text-ds-text-secondary">Hover, click, focus, toggle, and standalone dynamic motion check</p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <Button id="qa-theme-dark" size="sm" variant={theme === 'dark' ? 'primary' : 'secondary'} onClick={() => toggleTheme('dark')}>
              <Icon name="Moon" size={14} />
              暗色
            </Button>
            <Button id="qa-theme-light" size="sm" variant={theme === 'light' ? 'primary' : 'secondary'} onClick={() => toggleTheme('light')}>
              <Icon name="Sun" size={14} />
              亮色
            </Button>
          </div>
        </header>

        <section className="grid grid-cols-1 gap-4 md:grid-cols-3">
          <div className="space-y-3 rounded-ds-md border border-ds-border bg-ds-surface-1 p-4">
            <div className="text-xs font-medium text-ds-text-secondary">搜索与交互控件</div>
            <label id="qa-search-shell" className="popup-search-shell flex h-9 items-center gap-2 rounded-ds-sm border border-ds-border bg-ds-surface-2 px-3 text-ds-text-muted">
              <Icon name="Search" size={15} />
              <input
                id="qa-search-input"
                type="text"
                placeholder="聚焦或悬浮触发 Search 动效"
                className="w-full bg-transparent text-xs text-ds-text-primary outline-none"
              />
            </label>
            <div className="flex flex-wrap items-center gap-2">
              <Button id="qa-click-replay-btn" size="sm" variant="secondary" onClick={() => setClickCount((c) => c + 1)}>
                <Icon name="Trash2" size={15} />
                删除 ({clickCount})
              </Button>
              <Button id="qa-archive-btn" size="sm" variant="secondary" onClick={() => setClickCount((c) => c + 1)}>
                <Icon name="ArchiveRestore" size={15} />
                恢复归档
              </Button>
              <Button id="qa-toggle-eye-btn" size="sm" variant="secondary" onClick={() => setVisiblePassword((v) => !v)}>
                <Icon name={visiblePassword ? 'EyeOff' : 'Eye'} size={15} />
                {visiblePassword ? '隐藏' : '显示'}
              </Button>
              <ScrollToTopButton id="qa-scroll-top" visible onClick={() => setClickCount((c) => c + 1)} className="size-8 rounded-full border border-ds-border bg-ds-surface-2 text-ds-text-primary" />
            </div>
          </div>

          <div className="space-y-3 rounded-ds-md border border-ds-border bg-ds-surface-1 p-4">
            <div className="text-xs font-medium text-ds-text-secondary">复选框与状态反馈</div>
            <Checkbox id="qa-checkbox" checked={checked} onCheckedChange={setChecked} label="选中复选框绘制 Kubai Check" />
            <div className="flex flex-wrap items-center gap-2">
              <Button id="qa-feedback-btn" size="sm" variant="secondary" onClick={() => {
                setFeedbackStatus((s) => (s === 'idle' ? 'pending' : s === 'pending' ? 'success' : s === 'success' ? 'error' : 'idle'))
              }}>
                <ActionFeedbackIcon status={feedbackStatus} icon="Copy" size={15} />
                状态: {feedbackStatus}
              </Button>
              <Button id="qa-feedback-error" size="sm" variant="danger" onClick={() => setFeedbackStatus('error')}>
                <Icon name="AlertTriangle" size={14} />
                触发警告
              </Button>
            </div>
          </div>

          <div id="qa-empty-card" className="rounded-ds-md border border-ds-border bg-ds-surface-1 p-2">
            <EmptyState size="card" icon="Inbox" title="独立空状态图标" description="悬浮上方徽章图标同样动态响应" />
          </div>
        </section>

        <section className="rounded-ds-lg border border-ds-border bg-ds-surface-1 p-4">
          <div className="mb-3 text-xs font-medium text-ds-text-secondary">全部 {ALL_ICON_NAMES.length} 个 Kubai Line 图标总览（悬浮任意格子播放专属动效）</div>
          <div id="qa-icon-grid" className="grid grid-cols-6 gap-2 sm:grid-cols-8 md:grid-cols-9">
            {ALL_ICON_NAMES.map((name) => (
              <button
                key={name}
                type="button"
                data-qa-icon={name}
                className="flex flex-col items-center justify-center gap-1.5 rounded-ds-sm border border-ds-border-subtle bg-ds-surface-2 px-1.5 py-2.5 text-ds-text-primary transition-colors hover:border-ds-border-hover hover:bg-ds-hover focus-visible:border-ds-focus outline-none"
              >
                <Icon name={name} size={20} />
                <span className="max-w-full truncate text-[10px] text-ds-text-secondary">{name}</span>
              </button>
            ))}
          </div>
        </section>
      </div>
    </main>
  )
}

document.documentElement.dataset.theme = 'dark'
document.documentElement.classList.add('dark')
createRoot(document.getElementById('root')!).render(<KubaiIconsQaApp />)
