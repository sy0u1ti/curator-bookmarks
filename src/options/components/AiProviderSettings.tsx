import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { AiProviderCard } from '../../ui/ai/AiProviderCard'
import { Button } from '../../ui/base/Button'
import { RevealInput } from '../../ui/actions/RevealInput'
import { StatusButton } from '../../ui/actions/StatusButton'
import { StatusMessage } from '../../ui/base/StatusMessage'
import { TextSwap } from '../../ui/motion/TextSwap'
import { CollapsiblePanel, CollapsibleRoot, CollapsibleTrigger } from '../../ui/base/Collapsible'
import { DialogBackdrop, DialogBody, DialogClose, DialogDescription, DialogFooter, DialogHeader, DialogOverlay, DialogPanel, DialogTitle } from '../../ui/base/Dialog'
import { Input } from '../../ui/base/Input'
import { Select, type SelectOption } from '../../ui/base/Select'
import { Textarea } from '../../ui/base/Textarea'
import { ToastList, type ToastItem } from '../../ui/base/Toast'
import { cx } from '../../ui/base/utils'
import { publishOptionsToastChannel, useHasOptionsToastHost } from './options-undo-toast-store.js'
import { AiModelSelector } from './AiModelSelector.js'
import { AiModelDetails } from './AiModelDetails.js'
import { ReasoningEffortSelector } from './ReasoningEffortSelector.js'
import { getOperableTabbableElements, isOperableTabbableElement } from './folder-picker-a11y.js'
import { handleAiProviderSettingsAction } from '../options-controller'
import {
  AI_PROVIDER_ACTION_BUTTONS_CLASS,
  AI_PROVIDER_ACTIONS_CLASS,
  AI_PROVIDER_ADVANCED_CLASS,
  AI_PROVIDER_ADVANCED_PANEL_CLASS,
  AI_PROVIDER_ADVANCED_TRIGGER_CLASS,
  AI_PROVIDER_BODY_CLASS,
  AI_PROVIDER_CARD_CLASS,
  AI_PROVIDER_CARD_ATTENTION_CLASS,
  AI_PROVIDER_COPY_CLASS,
  AI_PROVIDER_DIALOG_ACTIONS_CLASS,
  AI_PROVIDER_DIALOG_BACKDROP_CLASS,
  AI_PROVIDER_DIALOG_CLASS,
  AI_PROVIDER_DIALOG_CLOSE_CLASS,
  AI_PROVIDER_DIALOG_COPY_CLASS,
  AI_PROVIDER_DIALOG_EYEBROW_CLASS,
  AI_PROVIDER_DIALOG_FIELD_CLASS,
  AI_PROVIDER_DIALOG_HINT_CLASS,
  AI_PROVIDER_DIALOG_TITLE_CLASS,
  AI_PROVIDER_EFFORT_HOST_CLASS,
  AI_PROVIDER_FETCH_BUTTON_CLASS,
  AI_PROVIDER_FIELD_CLASS,
  AI_PROVIDER_FIELD_LABEL_CLASS,
  AI_PROVIDER_GRID_CLASS,
  AI_PROVIDER_HEADER_CLASS,
  AI_PROVIDER_INPUT_CLASS,
  AI_PROVIDER_MODEL_FIELD_CLASS,
  AI_PROVIDER_MODEL_GROUP_CLASS,
  AI_PROVIDER_MODEL_ROW_CLASS,
  AI_PROVIDER_MODEL_SELECT_HOST_CLASS,
  AI_PROVIDER_SELECT_HOST_CLASS,
  AI_PROVIDER_SELECT_ROOT_CLASS,
  AI_PROVIDER_SELECT_TRIGGER_CLASS,
  AI_PROVIDER_STATUS_BADGE_CLASS,
  AI_PROVIDER_STATUS_TONE_CLASS,
  AI_PROVIDER_SUBTITLE_CLASS,
  AI_PROVIDER_TEXTAREA_CLASS,
  AI_PROVIDER_TITLE_CLASS,
  aiProviderToneClass
} from './ai-provider-settings-classes.js'
import { useAiProviderSettingsState } from './ai-provider-settings-store.js'
import type { AiProviderSettingsState } from './ai-provider-settings-types.js'

