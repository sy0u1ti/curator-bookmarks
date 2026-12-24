import { STORAGE_KEYS } from '../shared/constants.js'
import { assertAiFolderUploadAllowed, loadAiFolderEvidence, type AiFolderMember } from '../shared/ai-folder-evidence.js'
import { changeFolderMembers, commitFolderJobs, folderIndexState, pendingFolderJobs, publishFolderProfiles, setFolderIndexPolicy, type FolderChanges } from '../shared/ai-folder-index-store.js'
import { loadContentSnapshotSettings } from '../shared/content-snapshot-search.js'
import { readFolderHtml } from './folder-html.js'

const ALARM = 'curator-folder-index-resume'
const SLICE = 8

/** @esbuild-test */
export async function runFolderIndexSlice(readMissing: boolean, signal: AbortSignal) {
  const jobs = await pendingFolderJobs(SLICE)
  if (jobs.length) {
    const data = await loadAiFolderEvidence(jobs.map(job => job.member), { readMissing, signal, backgroundHtml: readFolderHtml })
    signal.throwIfAborted()
    await commitFolderJobs(jobs, data)
  }
  signal.throwIfAborted()
  await publishFolderProfiles(4)
  return (await folderIndexState()).pending
}

function nativeMembers(nodes: chrome.bookmarks.BookmarkTreeNode[]) {
  const result: AiFolderMember[] = []
  const pending = nodes.slice().reverse()
  while (pending.length) {
    const node = pending.pop()!
    if (node.url && node.parentId) result.push({ id: node.id, parentId: node.parentId, url: node.url, title: node.title })
    else if (node.children) for (let index = node.children.length - 1; index >= 0; index--) pending.push(node.children[index])
  }
  return result
}

export function changedSourceIds(change: chrome.storage.StorageChange): string[] | null {
  type Marker = { changedBookmarkIds?: unknown; migratedTo?: string; records?: Record<string, unknown> } | undefined
  const before = change.oldValue as Marker, after = change.newValue as Marker
  if (after?.migratedTo === 'indexedDB' && Array.isArray(after.changedBookmarkIds) && after.changedBookmarkIds.every(id => typeof id === 'string' && id.length)) return after.changedBookmarkIds
  if (before?.migratedTo || after?.migratedTo) return null
  const previous = before?.records || {}, next = after?.records || {}
  return [...new Set([...Object.keys(previous), ...Object.keys(next)])].filter(id => {
    const old = previous[id], row = next[id]
    return !old || !row || JSON.stringify(old) !== JSON.stringify(row)
  })
}

