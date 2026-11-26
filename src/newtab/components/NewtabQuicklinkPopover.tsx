import { Popover as BasePopover } from '@base-ui/react/popover'
import { useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from 'react'
import { Button } from '../../ui/base/Button'
import { Icon } from '../../ui/icons/Icon'
import {
  expandParameterizedBookmarkUrl,
  formatParameterizedUrlPreview
} from '../../shared/parameterized-bookmark'
import { NewtabGlassSurface } from './NewtabGlassSurface'
import type { NewtabBookmarkQuicklinkTarget } from '../newtab-bookmark-menu-store'

const POPOVER_SURFACE_CLASS = [
  'newtab-quicklink-popover grid w-[min(360px,calc(100vw_-_24px))] gap-2 rounded-ds-lg border border-[var(--newtab-glass-stroke)] p-3 text-[var(--ui-text-primary)] shadow-[var(--ui-shadow-panel)] outline-none'
].join(' ')
const POPOVER_HEADER_CLASS = 'flex min-w-0 items-center justify-between gap-2'
const POPOVER_TITLE_GROUP_CLASS = 'flex min-w-0 items-center gap-1.5'
const POPOVER_TITLE_CLASS = 'truncate text-[13px] font-semibold leading-tight text-[var(--ui-text-primary)]'
const POPOVER_TOKEN_CLASS = 'inline-flex h-4 shrink-0 items-center rounded-ds-xs border border-[rgba(245,245,247,0.16)] bg-[rgba(245,245,247,0.08)] px-1 font-mono text-[10px] font-medium leading-none text-[rgba(245,245,247,0.84)]'
const POPOVER_CLOSE_CLASS = 'inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-ds-sm border-0 bg-transparent p-0 text-[rgba(245,245,247,0.72)] outline-none transition-colors duration-[var(--ui-motion-fast)] hover:bg-[var(--ui-surface-hover)] hover:text-[var(--ui-text-primary)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--ui-focus-ring)]'
const POPOVER_FORM_CLASS = 'flex min-w-0 items-center gap-1.5'
const POPOVER_INPUT_CLASS = 'h-9 min-w-0 flex-1 rounded-ds-md border border-[rgba(245,245,247,0.16)] bg-[rgba(0,0,0,0.28)] px-2.5 text-[13px] text-[var(--ui-text-primary)] placeholder:text-[rgba(245,245,247,0.52)] outline-none transition-colors duration-[var(--ui-motion-fast)] focus:border-[var(--ds-accent-line)] focus:shadow-[inset_0_0_0_2px_var(--ds-accent-soft)]'
const POPOVER_SUBMIT_CLASS = 'inline-flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-ds-md border border-[var(--ds-accent-line)] bg-[var(--ds-accent-soft)] p-0 text-[var(--ds-accent-text)] outline-none transition-colors duration-[var(--ui-motion-fast)] hover:bg-[var(--ds-accent)] hover:text-[var(--ds-accent-contrast)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--ui-focus-ring)]'
const POPOVER_PREVIEW_CLASS = 'min-h-[16px] truncate font-mono text-[11px] leading-4 text-[rgba(245,245,247,0.68)]'
const POPOVER_ERROR_CLASS = 'min-h-[16px] truncate text-xs font-medium leading-4 text-[var(--ui-danger)]'

function QuicklinkPopoverBody({
  target,
  onClose
}: {
  target: NewtabBookmarkQuicklinkTarget
  onClose: () => void
}) {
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
  }, [target.bookmarkId, target.url])

  const preview = useMemo(
    () => formatParameterizedUrlPreview(target.url, values),
    [target.url, values]
  )

  const submit = (openInNewTab: boolean) => {
    const result = expandParameterizedBookmarkUrl(target.url, values)
    if ('error' in result) {
      setError(result.error)
      if (result.missingKey) {
        inputRefs.current[result.missingKey]?.focus({ preventScroll: true })
      }
      return
    }
    setError('')
    target.onSubmit(result.url, openInNewTab)
  }

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    submit(target.openInNewTab)
  }

  const handleInputKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      onClose()
      return
    }
    if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
      event.preventDefault()
      event.stopPropagation()
      const openInNewTab = event.altKey
        ? false
        : event.ctrlKey || event.metaKey
          ? true
          : target.openInNewTab
      submit(openInNewTab)
    }
  }

  return (
    <NewtabGlassSurface
      as="div"
      tone="panel"
      id="newtab-quicklink-popover"
      data-newtab-bookmark-menu-surface=""
      className={POPOVER_SURFACE_CLASS}
    >
      <div className={POPOVER_HEADER_CLASS}>
        <div className={POPOVER_TITLE_GROUP_CLASS}>
          <span className={POPOVER_TITLE_CLASS} title={target.title}>
            {target.title}
          </span>
          <span className={POPOVER_TOKEN_CLASS} aria-hidden="true">
            {target.placeholders.map((p) => p.token).join(' ')}
          </span>
        </div>
        <Button
          type="button"
          className={POPOVER_CLOSE_CLASS}
          aria-label="取消填写参数"
          title="取消（Esc）"
          onClick={onClose}
          unstyled
        >
          <Icon name="X" size={14} aria-hidden="true" />
        </Button>
      </div>
      <form className={POPOVER_FORM_CLASS} onSubmit={handleSubmit}>
        {target.placeholders.map((placeholder, index) => (
          <input
            key={placeholder.key}
            ref={(node) => {
              inputRefs.current[placeholder.key] = node
              if (index === 0) firstInputRef.current = node
            }}
            type="text"
            data-newtab-quicklink-input={placeholder.key}
            className={POPOVER_INPUT_CLASS}
            value={values[placeholder.key] ?? ''}
            placeholder={`输入「${placeholder.label}」后回车`}
            aria-label={`${target.title} 参数 ${placeholder.label}`}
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
          id="newtab-quicklink-submit"
          className={POPOVER_SUBMIT_CLASS}
          aria-label="打开动态链接"
          title="打开（Enter / Ctrl+Enter 新标签页 / Alt+Enter 当前页）"
          unstyled
        >
          <Icon name="ArrowRight" size={16} aria-hidden="true" />
        </Button>
      </form>
      {error ? (
        <div id="newtab-quicklink-error" className={POPOVER_ERROR_CLASS} role="alert">
          {error}
        </div>
      ) : (
        <div className={POPOVER_PREVIEW_CLASS} title={preview}>
          {preview}
        </div>
      )}
    </NewtabGlassSurface>
  )
}

export function NewtabQuicklinkPopover({
  target,
  onClose
}: {
  target: NewtabBookmarkQuicklinkTarget | null
  onClose: () => void
}) {
  if (!target) {
    return null
  }
  return (
    <BasePopover.Root
      open
      modal={false}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) {
          onClose()
        }
      }}
    >
      <BasePopover.Portal>
        <BasePopover.Positioner
          anchor={target.anchorElement?.isConnected ? target.anchorElement : undefined}
          side="bottom"
          align="center"
          sideOffset={8}
          collisionPadding={12}
          className="z-[10050]"
        >
          <BasePopover.Popup className="outline-none">
            <QuicklinkPopoverBody
              key={`${target.bookmarkId}:${target.url}`}
              target={target}
              onClose={onClose}
            />
          </BasePopover.Popup>
        </BasePopover.Positioner>
      </BasePopover.Portal>
    </BasePopover.Root>
  )
}
