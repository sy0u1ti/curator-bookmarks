import { useCallback, useEffect, useRef, useState } from 'react'
import { AiProviderCard } from '../../ui/ai/AiProviderCard'
import { Button } from '../../ui/base/Button.js'
import { StableLabel, StatusMessage } from '../../ui/base/StatusMessage.js'
import { Icon } from '../../ui/icons/Icon.js'
import { RollingNumber } from '../../ui/motion/RollingNumber'
import { STORAGE_KEYS } from '../../shared/constants.js'
import { formatBytes as size } from '../../shared/format.js'
import { requestStorageUsage } from '../../shared/messages.js'
import { ensureBackgroundReady, isBackgroundRuntimeError, openExtensionManager } from '../../shared/background-runtime.js'
import { cleanStorageCategory, type StorageCleanupCategory, type StorageUsage } from '../../shared/storage-maintenance.js'
import {
  AI_SETTINGS_BODY_CLASS,
  AI_SETTINGS_CARD_CLASS,
  AI_SETTINGS_HEADER_BORDERLESS_CLASS,
  AI_SETTINGS_HEADER_CLASS,
  AI_SETTINGS_SUBTITLE_CLASS,
  AI_SETTINGS_TITLE_CLASS
} from './ai-settings-card-classes.js'
import { BACKUP_CARD_COPY_CLASS, BACKUP_ROW_DETAIL_CLASS, BackupRow } from './BackupRow.js'
import {
  readOptionsSectionKey,
  readOptionsSectionKeyFromHash,
  subscribeToOptionsSectionChanges
} from '../options-section-store.js'
import { useOptionsFocusTargetRef } from './options-focus-target-store.js'
import {
  beginStorageRefresh,
  completeStorageRefresh,
  createInitialStorageRefreshState,
  deriveStorageRefreshFeedback,
  failStorageRefresh,
  hydratePersistedStorageRefreshTime,
  readPersistedStorageRefreshTime,
  settleStorageRefreshIdle,
  STORAGE_REFRESH_BUTTON_RESERVE,
  STORAGE_REFRESH_COPY,
  STORAGE_REFRESH_STATUS_RESERVE,
  writePersistedStorageRefreshTime,
  type StorageRefreshState
} from './storage-refresh-state.js'

const CLEAR_FULL_TEXT_FOCUS_TARGET_ID = 'storage-clear-full-text-button'

export interface StorageManagementConfirmationRequest {
  title: string
  copy: string
  confirmLabel: string
  cancelLabel: string
  tone: 'danger' | 'warning'
  finalFocusId: string
  signal?: AbortSignal
}

export interface StorageManagementProps {
  active?: boolean
  onRequestConfirmation: (options: StorageManagementConfirmationRequest) => Promise<boolean>
}

