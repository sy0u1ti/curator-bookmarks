import { scrollAreaRef } from '../../ui/base/scroll-area'
import { useMemo, useState } from 'react'
import type { BackupRestorePreview } from '../../shared/backup'
import { Button } from '../../ui/base/Button'
import { Input } from '../../ui/base/Input'
import { Icon } from '../../ui/icons/Icon'
import { RollingNumber } from '../../ui/motion/RollingNumber'

const PAGE_SIZE = 40

export function BackupBookmarkPreview({ bookmarks }: { bookmarks: BackupRestorePreview['bookmarks'] }) {
  const [query, setQuery] = useState('')
  const [missingOnly, setMissingOnly] = useState(false)
  const [page, setPage] = useState(0)
  const filtered = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase()
    return bookmarks.filter(bookmark => (!missingOnly || bookmark.missing) && (!needle ||
      `${bookmark.title}\n${bookmark.url}\n${bookmark.path}`.toLocaleLowerCase().includes(needle)))
  }, [bookmarks, missingOnly, query])
  const pageCount = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE))
  const currentPage = Math.min(page, pageCount - 1)

  return (
    <section className="min-w-0 rounded-ds-menu border border-ds-border-subtle bg-ds-app" aria-label="备份中的书签">
      <div className="flex flex-wrap items-center gap-2 border-b border-ds-border-subtle py-1 pr-1 pl-3">
        <Icon name="Search" size={14} className="shrink-0 text-ds-text-muted" aria-hidden="true" />
        <Input
          unstyled
          aria-label="搜索备份中的书签"
          placeholder="搜索备份中的书签"
          value={query}
          onChange={event => { setQuery(event.currentTarget.value); setPage(0) }}
          className="h-8 min-w-0 flex-1 rounded-ds-sm border-0 bg-transparent px-1 text-sm text-ds-text-primary outline-none placeholder:text-ds-text-muted focus-visible:shadow-ds-focus"
        />
        <Button size="sm" variant="secondary" aria-pressed={missingOnly} onClick={() => { setMissingOnly(!missingOnly); setPage(0) }}>只看当前缺失</Button>
      </div>
      {filtered.length ? (
        <ul ref={scrollAreaRef} className="ds-scrollbar m-0 grid max-h-[clamp(136px,20dvh,224px)] list-none divide-y divide-ds-border-subtle overflow-y-auto px-3 [scrollbar-gutter:stable]" aria-label="备份书签预览列表">
          {filtered.slice(currentPage * PAGE_SIZE, (currentPage + 1) * PAGE_SIZE).map(bookmark => (
            <li key={bookmark.id} className="min-w-0 py-2">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <strong className="min-w-0 flex-1 break-words text-sm text-ds-text-primary">{bookmark.title}</strong>
                <span className="shrink-0 text-xs text-ds-text-secondary">{bookmark.missing ? '当前缺失' : '当前已有'}</span>
              </div>
              <p className="mt-0.5 break-all text-xs text-ds-text-secondary">{bookmark.url}</p>
              <p className="mt-0.5 break-words text-xs text-ds-text-muted">{bookmark.path || '根目录'}</p>
            </li>
          ))}
        </ul>
      ) : <p className="m-0 p-3 text-sm text-ds-text-secondary">没有符合条件的书签。</p>}
      <div className="flex min-h-8 flex-wrap items-center justify-end gap-2 border-t border-ds-border-subtle px-3 py-1 text-xs text-ds-text-secondary">
        <span role="status" className="tabular-nums">
          共 <RollingNumber text={filtered.length} /> 条
          {pageCount > 1 ? (
            <> · <RollingNumber text={currentPage + 1} /> / <RollingNumber text={pageCount} /></>
          ) : null}
        </span>
        {pageCount > 1 ? <>
          <Button size="sm" variant="secondary" disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}>上一页</Button>
          <Button size="sm" variant="secondary" disabled={currentPage === pageCount - 1} onClick={() => setPage(currentPage + 1)}>下一页</Button>
        </> : null}
      </div>
    </section>
  )
}
