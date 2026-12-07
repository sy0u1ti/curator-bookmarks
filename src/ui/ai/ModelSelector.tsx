import { Combobox as BaseCombobox } from '@base-ui/react/combobox'
import { Dialog as BaseDialog } from '@base-ui/react/dialog'
import { useEffect, useRef, useState, type ComponentPropsWithoutRef, type ReactNode } from 'react'
import { DialogAnchorProvider, DialogBackdrop, DialogPanel } from '../base/Dialog'
import { cx } from '../base/utils'
import { Icon } from '../icons/Icon'
import { MenuHighlightTracker } from '../motion/MenuHighlightTracker'
import { useListFlip } from '../motion/useListFlip'

const MODEL_SELECTOR_TRIGGER_CLASS =
  'inline-flex min-h-[40px] w-full touch-manipulation select-none items-center justify-start gap-2 rounded-ds-sm border border-ds-border bg-ds-surface-2 px-3.5 text-sm font-semibold leading-5 text-ds-text-primary shadow-[inset_0_1px_0_rgba(255,255,255,0.06),0_1px_2px_rgba(0,0,0,0.28)] outline-none transition-[border-color,background-color,color,box-shadow] duration-ds-fast ease-ds-standard hover:not-disabled:border-ds-border-hover hover:not-disabled:bg-ds-surface-3 active:not-disabled:bg-ds-active focus-visible:border-ds-focus focus-visible:bg-ds-surface-3 focus-visible:shadow-ds-focus disabled:cursor-not-allowed disabled:opacity-60 motion-reduce:transition-colors motion-reduce:duration-[80ms]'
const MODEL_SELECTOR_BACKDROP_CLASS =
  'model-selector-backdrop fixed inset-0 z-[1200] min-h-dvh bg-ds-overlay supports-[-webkit-touch-callout:none]:absolute'
const MODEL_SELECTOR_CONTENT_CLASS =
  'model-selector-content z-[1201] max-w-[520px] overflow-hidden rounded-ds-lg border border-ds-border bg-ds-surface-2 p-0 text-ds-text-primary shadow-[inset_0_1px_0_rgba(255,255,255,0.08)] [filter:var(--ds-filter-dialog)] outline-none'
const MODEL_SELECTOR_COMMAND_CLASS = 'flex min-h-0 flex-col bg-ds-surface-2'
const MODEL_SELECTOR_INPUT_WRAPPER_CLASS =
  'curator-dialog-header grid min-h-[50px] grid-cols-[18px_minmax(0,1fr)_auto] items-center gap-2.5 border-b border-ds-border-subtle px-4 text-ds-text-muted'
const MODEL_SELECTOR_INPUT_ICON_CLASS = 'size-[17px] text-ds-text-muted'
const MODEL_SELECTOR_INPUT_ACTIONS_CLASS = 'inline-flex flex-none items-center gap-1'
const MODEL_SELECTOR_CLEAR_BUTTON_CLASS =
  'm-0 inline-flex h-[24px] touch-manipulation cursor-pointer select-none items-center justify-center rounded-ds-sm border-0 bg-transparent px-1.5 text-xs font-medium text-ds-text-muted opacity-0 pointer-events-none transition-[background-color,color,opacity,transform,scale] duration-ds-fast ease-ds-standard data-[visible]:pointer-events-auto data-[visible]:opacity-100 hover:bg-ds-hover hover:text-ds-text-primary focus-visible:bg-ds-hover focus-visible:text-ds-text-primary focus-visible:outline-none active:scale-[var(--ds-press-scale)] motion-reduce:transition-colors motion-reduce:duration-[80ms] motion-reduce:active:scale-100'
const MODEL_SELECTOR_CLOSE_BUTTON_CLASS =
  'curator-close-button m-0 inline-flex size-[26px] touch-manipulation cursor-pointer select-none items-center justify-center rounded-ds-sm border-0 bg-transparent p-0 text-ds-text-muted transition-[background-color,color,transform,scale] duration-ds-fast ease-ds-standard hover:bg-ds-hover hover:text-ds-text-primary focus-visible:bg-ds-hover focus-visible:text-ds-text-primary focus-visible:outline-none active:scale-[var(--ds-press-scale)] motion-reduce:transition-colors motion-reduce:duration-[80ms] motion-reduce:active:scale-100'
const MODEL_SELECTOR_INPUT_CLASS =
  'h-[50px] min-h-[50px] w-full border-0 bg-transparent text-sm font-medium text-ds-text-primary shadow-none outline-none placeholder:text-ds-text-secondary'