export function StorageManagement({ active = true, onRequestConfirmation }: StorageManagementProps) {
  const [usage, setUsage] = useState<StorageUsage | null>(null)
  const [busy, setBusy] = useState(true)
  const [status, setStatus] = useState('')
  const [failed, setFailed] = useState(false)
  const [needsReload, setNeedsReload] = useState(false)
  const [storageIssue, setStorageIssue] = useState('')
  const [refreshState, setRefreshState] = useState<StorageRefreshState>(() =>
    beginStorageRefresh(createInitialStorageRefreshState())
  )
  const generation = useRef(0)
  const persistedLoadRef = useRef<Promise<number | null> | null>(null)
  const pending = useRef(false)
  const activeRef = useRef(active)
  activeRef.current = active
  const confirmingFullText = useRef(false)
  const activeConfirmAbortRef = useRef<AbortController | null>(null)
  const clearFullTextButtonRef = useOptionsFocusTargetRef<HTMLButtonElement>(CLEAR_FULL_TEXT_FOCUS_TARGET_ID)
  const run = useCallback(async (
    category?: StorageCleanupCategory,
    options?: { authorizeBeforeClean?: () => boolean }
  ) => {
    if (pending.current) return
    pending.current = true
    const request = ++generation.current
    setBusy(true)
    setStatus('')
    setFailed(false)
    let refreshStarted = !category
    if (!category) {
      setRefreshState((current) => beginStorageRefresh(current))
    }
    let message = ''
    try {
      await ensureBackgroundReady()
      if (request !== generation.current) return
      if (category === 'full-text' && options?.authorizeBeforeClean?.() !== true) {
        return
      }
      message = category ? await cleanStorageCategory(category) : ''
      if (category === 'full-text' && request === generation.current) {
        setUsage((current) => (current ? { ...current, fullText: { count: 0, bytes: 0 } } : current))
      }
      if (category) {
        refreshStarted = true
        setRefreshState((current) => beginStorageRefresh(current))
      }
      const next = await requestStorageUsage()
      if (request !== generation.current) return
      const refreshedAt = Date.now()
      setUsage(next)
      setNeedsReload(false)
      setStatus(message)
      setRefreshState((current) => completeStorageRefresh(current, refreshedAt))
      void writePersistedStorageRefreshTime(refreshedAt)
    } catch (error) {
      if (request === generation.current) {
        const detail = error instanceof Error ? error.message : '请重试。'
        const outdated = isBackgroundRuntimeError(error) && error.code === 'background-outdated'
        setNeedsReload(outdated)
        if (category) {
          setFailed(true)
          setStatus(message ? `${message} 用量刷新失败：${detail}` : `用量读取或清理失败：${detail}`)
          if (refreshStarted) {
            setRefreshState((current) => settleStorageRefreshIdle(current))
          }
        } else if (outdated) {
          setFailed(true)
          setStatus(`用量读取或清理失败：${detail}`)
          setRefreshState((current) => settleStorageRefreshIdle(current))
        } else {
          const persistedAt = persistedLoadRef.current ? await persistedLoadRef.current : null
          if (request !== generation.current) return
          setFailed(false)
          setStatus('')
          setRefreshState((current) =>
            failStorageRefresh(hydratePersistedStorageRefreshTime(current, persistedAt))
          )
        }
      }
    } finally {
      if (request === generation.current) { pending.current = false; setBusy(false) }
    }
  }, [])
  useEffect(() => {
    if (!active && activeConfirmAbortRef.current) {
      activeConfirmAbortRef.current.abort()
      activeConfirmAbortRef.current = null
    }
  }, [active])
  useEffect(() => {
    let activeMount = true
    const persistedPromise = readPersistedStorageRefreshTime().then((persistedAt) => {
      if (activeMount && persistedAt !== null) {
        setRefreshState((current) => hydratePersistedStorageRefreshTime(current, persistedAt))
      }
      return persistedAt
    })
    persistedLoadRef.current = persistedPromise
    void run()
    void chrome.storage.local.get(STORAGE_KEYS.storageIssue).then((stored) => {
      if (!activeMount) return
      const issue = stored?.[STORAGE_KEYS.storageIssue] as { message?: string } | undefined
      setStorageIssue(String(issue?.message || ''))
    }).catch((error) => {
      console.warn('[Curator] 读取存储异常提示失败', error)
    })
    return () => {
      activeMount = false
      generation.current++
      pending.current = false
      if (activeConfirmAbortRef.current) {
        activeConfirmAbortRef.current.abort()
        activeConfirmAbortRef.current = null
      }
    }
  }, [run])
  const clean = (category: StorageCleanupCategory) => run(category)
  const isBackupSectionActive = () => {
    if (!activeRef.current) {
      return false
    }
    if (typeof window === 'undefined') {
      return true
    }
    return readOptionsSectionKey() === 'backup'
  }
  const handleClearFullText = async () => {
    if (
      pending.current ||
      confirmingFullText.current ||
      !usage?.fullText.count ||
      !isBackupSectionActive()
    ) {
      return
    }
    if (typeof onRequestConfirmation !== 'function') {
      console.warn('[Curator] 缺少本地正文清除确认回调，已阻止直接清除')
      setFailed(true)
      setStatus('无法打开清除确认对话框，已取消清除本地正文。')
      return
    }
    confirmingFullText.current = true
    const currentGeneration = generation.current
    const controller = new AbortController()
    activeConfirmAbortRef.current = controller
    let leftBackupSection = false
    const abortForRouteLeave = () => {
      leftBackupSection = true
      if (!controller.signal.aborted) {
        controller.abort()
      }
    }
    const handleSectionEvent = () => {
      if (!isBackupSectionActive()) {
        abortForRouteLeave()
      }
    }
    const handleHashChange = (event: HashChangeEvent) => {
      let nextHash = typeof window !== 'undefined' ? window.location.hash : ''
      if (typeof event.newURL === 'string' && event.newURL) {
        try {
          nextHash = new URL(event.newURL, window.location.href).hash
        } catch {
          nextHash = window.location.hash
        }
      }
      if (readOptionsSectionKeyFromHash(nextHash) !== 'backup' || !isBackupSectionActive()) {
        abortForRouteLeave()
      }
    }
    const unsubscribeSection = subscribeToOptionsSectionChanges(handleSectionEvent)
    if (typeof window !== 'undefined') {
      window.addEventListener('hashchange', handleHashChange)
      window.addEventListener('popstate', handleSectionEvent)
      window.addEventListener('pagehide', abortForRouteLeave)
    }
    let listenersDetached = false
    const detachRouteListeners = () => {
      if (listenersDetached) return
      listenersDetached = true
      unsubscribeSection()
      if (typeof window !== 'undefined') {
        window.removeEventListener('hashchange', handleHashChange)
        window.removeEventListener('popstate', handleSectionEvent)
        window.removeEventListener('pagehide', abortForRouteLeave)
      }
    }
    try {
      const confirmed = await onRequestConfirmation({
        title: '清除全部本地正文？',
        copy: '清除后将无法按正文内容进行全文搜索。原书签和已生成的摘要仍会保留；常规备份不包含完整正文，无法通过普通备份还原。',
        confirmLabel: '清除正文',
        cancelLabel: '取消',
        tone: 'danger',
        finalFocusId: CLEAR_FULL_TEXT_FOCUS_TARGET_ID,
        signal: controller.signal
      })
      if (
        !confirmed ||
        leftBackupSection ||
        controller.signal.aborted ||
        currentGeneration !== generation.current ||
        !isBackupSectionActive()
      ) {
        return
      }
      await run('full-text', {
        authorizeBeforeClean: () => {
          const authorized =
            !leftBackupSection &&
            !controller.signal.aborted &&
            isBackupSectionActive()
          detachRouteListeners()
          return authorized
        }
      })
    } finally {
      detachRouteListeners()
      if (activeConfirmAbortRef.current === controller) {
        activeConfirmAbortRef.current = null
      }
      confirmingFullText.current = false
    }
  }
  const summary = usage
    ? `配置与搜索索引约 ${size(usage.localBytes)}${usage.originBytes !== null ? `，站点存储约 ${size(usage.originBytes)}` : ''}`
    : busy ? '正在读取用量…' : '用量暂不可用'
  const refreshFeedback = deriveStorageRefreshFeedback(refreshState)
  const refreshButtonLabel = needsReload
    ? '扩展管理'
    : refreshState.status === 'refreshing'
      ? STORAGE_REFRESH_COPY.refreshing
      : STORAGE_REFRESH_COPY.buttonLabel

  const showSkeletonRows = !usage && busy && !failed && refreshState.status !== 'failed'

  return (
    <AiProviderCard
      as="section"
      id="settings-storage"
      aria-labelledby="storage-management-title"
      aria-busy={busy || undefined}
      className={AI_SETTINGS_CARD_CLASS}
      title={<h2 id="storage-management-title" className={AI_SETTINGS_TITLE_CLASS}>存储空间</h2>}
      description={
        <div className="grid min-w-0 gap-1">
          <StatusMessage className={AI_SETTINGS_SUBTITLE_CLASS} reserve={[summary]} tone={failed ? 'error' : 'neutral'}>
            {status || summary}
          </StatusMessage>
          <StatusMessage
            data-storage-refresh-status="true"
            className="m-0 text-xs leading-[1.5] tabular-nums text-ds-text-muted"
            reserve={STORAGE_REFRESH_STATUS_RESERVE}
            tone={refreshFeedback.tone}
          >
            {refreshFeedback.text}
          </StatusMessage>
        </div>
      }
      status={
        <Button size="sm" variant="secondary" aria-label={needsReload ? '打开扩展管理' : STORAGE_REFRESH_COPY.buttonLabel} disabled={busy}
          onClick={() => needsReload ? void openExtensionManager() : void run()}>
          <StableLabel reserve={STORAGE_REFRESH_BUTTON_RESERVE} text={refreshButtonLabel} />
        </Button>
      }
      headerClassName={usage || storageIssue || showSkeletonRows ? AI_SETTINGS_HEADER_CLASS : AI_SETTINGS_HEADER_BORDERLESS_CLASS}
      copyClassName={BACKUP_CARD_COPY_CLASS}
      iconName={false}
      bodyClassName={AI_SETTINGS_BODY_CLASS}
    >
      {storageIssue ? (
        <div role="alert" className="flex items-start gap-2.5 border-b border-ds-border-subtle bg-ds-warning-soft/50 px-5 py-3.5 text-[13px] leading-[1.55] text-ds-warning-text max-[760px]:px-4">
          <Icon name="AlertTriangle" size={15} aria-hidden="true" className="mt-0.5 shrink-0" />
          <p className="m-0 min-w-0 [overflow-wrap:anywhere]">{storageIssue}</p>
        </div>
      ) : null}
      {showSkeletonRows ? (
        <>
          <BackupRow
            title={<span aria-hidden="true" className="curator-skeleton-shimmer inline-block h-[1em] w-20 rounded-ds-xs bg-ds-surface-3 align-middle" />}
            detail={<p className={BACKUP_ROW_DETAIL_CLASS} aria-hidden="true"><span className="curator-skeleton-shimmer inline-block h-[1em] w-40 rounded-ds-xs bg-ds-surface-2 align-middle" /></p>}
          >
            <span aria-hidden="true" className="curator-skeleton-shimmer block h-8 w-14 rounded-ds-sm bg-ds-surface-2" />
          </BackupRow>
          <BackupRow
            title={<span aria-hidden="true" className="curator-skeleton-shimmer inline-block h-[1em] w-16 rounded-ds-xs bg-ds-surface-3 align-middle" />}
            detail={<p className={BACKUP_ROW_DETAIL_CLASS} aria-hidden="true"><span className="curator-skeleton-shimmer inline-block h-[1em] w-56 rounded-ds-xs bg-ds-surface-2 align-middle" /></p>}
          >
            <span aria-hidden="true" className="curator-skeleton-shimmer block h-8 w-14 rounded-ds-sm bg-ds-surface-2" />
          </BackupRow>
        </>
      ) : null}
      {usage ? <>
        {usage.sync?.profiles || usage.sync?.logLines ? <BackupRow title="同步数据"
          detail={<p className={`${BACKUP_ROW_DETAIL_CLASS} tabular-nums`}><RollingNumber text={usage.sync.profiles} /> 项配置 · <RollingNumber text={size(usage.sync.bytes)} numericValue={usage.sync.bytes} /> · 日志 <RollingNumber text={size(usage.sync.logBytes)} numericValue={usage.sync.logBytes} /></p>}>
          <Button size="sm" variant="secondary" disabled={busy || !usage.sync.logLines} aria-label="清除同步日志"
            onClick={() => void clean('sync-logs')}>清除日志</Button>
        </BackupRow> : null}
        <BackupRow title="自定义图标" detail={<p className={`${BACKUP_ROW_DETAIL_CLASS} tabular-nums`}><RollingNumber text={usage.icons.count} /> 张 · <RollingNumber text={size(usage.icons.bytes)} numericValue={usage.icons.bytes} />{usage.icons.unused ? <> · <RollingNumber text={usage.icons.unused} /> 张闲置</> : ''}</p>}>
          <Button size="sm" variant="secondary" disabled={busy || !usage.icons.unused} aria-label="清理闲置图标" onClick={() => void clean('icons')}>清理</Button>
        </BackupRow>
        {usage.missingIcons > 0 ? (
          <BackupRow title={`${usage.missingIcons} 张图标无法读取`} detail={<p className={BACKUP_ROW_DETAIL_CLASS}>已改用站点图标</p>}>
            <Button size="sm" variant="secondary" disabled={busy} aria-label="移除失效图标引用" onClick={() => void clean('missing-icons')}>移除引用</Button>
          </BackupRow>
        ) : null}
        <BackupRow title="本地正文" detail={<p className={`${BACKUP_ROW_DETAIL_CLASS} tabular-nums`}><RollingNumber text={usage.fullText.count} /> 份 · <RollingNumber text={size(usage.fullText.bytes)} numericValue={usage.fullText.bytes} /> · 清除后无法按正文检索</p>}>
          <Button ref={clearFullTextButtonRef} size="sm" variant="secondary" disabled={busy || !usage.fullText.count} aria-label="清除本地正文" onClick={() => void handleClearFullText()}>清除</Button>
        </BackupRow>
        {usage.autoBackups && (usage.autoBackups.count > 0 || usage.fullText.count > 0) ? (
          <BackupRow
            title="自动恢复点与无损压缩"
            detail={
              <p className={`${BACKUP_ROW_DETAIL_CLASS} tabular-nums`}>
                <RollingNumber text={usage.autoBackups.count} /> 份恢复点 · <RollingNumber text={size(usage.autoBackups.bytes)} numericValue={usage.autoBackups.bytes} />
                {usage.autoBackups.rawBytes > usage.autoBackups.bytes
                  ? <>（原约 <RollingNumber text={size(usage.autoBackups.rawBytes)} numericValue={usage.autoBackups.rawBytes} />，已 gzip 压缩）</>
                  : ''}
                {' · 无损压缩旧数据并清理孤儿正文'}
              </p>
            }
          >
            <Button size="sm" variant="secondary" disabled={busy} aria-label="无损压缩整理存储" onClick={() => void clean('compact')}>整理</Button>
          </BackupRow>
        ) : null}
      </> : null}
    </AiProviderCard>
  )
}
