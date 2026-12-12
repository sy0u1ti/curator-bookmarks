import { useEffect, useState } from 'react'
import type { GlobalFolderIndexStatus } from '../../shared/ai-folder-index-store.js'
import { Button } from '../base/Button'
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
  const note = status && folderIndexStatusNote(status)
  const metrics = counts && [
    ['已处理', counts.processed + '/' + counts.total],
    ['待处理', counts.pending], ['有正文或摘要', counts.withContent ?? '待核对']
  ] as const
  return (
    <section aria-label="全局后台索引" data-folder-index-status={state} className="grid min-w-0 gap-1 text-sm text-ds-text-secondary">
      <div><strong className="font-semibold text-ds-text-primary">全局后台索引</strong>{' · '}<span role="status">{labels[state]}</span></div>
      {metrics && <dl className="m-0 flex flex-wrap gap-x-4 gap-y-1 tabular-nums">
        {metrics.map(([label, value]) => <div key={label} className="inline-flex items-baseline gap-1">
          <dt>{label}</dt><dd className="m-0 font-semibold text-ds-text-primary">{value}</dd>
        </div>)}
      </dl>}
      {note && <p className="m-0">{note}</p>}
      {allowRecovery && recovery && <Button type="button" size="sm" className="justify-self-start" disabled={requesting} onClick={authorize}>
        {requesting ? '正在请求授权…' : '授权补读（' + (state === 'preparing' ? '已就绪目录：' : '') + recovery.siteCount + ' 个站点）'}
      </Button>}
      {allowRecovery && result && <p className="m-0 text-xs" role="status">{result}</p>}
    </section>
  )
}
