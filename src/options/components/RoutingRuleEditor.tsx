import { useEffect, useRef, type FormEvent } from 'react'
import type { BookmarkRoutingRule, RoutingRuleField, RoutingRuleOperator } from '../../shared/domain-rules.js'
import type { FolderRecord } from '../../shared/types.js'
import { Button } from '../../ui/base/Button'
import { Checkbox } from '../../ui/base/Checkbox'
import { Input } from '../../ui/base/Input'
import { Select, type SelectOption } from '../../ui/base/Select'
import { StatusMessage } from '../../ui/base/StatusMessage'
import { ToggleGroup } from '../../ui/base/ToggleGroup'
import {
  isImeComposingKeyEvent,
  normalizeRoutingRulePatternInput,
  ROUTING_RULE_FIELD_LABELS,
  ROUTING_RULE_OPERATOR_LABELS,
  type RoutingRulePreset
} from '../sections/power-toolbox.js'
import { T12B_LIVE_PREVIEW_KEYBOARD_HINT } from './domain-rules-copy.js'
import {
  getRoutingRulePatternPlaceholder,
  getRoutingRuleSemanticDescription,
  T12B_ALL_SEMANTIC_DESCRIPTIONS,
  type LibrarySnapshotState
} from './domain-rules-semantics.js'
import { RoutingFolderPicker } from './RoutingFolderPicker'
import { RoutingRuleLivePreview } from './RoutingRuleLivePreview'

export interface RoutingRuleDraft {
  field: RoutingRuleField
  operator: RoutingRuleOperator
  pattern: string
  /** null: no folder chosen yet; '': do not move. */
  targetFolderPath: string | null
  tagsInput: string
  autoCaptureSnapshot: boolean
  autoAddToReadLater: boolean
}

export interface RoutingRuleDraftError {
  target: 'pattern' | 'folder' | 'form'
  message: string
}

const FIELD_ITEMS = (Object.keys(ROUTING_RULE_FIELD_LABELS) as RoutingRuleField[])
  .map((value) => ({ value, label: ROUTING_RULE_FIELD_LABELS[value] }))

const OPERATOR_OPTIONS: SelectOption[] = (Object.keys(ROUTING_RULE_OPERATOR_LABELS) as RoutingRuleOperator[])
  .map((value) => ({ value, label: ROUTING_RULE_OPERATOR_LABELS[value] }))

const ROW_CLASS =
  'grid min-w-0 grid-cols-[56px_minmax(0,1fr)] items-center gap-x-4 gap-y-2 max-[640px]:grid-cols-1 max-[640px]:items-start'
const LABEL_CLASS = 'text-xs font-medium leading-4 text-ds-text-secondary'

export function createEmptyRoutingRuleDraft(): RoutingRuleDraft {
  return {
    field: 'domain',
    operator: 'contains',
    pattern: '',
    targetFolderPath: null,
    tagsInput: '',
    autoCaptureSnapshot: false,
    autoAddToReadLater: false
  }
}

export function createRoutingRuleDraft(rule: BookmarkRoutingRule): RoutingRuleDraft {
  return {
    field: rule.field,
    operator: rule.operator,
    pattern: rule.pattern,
    targetFolderPath: rule.targetFolderPath,
    tagsInput: rule.addTags.join(', '),
    autoCaptureSnapshot: Boolean(rule.autoCaptureSnapshot),
    autoAddToReadLater: Boolean(rule.autoAddToReadLater)
  }
}

export function createPresetRoutingRuleDraft(preset: RoutingRulePreset): RoutingRuleDraft {
  return {
    field: preset.field,
    operator: preset.operator,
    pattern: preset.pattern,
    targetFolderPath: preset.targetFolderPath,
    tagsInput: preset.addTags.join(', '),
    autoCaptureSnapshot: Boolean(preset.autoCaptureSnapshot),
    autoAddToReadLater: Boolean(preset.autoAddToReadLater)
  }
}