export function installFolderIndexer(isConfigured: () => Promise<boolean>) {
  let timer: ReturnType<typeof setTimeout> | undefined, active: AbortController | undefined
  let updates = Promise.resolve(), enabled: Promise<boolean> | undefined, importing = false
  let failures = 0
  const allowed = () => enabled ??= Promise.all([isConfigured(), loadContentSnapshotSettings()])
    .then(async ([configured, policy]) => {
      const mode = !policy.enabled ? 'disabled' : policy.localOnlyNoAiUpload ? 'local-only' : !configured ? 'unconfigured' : 'active'
      await setFolderIndexPolicy({ mode, autoCapture: policy.autoCaptureOnBookmarkCreate })
      return mode === 'active'
    })
    .catch(error => { enabled = undefined; throw error })
  const alarm = (delay: number) => chrome.alarms.create(ALARM, { when: Date.now() + delay })
  const retry = async (error: unknown) => {
    console.warn('[Curator] 文件夹索引更新推迟', error instanceof Error ? error.name : 'storage-error')
    enabled = undefined
    void alarm(Math.min(3600000, 60000 * 2 ** Math.min(failures++, 6)))
    await setFolderIndexPolicy({ mode: 'retry' }).catch(() => {})
  }
  const schedule = () => {
    if (timer || active) return
    timer = setTimeout(() => { timer = undefined; void process().catch(retry) }, 350)
  }
  const process = async () => {
    if (active || !await allowed()) return
    const controller = new AbortController()
    active = controller
    try {
      await updates
      if (!(await folderIndexState()).pending) { await chrome.alarms.clear(ALARM); return }
      await alarm(60000)
      const policy = await loadContentSnapshotSettings()
      if (!policy.enabled || policy.localOnlyNoAiUpload) return
      const pending = await runFolderIndexSlice(policy.autoCaptureOnBookmarkCreate, controller.signal)
      failures = 0
      if (!pending) await chrome.alarms.clear(ALARM)
    } catch (error) { if (!controller.signal.aborted) throw error }
    finally { if (active === controller) active = undefined }
    if (await allowed() && (await folderIndexState()).pending) schedule()
  }
  const enqueue = (work: () => Promise<void>) => { updates = updates.then(work).catch(retry) }
  const reconcile = async (always = false) => {
    if (!await allowed()) return
    if (always || !(await folderIndexState()).initialized) {
      await changeFolderMembers({ replaceMembers: nativeMembers(await chrome.bookmarks.getTree()) })
    }
    if ((await folderIndexState()).pending) { await alarm(60000); schedule() }
  }
  const change = (get: () => FolderChanges | Promise<FolderChanges>) => {
    if (importing) return
    enqueue(async () => {
      if (!await allowed()) return
      const diff = await get()
      if (!Object.keys(diff).length) return
      await changeFolderMembers(diff)
      await alarm(60000); schedule()
    })
  }
  const refreshNode = (id: string) => change(async () => {
    const nodes = await chrome.bookmarks.get(id).catch(() => [])
    return nodes[0]?.url ? { upsert: nativeMembers(nodes) } : nodes.length ? {} : { removeIds: [id] }
  })
  chrome.bookmarks.onCreated.addListener((_id, node) => { if (node.url) change(() => ({ upsert: nativeMembers([node]) })) })
  chrome.bookmarks.onChanged.addListener(refreshNode)
  chrome.bookmarks.onMoved.addListener(refreshNode)
  chrome.bookmarks.onRemoved.addListener((id, info) => {
    if (!info.node?.url && !info.node?.children) { enqueue(() => reconcile(true)); return }
    change(() => ({ removeIds: info.node.url ? [id] : nativeMembers([info.node]).map(member => member.id) }))
  })
  chrome.bookmarks.onImportBegan?.addListener(() => { importing = true })
  chrome.bookmarks.onImportEnded?.addListener(() => { importing = false; enqueue(() => reconcile(true)) })
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return
    if (changes[STORAGE_KEYS.contentSnapshotSettings] || changes[STORAGE_KEYS.aiProviderSettings]) {
      active?.abort(); enabled = undefined
      enqueue(async () => {
        if (!await allowed()) { await chrome.alarms.clear(ALARM); return }
        await assertAiFolderUploadAllowed()
        if (changes[STORAGE_KEYS.contentSnapshotSettings]) await changeFolderMembers({ refreshAll: true })
        await reconcile()
      })
    }
    const sources = [changes[STORAGE_KEYS.contentSnapshotIndex], changes[STORAGE_KEYS.bookmarkTagIndex]].filter(Boolean)
    if (sources.length) change(() => {
      const ids = sources.map(changedSourceIds)
      if (ids.includes(null)) return { refreshAll: true }
      const refreshIds = [...new Set(ids.flatMap(list => list || []))]
      return refreshIds.length ? { refreshIds } : {}
    })
  })
  const permissionsChanged = (permissions: chrome.permissions.Permissions) => {
    if (!permissions.origins?.length) return
    active?.abort()
    const origins = permissions.origins
    change(() => origins.every(origin => /^https?:\/\/[^*/]+\/\*$/.test(origin))
      ? { refreshOrigins: origins.map(origin => new URL(origin).origin) } : { refreshAll: true })
  }
  chrome.permissions?.onAdded?.addListener(permissionsChanged)
  chrome.permissions?.onRemoved?.addListener(permissionsChanged)
  chrome.alarms.onAlarm.addListener(({ name }) => { if (name === ALARM) enqueue(() => reconcile()) })
  chrome.runtime.onStartup.addListener(() => enqueue(() => reconcile(true)))
  chrome.runtime.onInstalled.addListener(() => enqueue(() => reconcile()))
  enqueue(() => reconcile())
}