const AI_PROVIDER_TEST_LABELS = { idle: '测试连接', pending: '测试中', success: '连接成功', error: '连接失败' }
const AI_PROVIDER_FETCH_LABELS = { idle: '获取模型', pending: '获取中', success: '已获取', error: '获取失败' }

export function AiProviderSettings({
  attentionRequestId = 0
}: {
  attentionRequestId?: number
}) {
  const state = useAiProviderSettingsState()
  const [attentionState, setAttentionState] = useState({ requestId: 0, visible: false })
  if (attentionRequestId > 0 && attentionRequestId !== attentionState.requestId) {
    setAttentionState({ requestId: attentionRequestId, visible: true })
  }
  const attention = attentionState.visible
  const [customModelsOpen, setCustomModelsOpen] = useState(false)
  const description = useMemo(() => (
    <p className={AI_PROVIDER_SUBTITLE_CLASS}>API Key 仅保存在本地；本机服务可留空。</p>
  ), [])
  const status = useMemo(() => (
    <span
      className={`${AI_PROVIDER_STATUS_BADGE_CLASS} ${aiProviderToneClass(state.configTone, AI_PROVIDER_STATUS_TONE_CLASS)}`}
    >
      <TextSwap animate text={state.configStatusText} />
    </span>
  ), [state.configStatusText, state.configTone])
  const apiStyleOptions = state.apiStyleOptions.map((option): SelectOption => ({
    label: option.label,
    value: option.value
  }))

  useEffect(() => {
    if (!attentionState.visible) {
      return undefined
    }
    const timer = window.setTimeout(() => {
      setAttentionState((current) => current.requestId === attentionState.requestId
        ? { ...current, visible: false }
        : current)
    }, 1400)

    return () => {
      window.clearTimeout(timer)
    }
  }, [attentionState.requestId, attentionState.visible])

  const title = useMemo(() => <h2 className={AI_PROVIDER_TITLE_CLASS}>自定义 AI 服务</h2>, [])
  const manageModelsRef = useRef<HTMLButtonElement | null>(null)
  const saveButtonRef = useRef<HTMLButtonElement | null>(null)
  const testButtonRef = useRef<HTMLButtonElement | null>(null)
  const saveButtonFocusedRef = useRef(false)
  const pendingFocusFallbackRef = useRef(false)
  const syncingFocusRef = useRef(false)
  const prevShowSaveRef = useRef(state.showSaveSettingsButton)

  useEffect(() => {
    const clearIfOutside = (target: EventTarget | null) => {
      if (syncingFocusRef.current) {
        return
      }
      if (!(target instanceof Node) || !saveButtonRef.current?.contains(target)) {
        saveButtonFocusedRef.current = false
        pendingFocusFallbackRef.current = false
      }
    }
    const handleFocusIn = (event: Event) => clearIfOutside(event.target)
    const handlePointerDown = (event: Event) => clearIfOutside(event.target)
    document.addEventListener('focusin', handleFocusIn, true)
    document.addEventListener('pointerdown', handlePointerDown, true)
    return () => {
      document.removeEventListener('focusin', handleFocusIn, true)
      document.removeEventListener('pointerdown', handlePointerDown, true)
    }
  }, [])

  useLayoutEffect(() => {
    const wasVisible = prevShowSaveRef.current
    prevShowSaveRef.current = state.showSaveSettingsButton
    const saveEl = saveButtonRef.current
    const saveCurrentlyFocused = Boolean(
      saveEl && document.activeElement instanceof Node && saveEl.contains(document.activeElement)
    )
    const hidingFocusedSave =
      !state.showSaveSettingsButton &&
      (saveCurrentlyFocused || (wasVisible && saveButtonFocusedRef.current))

    const focusSafely = (target: HTMLElement): boolean => {
      syncingFocusRef.current = true
      try {
        target.focus({ preventScroll: true })
        return document.activeElement === target
      } finally {
        syncingFocusRef.current = false
      }
    }

    const focusTestButton = (): boolean => {
      const testEl = testButtonRef.current
      return Boolean(testEl && isOperableTabbableElement(testEl) && focusSafely(testEl))
    }

    if (hidingFocusedSave) {
      saveButtonFocusedRef.current = false
      if (focusTestButton()) {
        pendingFocusFallbackRef.current = false
        return
      }
      const cardEl = saveEl?.closest<HTMLElement>('#ai-provider-settings')
      const fallback = cardEl
        ? getOperableTabbableElements(cardEl).find((el) => el !== saveEl)
        : undefined
      if (fallback) {
        focusSafely(fallback)
      }
      pendingFocusFallbackRef.current = true
      return
    }

    if (pendingFocusFallbackRef.current && !state.showSaveSettingsButton) {
      if (focusTestButton()) {
        pendingFocusFallbackRef.current = false
      } else if (!state.fieldsDisabled) {
        const cardEl = saveEl?.closest<HTMLElement>('#ai-provider-settings')
        const fallback = cardEl
          ? getOperableTabbableElements(cardEl).find((el) => el !== saveEl)
          : undefined
        if (fallback) {
          focusSafely(fallback)
        }
        pendingFocusFallbackRef.current = false
      }
    }
  })

  return (
    <>
      <AiProviderCard
        id="ai-provider-settings"
        onKeyDown={(event) => {
          if (
            (event.metaKey || event.ctrlKey) &&
            event.key === 'Enter' &&
            !event.nativeEvent.isComposing &&
            state.showSaveSettingsButton &&
            !state.saveDisabled
          ) {
            event.preventDefault()
            handleAiProviderSettingsAction({ action: 'save' })
          }
        }}
        className={[
          AI_PROVIDER_CARD_CLASS,
          attention ? AI_PROVIDER_CARD_ATTENTION_CLASS : ''
        ].filter(Boolean).join(' ')}
        title={title}
        description={description}
        status={status}
        headerClassName={AI_PROVIDER_HEADER_CLASS}
        copyClassName={AI_PROVIDER_COPY_CLASS}
        iconName={false}
        bodyClassName={AI_PROVIDER_BODY_CLASS}
      >
        <div className={AI_PROVIDER_GRID_CLASS}>
          <label className={AI_PROVIDER_FIELD_CLASS} htmlFor="ai-base-url">
            <span className={AI_PROVIDER_FIELD_LABEL_CLASS}>服务地址（Base URL）</span>
            <Input
              id="ai-base-url"
              className={AI_PROVIDER_INPUT_CLASS}
              type="url"
              spellCheck={false}
              autoComplete="off"
              placeholder="https://api.openai.com/v1"
              value={state.baseUrl}
              disabled={state.fieldsDisabled}
              onValueChange={(value) => handleAiProviderSettingsAction({
                action: 'change',
                field: 'baseUrl',
                value
              })}
              unstyled
            />
          </label>
          <div className={AI_PROVIDER_FIELD_CLASS}>
            <label className={AI_PROVIDER_FIELD_LABEL_CLASS} htmlFor="ai-api-key">API Key</label>
            <RevealInput
              id="ai-api-key"
              allowPaste
              className={AI_PROVIDER_INPUT_CLASS}
              revealed={state.revealApiKey}
              onRevealChange={(value) => handleAiProviderSettingsAction({ action: 'toggle-api-key', value })}
              spellCheck={false}
              autoComplete="off"
              placeholder={state.apiKeyPlaceholder}
              value={state.apiKey}
              disabled={state.fieldsDisabled}
              onValueChange={(value) => handleAiProviderSettingsAction({
                action: 'change',
                field: 'apiKey',
                value
              })}
              unstyled
            />
          </div>
        </div>

        <div id="settings-ai-model" className={AI_PROVIDER_MODEL_FIELD_CLASS}>
          <AiProviderModelToolsContent
            manageModelsRef={manageModelsRef}
            state={state}
            onOpenCustomModels={() => setCustomModelsOpen(true)}
          />
        </div>

        <CollapsibleRoot id="ai-advanced-settings" className={AI_PROVIDER_ADVANCED_CLASS}>
          <CollapsibleTrigger className={AI_PROVIDER_ADVANCED_TRIGGER_CLASS} render={<Button size="sm" variant="secondary" />}>接口与请求设置</CollapsibleTrigger>
          <CollapsiblePanel className={AI_PROVIDER_ADVANCED_PANEL_CLASS}>
            <div className={AI_PROVIDER_GRID_CLASS}>
              <div className={AI_PROVIDER_FIELD_CLASS}>
                <span className={AI_PROVIDER_FIELD_LABEL_CLASS}>接口类型</span>
                <div className={AI_PROVIDER_SELECT_HOST_CLASS}>
                  <Select
                    ariaLabel="接口类型"
                    className={AI_PROVIDER_SELECT_ROOT_CLASS}
                    disabled={state.modelToolsDisabled}
                    options={apiStyleOptions}
                    triggerClassName={AI_PROVIDER_SELECT_TRIGGER_CLASS}
                    value={state.apiStyle}
                    onValueChange={(value) => handleAiProviderSettingsAction({
                      action: 'api-style-change',
                      value: value || ''
                    })}
                  />
                </div>
              </div>

              <label className={AI_PROVIDER_FIELD_CLASS} htmlFor="ai-batch-size">
                <span className={AI_PROVIDER_FIELD_LABEL_CLASS}>每批最大请求数</span>
                <Input
                  id="ai-batch-size"
                  className={AI_PROVIDER_INPUT_CLASS}
                  type="number"
                  min="1"
                  max="20"
                  step="1"
                  inputMode="numeric"
                  placeholder="6"
                  value={state.batchSize}
                  disabled={state.fieldsDisabled}
                  onValueChange={(value) => handleAiProviderSettingsAction({
                    action: 'change',
                    field: 'batchSize',
                    value
                  })}
                  unstyled
                />
              </label>
            </div>
          </CollapsiblePanel>
        </CollapsibleRoot>

        <div className={AI_PROVIDER_ACTIONS_CLASS}>
          <StatusMessage
            className="m-0 text-[13px] leading-relaxed text-ds-text-secondary [align-content:safe_center]"
            lines={1}
            tone={state.saveError || (!state.saveStatusText && state.connectivityTone === 'danger') ? 'error' : 'neutral'}
          >
            {state.saveError || state.saveStatusText || (state.connectivityVisible ? state.connectivityCopy : '')}
          </StatusMessage>
          <div className={AI_PROVIDER_ACTION_BUTTONS_CLASS}>
            <Button
              ref={saveButtonRef}
              className={cx(
                'transition-[opacity,visibility,background-color,color,border-color,transform] [transition-behavior:allow-discrete] duration-ds-fast ease-ds-standard motion-reduce:transition-none',
                state.showSaveSettingsButton ? 'opacity-100' : 'invisible opacity-0 pointer-events-none'
              )}
              variant="primary"
              type="button"
              aria-label="保存自定义 AI 服务设置"
              inert={!state.showSaveSettingsButton || undefined}
              tabIndex={state.showSaveSettingsButton ? undefined : -1}
              disabled={state.saveDisabled || !state.showSaveSettingsButton}
              focusableWhenDisabled={state.showSaveSettingsButton && state.saveDisabled}
              onFocus={() => {
                saveButtonFocusedRef.current = true
                pendingFocusFallbackRef.current = false
              }}
              onBlur={(event) => {
                if (syncingFocusRef.current) {
                  return
                }
                if (event.relatedTarget instanceof Node && !saveButtonRef.current?.contains(event.relatedTarget)) {
                  saveButtonFocusedRef.current = false
                  pendingFocusFallbackRef.current = false
                }
              }}
              onClick={() => handleAiProviderSettingsAction({ action: 'save' })}
            >
              保存设置
            </Button>
            <StatusButton
              ref={testButtonRef}
              variant={state.testButtonSecondary ? 'secondary' : 'primary'}
              feedback={state.testFeedback}
              labels={AI_PROVIDER_TEST_LABELS}
              icon="RefreshCw"
              type="button"
              aria-label="测试自定义 AI 服务连接"
              disabled={state.testDisabled}
              focusableWhenDisabled={state.testingConnection}
              onClick={() => handleAiProviderSettingsAction({ action: 'test-connection' })}
            />
          </div>
        </div>
      </AiProviderCard>
      <AiCustomModelsDialog
        disabled={state.modelToolsDisabled}
        open={customModelsOpen}
        value={state.customModels.join('\n')}
        onOpenChange={setCustomModelsOpen}
        finalFocusRef={manageModelsRef}
      />
    </>
  )
}