const MODEL_SELECTOR_LIST_CLASS =
  'model-selector-list relative curator-menu-has-highlight curator-dialog-body m-0 max-h-[400px] list-none ds-inset-panel pb-4'
const MODEL_SELECTOR_EMPTY_CLASS =
  'model-selector-empty px-3 py-7 text-center text-[13px] text-ds-text-muted empty:p-0'
const MODEL_SELECTOR_GROUP_CLASS = 'model-selector-group'
const MODEL_SELECTOR_GROUP_HEADING_CLASS = 'px-2 pb-1.5 pt-2 text-[11px] font-medium tracking-[0.02em] leading-[1.2] text-ds-text-muted'
const MODEL_SELECTOR_GROUP_ITEMS_CLASS = 'grid list-none gap-px p-0'
const MODEL_SELECTOR_ITEM_CLASS =
  'model-selector-item relative z-[1] grid min-h-8 w-full touch-manipulation select-none grid-cols-[16px_minmax(0,1fr)_auto_16px] items-center gap-2 rounded-ds-sm border-0 bg-transparent px-2 text-left text-sm font-medium text-ds-text-secondary outline-none transition-[background-color,color] duration-[105ms] ease-ds-standard active:bg-ds-active data-[highlighted]:bg-ds-hover data-[highlighted]:text-ds-text-primary data-[selected]:bg-white/[0.03] data-[selected]:text-ds-text-primary data-[selected]:data-[highlighted]:bg-ds-hover motion-reduce:transition-colors motion-reduce:duration-[80ms]'
const MODEL_SELECTOR_ITEM_INDICATOR_CLASS =
  'model-selector-selection-indicator inline-grid size-4 place-items-center opacity-0 data-[selected]:opacity-100'
const MODEL_SELECTOR_LOGO_CLASS = 'size-3 flex-none object-contain invert'
const MODEL_SELECTOR_LOGO_GROUP_CLASS = 'ml-auto inline-flex flex-none items-center'
const MODEL_SELECTOR_TAG_CLASS =
  'inline-flex h-[18px] items-center justify-center rounded-ds-xs bg-white/[0.04] px-1.5 text-[11px] font-medium leading-none text-ds-text-muted'
const MODEL_SELECTOR_NAME_CLASS =
  'model-selector-name min-w-0 overflow-hidden text-left text-ellipsis whitespace-nowrap leading-5'

export type ModelSelectorProps = ComponentPropsWithoutRef<typeof BaseDialog.Root>

export function ModelSelector({
  open,
  defaultOpen,
  onOpenChange,
  triggerId,
  ...props
}: ModelSelectorProps) {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(Boolean(defaultOpen))
  const resolvedOpen = open ?? uncontrolledOpen
  return (
    <DialogAnchorProvider open={resolvedOpen} triggerId={triggerId}>
      <BaseDialog.Root
        {...props}
        open={open}
        defaultOpen={defaultOpen}
        triggerId={triggerId}
        onOpenChange={(nextOpen, eventDetails) => {
          if (open === undefined) setUncontrolledOpen(nextOpen)
          onOpenChange?.(nextOpen, eventDetails)
        }}
      />
    </DialogAnchorProvider>
  )
}

export type ModelSelectorTriggerProps = ComponentPropsWithoutRef<typeof BaseDialog.Trigger>

export function ModelSelectorTrigger({ className, ...props }: ModelSelectorTriggerProps) {
  const resolvedClassName: ModelSelectorTriggerProps['className'] =
    typeof className === 'function'
      ? (state) => cx('curator-control model-selector-trigger', MODEL_SELECTOR_TRIGGER_CLASS, className(state))
      : cx('curator-control model-selector-trigger', MODEL_SELECTOR_TRIGGER_CLASS, className)

  return <BaseDialog.Trigger className={resolvedClassName} {...props} />
}

export interface ModelSelectorComboboxProps {
  children: ReactNode
  filteredItems: readonly string[]
  inputValue: string
  items: readonly string[]
  onInputValueChange: (value: string) => void
  onOpenChange: (open: boolean) => void
  onValueChange: (value: string | null) => void
  open: boolean
  value: string | null
}

export function ModelSelectorCombobox({
  children,
  filteredItems,
  inputValue,
  items,
  onInputValueChange,
  onOpenChange,
  onValueChange,
  open,
  value
}: ModelSelectorComboboxProps) {
  return (
    <BaseCombobox.Root<string>
      autoHighlight
      filter={null}
      filteredItems={filteredItems}
      inline
      inputValue={inputValue}
      items={items}
      onInputValueChange={(nextValue) => onInputValueChange(nextValue)}
      onOpenChange={(nextOpen) => onOpenChange(nextOpen)}
      onValueChange={(nextValue) => onValueChange(nextValue)}
      open={open}
      value={value}
    >
      {children}
    </BaseCombobox.Root>
  )
}

