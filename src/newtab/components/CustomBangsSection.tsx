import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useState,
  type FormEvent
} from 'react'
import { formatActionError } from '../../shared/error-utils'
import { Button } from '../../ui/base/Button'
import { Input } from '../../ui/base/Input'
import { StableLabel, StatusMessage } from '../../ui/base/StatusMessage'
import { Surface } from '../../ui/base/Surface'
import { cx } from '../../ui/base/utils'
import { Icon } from '../../ui/icons/Icon'
import {
  CUSTOM_BANGS_STORAGE_KEY,
  MAX_CUSTOM_BANGS,
  loadCustomSearchBangsDetailed,
  normalizeCustomBangKey,
  normalizeCustomSearchBangRecords,
  removeCustomSearchBangRecord,
  saveCustomSearchBangs,
  upsertCustomSearchBangRecord,
  type CustomSearchBangRecord
} from '../custom-bangs'
import { NEWTAB_SEARCH_BANGS } from '../search-instant'

interface CustomBangStatusState {
  tone: 'neutral' | 'error' | 'success'
  text: string
}

const BUILTIN_KEY_SET = new Set<string>(
  NEWTAB_SEARCH_BANGS.map((item) => normalizeCustomBangKey(item.key))
)
const BUILTIN_REFERENCE_LINE = `内置快捷：${NEWTAB_SEARCH_BANGS.map((item) => `!${item.key}`).join(' ')}`
const BUILTIN_REFERENCE_TITLE = NEWTAB_SEARCH_BANGS.map(
  (item) => `!${item.key} ${item.label}`
).join(' · ')
const SUBMIT_LABELS = ['添加', '更新'] as const

const SECTION_CLASS = 'grid gap-2.5'
const HEADER_CLASS = 'flex items-center justify-between gap-2'
const TITLE_CLASS =
  'm-0 text-xs font-semibold leading-none tracking-[0.04em] text-ds-text-secondary'
const COUNT_CLASS = 'text-xs font-medium tabular-nums text-ds-text-muted'
const CARD_CLASS =
  'grid gap-2.5 rounded-ds-lg border border-ds-border-subtle bg-ds-surface-2 p-3'
const INPUT_CLASS =
  'h-9 w-full min-w-0 rounded-ds-sm border border-ds-border bg-ds-surface-3 px-2.5 text-xs font-medium text-ds-text-primary outline-none transition-[border-color,box-shadow] duration-ds-fast ease-ds-standard placeholder:text-ds-text-muted focus-visible:border-ds-accent-line focus-visible:shadow-ds-focus disabled:opacity-50'
const STATUS_CLASS =
  'text-xs leading-5 text-ds-text-secondary data-[tone=error]:text-ds-danger-text data-[tone=success]:text-ds-success-text'
const LIST_CLASS = 'm-0 grid max-h-[210px] list-none gap-1.5 overflow-y-auto p-0 pr-0.5'
const ROW_CLASS =
  'grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2 rounded-ds-xs border border-ds-border-subtle bg-ds-surface-1 px-2.5 py-2'
const TRIGGER_BADGE_CLASS =
  'inline-flex h-6 shrink-0 items-center rounded-ds-xs border border-ds-border bg-ds-surface-3 px-1.5 font-mono text-xs font-semibold leading-none text-ds-text-primary'
const DELETE_BUTTON_CLASS =
  'inline-flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-ds-sm border border-transparent bg-transparent text-ds-text-secondary transition-colors duration-ds-fast ease-ds-standard hover:border-ds-danger hover:bg-ds-danger-soft hover:text-ds-danger-text focus-visible:border-ds-danger focus-visible:bg-ds-danger-soft focus-visible:text-ds-danger-text focus-visible:shadow-ds-focus disabled:pointer-events-none disabled:opacity-40'
const BUILTIN_REF_CLASS =
  'm-0 truncate border-t border-ds-border-subtle pt-2 font-mono text-xs leading-4 text-ds-text-muted'

