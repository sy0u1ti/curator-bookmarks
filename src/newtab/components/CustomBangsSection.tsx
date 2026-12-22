import { scrollAreaRef } from '../../ui/base/scroll-area'
import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type FormEvent
} from 'react'
import { formatActionError } from '../../shared/error-utils'
import { Button } from '../../ui/base/Button'
import { Input } from '../../ui/base/Input'
import { StableLabel, StatusMessage } from '../../ui/base/StatusMessage'
import { Surface } from '../../ui/base/Surface'
import { cx } from '../../ui/base/utils'
import { Icon } from '../../ui/icons/Icon'
import { RollingNumber } from '../../ui/motion/RollingNumber'
import { useListExit } from '../../ui/motion/useListExit'
import {
  CUSTOM_BANGS_STORAGE_KEY,
  MAX_CUSTOM_BANGS,
  areCustomSearchBangRecordsEqual,
  commitCustomSearchBangDelete,
  commitCustomSearchBangUpsert,
  getCustomBangSessionEpoch,
  isPossibleActiveCustomBangWriteEcho,
  loadCustomSearchBangsDetailed,
  normalizeCustomBangKey,
  parseStoredCustomSearchBangs,
  subscribeCustomSearchBangCommits,
  upsertCustomSearchBangRecord,
  type CustomSearchBangRecord
} from '../custom-bangs'
import {
  evaluateCustomBangIntentOutcome,
  type PendingCustomBangIntent
} from '../custom-bangs-runtime'
import { NEWTAB_SEARCH_BANGS } from '../search-instant'

interface CustomBangStatusState {
  tone: 'neutral' | 'error' | 'success'
  text: string
  invalidUrl?: boolean
}

const BUILTIN_KEY_SET = new Set<string>(
  NEWTAB_SEARCH_BANGS.map((item) => normalizeCustomBangKey(item.key))
)
const BUILTIN_REFERENCE_LINE = `内置快捷：${NEWTAB_SEARCH_BANGS.map((item) => `!${item.key}`).join(' ')}`
const BUILTIN_REFERENCE_TITLE = NEWTAB_SEARCH_BANGS.map(
  (item) => `!${item.key} ${item.label}`
).join(' · ')
const EMPTY_CUSTOM_BANGS_COPY =
  '暂无自定义规则。添加后可在搜索栏输入 !触发词 关键词 直达搜索。'
const POPULATED_CUSTOM_BANGS_COPY =
  '输入 !触发词 关键词 直达搜索；点击下方快捷词可快速覆写。'
const LOADING_CUSTOM_BANGS_COPY = '正在读取自定义快捷搜索…'
const STATUS_RESERVE = [EMPTY_CUSTOM_BANGS_COPY] as const
const SUBMIT_LABELS = ['添加', '更新'] as const

const SECTION_CLASS = 'grid min-w-0 gap-2.5'
const HEADER_CLASS = 'flex min-h-8 items-center justify-between gap-3'
const TITLE_CLASS =
  'm-0 text-sm font-semibold leading-snug text-ds-text-primary'
const COUNT_CLASS = 'text-xs font-medium tabular-nums text-ds-text-secondary'
const CARD_CLASS =
  'settings-module-group grid gap-3 rounded-ds-lg p-3'
const INPUT_CLASS =
  'h-9 w-full min-w-0 rounded-ds-sm border border-ds-border bg-ds-app px-2.5 shadow-[var(--ds-shadow-trough)] text-xs font-medium text-ds-text-primary outline-none transition-[border-color,box-shadow] duration-ds-fast ease-ds-standard placeholder:text-ds-text-muted focus-visible:border-ds-accent-line focus-visible:shadow-ds-focus disabled:opacity-50'
const STATUS_CLASS =
  'text-xs leading-5 text-ds-text-secondary data-[tone=error]:text-ds-danger-text data-[tone=success]:text-ds-success-text'
const LIST_CLASS = 'ds-scrollbar m-0 grid max-h-[210px] list-none overflow-y-auto p-0 pr-0.5 [scrollbar-gutter:stable]'
const ROW_CLASS =
  'grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2 rounded-ds-xs border border-ds-border-subtle bg-ds-surface-1 px-2.5 py-2'
const TRIGGER_BADGE_CLASS =
  'inline-flex h-6 shrink-0 items-center rounded-ds-xs border border-ds-border bg-ds-surface-3 px-1.5 font-mono text-xs font-semibold leading-none text-ds-text-primary'
