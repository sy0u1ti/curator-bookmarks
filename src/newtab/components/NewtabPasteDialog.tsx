import { scrollAreaRef, useScrollAreaRef } from '../../ui/base/scroll-area'
import { useMemo, useRef, useState } from 'react'
import { parsePastedBookmarks } from '../../shared/bookmark-external-import'
import type { BatchRecycleBookmarkInput } from '../../shared/recycle-bin'
import { Button } from '../../ui/base/Button'
import { CheckboxControl } from '../../ui/base/Checkbox'
import { CloseButton } from '../../ui/base/CloseButton'
import { DialogBackdrop, DialogOverlay, DialogPanel, DialogTitle } from '../../ui/base/Dialog'
import { Input } from '../../ui/base/Input'
import { Select } from '../../ui/base/Select'
import { StableLabel } from '../../ui/base/StatusMessage'
import { Textarea } from '../../ui/base/Textarea'
import { BookmarkFavicon } from '../../ui/components/BookmarkFavicon'
import { Icon } from '../../ui/icons/Icon'
import { MotionDisclosure } from '../../ui/motion/MotionDisclosure'
import { RollingNumber } from '../../ui/motion/RollingNumber'
import { TextSwap } from '../../ui/motion/TextSwap'
import { useTabSlideDirection } from '../../ui/motion/useTabSlideDirection'
import { setBookmarkPasteRequest, type BookmarkPasteRequest } from '../newtab-paste-store'
import { bookmarkPasteLibrary, savePastedBookmarks } from '../pasted-bookmarks'
import { NewtabDialogGlassSurface } from './NewtabDialogGlassSurface'

const PAGE_SIZE = 40