export interface ModelSelectorContentProps
  extends Omit<ComponentPropsWithoutRef<typeof BaseDialog.Popup>, 'className' | 'children' | 'title'> {
  backdropClassName?: string
  children: ReactNode
  className?: string
  title?: ReactNode
}

export function ModelSelectorContent({
  backdropClassName,
  children,
  className,
  title = 'Model Selector',
  ...props
}: ModelSelectorContentProps) {
  return (
    <BaseDialog.Portal keepMounted={false}>
      <DialogBackdrop className={cx(MODEL_SELECTOR_BACKDROP_CLASS, backdropClassName)} />
      <DialogPanel
        layout="workspace"
        aria-describedby={undefined}
        className={cx(MODEL_SELECTOR_CONTENT_CLASS, className)}
        {...props}
      >
        <BaseDialog.Title className="sr-only">{title}</BaseDialog.Title>
        <div className={MODEL_SELECTOR_COMMAND_CLASS}>{children}</div>
      </DialogPanel>
    </BaseDialog.Portal>
  )
}

export type ModelSelectorInputProps = Omit<
  ComponentPropsWithoutRef<typeof BaseCombobox.Input>,
  'className'
> & {
  className?: string
  clearVisible?: boolean
  closeLabel?: string
  onClear?: () => void
}

export function ModelSelectorInput({
  className,
  clearVisible,
  closeLabel = '关闭模型列表',
  onClear,
  ...props
}: ModelSelectorInputProps) {
  const inputRef = useRef<HTMLInputElement | null>(null)
  const showClear = clearVisible ?? Boolean(typeof props.value === 'string' && props.value)

  return (
    <div className={MODEL_SELECTOR_INPUT_WRAPPER_CLASS}>
      <Icon name="Search" size={17} className={MODEL_SELECTOR_INPUT_ICON_CLASS} aria-hidden="true" />
      <BaseCombobox.Input ref={inputRef} className={cx(MODEL_SELECTOR_INPUT_CLASS, className)} {...props} />
      <div className={MODEL_SELECTOR_INPUT_ACTIONS_CLASS}>
        {onClear ? (
          <button
            type="button"
            className={cx('curator-control', MODEL_SELECTOR_CLEAR_BUTTON_CLASS)}
            aria-label="清空模型搜索"
            aria-hidden={!showClear || undefined}
            data-visible={showClear ? '' : undefined}
            disabled={!showClear}
            tabIndex={showClear ? 0 : -1}
            onMouseDown={(event) => {
              event.preventDefault()
            }}
            onClick={() => {
              onClear()
              inputRef.current?.focus({ preventScroll: true })
            }}
          >
            清空
          </button>
        ) : null}
        <BaseDialog.Close
          type="button"
          className={cx('curator-control', MODEL_SELECTOR_CLOSE_BUTTON_CLASS)}
          aria-label={closeLabel}
          title={closeLabel}
        >
          <Icon name="X" size={17} className="size-[17px]" aria-hidden="true" />
        </BaseDialog.Close>
      </div>
    </div>
  )
}

export type ModelSelectorListProps = Omit<
  ComponentPropsWithoutRef<typeof BaseCombobox.List>,
  'className' | 'children'
> & {
  children?: ReactNode
  className?: string
  flipSignature?: string
  highlightSyncKey?: string | number | boolean
  filtering?: boolean
}

export function ModelSelectorList({
  children,
  className,
  flipSignature = '',
  highlightSyncKey,
  filtering = false,
  ...props
}: ModelSelectorListProps) {
  const listRef = useRef<HTMLDivElement | null>(null)
  useListFlip(listRef, {
    idAttribute: 'data-ai-model-id',
    itemSelector: '[data-ai-model-id]',
    signature: flipSignature,
    disabled: !flipSignature,
    duration: 200,
    keyboardDuration: 120,
    exitDuration: 0,
    maxItems: 80
  })

  return (
    <BaseCombobox.List
      ref={listRef}
      data-filtering={filtering ? 'true' : undefined}
      className={cx(MODEL_SELECTOR_LIST_CLASS, className)}
      {...props}
    >
      <MenuHighlightTracker
        containerRef={listRef}
        selector="[data-highlighted]"
        syncKey={highlightSyncKey ?? flipSignature}
      />
      {children}
    </BaseCombobox.List>
  )
}

