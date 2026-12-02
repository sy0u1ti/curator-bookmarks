import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent
} from 'react'
import { Button } from '../../ui/base/Button'
import { Input } from '../../ui/base/Input'
import { Popover } from '../../ui/base/Popover'
import { cx } from '../../ui/base/utils'
import { Icon } from '../../ui/icons/Icon'
import { writeClipboardText } from '../../shared/clipboard'
import {
  CALCULATOR_QUICK_EXAMPLES,
  DEFAULT_CALCULATOR_BASE_FONT_SIZE_PX,
  MAX_CALCULATOR_BASE_FONT_SIZE_PX,
  MIN_CALCULATOR_BASE_FONT_SIZE_PX,
  NEWTAB_CALCULATOR_STORAGE_KEY,
  clearCalculatorHistory,
  createDefaultNewtabCalculatorState,
  evaluateCalculatorInput,
  loadNewtabCalculatorState,
  normalizeNewtabCalculatorState,
  recordCalculatorHistory,
  removeCalculatorHistoryItem,
  updateCalculatorBaseFontSize,
  type NewtabCalculatorState
} from '../newtab-calculator'
import { useNewtabWidgetZone } from '../newtab-widget-layout'
import { useNewtabZenMode } from '../newtab-zen-store'
import { usePageVisibleInterval } from '../usePageVisibleInterval'
import { NewtabGlassSurface } from './NewtabGlassSurface'
import { NewtabWidgetToastOverlay } from './NewtabWidgetToastOverlay'
import { stopModuleContextMenu } from './widgets/types'

const NOTICE_DURATION_MS = 2600
const COPIED_BADGE_DURATION_MS = 1600
const TIMESTAMP_TICK_MS = 1000
const VISIBLE_HISTORY_LIMIT = 5
const BASE_FONT_SIZE_PRESETS = [10, 12, 14, 16, 18, 20, 24] as const

const ACTION_ICON_CLASS =
  'inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-ds-xs text-ds-text-muted transition-[background-color,color,opacity] duration-ds-fast hover:bg-ds-hover hover:text-ds-text-primary focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)]'

const MICRO_ACTION_BUTTON_CLASS =
  'inline-flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded-ds-xs text-ds-text-muted transition-[background-color,color,opacity] duration-ds-fast hover:bg-ds-hover hover:text-ds-text-primary focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)]'