function AiProviderModelToolsContent({
  manageModelsRef,
  onOpenCustomModels,
  state
}: {
  manageModelsRef: RefObject<HTMLButtonElement | null>
  onOpenCustomModels: () => void
  state: AiProviderSettingsState
}) {
  const modelTools = state.modelTools
  const hasUnifiedHost = useHasOptionsToastHost()
  const fetchError = modelTools.fetchFeedback.status === 'error' ? modelTools.fetchModelsStatus : ''
  const notifications = useMemo<ToastItem[]>(() => fetchError ? [{
    id: `ai-models-fetch-${modelTools.fetchFeedback.updatedAt}`,
    description: fetchError,
    priority: 'high',
    type: 'error'
  }] : [], [fetchError, modelTools.fetchFeedback.updatedAt])

  useEffect(() => {
    publishOptionsToastChannel('ai-provider-models', notifications)
    return () => publishOptionsToastChannel('ai-provider-models', [])
  }, [notifications])

  return (
    <>
      <div className={AI_PROVIDER_MODEL_ROW_CLASS}>
        <div className={AI_PROVIDER_FIELD_CLASS}>
          <span className={AI_PROVIDER_FIELD_LABEL_CLASS}>模型</span>
          <div className={AI_PROVIDER_MODEL_GROUP_CLASS}>
            <div className={AI_PROVIDER_MODEL_SELECT_HOST_CLASS}>
              <AiModelSelector
                state={modelTools.selector}
                onModelSelect={(model) => handleAiProviderSettingsAction({
                  action: 'model-change',
                  value: model
                })}
              />
            </div>
            <StatusButton
              className={AI_PROVIDER_FETCH_BUTTON_CLASS}
              feedback={modelTools.fetchFeedback}
              labels={AI_PROVIDER_FETCH_LABELS}
              icon="Download"
              size="sm"
              type="button"
              variant="secondary"
              aria-label="从自定义 AI 服务获取模型列表"
              aria-description={modelTools.fetchModelsStatus || undefined}
              title={modelTools.fetchModelsStatus || undefined}
              disabled={modelTools.fetchDisabled}
              focusableWhenDisabled={modelTools.fetchingModels}
              onClick={() => handleAiProviderSettingsAction({ action: 'fetch-models' })}
            />
          </div>
        </div>
        <div className={AI_PROVIDER_FIELD_CLASS}>
          <span className={AI_PROVIDER_FIELD_LABEL_CLASS}>推理强度</span>
          <div className={AI_PROVIDER_EFFORT_HOST_CLASS}>
            <ReasoningEffortSelector
              ariaLabel="推理强度"
              levels={state.reasoningEffortOptions}
              modelName={modelTools.selector.currentModel}
              value={state.reasoningEffort}
              disabled={state.modelToolsDisabled || !state.reasoningEffortSupported}
              direction="down"
              onChange={(id) => handleAiProviderSettingsAction({
                action: 'reasoning-effort-change',
                value: id
              })}
            />
          </div>
        </div>
      </div>
      <div className="-ml-2.5 flex min-w-0 flex-wrap items-center justify-start gap-1">
        <AiModelDetails state={state} />
        <Button
          ref={manageModelsRef}
          size="sm"
          variant="ghost"
          type="button"
          aria-label="打开自定义模型列表设置"
          disabled={modelTools.manageDisabled}
          onClick={onOpenCustomModels}
        >
          设置更多模型
        </Button>
      </div>
      {!hasUnifiedHost ? createPortal(
        <ToastList
          className="pointer-events-none fixed bottom-4 right-4 z-50 w-[min(400px,calc(100vw-32px))]"
          rootClassName="pointer-events-auto data-[type=error]:border-ds-danger/35"
          contentClassName="min-w-0 flex-1"
          descriptionClassName="m-0 text-[13px] leading-relaxed [overflow-wrap:anywhere]"
          closeClassName="shrink-0"
          items={notifications}
          limit={1}
        />,
        document.body
      ) : null}
    </>
  )
}

