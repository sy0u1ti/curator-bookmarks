import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react'
import {
  addRssFeedSubscription,
  loadRssFeedsState,
  mutateRssFeedsState,
  removeRssFeedSubscription,
  RSS_FEED_PRESETS,
  RSS_FEEDS_STORAGE_KEY,
  updateRssFeedAutomation,
  type RssFeedSubscription,
  type RssFeedsState
} from '../../shared/rss-feed.js'
import {
  buildRssFeedOriginPattern,
  runRssAutoInboxSync
} from '../../shared/rss-auto-inbox.js'
import { AiProviderCard } from '../../ui/ai/AiProviderCard'
import { Button } from '../../ui/base/Button'
import { Checkbox } from '../../ui/base/Checkbox'
import { Input } from '../../ui/base/Input'
import { StableLabel, StatusMessage } from '../../ui/base/StatusMessage'
import { SwitchControl } from '../../ui/base/Switch'
import { Icon } from '../../ui/icons/Icon'
import {
  AI_SETTINGS_CARD_CLASS,
  AI_SETTINGS_COPY_CLASS,
  AI_SETTINGS_HEADER_CLASS,
  AI_SETTINGS_SUBTITLE_CLASS,
  AI_SETTINGS_TITLE_CLASS
} from './ai-settings-card-classes.js'
import { refreshInboxReview } from './inbox-review-store.js'

const PRESET_CHIP_CLASS = [
  'inline-flex h-7 cursor-pointer items-center gap-1 rounded-full border border-ds-border-subtle bg-ds-surface-2 px-2.5 text-xs text-ds-text-secondary',
  'transition-colors duration-ds-fast ease-ds-standard hover:border-ds-border-hover hover:bg-ds-surface-3 hover:text-ds-text-primary',
  'focus-visible:outline-none focus-visible:border-ds-focus focus-visible:shadow-ds-focus disabled:pointer-events-none disabled:opacity-50'
].join(' ')

