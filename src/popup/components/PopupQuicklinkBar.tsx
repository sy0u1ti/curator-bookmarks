import { useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from 'react'
import { Button } from '../../ui/base/Button'
import { Icon } from '../../ui/icons/Icon'
import { getSnapshotFaviconSrc } from '../../shared/content-snapshot-reader'
import {
  expandParameterizedBookmarkUrl,
  formatParameterizedUrlPreview
} from '../../shared/parameterized-bookmark'
import {
  usePopupQuicklinkView,
  type PopupQuicklinkDisposition,
  type PopupQuicklinkView
} from '../popup-controller-store'

const quicklinkOverlayClass = [
  'absolute inset-x-0 top-0 min-h-full z-20 flex flex-col justify-center gap-1 rounded-ds-md border border-ds-accent/55 bg-ds-surface-2 px-2.5 py-1 shadow-ds-popover',
  '@max-[420px]/popup:px-2'
].join(' ')
const quicklinkHeaderClass = 'flex h-5 min-w-0 items-center justify-between gap-1.5'
const quicklinkTitleGroupClass = 'flex min-w-0 items-center gap-1.5'
const quicklinkTitleClass = 'truncate text-xs font-semibold leading-none text-ds-text-primary'
const quicklinkBadgeClass = 'inline-flex h-4 shrink-0 items-center rounded-ds-xs border border-ds-border-subtle bg-ds-surface-3 px-1 font-mono text-[10px] font-medium leading-none text-ds-text-secondary'
const quicklinkPreviewClass = 'min-w-0 flex-1 truncate text-right font-mono text-[11px] leading-none text-ds-text-muted @max-[420px]/popup:hidden'
const quicklinkErrorClass = 'min-w-0 flex-1 truncate text-right text-[11px] font-medium leading-none text-ds-danger-text'
const quicklinkCloseClass = 'inline-flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded-ds-xs border-0 bg-transparent p-0 text-ds-text-muted outline-none transition-colors duration-ds-fast hover:bg-ds-hover hover:text-ds-text-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-ds-focus'
const quicklinkFormClass = 'flex h-7 min-w-0 items-center gap-1.5'
const quicklinkInputClass = 'h-7 min-w-0 flex-1 rounded-ds-sm border border-ds-border bg-ds-page px-2 text-xs text-ds-text-primary placeholder:text-ds-text-muted outline-none transition-colors duration-ds-fast focus:border-ds-accent focus:shadow-[inset_0_0_0_2px_var(--ds-accent-soft)]'
const quicklinkSubmitClass = 'inline-flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-ds-sm border-0 bg-ds-accent p-0 text-ds-accent-contrast outline-none transition-colors duration-ds-fast hover:bg-ds-accent-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-ds-focus focus-visible:outline-offset-1'

function QuicklinkFavicon({ url }: { url: string }) {
  const src = getSnapshotFaviconSrc(url)
  const [failed, setFailed] = useState(false)
  if (!src || failed) {
    return <Icon name="Globe" size={13} className="shrink-0 text-ds-text-muted" aria-hidden="true" />
  }
  return (
    <img
      src={src}
      alt=""
      width={14}
      height={14}
      className="block h-3.5 w-3.5 shrink-0 rounded-ds-xs object-contain"
      onError={() => setFailed(true)}
    />
  )
}

function PopupQuicklinkForm({ quicklink }: { quicklink: PopupQuicklinkView }) {
  const [values, setValues] = useState<Record<string, string>>({})
  const [error, setError] = useState('')
  const firstInputRef = useRef<HTMLInputElement | null>(null)
  const inputRefs = useRef<Record<string, HTMLInputElement | null>>({})

  useEffect(() => {
    setValues({})
    setError('')
    const frame = window.requestAnimationFrame(() => {
      firstInputRef.current?.focus({ preventScroll: true })
    })
    return () => window.cancelAnimationFrame(frame)
  }, [quicklink.bookmarkId, quicklink.url])

  const preview = useMemo(
    () => formatParameterizedUrlPreview(quicklink.url, values),
    [quicklink.url, values]
  )

  const submitWithDisposition = (disposition: PopupQuicklinkDisposition) => {
    const result = expandParameterizedBookmarkUrl(quicklink.url, values)
    if ('error' in result) {
      setError(result.error)
      if (result.missingKey) {
        inputRefs.current[result.missingKey]?.focus({ preventScroll: true })
      }
      return
    }
    setError('')
    quicklink.onSubmit(result.url, disposition)
  }

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    submitWithDisposition(quicklink.disposition)
  }

  const handleInputKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      quicklink.onCancel()
      return
    }
    if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
      event.preventDefault()
      event.stopPropagation()
      const nextDisposition: PopupQuicklinkDisposition =
        event.ctrlKey || event.metaKey
          ? 'background'
          : event.altKey
            ? 'current-tab'
            : quicklink.disposition
      submitWithDisposition(nextDisposition)
    }
  }

  return (
    <div
      id="popup-quicklink-bar"
      className={quicklinkOverlayClass}
      role="region"
      aria-label={`填写「${quicklink.title}」动态参数`}
    >
      <div className={quicklinkHeaderClass}>
        <div className={quicklinkTitleGroupClass}>
          <QuicklinkFavicon url={quicklink.url} />
          <span className={quicklinkTitleClass} title={quicklink.title}>
            {quicklink.title}
          </span>
          <span className={quicklinkBadgeClass} aria-hidden="true">
            {quicklink.placeholders.map((p) => p.token).join(' ')}
          </span>
        </div>
        {error ? (
          <span id="popup-quicklink-error" className={quicklinkErrorClass} role="alert">
            {error}
          </span>
        ) : (
          <span className={quicklinkPreviewClass} title={preview}>
            {preview}
          </span>
        )}
        <Button
          type="button"
          className={quicklinkCloseClass}
          aria-label="取消填写参数"
          title="取消（Esc）"
          onClick={quicklink.onCancel}
          unstyled
        >
          <Icon name="X" size={13} aria-hidden="true" />
        </Button>
      </div>
      <form className={quicklinkFormClass} onSubmit={handleSubmit}>
        {quicklink.placeholders.map((placeholder, index) => (
          <input
            key={placeholder.key}
            ref={(node) => {
              inputRefs.current[placeholder.key] = node
              if (index === 0) firstInputRef.current = node
            }}
            type="text"
            data-quicklink-input={placeholder.key}
            className={quicklinkInputClass}
            value={values[placeholder.key] ?? ''}
            placeholder={`输入「${placeholder.label}」后回车`}
            aria-label={`${quicklink.title} 参数 ${placeholder.label}`}
            spellCheck={false}
            autoComplete="off"
            onChange={(event) => {
              const nextValue = event.target.value
              setValues((prev) => ({ ...prev, [placeholder.key]: nextValue }))
              if (error) setError('')
            }}
            onKeyDown={handleInputKeyDown}
          />
        ))}
        <Button
          type="submit"
          id="popup-quicklink-submit"
          className={quicklinkSubmitClass}
          aria-label="打开动态链接"
          title="打开（Enter / Ctrl+Enter 后台 / Alt+Enter 当前页）"
          unstyled
        >
          <Icon name="ArrowRight" size={14} aria-hidden="true" />
        </Button>
      </form>
    </div>
  )
}

export function PopupQuicklinkBar() {
  const quicklink = usePopupQuicklinkView()
  if (!quicklink) {
    return null
  }
  return <PopupQuicklinkForm key={`${quicklink.bookmarkId}:${quicklink.url}`} quicklink={quicklink} />
}