function AiCustomModelsDialog({
  disabled,
  onOpenChange,
  open,
  value,
  finalFocusRef
}: {
  disabled: boolean
  onOpenChange: (open: boolean) => void
  open: boolean
  value: string
  finalFocusRef: RefObject<HTMLButtonElement | null>
}) {
  const handleOpenChange = (nextOpen: boolean) => {
    if (disabled && nextOpen) {
      return
    }
    onOpenChange(nextOpen)
  }

  return (
    <DialogOverlay
      open={open}
      onOpenChange={handleOpenChange}
      keepMounted={false}
    >
      <DialogBackdrop className={AI_PROVIDER_DIALOG_BACKDROP_CLASS} />
      <DialogPanel
        layout="workspace"
        className={AI_PROVIDER_DIALOG_CLASS}
        aria-describedby="ai-model-modal-copy"
        finalFocus={finalFocusRef}
      >
        <AiCustomModelsForm initialValue={value} disabled={disabled} onOpenChange={onOpenChange} />
      </DialogPanel>
    </DialogOverlay>
  )
}

/** The draft belongs to the mounted editing session, not a changing catalog. */
function AiCustomModelsForm({ initialValue, disabled, onOpenChange }: {
  initialValue: string
  disabled: boolean
  onOpenChange: (open: boolean) => void
}) {
  const [draft, setDraft] = useState(initialValue)
  return (
    <>
      <DialogHeader>
        <p className={AI_PROVIDER_DIALOG_EYEBROW_CLASS}>AI 模型</p>
        <DialogTitle className={AI_PROVIDER_DIALOG_TITLE_CLASS}>自定义模型列表</DialogTitle>
      </DialogHeader>
      <DialogBody>
        <DialogDescription id="ai-model-modal-copy" className={AI_PROVIDER_DIALOG_COPY_CLASS}>
          每行一个模型 ID，保存后加入选择器。
        </DialogDescription>
        <label className={AI_PROVIDER_DIALOG_FIELD_CLASS} htmlFor="ai-custom-models-input">
          <span className={AI_PROVIDER_FIELD_LABEL_CLASS}>模型 ID</span>
          <Textarea
            id="ai-custom-models-input"
            className={AI_PROVIDER_TEXTAREA_CLASS}
            value={draft}
            onChange={(event) => setDraft(event.currentTarget.value)}
            placeholder={'gpt-4o\nclaude-3-5-sonnet-latest\nmy-custom-model'}
          />
        </label>
        <p className={AI_PROVIDER_DIALOG_HINT_CLASS}>重复项会自动合并，空行会被忽略。</p>
      </DialogBody>
      <DialogFooter className={AI_PROVIDER_DIALOG_ACTIONS_CLASS}>
          <DialogClose
            className={AI_PROVIDER_DIALOG_CLOSE_CLASS}
            type="button"
            aria-label="取消自定义模型设置"
          >
            取消
          </DialogClose>
          <Button
            variant="primary"
            disabled={disabled}
            type="button"
            aria-label="保存自定义模型列表"
            onClick={() => {
              handleAiProviderSettingsAction({
                action: 'custom-models-save',
                value: draft.split(/\r?\n/)
              })
              onOpenChange(false)
            }}
          >
            保存模型
          </Button>
      </DialogFooter>
    </>
  )
}