export function RoutingRuleEditor({
  idPrefix,
  mode,
  draft,
  draftEnabled = true,
  folders,
  rules,
  editingRuleId,
  librarySnapshot,
  onRequestLibraryRefresh,
  error,
  disabled = false,
  onDraftChange,
  onSubmit,
  onCancel
}: {
  idPrefix: string
  mode: 'new' | 'edit'
  draft: RoutingRuleDraft
  draftEnabled?: boolean
  folders: readonly FolderRecord[] | null
  rules: readonly BookmarkRoutingRule[]
  editingRuleId: string | null
  librarySnapshot: LibrarySnapshotState<FolderRecord>
  onRequestLibraryRefresh: () => void
  error: RoutingRuleDraftError | null
  disabled?: boolean
  onDraftChange: (patch: Partial<RoutingRuleDraft>) => void
  onSubmit: () => void
  onCancel: () => void
}) {
  const patternRef = useRef<HTMLInputElement>(null)
  const composingRef = useRef(false)
  const errorId = idPrefix + '-error'
  const semanticHintId = idPrefix + '-semantic-hint'
  const patternPlaceholder = getRoutingRulePatternPlaceholder(draft.field)
  const semanticDescription = getRoutingRuleSemanticDescription(draft.field, draft.operator)

  useEffect(() => {
    patternRef.current?.focus({ preventScroll: true })
  }, [])

  useEffect(() => {
    if (error?.target === 'pattern') patternRef.current?.focus({ preventScroll: true })
  }, [error])

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!disabled) onSubmit()
  }

  return (
    <form
      className="grid min-w-0 gap-4"
      aria-label={mode === 'new' ? '新建规则' : '编辑规则'}
      noValidate
      onSubmit={handleSubmit}
      onCompositionStart={() => {
        composingRef.current = true
      }}
      onCompositionEnd={() => {
        composingRef.current = false
      }}
      onKeyDown={(event) => {
        const composing = composingRef.current || isImeComposingKeyEvent(event)
        if (event.key === 'Enter' && composing) {
          event.preventDefault()
          return
        }
        if (
          event.key === 'Escape' &&
          !composing &&
          event.currentTarget.contains(event.target as Node)
        ) {
          event.preventDefault()
          onCancel()
        }
      }}
    >
      <div className="grid min-w-0 gap-2">
        <div className={ROW_CLASS}>
          <span id={idPrefix + '-match-label'} className={LABEL_CLASS}>匹配</span>
          <div className="flex min-w-0 flex-wrap items-center gap-2" role="group" aria-labelledby={idPrefix + '-match-label'}>
            <ToggleGroup
              aria-label="匹配字段"
              slidingIndicator
              value={draft.field}
              disabled={disabled}
              className="grid h-9 w-[180px] shrink-0 grid-cols-3 max-[640px]:w-full"
              itemClassName="justify-center px-2 text-xs"
              items={FIELD_ITEMS}
              onValueChange={(values) => {
                const nextField = values[0]
                if (nextField === 'domain' || nextField === 'url' || nextField === 'title') {
                  onDraftChange({ field: nextField })
                }
              }}
            />
            <Select
              id={idPrefix + '-operator'}
              ariaLabel="匹配方式"
              value={draft.operator}
              options={OPERATOR_OPTIONS}
              disabled={disabled}
              className="!gap-2 w-[112px] shrink-0 max-[640px]:w-[104px]"
              triggerClassName="h-9 w-full !min-w-0"
              onValueChange={(nextValue) => {
                if (nextValue === 'contains' || nextValue === 'equals' || nextValue === 'startsWith' || nextValue === 'endsWith') {
                  onDraftChange({ operator: nextValue })
                }
              }}
            />
            <Input
              ref={patternRef}
              id={idPrefix + '-pattern'}
              value={draft.pattern}
              disabled={disabled}
              placeholder={patternPlaceholder}
              aria-label="匹配内容"
              aria-invalid={error?.target === 'pattern' || undefined}
              aria-describedby={error?.target === 'pattern' ? `${errorId} ${semanticHintId}` : semanticHintId}
              autoComplete="off"
              spellCheck={false}
              className="min-w-[200px] flex-1 aria-[invalid=true]:border-ds-danger max-[640px]:min-w-0"
              onChange={(event) => onDraftChange({ pattern: event.target.value })}
              onBlur={() => {
                const normalized = normalizeRoutingRulePatternInput(draft.field, draft.pattern)
                if (normalized !== draft.pattern) onDraftChange({ pattern: normalized })
              }}
            />
          </div>
        </div>
        <div className="min-w-0 pl-[72px] max-[640px]:pl-0">
          <StatusMessage
            id={semanticHintId}
            data-rule-semantic-hint="true"
            reserve={T12B_ALL_SEMANTIC_DESCRIPTIONS}
            tone="neutral"
            className="text-xs leading-5 text-ds-text-muted"
          >
            {semanticDescription}
          </StatusMessage>
        </div>
      </div>

      <div className={ROW_CLASS}>
        <span id={idPrefix + '-folder-label'} className={LABEL_CLASS}>移到</span>
        <RoutingFolderPicker
          id={idPrefix + '-folder'}
          labelId={idPrefix + '-folder-label'}
          folders={folders}
          value={draft.targetFolderPath}
          invalid={error?.target === 'folder'}
          disabled={disabled}
          onValueChange={(path) => onDraftChange({ targetFolderPath: path })}
        />
      </div>

      <div className={ROW_CLASS}>
        <label htmlFor={idPrefix + '-tags'} className={LABEL_CLASS}>加标签</label>
        <Input
          id={idPrefix + '-tags'}
          value={draft.tagsInput}
          disabled={disabled}
          placeholder="用逗号分隔，例如 开源, 文档"
          autoComplete="off"
          onChange={(event) => onDraftChange({ tagsInput: event.target.value })}
        />
      </div>

      <div className={ROW_CLASS}>
        <span className={LABEL_CLASS}>分级动作</span>
        <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2">
          <Checkbox
            id={idPrefix + '-auto-snapshot'}
            checked={draft.autoCaptureSnapshot}
            disabled={disabled}
            label="自动留底正文快照"
            onCheckedChange={(checked) => onDraftChange({ autoCaptureSnapshot: Boolean(checked) })}
          />
          <Checkbox
            id={idPrefix + '-auto-read-later'}
            checked={draft.autoAddToReadLater}
            disabled={disabled}
            label="自动加入稍后阅读"
            onCheckedChange={(checked) => onDraftChange({ autoAddToReadLater: Boolean(checked) })}
          />
        </div>
      </div>

      <div className="grid min-w-0 gap-3 pl-[72px] max-[640px]:pl-0">
        <p data-rule-keyboard-hint="true" className="m-0 text-xs leading-5 text-ds-text-muted">
          {T12B_LIVE_PREVIEW_KEYBOARD_HINT}
        </p>

        <div className="flex min-w-0 items-center gap-3">
          <StatusMessage id={errorId} lines={2} tone="error" className="min-w-0 flex-1 text-xs leading-[1.5]">
            {error?.message}
          </StatusMessage>
          <Button size="sm" type="button" variant="ghost" className="!px-3" onClick={onCancel}>
            取消
          </Button>
          <Button size="sm" type="submit" variant="primary" disabled={disabled} className="!px-3">
            {mode === 'new' ? '添加规则' : '保存'}
          </Button>
        </div>

        <RoutingRuleLivePreview
          draft={draft}
          draftEnabled={draftEnabled}
          rules={rules}
          editingRuleId={editingRuleId}
          librarySnapshot={librarySnapshot}
          onRequestLibraryRefresh={onRequestLibraryRefresh}
        />
      </div>
    </form>
  )
}