export type ModelSelectorEmptyProps = Omit<
  ComponentPropsWithoutRef<typeof BaseCombobox.Empty>,
  'className'
> & {
  className?: string
}

export function ModelSelectorEmpty({ className, ...props }: ModelSelectorEmptyProps) {
  return <BaseCombobox.Empty className={cx(MODEL_SELECTOR_EMPTY_CLASS, className)} {...props} />
}

export interface ModelSelectorGroupProps extends Omit<
  ComponentPropsWithoutRef<typeof BaseCombobox.Group>,
  'className'
> {
  className?: string
  heading: ReactNode
}

export function ModelSelectorGroup({ children, className, heading, ...props }: ModelSelectorGroupProps) {
  return (
    <BaseCombobox.Group className={cx(MODEL_SELECTOR_GROUP_CLASS, className)} {...props}>
      <BaseCombobox.GroupLabel className={MODEL_SELECTOR_GROUP_HEADING_CLASS}>
        {heading}
      </BaseCombobox.GroupLabel>
      <div className={MODEL_SELECTOR_GROUP_ITEMS_CLASS}>{children}</div>
    </BaseCombobox.Group>
  )
}

export interface ModelSelectorItemProps extends Omit<
  ComponentPropsWithoutRef<typeof BaseCombobox.Item>,
  'className' | 'value'
> {
  className?: string
  value: string
}

export function ModelSelectorItem({
  children,
  className,
  value,
  ...props
}: ModelSelectorItemProps) {
  return (
    <BaseCombobox.Item
      className={cx(MODEL_SELECTOR_ITEM_CLASS, className)}
      data-ai-model-id={value}
      value={value}
      {...props}
    >
      {children}
    </BaseCombobox.Item>
  )
}

export type ModelSelectorItemIndicatorProps = Omit<
  ComponentPropsWithoutRef<typeof BaseCombobox.ItemIndicator>,
  'className'
> & {
  className?: string
}

export function ModelSelectorItemIndicator({
  className,
  ...props
}: ModelSelectorItemIndicatorProps) {
  return (
    <BaseCombobox.ItemIndicator
      className={cx(MODEL_SELECTOR_ITEM_INDICATOR_CLASS, className)}
      keepMounted
      {...props}
    />
  )
}

export type ModelSelectorShortcutProps = ComponentPropsWithoutRef<'span'>

export type ModelSelectorSeparatorProps = ComponentPropsWithoutRef<'hr'>

export interface ModelSelectorLogoProps extends Omit<ComponentPropsWithoutRef<'img'>, 'src' | 'alt'> {
  provider: string
}

export function ModelSelectorLogo({ provider, className, onError, onLoad, ...props }: ModelSelectorLogoProps) {
  const [status, setStatus] = useState<'loading' | 'loaded' | 'error'>('loading')

  useEffect(() => {
    setStatus('loading')
  }, [provider])

  return (
    <span className="inline-flex size-3.5 flex-none items-center justify-center">
      {status !== 'loaded' ? (
        <Icon name="Sparkles" size={14} className="size-3.5 text-ds-text-muted" aria-hidden="true" />
      ) : null}
      {status !== 'error' ? (
        <img
          alt={`${provider} logo`}
          className={cx(
            MODEL_SELECTOR_LOGO_CLASS,
            status === 'loaded' ? 'block' : 'hidden',
            className
          )}
          height={12}
          src={`https://models.dev/logos/${provider}.svg`}
          width={12}
          onLoad={(event) => {
            if (event.currentTarget.naturalWidth > 0) {
              setStatus('loaded')
            } else {
              setStatus('error')
            }
            onLoad?.(event)
          }}
          onError={(event) => {
            setStatus('error')
            onError?.(event)
          }}
          {...props}
        />
      ) : null}
    </span>
  )
}

export type ModelSelectorLogoGroupProps = ComponentPropsWithoutRef<'div'>

export function ModelSelectorLogoGroup({ className, ...props }: ModelSelectorLogoGroupProps) {
  return <div className={cx(MODEL_SELECTOR_LOGO_GROUP_CLASS, className)} {...props} />
}

export type ModelSelectorNameProps = ComponentPropsWithoutRef<'span'>

export function ModelSelectorName({ className, ...props }: ModelSelectorNameProps) {
  return <span className={cx(MODEL_SELECTOR_NAME_CLASS, className)} {...props} />
}

export type ModelSelectorTagProps = ComponentPropsWithoutRef<'span'>

export function ModelSelectorTag({ className, ...props }: ModelSelectorTagProps) {
  return <span className={cx(MODEL_SELECTOR_TAG_CLASS, className)} {...props} />
}
