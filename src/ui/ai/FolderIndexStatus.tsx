import { useEffect, useState } from 'react'
import type { GlobalFolderIndexStatus } from '../../shared/ai-folder-index-store.js'
import { Button } from '../base/Button'
import { MotionDisclosure } from '../motion/MotionDisclosure'
import { RollingNumber } from '../motion/RollingNumber'
import { TextSwap } from '../motion/TextSwap'
import { folderIndexStatusNote, observeFolderIndexStatus, type FolderIndexRecovery, type FolderRecoveryResult } from './folder-index-status-state.js'

const labels = { loading: '读取中', ready: '已就绪', preparing: '正在准备', 'awaiting-sync': '待核对', paused: '已暂停', unconfigured: '未配置', disabled: '已关闭', empty: '暂无书签', unavailable: '暂不可用' } as const
const results: Record<FolderRecoveryResult, string> = {
  granted: '已授权，后台将按当前设置补读。', denied: '未授权，可再次尝试。',
  failed: '授权未完成，请重试。', changed: '站点范围已更新，请重新查看。'
}

export function FolderIndexStatus({ allowRecovery }: { allowRecovery: boolean }) {
  const [status, setStatus] = useState<GlobalFolderIndexStatus | null>(null)
  const [recovery, setRecovery] = useState<FolderIndexRecovery | null>(null)
  const [requesting, setRequesting] = useState(false)
  const [result, setResult] = useState('')
  useEffect(() => observeFolderIndexStatus((next, action) => {
    setStatus(next); setRecovery(action)
  }, allowRecovery), [allowRecovery])
  const authorize = async () => {
    if (!allowRecovery || !recovery || requesting) return
    setRequesting(true); setResult('')
    const outcome = await recovery.request()
    setResult(results[outcome]); setRequesting(false)
  }
  const state = status?.state ?? 'loading', counts = status?.counts
  const [initialState] = useState(state)
  const [statusChanged, setStatusChanged] = useState(false)
  if (!statusChanged && state !== initialState) setStatusChanged(true)
  const note = status ? folderIndexStatusNote(status) : ''
  const [retainedCounts, setRetainedCounts] = useState<GlobalFolderIndexStatus['counts']>(null)
  if (counts && counts !== retainedCounts) setRetainedCounts(counts)
  const displayCounts = counts ?? retainedCounts
  const [retainedNote, setRetainedNote] = useState('')
  if (note && note !== retainedNote) setRetainedNote(note)
  const displayNote = note || retainedNote
  const recoveryOpen = Boolean(allowRecovery && recovery)
  const [retainedRecovery, setRetainedRecovery] = useState<{ siteCount: number; preparing: boolean } | null>(null)
  if (recoveryOpen && recovery && (recovery.siteCount !== retainedRecovery?.siteCount || (state === 'preparing') !== retainedRecovery?.preparing)) {
    setRetainedRecovery({ siteCount: recovery.siteCount, preparing: state === 'preparing' })
  }
  const displayRecovery = recoveryOpen && recovery
    ? { siteCount: recovery.siteCount, preparing: state === 'preparing' }
    : retainedRecovery
  const resultOpen = Boolean(allowRecovery && result)
  const [retainedResult, setRetainedResult] = useState('')
  if (resultOpen && result !== retainedResult) setRetainedResult(result)
  const displayResult = resultOpen ? result : retainedResult
  return (
    <section aria-label="全局后台索引" data-folder-index-status={state} className="grid min-w-0 text-sm text-ds-text-secondary">
      <div>
        <strong className="font-semibold text-ds-text-primary">全局后台索引</strong>
        {' · '}
        <span role="status"><TextSwap animate={statusChanged} text={labels[state]} /></span>
      </div>
      <MotionDisclosure open={Boolean(counts)}>
        {displayCounts && <div className="folder-index-disclosure-content pt-1">
          <dl className="m-0 flex flex-wrap gap-x-4 gap-y-1 tabular-nums">
            <div className="inline-flex items-baseline gap-1">
              <dt>已处理</dt>
              <dd className="m-0 font-semibold text-ds-text-primary">
                <RollingNumber text={displayCounts.processed} />/<RollingNumber text={displayCounts.total} />
              </dd>
            </div>
            <div className="inline-flex items-baseline gap-1">
              <dt>待处理</dt>
              <dd className="m-0 font-semibold text-ds-text-primary">
                <RollingNumber text={displayCounts.pending} />
              </dd>
            </div>
            <div className="inline-flex items-baseline gap-1">
              <dt>有正文或摘要</dt>
              <dd className="m-0 font-semibold text-ds-text-primary">
                {typeof displayCounts.withContent === 'number'
                  ? <RollingNumber text={displayCounts.withContent} />
                  : <TextSwap animate text="待核对" />}
              </dd>
            </div>
          </dl>
        </div>}
      </MotionDisclosure>
      <MotionDisclosure open={Boolean(note)}>
        {displayNote && <div className="folder-index-disclosure-content pt-1">
          <p className="m-0">{displayNote}</p>
        </div>}
      </MotionDisclosure>
      <MotionDisclosure open={recoveryOpen} className="-mx-1 -mb-1">
        {displayRecovery && <div className="folder-index-disclosure-content grid justify-items-start px-1 pt-1.5 pb-1">
          <Button type="button" size="sm" disabled={requesting} onClick={authorize}>
            <TextSwap
              animate={requesting}
              text={requesting
                ? '正在请求授权…'
                : '授权补读（' + (displayRecovery.preparing ? '已就绪目录：' : '') + displayRecovery.siteCount + ' 个站点）'}
            />
          </Button>
        </div>}
      </MotionDisclosure>
      <MotionDisclosure open={resultOpen}>
        {displayResult && <div className="folder-index-disclosure-content pt-1">
          <p className="m-0 text-xs" role="status">{displayResult}</p>
        </div>}
      </MotionDisclosure>
    </section>
  )
}