export const CustomBangsSection = memo(function CustomBangsSection() {
  const [records, setRecords] = useState<CustomSearchBangRecord[]>([])
  const [loaded, setLoaded] = useState(false)
  const [loadError, setLoadError] = useState('')
  const [saving, setSaving] = useState(false)
  const [triggerInput, setTriggerInput] = useState('')
  const [nameInput, setNameInput] = useState('')
  const [urlTemplateInput, setUrlTemplateInput] = useState('')
  const [status, setStatus] = useState<CustomBangStatusState>({ tone: 'neutral', text: '' })

  const reloadCustomBangs = useCallback(async () => {
    setLoadError('')
    const result = await loadCustomSearchBangsDetailed()
    if (result.ok) {
      setRecords(result.records)
      setLoaded(true)
      setLoadError('')
      return
    }
    console.warn('[Curator] 读取自定义快捷搜索失败', result.error)
    setLoaded(false)
    setLoadError(result.error || '读取自定义快捷搜索失败，请重试。')
  }, [])

  useEffect(() => {
    let cancelled = false

    void loadCustomSearchBangsDetailed()
      .then((result) => {
        if (cancelled) {
          return
        }
        if (result.ok) {
          setRecords(result.records)
          setLoaded(true)
          setLoadError('')
        } else {
          console.warn('[Curator] 读取自定义快捷搜索失败', result.error)
          setLoaded(false)
          setLoadError(result.error || '读取自定义快捷搜索失败，请重试。')
        }
      })

    const storageOnChanged = typeof chrome !== 'undefined' ? chrome.storage?.onChanged : undefined
    if (!storageOnChanged) {
      return () => {
        cancelled = true
      }
    }

    const handleStorageChanged = (
      changes: Record<string, chrome.storage.StorageChange>,
      areaName: string
    ) => {
      if (areaName !== 'local' || !(CUSTOM_BANGS_STORAGE_KEY in changes) || cancelled) {
        return
      }
      setRecords(
        normalizeCustomSearchBangRecords(changes[CUSTOM_BANGS_STORAGE_KEY]?.newValue)
      )
      setLoaded(true)
      setLoadError('')
    }

    storageOnChanged.addListener(handleStorageChanged)
    return () => {
      cancelled = true
      storageOnChanged.removeListener(handleStorageChanged)
    }
  }, [])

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
      if (!loaded || Boolean(loadError) || saving) {
        return
      }

      const result = upsertCustomSearchBangRecord(records, {
        key: triggerInput,
        label: nameInput,
        urlTemplate: urlTemplateInput
      })

      if ('error' in result) {
        setStatus({ tone: 'error', text: result.error })
        return
      }

      setSaving(true)
      try {
        const saved = await saveCustomSearchBangs(result.records)
        setRecords(saved)
        setTriggerInput('')
        setNameInput('')
        setUrlTemplateInput('')
        setStatus({
          tone: 'success',
          text: result.overwritten
            ? `已更新 !${result.record.key}（${result.record.label}）。`
            : `已添加 !${result.record.key}（${result.record.label}）。`
        })
      } catch (error) {
        console.warn('[Curator] 保存自定义快捷搜索失败', error)
        setStatus({
          tone: 'error',
          text: formatActionError('保存自定义快捷搜索失败', error, '保存自定义快捷搜索失败，请重试。')
        })
      } finally {
        setSaving(false)
      }
    },
    [loadError, loaded, nameInput, records, saving, triggerInput, urlTemplateInput]
  )

  const handleDelete = useCallback(
    async (targetKey: string) => {
      if (!loaded || Boolean(loadError) || saving) {
        return
      }
      const nextRecords = removeCustomSearchBangRecord(records, targetKey)
      setSaving(true)
      try {
        const saved = await saveCustomSearchBangs(nextRecords)
        setRecords(saved)
        setStatus({ tone: 'success', text: `已删除 !${targetKey}。` })
      } catch (error) {
        console.warn('[Curator] 删除自定义快捷搜索失败', error)
        setStatus({
          tone: 'error',
          text: formatActionError('删除自定义快捷搜索失败', error, '删除自定义快捷搜索失败，请重试。')
        })
      } finally {
        setSaving(false)
      }
    },
    [loadError, loaded, records, saving]
  )

  const controlsDisabled = !loaded || Boolean(loadError) || saving

  return (
    <section className={SECTION_CLASS} aria-labelledby="settings-custom-bangs-title">
      <div className={HEADER_CLASS}>
        <div className="flex min-w-0 items-center gap-1.5">
          <Icon
            name="Search"
            size={13}
            className="shrink-0 text-ds-text-secondary"
            aria-hidden="true"
          />
          <h2 id="settings-custom-bangs-title" className={TITLE_CLASS}>
            自定义快捷搜索 (!bang)
          </h2>
        </div>
        <span className={COUNT_CLASS}>{`${records.length}/${MAX_CUSTOM_BANGS}`}</span>
      </div>

      <Surface className={CARD_CLASS} variant="plain">
        <form
          className="grid min-w-0 gap-2"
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
              placeholder="https://wiki.example.com/search?q={q}"
              value={urlTemplateInput}
              disabled={controlsDisabled}
              onChange={(event) => {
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

        <StatusMessage
          id="newtab-custom-bang-status"
          lines={1}
          tone={effectiveStatus.tone}
          className={STATUS_CLASS}
        >
          {effectiveStatus.text}
        </StatusMessage>

        {loadError ? (
          <div className="flex items-center justify-between gap-2 py-1.5 text-xs text-ds-danger-text">
            <span className="min-w-0 truncate">{loadError}</span>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              onClick={() => void reloadCustomBangs()}
            >
              重试
            </Button>
          </div>
        ) : !loaded ? (
          <p className="m-0 py-1.5 text-xs text-ds-text-secondary">正在读取自定义快捷搜索…</p>
        ) : records.length === 0 ? (
          <p className="m-0 py-1.5 text-xs text-ds-text-secondary">
            暂无自定义规则。添加后可在搜索栏输入 !触发词 关键词 直达搜索。
          </p>
        ) : (
          <ul className={LIST_CLASS} aria-label="已保存的自定义快捷搜索">
            {records.map((item) => (
              <li key={item.key} className={ROW_CLASS}>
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
                  disabled={controlsDisabled}
                  aria-label={`删除 !${item.key}`}
                  title={`删除 !${item.key}`}
                  onClick={() => void handleDelete(item.key)}
                  className={DELETE_BUTTON_CLASS}
                >
                  <Icon name="Trash2" size={14} aria-hidden="true" />
                </Button>
              </li>
            ))}
          </ul>
        )}

        <p className={BUILTIN_REF_CLASS} title={BUILTIN_REFERENCE_TITLE}>
          {BUILTIN_REFERENCE_LINE}
        </p>
      </Surface>
    </section>
  )
})