export function RssAutoInboxSection() {
  const [state, setState] = useState<RssFeedsState | null>(null)
  const [feedUrlInput, setFeedUrlInput] = useState('')
  const [keywordDrafts, setKeywordDrafts] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)
  const [syncing, setSyncing] = useState(false)
  const [statusMessage, setStatusMessage] = useState('')
  const [statusTone, setStatusTone] = useState<'neutral' | 'success' | 'warning' | 'error'>('neutral')

  const refreshState = useCallback(async () => {
    try {
      const loaded = await loadRssFeedsState()
      setState(loaded)
      setKeywordDrafts((prev) => {
        const next: Record<string, string> = {}
        for (const feed of loaded.feeds) {
          next[feed.id] = prev[feed.id] ?? (feed.keywordFilter || '')
        }
        return next
      })
    } catch (error) {
      setStatusTone('error')
      setStatusMessage(error instanceof Error ? error.message : '读取 RSS 订阅配置失败。')
    }
  }, [])

  useEffect(() => {
    void refreshState()
    if (typeof chrome === 'undefined' || !chrome.storage?.onChanged) return
    const handleStorage = (changes: Record<string, chrome.storage.StorageChange>, areaName: string) => {
      if (areaName === 'local' && Object.prototype.hasOwnProperty.call(changes, RSS_FEEDS_STORAGE_KEY)) {
        void refreshState()
      }
    }
    chrome.storage.onChanged.addListener(handleStorage)
    return () => chrome.storage.onChanged.removeListener(handleStorage)
  }, [refreshState])

  const feeds = state?.feeds ?? []
  const autoEnabledCount = useMemo(
    () => feeds.filter((feed) => feed.autoCaptureToInbox).length,
    [feeds]
  )

  const addFeed = async (input: { url: string; title?: string; siteUrl?: string }) => {
    const trimmed = input.url.trim()
    if (!trimmed || busy) return
    setBusy(true)
    setStatusMessage('')
    try {
      const outcome = await mutateRssFeedsState<ReturnType<typeof addRssFeedSubscription>>((current) => {
        const added = addRssFeedSubscription(current, {
          url: trimmed,
          title: input.title,
          siteUrl: input.siteUrl
        })
        if (!added.ok) {
          return { nextState: current, result: added, changed: false }
        }
        const enabled = updateRssFeedAutomation(added.state, added.feed.id, {
          autoCaptureToInbox: true
        })
        return { nextState: enabled.state, result: added, changed: true }
      })
      setState(outcome.state)
      const addOutcome = outcome.result
      if ('error' in addOutcome) {
        setStatusTone('error')
        setStatusMessage(addOutcome.error)
      } else {
        setFeedUrlInput('')
        setStatusTone('success')
        setStatusMessage(
          addOutcome.duplicate
            ? `已启用「${addOutcome.feed.title}」的自动收入待整理。`
            : `已添加「${addOutcome.feed.title}」并开启自动收入待整理。`
        )
      }
    } catch (error) {
      setStatusTone('error')
      setStatusMessage(error instanceof Error ? error.message : '添加 RSS 订阅失败。')
    } finally {
      setBusy(false)
    }
  }

  const handleSubmitAdd = (event: FormEvent) => {
    event.preventDefault()
    void addFeed({ url: feedUrlInput })
  }

  const handleUpdateAutomation = async (
    feed: RssFeedSubscription,
    patch: { autoCaptureToInbox?: boolean; keywordFilter?: string; autoAddToReadLater?: boolean }
  ) => {
    setBusy(true)
    try {
      const outcome = await mutateRssFeedsState((current) => {
        const updated = updateRssFeedAutomation(current, feed.id, patch)
        return { nextState: updated.state, result: updated.feed, changed: updated.changed }
      })
      setState(outcome.state)
    } catch (error) {
      setStatusTone('error')
      setStatusMessage(error instanceof Error ? error.message : '更新订阅自动化设置失败。')
    } finally {
      setBusy(false)
    }
  }

  const handleRemoveFeed = async (feed: RssFeedSubscription) => {
    setBusy(true)
    try {
      const outcome = await mutateRssFeedsState((current) => ({
        nextState: removeRssFeedSubscription(current, feed.id),
        result: null,
        changed: true
      }))
      setState(outcome.state)
      setStatusTone('neutral')
      setStatusMessage(`已移除订阅「${feed.title}」。`)
    } catch (error) {
      setStatusTone('error')
      setStatusMessage(error instanceof Error ? error.message : '移除订阅失败。')
    } finally {
      setBusy(false)
    }
  }

  const handleSyncNow = async (feedId?: string) => {
    if (syncing) return
    const targetFeeds = feedId
      ? feeds.filter((feed) => feed.id === feedId)
      : feeds.filter((feed) => feed.autoCaptureToInbox)
    if (targetFeeds.length === 0) {
      setStatusTone('warning')
      setStatusMessage('请先为至少一个 RSS 订阅开启「自动收入待整理」。')
      return
    }

    setSyncing(true)
    setStatusMessage('')
    try {
      // Request origin permissions synchronously inside user gesture before fetching.
      const origins = Array.from(
        new Set(targetFeeds.map((feed) => buildRssFeedOriginPattern(feed.url)).filter(Boolean))
      )
      if (origins.length > 0 && typeof chrome !== 'undefined' && typeof chrome.permissions?.request === 'function') {
        await new Promise<boolean>((resolve) => {
          chrome.permissions.request({ origins }, (granted) => {
            resolve(Boolean(!chrome.runtime?.lastError && granted))
          })
        })
      }

      const run = await runRssAutoInboxSync({ feedId, interactive: false })
      await refreshState()
      if (run.addedCount > 0) {
        void refreshInboxReview()
      }

      if (run.addedCount > 0) {
        setStatusTone('success')
        setStatusMessage(
          `已从 ${run.checkedFeeds} 个订阅源自动收入 ${run.addedCount} 篇新文章到待整理` +
            (run.skippedFilterCount > 0 ? `（按关键词过滤跳过 ${run.skippedFilterCount} 篇）` : '') +
            '。'
        )
      } else if (run.failedFeeds.length > 0) {
        setStatusTone('error')
        setStatusMessage(`拉取失败：${run.failedFeeds[0].title}（${run.failedFeeds[0].error}）`)
      } else if (run.skippedPermissionFeeds > 0) {
        setStatusTone('warning')
        setStatusMessage('未授予订阅源站点访问权限，已跳过拉取。可再次点击授权。')
      } else {
        setStatusTone('neutral')
        setStatusMessage(
          `已检查 ${run.checkedFeeds} 个订阅源，暂无新的匹配文章` +
            (run.skippedDuplicateCount > 0 ? `（已自动去重 ${run.skippedDuplicateCount} 篇）` : '') +
            '。'
        )
      }
    } catch (error) {
      setStatusTone('error')
      setStatusMessage(error instanceof Error ? error.message : '拉取 RSS 订阅失败，请重试。')
    } finally {
      setSyncing(false)
    }
  }

  return (
    <AiProviderCard
      as="section"
      id="settings-rss-auto-inbox"
      aria-labelledby="rss-auto-inbox-title"
      className={AI_SETTINGS_CARD_CLASS}
      headerClassName={AI_SETTINGS_HEADER_CLASS}
      copyClassName={AI_SETTINGS_COPY_CLASS}
      bodyClassName="px-6 pb-5 pt-2 max-[760px]:px-4 max-[760px]:pb-4"
      iconName="Rss"
      title={<h2 id="rss-auto-inbox-title" className={AI_SETTINGS_TITLE_CLASS}>RSS 自动收入待整理</h2>}
      description={
        <p className={AI_SETTINGS_SUBTITLE_CLASS}>
          订阅常看的博客或资讯源，新文章会按关键词自动去重并落进“待整理”收件箱；已授权的源还会定期在后台静默检查。
        </p>
      }
      status={
        <Button
          id="rss-auto-inbox-sync-now"
          type="button"
          size="sm"
          variant="primary"
          disabled={syncing || autoEnabledCount === 0}
          onClick={() => void handleSyncNow()}
        >
          <span className="t-icon-swap" data-state={syncing ? 'b' : 'a'}>
            <span className="t-icon" data-icon="a"><Icon name="RefreshCw" size={13} aria-hidden="true" /></span>
            <span className="t-icon" data-icon="b"><Icon name="LoaderCircle" size={13} className="animate-spin motion-reduce:animate-none" aria-hidden="true" /></span>
          </span>
          <StableLabel text={syncing ? '正在拉取…' : '立即拉取入库'} reserve={['正在拉取…', '立即拉取入库']} />
        </Button>
      }
    >
      <div className="@container/rss grid min-w-0 grid-cols-1 gap-3">
        <form className="grid grid-cols-1 items-center gap-2 @min-[360px]/rss:grid-cols-[minmax(0,1fr)_auto]" onSubmit={handleSubmitAdd}>
          <Input
            id="rss-auto-inbox-url-input"
            value={feedUrlInput}
            onChange={(event) => setFeedUrlInput(event.target.value)}
            placeholder="输入 RSS / Atom / JSON Feed 订阅地址，例如 https://hnrss.org/frontpage"
            aria-label="RSS 订阅地址"
            disabled={busy}
            className="min-w-0"
          />
          <Button type="submit" className="justify-self-end" size="sm" variant="secondary" disabled={busy || !feedUrlInput.trim()}>
            <Icon name="Plus" size={14} aria-hidden="true" />
            <span>添加订阅</span>
          </Button>
        </form>

        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-xs text-ds-text-muted">推荐源：</span>
          {RSS_FEED_PRESETS.slice(0, 5).map((preset) => {
            const alreadyAdded = feeds.some((feed) => feed.url === preset.url)
            return (
              <button
                key={preset.id}
                type="button"
                disabled={busy || alreadyAdded}
                className={PRESET_CHIP_CLASS}
                onClick={() => void addFeed({ url: preset.url, title: preset.title, siteUrl: preset.siteUrl })}
              >
                <Icon name={alreadyAdded ? 'Check' : 'Plus'} size={11} aria-hidden="true" />
                <span>{preset.title}</span>
              </button>
            )
          })}
        </div>

        <StatusMessage lines={1} tone={statusTone} className="text-xs">
          {statusMessage || '已开启的订阅源会按刷新周期在后台静默检查。'}
        </StatusMessage>

        {feeds.length === 0 ? (
          <div className="pt-1 text-xs leading-relaxed text-ds-text-muted">
            尚未添加任何 RSS 订阅源。添加后可为每个源单独设置关键词过滤，只把真正想看的新文章自动收进待整理。
          </div>
        ) : (
          <div className="grid min-w-0 grid-cols-1 divide-y divide-ds-border-subtle">
            {feeds.map((feed) => {
              const draftKeywords = keywordDrafts[feed.id] ?? (feed.keywordFilter || '')
              return (
                <div key={feed.id} className="grid min-w-0 grid-cols-1 gap-3 py-4 last:pb-0">
                  <div className="grid grid-cols-1 items-start gap-2 @min-[380px]/rss:grid-cols-[minmax(0,1fr)_auto]">
                    <div className="flex min-w-0 flex-1 items-start gap-3">
                      <div className="pt-0.5">
                        <SwitchControl
                          checked={Boolean(feed.autoCaptureToInbox)}
                          disabled={busy}
                          aria-label={`自动将「${feed.title}」收入待整理`}
                          onCheckedChange={(checked) =>
                            void handleUpdateAutomation(feed, { autoCaptureToInbox: Boolean(checked) })
                          }
                        />
                      </div>
                      <div className="grid min-w-0 flex-1 gap-0.5">
                        <span className="text-sm font-medium text-ds-text-primary [overflow-wrap:anywhere]">{feed.title}</span>
                        <span className="truncate font-mono text-[11px] text-ds-text-muted" title={feed.url}>{feed.url}</span>
                      </div>
                    </div>
                    <div className="flex items-center justify-self-end gap-1">
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        disabled={syncing || busy}
                        onClick={() => void handleSyncNow(feed.id)}
                      >
                        <Icon name="RefreshCw" size={13} aria-hidden="true" />
                        <span>拉取</span>
                      </Button>
                      <Button
                        type="button"
                        size="icon-sm"
                        variant="ghost"
                        disabled={busy}
                        title="移除订阅"
                        aria-label={`移除订阅 ${feed.title}`}
                        onClick={() => void handleRemoveFeed(feed)}
                      >
                        <Icon name="Trash2" size={13} aria-hidden="true" />
                      </Button>
                    </div>
                  </div>

                  <div className="grid min-w-0 grid-cols-1 items-center gap-3 @min-[500px]/rss:grid-cols-[minmax(0,1fr)_auto] @min-[500px]/rss:ps-11">
                    <div className="grid min-w-0 grid-cols-1 items-center gap-2 @min-[380px]/rss:grid-cols-[auto_minmax(0,1fr)]">
                      <label htmlFor={`rss-kw-${feed.id}`} className="shrink-0 text-xs text-ds-text-secondary">
                        关键词过滤
                      </label>
                      <Input
                        id={`rss-kw-${feed.id}`}
                        value={draftKeywords}
                        disabled={busy}
                        placeholder="留空收全部；多个关键词用逗号分隔，如 AI, Rust"
                        className="h-8 min-w-0 text-xs"
                        onChange={(event) =>
                          setKeywordDrafts((prev) => ({ ...prev, [feed.id]: event.target.value }))
                        }
                        onBlur={() => {
                          if (draftKeywords.trim() !== (feed.keywordFilter || '').trim()) {
                            void handleUpdateAutomation(feed, { keywordFilter: draftKeywords })
                          }
                        }}
                      />
                    </div>
                    <Checkbox
                      id={`rss-rl-${feed.id}`}
                      checked={Boolean(feed.autoAddToReadLater)}
                      disabled={busy}
                      label="同时加入稍后阅读"
                      onCheckedChange={(checked) =>
                        void handleUpdateAutomation(feed, { autoAddToReadLater: Boolean(checked) })
                      }
                    />
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </div>
    </AiProviderCard>
  )
}