export function NewtabCalculatorModule() {
  const zenMode = useNewtabZenMode()
  const zone = useNewtabWidgetZone()
  const popoverSide = zone === 'footer' ? 'top' : 'bottom'
  const [calculatorState, setCalculatorState] = useState<NewtabCalculatorState>(() =>
    createDefaultNewtabCalculatorState(0)
  )
  const [expression, setExpression] = useState('')
  const [nowDate, setNowDate] = useState<Date>(() => new Date())
  const [fontSizePanelOpen, setFontSizePanelOpen] = useState(false)
  const [copiedKey, setCopiedKey] = useState('')
  const [statusNotice, setStatusNotice] = useState('')
  const [statusError, setStatusError] = useState('')

  const mountedRef = useRef(true)
  const inputRef = useRef<HTMLInputElement | null>(null)
  const noticeTimerRef = useRef<number | null>(null)
  const copiedTimerRef = useRef<number | null>(null)
  const pendingWritesRef = useRef(0)
  const missedExternalSyncRef = useRef(false)

  const showNotice = useCallback((message: string, isError = false) => {
    if (noticeTimerRef.current !== null) {
      window.clearTimeout(noticeTimerRef.current)
      noticeTimerRef.current = null
    }
    if (isError) {
      setStatusError(message)
      setStatusNotice('')
    } else {
      setStatusError('')
      setStatusNotice(message)
    }
    if (message) {
      noticeTimerRef.current = window.setTimeout(() => {
        if (!mountedRef.current) {
          return
        }
        setStatusNotice('')
        setStatusError('')
        noticeTimerRef.current = null
      }, NOTICE_DURATION_MS)
    }
  }, [])

  const markCopiedKey = useCallback((key: string) => {
    if (copiedTimerRef.current !== null) {
      window.clearTimeout(copiedTimerRef.current)
      copiedTimerRef.current = null
    }
    setCopiedKey(key)
    copiedTimerRef.current = window.setTimeout(() => {
      if (!mountedRef.current) {
        return
      }
      setCopiedKey('')
      copiedTimerRef.current = null
    }, COPIED_BADGE_DURATION_MS)
  }, [])

  const reloadState = useCallback(async () => {
    try {
      const loaded = await loadNewtabCalculatorState()
      if (mountedRef.current) {
        setCalculatorState(loaded)
      }
    } catch {
      if (mountedRef.current) {
        showNotice('读取计算器历史失败', true)
      }
    }
  }, [showNotice])

  useEffect(() => {
    mountedRef.current = true
    void reloadState()
    return () => {
      mountedRef.current = false
      if (noticeTimerRef.current !== null) {
        window.clearTimeout(noticeTimerRef.current)
      }
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current)
      }
    }
  }, [reloadState])

  useEffect(() => {
    const storageOnChanged = chrome?.storage?.onChanged
    if (!storageOnChanged || typeof storageOnChanged.addListener !== 'function') {
      return
    }
    const handleChanged = (
      changes: Record<string, chrome.storage.StorageChange>,
      areaName: string
    ) => {
      if (areaName !== 'local' || !(NEWTAB_CALCULATOR_STORAGE_KEY in changes)) {
        return
      }
      if (pendingWritesRef.current > 0) {
        missedExternalSyncRef.current = true
        return
      }
      setCalculatorState(
        normalizeNewtabCalculatorState(changes[NEWTAB_CALCULATOR_STORAGE_KEY]?.newValue)
      )
    }
    storageOnChanged.addListener(handleChanged)
    return () => {
      storageOnChanged.removeListener(handleChanged)
    }
  }, [])

  const runStorageAction = useCallback(
    async (
      action: () => Promise<NewtabCalculatorState>,
      errorMessage: string
    ): Promise<NewtabCalculatorState | null> => {
      pendingWritesRef.current += 1
      try {
        const nextState = await action()
        if (mountedRef.current) {
          setCalculatorState(nextState)
        }
        return nextState
      } catch {
        if (mountedRef.current) {
          showNotice(errorMessage, true)
        }
        return null
      } finally {
        pendingWritesRef.current = Math.max(0, pendingWritesRef.current - 1)
        if (
          pendingWritesRef.current === 0 &&
          missedExternalSyncRef.current &&
          mountedRef.current
        ) {
          missedExternalSyncRef.current = false
          void reloadState()
        }
      }
    },
    [reloadState, showNotice]
  )

  const evaluation = useMemo(
    () =>
      evaluateCalculatorInput(expression, {
        baseFontSizePx: calculatorState.baseFontSizePx,
        now: nowDate
      }),
    [calculatorState.baseFontSizePx, expression, nowDate]
  )

  const isTimestampActive = Boolean(evaluation && evaluation.ok && evaluation.category === 'timestamp')

  const syncTimestampNow = useCallback(() => {
    setNowDate(new Date())
  }, [])

  useEffect(() => {
    if (isTimestampActive && !zenMode) {
      syncTimestampNow()
    }
  }, [isTimestampActive, syncTimestampNow, zenMode])

  usePageVisibleInterval(syncTimestampNow, TIMESTAMP_TICK_MS, {
    enabled: isTimestampActive && !zenMode,
    runOnVisible: true
  })

  const handleCopyValue = useCallback(
    async (value: string, key: string, noticeLabel?: string): Promise<boolean> => {
      try {
        await writeClipboardText(value)
        markCopiedKey(key)
        showNotice(noticeLabel || `已复制 ${value}`)
        return true
      } catch {
        showNotice('复制失败，请手动选中复制', true)
        return false
      }
    },
    [markCopiedKey, showNotice]
  )

  const handleCommitPrimaryResult = useCallback(async () => {
    if (!evaluation || !('result' in evaluation)) {
      return
    }
    const copied = await handleCopyValue(
      evaluation.result,
      'primary',
      `已复制 ${evaluation.result}`
    )
    await runStorageAction(
      () =>
        recordCalculatorHistory({
          expression: evaluation.expression,
          result: evaluation.result,
          category: evaluation.category
        }),
      copied ? '已复制，但保存记录失败' : '保存计算记录失败'
    )
  }, [evaluation, handleCopyValue, runStorageAction])

  const handleUpdateBaseFontSize = useCallback(
    async (nextSize: number) => {
      const updated = await runStorageAction(
        () => updateCalculatorBaseFontSize(nextSize),
        '保存基准字号失败'
      )
      if (updated) {
        showNotice(`已将基准字号设为 1rem = ${updated.baseFontSizePx}px`)
      }
    },
    [runStorageAction, showNotice]
  )

  const handleRemoveHistoryItem = useCallback(
    async (entryId: string) => {
      await runStorageAction(() => removeCalculatorHistoryItem(entryId), '删除记录失败')
    },
    [runStorageAction]
  )

  const handleClearHistory = useCallback(async () => {
    const updated = await runStorageAction(() => clearCalculatorHistory(), '清空记录失败')
    if (updated) {
      showNotice('已清空计算历史')
    }
  }, [runStorageAction, showNotice])

  const handleFillExpression = useCallback((nextExpression: string) => {
    setNowDate(new Date())
    setExpression(nextExpression)
    inputRef.current?.focus()
  }, [])

  const handleInputKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLInputElement>) => {
      if (event.nativeEvent.isComposing || event.keyCode === 229) {
        return
      }
      if (event.key === 'Enter') {
        if (evaluation && 'result' in evaluation) {
          event.preventDefault()
          void handleCommitPrimaryResult()
        }
        return
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        if (expression) {
          setExpression('')
        } else if (fontSizePanelOpen) {
          setFontSizePanelOpen(false)
        }
      }
    },
    [evaluation, expression, fontSizePanelOpen, handleCommitPrimaryResult]
  )

  const recentHistory = useMemo(
    () => calculatorState.history.slice(0, VISIBLE_HISTORY_LIMIT),
    [calculatorState.history]
  )

  return (
    <NewtabGlassSurface
      as="section"
      tone="surface"
      id="newtab-calculator-module"
      aria-labelledby="newtab-calculator-heading"
      onContextMenu={stopModuleContextMenu}
      className="newtab-widget-card relative flex h-full w-full min-w-0 flex-col gap-2 overflow-hidden rounded-ds-lg border p-3.5 text-ds-text-primary"
    >
      <header
        data-widget-drag-handle="true"
        className="flex h-7 shrink-0 min-w-0 items-center justify-between gap-2"
      >
        <div className="flex min-w-0 items-center gap-1.5">
          <Icon
            name="Gauge"
            size={14}
            className="shrink-0 text-ds-text-secondary"
            aria-hidden="true"
          />
          <h2
            id="newtab-calculator-heading"
            className="m-0 truncate text-[13px] font-semibold leading-5 text-ds-text-primary"
          >
            极速计算
          </h2>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <Popover
            id="newtab-calculator-rem-panel"
            open={fontSizePanelOpen}
            onOpenChange={setFontSizePanelOpen}
            align="end"
            side={popoverSide}
            collisionPadding={12}
            sideOffset={8}
            keepMounted={false}
            showArrow={false}
            popupClassName="w-[min(276px,calc(100vw-2rem))] max-w-none p-2.5"
            trigger={
              <Button
                id="newtab-calculator-rem-toggle"
                type="button"
                unstyled
                aria-expanded={fontSizePanelOpen}
                aria-controls="newtab-calculator-rem-panel"
                aria-label={`设置 rem 基准字号，当前 1rem 等于 ${calculatorState.baseFontSizePx}px`}
                title="设置 px 与 rem 换算基准字号"
                className={cx(
                  'inline-flex h-6 shrink-0 cursor-pointer items-center rounded-full border border-ds-border-subtle px-2 font-mono text-xs tabular-nums transition-colors duration-ds-fast focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)]',
                  fontSizePanelOpen
                    ? 'bg-ds-surface-2 text-ds-text-primary'
                    : 'bg-ds-surface-1 text-ds-text-secondary hover:bg-ds-hover hover:text-ds-text-primary'
                )}
              >
                {`1rem=${calculatorState.baseFontSizePx}px`}
              </Button>
            }
          >
            <div
              data-widget-no-drag="true"
              role="group"
              aria-label="rem 基准字号设置"
              className="flex flex-col gap-2"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-ds-text-secondary">rem 基准字号</span>
                <div className="flex shrink-0 items-center gap-0.5">
                  <Button
                    type="button"
                    unstyled
                    disabled={calculatorState.baseFontSizePx <= MIN_CALCULATOR_BASE_FONT_SIZE_PX}
                    aria-label="减小基准字号"
                    onClick={() =>
                      void handleUpdateBaseFontSize(calculatorState.baseFontSizePx - 1)
                    }
                    className={cx(
                      MICRO_ACTION_BUTTON_CLASS,
                      'font-mono text-xs disabled:pointer-events-none disabled:opacity-35'
                    )}
                  >
                    -
                  </Button>
                  <Button
                    type="button"
                    unstyled
                    disabled={calculatorState.baseFontSizePx >= MAX_CALCULATOR_BASE_FONT_SIZE_PX}
                    aria-label="增大基准字号"
                    onClick={() =>
                      void handleUpdateBaseFontSize(calculatorState.baseFontSizePx + 1)
                    }
                    className={cx(
                      MICRO_ACTION_BUTTON_CLASS,
                      'font-mono text-xs disabled:pointer-events-none disabled:opacity-35'
                    )}
                  >
                    +
                  </Button>
                  {calculatorState.baseFontSizePx !== DEFAULT_CALCULATOR_BASE_FONT_SIZE_PX ? (
                    <Button
                      type="button"
                      unstyled
                      aria-label="恢复默认 16px"
                      title="恢复 16px"
                      onClick={() =>
                        void handleUpdateBaseFontSize(DEFAULT_CALCULATOR_BASE_FONT_SIZE_PX)
                      }
                      className={MICRO_ACTION_BUTTON_CLASS}
                    >
                      <Icon name="RotateCcw" size={11} aria-hidden="true" />
                    </Button>
                  ) : null}
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-1">
                {BASE_FONT_SIZE_PRESETS.map((presetPx) => {
                  const isActive = calculatorState.baseFontSizePx === presetPx
                  return (
                    <Button
                      key={presetPx}
                      type="button"
                      unstyled
                      aria-pressed={isActive}
                      onClick={() => void handleUpdateBaseFontSize(presetPx)}
                      className={cx(
                        'inline-flex h-6 cursor-pointer items-center rounded-full px-2 font-mono text-xs tabular-nums transition-colors duration-ds-fast focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)]',
                        isActive
                          ? 'bg-ds-accent-soft text-ds-accent-text'
                          : 'text-ds-text-muted hover:bg-ds-hover hover:text-ds-text-primary'
                      )}
                    >
                      {`${presetPx}px`}
                    </Button>
                  )
                })}
              </div>
            </div>
          </Popover>
        </div>
      </header>

      <div className="relative flex shrink-0 min-w-0 items-center">
        <Input
          ref={inputRef}
          id="newtab-calculator-input"
          type="text"
          size="sm"
          value={expression}
          onChange={(event) => {
            setNowDate(new Date())
            setExpression(event.target.value)
          }}
          onKeyDown={handleInputKeyDown}
          placeholder="算式、16px to rem、#3b82f6、now、255 to hex…"
          aria-label="极速计算与换算表达式"
          autoComplete="off"
          spellCheck={false}
          className="h-8 bg-ds-surface-1 pr-7 font-mono text-xs tabular-nums"
        />
        {expression ? (
          <Button
            type="button"
            unstyled
            aria-label="清空输入"
            title="清空 (Esc)"
            onClick={() => {
              setExpression('')
              inputRef.current?.focus()
            }}
            className={cx(ACTION_ICON_CLASS, 'absolute right-1 h-6 w-6')}
          >
            <Icon name="X" size={12} aria-hidden="true" />
          </Button>
        ) : null}
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto pr-0.5">
        <div
          id="newtab-calculator-result"
          data-widget-no-drag="true"
          className={cx(
            'flex min-h-[100px] min-w-0 shrink-0 flex-col justify-center gap-2 rounded-ds-md border border-ds-border-subtle bg-ds-surface-1 px-3',
            !evaluation ? 'items-center py-2' : 'py-2.5'
          )}
        >
          {!evaluation ? (
            <div key="empty" className="flex flex-wrap items-center justify-center gap-1.5">
              {CALCULATOR_QUICK_EXAMPLES.map((example) => (
                <Button
                  key={example.expression}
                  type="button"
                  unstyled
                  onClick={() => handleFillExpression(example.expression)}
                  className="inline-flex h-6 cursor-pointer items-center rounded-full border border-ds-border-subtle bg-ds-surface-2 px-2.5 font-mono text-xs text-ds-text-secondary transition-colors duration-ds-fast hover:bg-ds-hover hover:text-ds-text-primary focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)]"
                >
                  {example.label}
                </Button>
              ))}
            </div>
          ) : 'result' in evaluation ? (
            <div key="result" className="flex min-w-0 flex-col gap-2">
              <div className="flex min-w-0 items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2">
                  <span className="inline-flex h-5 shrink-0 items-center rounded-full bg-ds-surface-2 px-2 text-xs font-medium text-ds-text-secondary">
                    {evaluation.categoryLabel}
                  </span>
                  {evaluation.swatchHex ? (
                    <span
                      aria-label={`色块预览 ${evaluation.swatchHex}`}
                      className="h-4 w-4 shrink-0 rounded-ds-xs border border-ds-border"
                      style={{ backgroundColor: evaluation.swatchHex }}
                    />
                  ) : null}
                  <span className="min-w-0 truncate font-mono text-sm font-semibold tabular-nums text-ds-text-primary">
                    {evaluation.result}
                  </span>
                </div>
                <Button
                  id="newtab-calculator-copy-primary"
                  type="button"
                  unstyled
                  aria-label={`复制主结果 ${evaluation.result} 并存入历史`}
                  title="复制主结果并记录 (Enter)"
                  onClick={() => void handleCommitPrimaryResult()}
                  className={ACTION_ICON_CLASS}
                >
                  <Icon
                    name={copiedKey === 'primary' ? 'Check' : 'Copy'}
                    size={12}
                    className={copiedKey === 'primary' ? 'text-ds-success-text' : undefined}
                    aria-hidden="true"
                  />
                </Button>
              </div>

              {evaluation.hint ? (
                <span className="truncate text-xs leading-4 text-ds-text-muted">
                  {evaluation.hint}
                </span>
              ) : null}

              {evaluation.items.length > 0 ? (
                <div className="flex flex-wrap items-center gap-1">
                  {evaluation.items.map((item) => {
                    const itemCopyKey = `item:${item.label}:${item.value}`
                    const isCopied = copiedKey === itemCopyKey
                    return (
                      <Button
                        key={itemCopyKey}
                        type="button"
                        unstyled
                        aria-label={`复制 ${item.label} ${item.value}`}
                        onClick={() =>
                          void handleCopyValue(
                            item.value,
                            itemCopyKey,
                            `已复制 ${item.label}: ${item.value}`
                          )
                        }
                        className="inline-flex max-w-full cursor-pointer items-center gap-1.5 rounded-full border border-ds-border-subtle bg-ds-surface-2 px-2 py-0.5 text-xs leading-4 transition-colors duration-ds-fast hover:bg-ds-hover focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)]"
                      >
                        <span className="shrink-0 text-ds-text-muted">{item.label}</span>
                        <span className="truncate font-mono tabular-nums text-ds-text-primary">
                          {item.value}
                        </span>
                        {isCopied ? (
                          <Icon
                            name="Check"
                            size={10}
                            className="shrink-0 text-ds-success-text"
                            aria-hidden="true"
                          />
                        ) : null}
                      </Button>
                    )
                  })}
                </div>
              ) : null}
            </div>
          ) : (
            <div key="error" className="flex min-w-0 items-center gap-2">
              <span className="inline-flex h-5 shrink-0 items-center rounded-full bg-ds-danger-soft px-2 text-xs font-medium text-ds-danger-text">
                {evaluation.categoryLabel}
              </span>
              <span className="min-w-0 truncate text-xs leading-5 text-ds-danger-text">
                {evaluation.error}
              </span>
            </div>
          )}
        </div>

        {recentHistory.length > 0 ? (
          <div className="flex min-w-0 flex-col gap-1">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium leading-4 text-ds-text-muted">
                最近计算
              </span>
              <Button
                id="newtab-calculator-clear-history"
                type="button"
                unstyled
                aria-label="清空全部计算历史"
                onClick={() => void handleClearHistory()}
                className="inline-flex h-5 cursor-pointer items-center gap-1 rounded-ds-xs px-1.5 text-xs text-ds-text-muted transition-colors duration-ds-fast hover:bg-ds-hover hover:text-ds-danger-text focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)]"
              >
                <Icon name="Trash2" size={11} aria-hidden="true" />
                <span>清空</span>
              </Button>
            </div>

            <ul className="m-0 flex list-none flex-col gap-1 p-0">
              {recentHistory.map((entry) => {
                const historyCopyKey = `history:${entry.id}`
                const isCopied = copiedKey === historyCopyKey
                return (
                  <li
                    key={entry.id}
                    className="flex min-w-0 items-center justify-between gap-1.5 rounded-ds-sm bg-ds-surface-1 px-2 py-1 transition-colors duration-ds-fast hover:bg-ds-hover"
                  >
                    <Button
                      type="button"
                      unstyled
                      aria-label={`回填表达式 ${entry.expression}`}
                      onClick={() => handleFillExpression(entry.expression)}
                      className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left font-mono text-xs leading-4 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)]"
                    >
                      <span className="min-w-0 truncate text-ds-text-muted">
                        {entry.expression}
                      </span>
                      <span className="shrink-0 text-ds-text-disabled" aria-hidden="true">
                        =
                      </span>
                      <span className="shrink-0 tabular-nums font-medium text-ds-text-primary">
                        {entry.result}
                      </span>
                    </Button>
                    <div className="flex shrink-0 items-center gap-0.5">
                      <Button
                        type="button"
                        unstyled
                        aria-label={`复制历史结果 ${entry.result}`}
                        title="复制结果"
                        onClick={() =>
                          void handleCopyValue(
                            entry.result,
                            historyCopyKey,
                            `已复制 ${entry.result}`
                          )
                        }
                        className={MICRO_ACTION_BUTTON_CLASS}
                      >
                        <Icon
                          name={isCopied ? 'Check' : 'Copy'}
                          size={11}
                          className={isCopied ? 'text-ds-success-text' : undefined}
                          aria-hidden="true"
                        />
                      </Button>
                      <Button
                        type="button"
                        unstyled
                        aria-label={`删除历史记录 ${entry.expression}`}
                        title="删除"
                        onClick={() => void handleRemoveHistoryItem(entry.id)}
                        className={cx(MICRO_ACTION_BUTTON_CLASS, 'hover:text-ds-danger-text')}
                      >
                        <Icon name="X" size={11} aria-hidden="true" />
                      </Button>
                    </div>
                  </li>
                )
              })}
            </ul>
          </div>
        ) : null}
      </div>

      <NewtabWidgetToastOverlay
        message={statusError || statusNotice}
        tone={statusError ? 'error' : 'info'}
      />
    </NewtabGlassSurface>
  )
}