export default function NewtabPasteDialog({ request }: { request: BookmarkPasteRequest }) {
  const [open, setOpen] = useState(true)
  const [library, setLibrary] = useState(() => bookmarkPasteLibrary(request.library))
  const [folderId, setFolderId] = useState(() =>
    library.folders.find(folder => folder.value === request.folderId)?.value || library.folders[0]?.value || ''
  )
  const [text, setText] = useState(request.text)
  const [editing, setEditing] = useState(!request.text)
  const [titles, setTitles] = useState(new Map<string, string>())
  const [excluded, setExcluded] = useState(new Set<string>())
  const [busy, setBusy] = useState(false)
  const [page, setPage] = useState(0)
  const [progress, setProgress] = useState(0)
  const [error, setError] = useState('')
  const [confirmDiscard, setConfirmDiscard] = useState(false)
  const savedRef = useRef<BatchRecycleBookmarkInput[]>([])
  const savingRef = useRef<AbortController | null>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const pasteAreaRef = useScrollAreaRef(scrollRef)
  const sourceRef = useRef<HTMLTextAreaElement>(null)
  const titleRef = useRef<HTMLInputElement>(null)
  const folderRef = useRef<HTMLButtonElement>(null)
  const { items, repeats, skipped } = useMemo(() => parsePastedBookmarks(text), [text])
  const pending = useMemo(() => items.filter(item => !library.saved.has(item.url)), [items, library])
  const selected = useMemo(() => pending.filter(item => !excluded.has(item.url)), [pending, excluded])
  const pageCount = Math.ceil(items.length / PAGE_SIZE)
  const pages = useMemo(() => Array.from({ length: pageCount }, (_, index) => index), [pageCount])
  const slide = useTabSlideDirection(page, pages)
  const start = page * PAGE_SIZE
  const visibleItems = items.slice(start, start + PAGE_SIZE)
  const firstEditable = visibleItems.find(item => !library.saved.has(item.url) && !excluded.has(item.url))
  const alreadySaved = items.length - pending.length
  const preview = !editing && items.length > 0
  const summary = [
    alreadySaved ? `${alreadySaved} 条已收藏` : '',
    repeats ? `合并 ${repeats} 条重复链接` : '',
    skipped ? `跳过 ${skipped} 行无效内容` : ''
  ].filter(Boolean).join(' · ')

  function requestClose() {
    if (busy) return
    if (confirmDiscard || titles.size || text !== request.text) {
      setConfirmDiscard(!confirmDiscard)
      return
    }
    setOpen(false)
  }

  function showPage(index: number) {
    setPage(index)
    if (scrollRef.current) scrollRef.current.scrollTop = 0
  }

  function toggleEditor(next: boolean) {
    if (busy || (!next && !items.length)) return
    setEditing(next)
    setConfirmDiscard(false)
    setError('')
    requestAnimationFrame(() => {
      const field = next ? sourceRef.current : titleRef.current || folderRef.current
      field?.focus({ preventScroll: true })
    })
  }

  async function save() {
    const folder = library.folders.find(item => item.value === folderId)
    if (savingRef.current || confirmDiscard || !folder || !selected.length) return
    const controller = new AbortController()
    savingRef.current = controller
    setError('')
    setProgress(0)
    setBusy(true)
    setConfirmDiscard(false)
    try {
      const result = await savePastedBookmarks(folderId, selected.map(item => ({
        ...item, title: titles.get(item.url)?.trim() || item.title
      })), controller.signal, setProgress)
      // A previously saved URL may have been deleted together with its folder.
      // A retry should only write what the user selected in this preview.
      const nextExcluded = new Set(excluded)
      for (const item of items) {
        if (library.saved.has(item.url) && !result.library.saved.has(item.url)) nextExcluded.add(item.url)
      }
      setExcluded(nextExcluded)
      setLibrary(result.library)
      if (!result.library.folders.some(item => item.value === folderId)) setFolderId('')
      for (const entry of result.created) savedRef.current.push(entry)
      if (result.error) {
        const nextItem = items.findIndex(item => !result.library.saved.has(item.url) && !nextExcluded.has(item.url))
        if (nextItem >= 0) showPage(Math.floor(nextItem / PAGE_SIZE))
        setError(savedRef.current.length ? `已保存 ${savedRef.current.length} 条。${result.error}` : result.error)
      } else if (result.created.length) {
        setOpen(false)
      }
    } catch (cause) {
      if (controller.signal.aborted) setError('已停止等待，可重新保存。')
      else setError(cause instanceof Error ? cause.message : '保存失败，请重试。')
    } finally {
      savingRef.current = null
      setBusy(false)
    }
  }

  return (
    <NewtabDialogGlassSurface>
      <DialogOverlay
        open={open}
        modal
        keepMounted={false}
        disablePointerDismissal={busy}
        onOpenChange={next => { if (!next) requestClose() }}
        onOpenChangeComplete={visible => {
          if (visible) return
          setBookmarkPasteRequest(null)
          if (savedRef.current.length) request.onSaved(savedRef.current)
        }}
        className="fixed inset-0 z-[10030] flex items-center justify-center p-3 sm:p-4"
      >
        <DialogBackdrop className="absolute inset-0 bg-ds-overlay" />
        <DialogPanel
          id="newtab-paste-dialog"
          aria-modal="true"
          initialFocus={() => sourceRef.current || titleRef.current || folderRef.current}
          className="relative z-10 flex max-h-[min(86dvh,720px)] w-[min(100%,580px)] min-w-0 flex-col overflow-hidden rounded-ds-workspace border text-ds-text-primary shadow-ds-dialog outline-none"
          onKeyDown={event => {
            if (event.key !== 'Enter' || event.nativeEvent.isComposing || event.defaultPrevented || confirmDiscard) return
            if (!event.ctrlKey && !event.metaKey && (items.length !== 1 || event.target !== titleRef.current)) return
            event.preventDefault()
            if (!preview) toggleEditor(false)
            else void save()
          }}
        >
          <header className="flex shrink-0 items-center gap-2.5 px-4 pt-4 pb-3 sm:px-5">
            <Icon name="ClipboardPaste" size={18} className="shrink-0 text-ds-text-secondary" />
            <DialogTitle className="m-0 min-w-0 flex-1 truncate text-base font-semibold">
              {preview ? items.length === 1 ? '收藏网址' : '批量收藏' : '粘贴链接'}
            </DialogTitle>
            {preview && (
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => toggleEditor(true)}>编辑链接</Button>
            )}
            <CloseButton label="关闭收藏预览" size="icon-sm" variant="ghost" disabled={busy} onClick={requestClose} />
          </header>

          <div ref={pasteAreaRef} className="ds-scrollbar min-h-0 overflow-y-auto overscroll-contain px-4 pb-2 sm:px-5">
            <MotionDisclosure open={!preview}>
              <Textarea
                ref={sourceRef}
                aria-label="要收藏的链接"
                className="h-40 resize-none leading-relaxed"
                placeholder={'每行一个网址，也支持 Markdown 链接\nhttps://example.com\n[阅读清单](https://example.com/reading)'}
                value={text}
                spellCheck={false}
                onChange={event => {
                  setText(event.target.value)
                  setPage(0)
                  setEditing(true)
                  setConfirmDiscard(false)
                  setError('')
                }}
              />
            </MotionDisclosure>
            <MotionDisclosure open={preview}>
              <div className="flex min-w-0 items-center justify-between gap-2 pb-2 text-xs text-ds-text-secondary">
                <span role="status" className="min-w-0 [overflow-wrap:anywhere]">
                  {summary || (items.length === 1 ? '可直接修改标题，按 Enter 保存' : `共 ${items.length} 条链接，可直接修改标题`)}
                </span>
                {pending.length > 1 && (
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={busy}
                    className="shrink-0"
                    onClick={() => setExcluded(selected.length === pending.length ? new Set(pending.map(item => item.url)) : new Set())}
                  >
                    <StableLabel
                      text={selected.length === pending.length ? '取消全选' : '全选'}
                      reserve={['取消全选', '全选']}
                    />
                  </Button>
                )}
              </div>
              <ul
                key={slide.key}
                data-tab-direction={slide.direction}
                className="curator-tab-content-directional m-0 grid min-w-0 list-none divide-y divide-ds-border-subtle p-0"
              >
                {visibleItems.map(item => {
                  const savedIn = library.saved.get(item.url)
                  const checked = !savedIn && !excluded.has(item.url)
                  const title = titles.get(item.url) ?? item.title
                  return (
                    <li key={item.url} className="grid min-w-0 grid-cols-[16px_32px_minmax(0,1fr)] items-center gap-2.5 py-2.5">
                      {savedIn ? <Icon name="CheckCircle2" size={16} className="text-ds-text-muted" /> : (
                        <CheckboxControl
                          aria-label={`收藏 ${title || item.title}`}
                          checked={checked}
                          disabled={busy}
                          onCheckedChange={value => {
                            const next = new Set(excluded)
                            if (value) next.delete(item.url)
                            else next.add(item.url)
                            setExcluded(next)
                          }}
                        />
                      )}
                      <BookmarkFavicon title={item.title} url={item.url} className="size-8 rounded-ds-md bg-ds-surface-3" />
                      <div className="grid min-w-0 gap-0.5">
                        {savedIn ? (
                          <span className="truncate px-2 py-1 text-sm text-ds-text-secondary" title={savedIn}>已收藏 · {savedIn}</span>
                        ) : (
                          <Input
                            unstyled
                            ref={item === firstEditable ? titleRef : undefined}
                            aria-label={`书签标题 · ${item.url}`}
                            className="h-8 w-full min-w-0 rounded-ds-sm border border-transparent bg-transparent px-2 text-sm font-semibold text-ds-text-primary outline-none transition-colors duration-ds-fast hover:bg-ds-hover focus:border-ds-focus focus:bg-ds-app disabled:text-ds-text-muted motion-reduce:transition-none"
                            value={title}
                            placeholder={item.title}
                            disabled={!checked || busy}
                            onValueChange={value => {
                              setTitles(new Map(titles).set(item.url, value))
                              setConfirmDiscard(false)
                            }}
                          />
                        )}
                        <span className="truncate px-2 text-xs text-ds-text-muted" title={item.url}>{item.url}</span>
                      </div>
                    </li>
                  )
                })}
              </ul>
            </MotionDisclosure>
          </div>

          <footer ref={scrollAreaRef} className="ds-scrollbar grid max-h-[55dvh] shrink-0 gap-3 overflow-y-auto border-t border-ds-border-subtle px-4 py-4 sm:px-5">
            {error || confirmDiscard ? (
              <p role="alert" className="m-0 text-xs text-ds-danger-text [overflow-wrap:anywhere]">
                {confirmDiscard ? '关闭会丢弃尚未保存的修改。' : error}
              </p>
            ) : null}
            {preview && pageCount > 1 && (
              <div className="flex items-center justify-between gap-2">
                <Button variant="ghost" size="sm" disabled={busy || page === 0} onClick={() => showPage(page - 1)}>
                  <Icon name="ArrowLeft" size={15} />上一页
                </Button>
                <span className="text-xs tabular-nums text-ds-text-secondary" role="status">
                  <RollingNumber text={start + 1} />–<RollingNumber text={start + visibleItems.length} /> / <RollingNumber text={items.length} />
                </span>
                <Button variant="ghost" size="sm" disabled={busy || page + 1 === pageCount} onClick={() => showPage(page + 1)}>
                  下一页<Icon name="ArrowRight" size={15} />
                </Button>
              </div>
            )}
            {preview && pending.length > 0 && (
              <div className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] items-center gap-3">
                <span className="text-xs text-ds-text-secondary">保存到</span>
                <Select
                  ariaLabel="保存到文件夹"
                  className="min-w-0"
                  triggerRef={folderRef}
                  triggerClassName="min-w-0"
                  options={library.folders}
                  value={folderId || null}
                  searchable="auto"
                  searchPlaceholder="搜索文件夹"
                  placeholder="选择文件夹"
                  disabled={busy}
                  onValueChange={id => { setFolderId(id || ''); setError('') }}
                />
              </div>
            )}
            <div className="flex flex-wrap items-center justify-end gap-2">
              {!preview && text.trim() && (
                <span className="mr-auto text-xs tabular-nums text-ds-text-secondary" role="status">
                  <TextSwap animate text={items.length ? `识别到 ${items.length} 条链接` : '请粘贴有效的网页链接'} />
                </span>
              )}
              {confirmDiscard ? (
                <>
                  <Button variant="ghost" onClick={() => setOpen(false)}>放弃修改</Button>
                  <Button variant="primary" onClick={() => setConfirmDiscard(false)}>继续编辑</Button>
                </>
              ) : preview && !pending.length ? (
                <Button variant="primary" onClick={() => setOpen(false)}>完成</Button>
              ) : (
                <>
                  <Button variant="ghost" onClick={busy ? () => savingRef.current?.abort() : requestClose}>
                    <StableLabel text={busy ? '停止' : '取消'} reserve={['停止', '取消']} />
                  </Button>
                  {preview ? (
                    <Button variant="primary" disabled={busy || !selected.length || !folderId} onClick={() => void save()}>
                      <Icon name="BookmarkPlus" size={16} />
                      <StableLabel
                        className="tabular-nums"
                        text={busy ? `正在保存 ${progress}/${selected.length}` : `保存 ${selected.length} 个书签`}
                        reserve={[`正在保存 ${selected.length}/${selected.length}`, `保存 ${selected.length} 个书签`]}
                      />
                    </Button>
                  ) : (
                    <Button variant="primary" disabled={!items.length} onClick={() => toggleEditor(false)}>
                      预览链接 <Icon name="ArrowRight" size={16} />
                    </Button>
                  )}
                </>
              )}
            </div>
          </footer>
        </DialogPanel>
      </DialogOverlay>
    </NewtabDialogGlassSurface>
  )
}