const DELETE_BUTTON_CLASS =
  'inline-flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-ds-sm border border-transparent bg-transparent text-ds-text-secondary transition-colors duration-ds-fast ease-ds-standard hover:border-ds-danger hover:bg-ds-danger-soft hover:text-ds-danger-text focus-visible:border-ds-danger focus-visible:bg-ds-danger-soft focus-visible:text-ds-danger-text focus-visible:shadow-ds-focus disabled:pointer-events-none disabled:opacity-40'
const BUILTIN_REF_CLASS =
  'm-0 flex flex-wrap items-center gap-1 border-t border-ds-border-subtle pt-3 text-xs leading-4 text-ds-text-muted'

export const CustomBangsSection = memo(function CustomBangsSection() {
  const [records, setRecords] = useState<CustomSearchBangRecord[]>([])
  const [loaded, setLoaded] = useState(false)
  const [loadError, setLoadError] = useState('')
  const [saving, setSaving] = useState(false)
  const [triggerInput, setTriggerInput] = useState('')
  const [nameInput, setNameInput] = useState('')
  const [urlTemplateInput, setUrlTemplateInput] = useState('')
  const [status, setStatus] = useState<CustomBangStatusState>({ tone: 'neutral', text: '' })
  const loadRequestIdRef = useRef(0)
  const storageChangeRevisionRef = useRef(0)
  const mountedRef = useRef(true)
  const mountTokenRef = useRef(0)
  const actionTokenRef = useRef(0)
  const draftRevisionRef = useRef(0)
  const recordsRef = useRef<CustomSearchBangRecord[]>([])
  const loadedRef = useRef(false)
  const loadErrorRef = useRef('')
  const revalidatingRef = useRef(false)
  const unverifiedRef = useRef(false)
  const pendingIntentRef = useRef<PendingCustomBangIntent | null>(null)
  const trustedVersionRef = useRef(0)
  const [revalidating, setRevalidating] = useState(false)
  const recordEntries = useListExit(loaded ? records : [], (item) => item.key, loaded ? 'loaded' : 'loading')

  const settlePendingIntent = useCallback((options: {
    intent?: PendingCustomBangIntent | null
    intentSuperseded?: boolean
    verificationError?: string
    ignoreVerificationError?: boolean
  } = {}) => {
    const intent = options.intent !== undefined ? options.intent : pendingIntentRef.current
    if (!intent) {
      return
    }
    const validOwnership =
      mountedRef.current &&
      mountTokenRef.current === intent.mountToken &&
      actionTokenRef.current === intent.actionToken &&
      getCustomBangSessionEpoch() === intent.sessionEpoch &&
      draftRevisionRef.current === intent.draftRevision
    if (!validOwnership) {
      if (pendingIntentRef.current === intent) {
        pendingIntentRef.current = null
      }
      return
    }
    const outcome = evaluateCustomBangIntentOutcome({
      intent,
      records: recordsRef.current,
      loaded: loadedRef.current,
      revalidating: revalidatingRef.current,
      loadError: loadErrorRef.current,
      unverified: unverifiedRef.current,
      intentSuperseded: options.intentSuperseded,
      verificationError: options.ignoreVerificationError ? undefined : options.verificationError
    })
    if (outcome.terminal) {
      if (pendingIntentRef.current === intent) {
        pendingIntentRef.current = null
      }
      if (outcome.clearDraft && draftRevisionRef.current === intent.draftRevision) {
        setTriggerInput('')
        setNameInput('')
        setUrlTemplateInput('')
      }
      setStatus({ tone: outcome.tone, text: outcome.text })
      return
    }
    pendingIntentRef.current = intent
    setStatus({ tone: outcome.tone, text: outcome.text })
  }, [])

  const loadCustomBangs = useCallback(async () => {
    const requestId = ++loadRequestIdRef.current
    const revisionAtStart = storageChangeRevisionRef.current
    revalidatingRef.current = true
    setRevalidating(true)
    setLoadError('')
    loadErrorRef.current = ''
    settlePendingIntent()
    const result = await loadCustomSearchBangsDetailed()
    if (
      !mountedRef.current ||
      requestId !== loadRequestIdRef.current ||
      revisionAtStart !== storageChangeRevisionRef.current
    ) {
      return
    }
    if (result.ok) {
      recordsRef.current = result.records
      loadedRef.current = true
      loadErrorRef.current = ''
      revalidatingRef.current = false
      unverifiedRef.current = false
      trustedVersionRef.current += 1
      setRecords(result.records)
      setLoaded(true)
      setLoadError('')
      setRevalidating(false)
      settlePendingIntent({ ignoreVerificationError: true })
      return
    }
    console.warn('[Curator] 读取自定义快捷搜索失败', result.error)
    const nextError = result.error || '读取自定义快捷搜索失败，请重试。'
    loadErrorRef.current = nextError
    revalidatingRef.current = false
    setLoadError(nextError)
    setRevalidating(false)
    settlePendingIntent()
  }, [settlePendingIntent])

  const reloadCustomBangs = useCallback(async () => {
    await loadCustomBangs()
  }, [loadCustomBangs])

  useEffect(() => {
    mountedRef.current = true
    const mountToken = ++mountTokenRef.current
    let cancelled = false

    const storageOnChanged = typeof chrome !== 'undefined' ? chrome.storage?.onChanged : undefined
    const handleStorageChanged = (
      changes: Record<string, chrome.storage.StorageChange>,
      areaName: string
    ) => {
      if (areaName !== 'local' || !(CUSTOM_BANGS_STORAGE_KEY in changes) || cancelled) {
        return
      }
      const rawValue = changes[CUSTOM_BANGS_STORAGE_KEY]?.newValue
      if (isPossibleActiveCustomBangWriteEcho(rawValue)) {
        return
      }
      storageChangeRevisionRef.current += 1
      loadRequestIdRef.current += 1
      const parsed = parseStoredCustomSearchBangs(rawValue)
      if (!parsed.ok) {
        const nextError = parsed.error || '自定义快捷搜索数据格式异常，请重试或检查备份。'
        revalidatingRef.current = false
        unverifiedRef.current = true
        loadErrorRef.current = nextError
        setRevalidating(false)
        setLoadError(nextError)
        settlePendingIntent()
        return
      }
      if (
        loadedRef.current &&
        !revalidatingRef.current &&
        !loadErrorRef.current &&
        !unverifiedRef.current &&
        areCustomSearchBangRecordsEqual(parsed.records, recordsRef.current)
      ) {
        return
      }
      revalidatingRef.current = true
      unverifiedRef.current = true
      setRevalidating(true)
      settlePendingIntent()
      void loadCustomBangs()
    }

    const unsubscribeCommits = subscribeCustomSearchBangCommits((notice) => {
      if (cancelled || !mountedRef.current) {
        return
      }
      storageChangeRevisionRef.current += 1
      loadRequestIdRef.current += 1
      if (notice.kind === 'needs-revalidation' || (notice.originEpoch !== getCustomBangSessionEpoch())) {
        revalidatingRef.current = true
        unverifiedRef.current = true
        setRevalidating(true)
        settlePendingIntent()
        void loadCustomBangs()
        return
      }
      if (notice.kind === 'post-write-unverified') {
        revalidatingRef.current = false
        unverifiedRef.current = true
        loadErrorRef.current = notice.error
        setRevalidating(false)
        setLoadError(notice.error)
        settlePendingIntent()
        return
      }
      recordsRef.current = notice.records
      loadedRef.current = true
      loadErrorRef.current = ''
      revalidatingRef.current = false
      unverifiedRef.current = false
      trustedVersionRef.current += 1
      setRecords(notice.records)
      setLoaded(true)
      setLoadError('')
      setRevalidating(false)
      settlePendingIntent({ ignoreVerificationError: true })
    })

    storageOnChanged?.addListener(handleStorageChanged)
    void loadCustomBangs()
    return () => {
      cancelled = true
      mountedRef.current = false
      if (mountTokenRef.current === mountToken) {
        mountTokenRef.current += 1
      }
      actionTokenRef.current += 1
      pendingIntentRef.current = null
      loadRequestIdRef.current += 1
      unsubscribeCommits()
      storageOnChanged?.removeListener(handleStorageChanged)
    }
  }, [loadCustomBangs, settlePendingIntent])

  const normalizedTrigger = useMemo(() => normalizeCustomBangKey(triggerInput), [triggerInput])
  const existingRecord = useMemo(
    () =>
      normalizedTrigger
        ? records.find((item) => item.key === normalizedTrigger) ?? null
        : null,
    [normalizedTrigger, records]
  )

  const effectiveStatus = useMemo<CustomBangStatusState>(() => {
    if (status.text) {
      return status
    }
    if (existingRecord) {
      return {
        tone: 'neutral',
        text: `!${existingRecord.key} 已存在，保存将更新「${existingRecord.label}」。`
      }
    }
    if (normalizedTrigger && BUILTIN_KEY_SET.has(normalizedTrigger)) {
      return {
        tone: 'neutral',
        text: `!${normalizedTrigger} 为内置快捷词，添加后优先使用自定义模板。`
      }
    }
    return { tone: 'neutral', text: '' }
  }, [existingRecord, normalizedTrigger, status])

  const handleSubmit = useCallback(
    async (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault()
      if (!loaded || Boolean(loadError) || revalidating || saving) {
        return
      }

      const result = upsertCustomSearchBangRecord(records, {
        key: triggerInput,
        label: nameInput,
        urlTemplate: urlTemplateInput
      })

      if ('error' in result) {
        setStatus({ tone: 'error', text: result.error, invalidUrl: result.field === 'url' })
        return
      }

      setSaving(true)
      const mountTokenAtStart = mountTokenRef.current
      const actionToken = ++actionTokenRef.current
      pendingIntentRef.current = null
      const draftRevisionAtStart = draftRevisionRef.current
      const sessionEpochAtStart = getCustomBangSessionEpoch()
      const trustedVersionAtStart = trustedVersionRef.current
      const isCurrentAction = () =>
        mountedRef.current &&
        mountTokenRef.current === mountTokenAtStart &&
        actionTokenRef.current === actionToken &&
        getCustomBangSessionEpoch() === sessionEpochAtStart
      try {
        const committed = await commitCustomSearchBangUpsert({
          key: triggerInput,
          label: nameInput,
          urlTemplate: urlTemplateInput
        })
        if (!isCurrentAction()) {
          return
        }
        if ('error' in committed) {
          setStatus({ tone: 'error', text: committed.error, invalidUrl: committed.field === 'url' })
          return
        }
        if (draftRevisionRef.current !== draftRevisionAtStart) {
          return
        }
        const intent: PendingCustomBangIntent = {
          kind: 'upsert',
          key: committed.record.key,
          label: committed.record.label,
          urlTemplate: committed.record.urlTemplate,
          overwritten: committed.overwritten,
          mountToken: mountTokenAtStart,
          actionToken,
          sessionEpoch: sessionEpochAtStart,
          draftRevision: draftRevisionAtStart
        }
        const fresherTrustedArrived =
          trustedVersionRef.current > trustedVersionAtStart &&
          !revalidatingRef.current &&
          !loadErrorRef.current &&
          !unverifiedRef.current
        settlePendingIntent({
          intent,
          intentSuperseded: committed.intentSuperseded,
          verificationError: committed.verificationError,
          ignoreVerificationError: fresherTrustedArrived
        })
      } catch (error) {
        console.warn('[Curator] 保存自定义快捷搜索失败', error)
        if (!isCurrentAction()) {
          return
        }
        setStatus({
          tone: 'error',
          text: formatActionError('保存自定义快捷搜索失败', error, '保存自定义快捷搜索失败，请重试。')
        })
      } finally {
        if (mountedRef.current && mountTokenRef.current === mountTokenAtStart && actionTokenRef.current === actionToken) {
          setSaving(false)
        }
      }
    },
    [loadError, loaded, nameInput, records, revalidating, saving, settlePendingIntent, triggerInput, urlTemplateInput]
  )

  const handleDelete = useCallback(
    async (targetKey: string) => {
      if (!loaded || Boolean(loadError) || revalidating || saving) {
        return
      }
      const normalizedTargetKey = normalizeCustomBangKey(targetKey)
      const mountTokenAtStart = mountTokenRef.current
      const actionToken = ++actionTokenRef.current
      pendingIntentRef.current = null
      const draftRevisionAtStart = draftRevisionRef.current
      const sessionEpochAtStart = getCustomBangSessionEpoch()
      const trustedVersionAtStart = trustedVersionRef.current
      const isCurrentAction = () =>
        mountedRef.current &&
        mountTokenRef.current === mountTokenAtStart &&
        actionTokenRef.current === actionToken &&
        getCustomBangSessionEpoch() === sessionEpochAtStart
      setSaving(true)
      try {
        const saved = await commitCustomSearchBangDelete(targetKey)
        if (!isCurrentAction()) {
          return
        }
        if (draftRevisionRef.current !== draftRevisionAtStart) {
          return
        }
        const intent: PendingCustomBangIntent = {
          kind: 'delete',
          key: normalizedTargetKey || targetKey,
          mountToken: mountTokenAtStart,
          actionToken,
          sessionEpoch: sessionEpochAtStart,
          draftRevision: draftRevisionAtStart
        }
        const fresherTrustedArrived =
          trustedVersionRef.current > trustedVersionAtStart &&
          !revalidatingRef.current &&
          !loadErrorRef.current &&
          !unverifiedRef.current
        settlePendingIntent({
          intent,
          intentSuperseded: saved.intentSuperseded,
          verificationError: saved.verificationError,
          ignoreVerificationError: fresherTrustedArrived
        })
      } catch (error) {
        console.warn('[Curator] 删除自定义快捷搜索失败', error)
        if (!isCurrentAction()) {
          return
        }
        setStatus({
          tone: 'error',
          text: formatActionError('删除自定义快捷搜索失败', error, '删除自定义快捷搜索失败，请重试。')
        })
      } finally {
        if (mountedRef.current && mountTokenRef.current === mountTokenAtStart && actionTokenRef.current === actionToken) {
          setSaving(false)
        }
      }
    },
    [loadError, loaded, revalidating, saving, settlePendingIntent]
  )

  const controlsDisabled = !loaded || Boolean(loadError) || revalidating || saving
  const visibleStatusText = effectiveStatus.text || (
    loadError
      ? loadError
      : !loaded
        ? LOADING_CUSTOM_BANGS_COPY
        : records.length === 0
          ? EMPTY_CUSTOM_BANGS_COPY
          : POPULATED_CUSTOM_BANGS_COPY
  )
  const visibleStatusTone: CustomBangStatusState['tone'] = effectiveStatus.text
    ? effectiveStatus.tone
    : loadError
      ? 'error'
      : 'neutral'

  return (
    <section className={SECTION_CLASS} aria-labelledby="settings-custom-bangs-title">
      <div className={HEADER_CLASS}>
        <h2 id="settings-custom-bangs-title" className={TITLE_CLASS}>
          自定义快捷搜索 (!bang)
        </h2>
        <span className={COUNT_CLASS}><RollingNumber text={records.length} />/{MAX_CUSTOM_BANGS}</span>
      </div>

      <Surface className={CARD_CLASS} variant="plain">
        <form
          className="grid min-w-0 gap-2"
          onKeyDown={(event) => { if (event.key === 'Escape' && !event.nativeEvent.isComposing && event.target instanceof HTMLInputElement) { if (event.target.value) { event.preventDefault(); event.stopPropagation(); if (event.target.id === 'newtab-custom-bang-trigger') setTriggerInput(''); else if (event.target.id === 'newtab-custom-bang-name') setNameInput(''); else if (event.target.id === 'newtab-custom-bang-url') setUrlTemplateInput(''); } else { event.stopPropagation(); event.target.blur(); } } }}
          onSubmit={(event) => void handleSubmit(event)}
          noValidate
        >
          <div className="grid min-w-0 grid-cols-[minmax(0,104px)_minmax(0,1fr)] gap-2 @max-[380px]/settings:grid-cols-1">
            <Input
              id="newtab-custom-bang-trigger"
              className={cx(INPUT_CLASS, 'font-mono')}
              type="text"
              maxLength={13}
              aria-label="快捷触发词"
              placeholder="wiki"
              value={triggerInput}
              disabled={controlsDisabled}
              onChange={(event) => {
                draftRevisionRef.current += 1
                pendingIntentRef.current = null
                setTriggerInput(event.currentTarget.value.replace(/^!+/, ''))
                if (status.text) {
                  setStatus({ tone: 'neutral', text: '' })
                }
              }}
              unstyled
            />
            <Input
              id="newtab-custom-bang-name"
              className={INPUT_CLASS}
              type="text"
              maxLength={32}
              aria-label="快捷搜索名称"
              placeholder="团队 Wiki（选填）"
              value={nameInput}
              disabled={controlsDisabled}
              onChange={(event) => {
                draftRevisionRef.current += 1
                pendingIntentRef.current = null
                setNameInput(event.currentTarget.value)
                if (status.text) {
                  setStatus({ tone: 'neutral', text: '' })
                }
              }}
              unstyled
            />
          </div>

          <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-2">
            <Input
              id="newtab-custom-bang-url"
              className={INPUT_CLASS}
              type="url"
              aria-label="搜索网址模板"
              aria-invalid={status.invalidUrl || undefined}
              aria-describedby={status.invalidUrl ? 'newtab-custom-bang-status' : undefined}
              placeholder="https://wiki.example.com/search?q={q}"
              value={urlTemplateInput}
              disabled={controlsDisabled}
              onChange={(event) => {
                draftRevisionRef.current += 1
                pendingIntentRef.current = null
                setUrlTemplateInput(event.currentTarget.value)
                if (status.text) {
                  setStatus({ tone: 'neutral', text: '' })
                }
              }}
              unstyled
            />
            <Button
              id="newtab-custom-bang-add"
              type="submit"
              size="sm"
              variant="primary"
              disabled={controlsDisabled}
              className="h-9 min-h-9 px-3 text-xs font-semibold"
            >
              <StableLabel
                text={existingRecord ? '更新' : '添加'}
                reserve={SUBMIT_LABELS}
              />
            </Button>
          </div>
        </form>

        <div className="flex min-w-0 items-center justify-between gap-2">
          <StatusMessage
            id="newtab-custom-bang-status"
            reserve={STATUS_RESERVE}
            tone={visibleStatusTone}
            className={cx(STATUS_CLASS, 'min-w-0 flex-1')}
          >
            {visibleStatusText}
          </StatusMessage>
          {loadError ? (
            <Button
              type="button"
              size="sm"
              variant="secondary"
              onClick={() => void reloadCustomBangs()}
            >
              重试
            </Button>
          ) : null}
        </div>

        {loaded && recordEntries.length > 0 ? (
          <ul
            ref={scrollAreaRef}
            className={LIST_CLASS}
            style={{ '--list-exit-gap': '6px' } as CSSProperties}
            aria-label="已保存的自定义快捷搜索"
          >
            {recordEntries.map((entry) => {
              const item = entry.item
              return (
                <li key={entry.key} className="list-none">
                  <div
                    ref={entry.ref}
                    className="t-list-exit"
                    data-exiting={entry.exiting ? 'true' : 'false'}
                    inert={entry.exiting || undefined}
                    aria-hidden={entry.exiting || undefined}
                  >
                    <div className="t-list-exit-inner">
                      <div className={ROW_CLASS}>
                        <span className={TRIGGER_BADGE_CLASS}>{`!${item.key}`}</span>
                        <div className="grid min-w-0 gap-0.5">
                          <span className="truncate text-xs font-semibold leading-4 text-ds-text-primary">
                            {item.label}
                          </span>
                          <span
                            className="truncate font-mono text-xs leading-4 text-ds-text-secondary"
                            title={item.urlTemplate}
                          >
                            {item.urlTemplate}
                          </span>
                        </div>
                        <Button
                          type="button"
                          unstyled
                          disabled={controlsDisabled || entry.exiting}
                          aria-label={`删除 !${item.key}`}
                          title={`删除 !${item.key}`}
                          onClick={() => void handleDelete(item.key)}
                          className={DELETE_BUTTON_CLASS}
                        >
                          <Icon name="Trash2" size={14} aria-hidden="true" />
                        </Button>
                      </div>
                    </div>
                  </div>
                </li>
              )
            })}
          </ul>
        ) : null}

        <p className={BUILTIN_REF_CLASS} title={BUILTIN_REFERENCE_TITLE}>
          <span className="mr-0.5 text-xs font-medium text-ds-text-muted">内置快捷：</span>{NEWTAB_SEARCH_BANGS.map((item) => (<button key={item.key} type="button" title={`点击覆写 !${item.key}`} disabled={controlsDisabled} className="cursor-pointer rounded-ds-xs border border-ds-border-subtle bg-ds-surface-1 px-1.5 py-0.5 font-mono text-xs text-ds-text-secondary transition-colors duration-ds-fast hover:border-ds-border-hover hover:bg-ds-hover hover:text-ds-text-primary focus-visible:shadow-ds-focus disabled:cursor-default disabled:opacity-50" onClick={() => { draftRevisionRef.current += 1; pendingIntentRef.current = null; setTriggerInput(item.key); document.getElementById('newtab-custom-bang-url')?.focus(); }}>!{item.key}</button>))}
        </p>
      </Surface>
    </section>
  )
})
