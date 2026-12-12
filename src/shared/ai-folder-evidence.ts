import { loadBookmarkTagIndexReadOnly, normalizeBookmarkTagRecord, normalizeTagTextList } from './bookmark-tags.js'
import { readCuratorRecordsById } from './repositories/curator-data-db.js'
import { normalizeContentSnapshotRecord } from './content-snapshot-search.js'
import { STORAGE_KEYS } from './constants.js'
import {
  buildContentSnapshotRecord, deleteContentSnapshotFullTexts, loadContentSnapshotIndex,
  getContentFullText, normalizeContentSnapshotSettings, readContentSnapshotFullText, writeContentSnapshotFullTexts,
  type ContentSnapshotRecord, type ContentSnapshotSettings, type ContentSnapshotSourceContext
} from './content-snapshots.js'
import { applyContentSnapshotRecordsDeltaInRepository, loadContentSnapshotIndexFromRepository } from './repositories/snapshot-repository.js'
import { isSafeHttpUrl } from './safe-url.js'
import { isAuthenticationEntryUrl, isExternallyCheckableUrl, isPublicNetworkAddress } from './sensitive-url.js'
import { getLocalStorage, withLocalStorageTransaction } from './storage.js'

export interface AiFolderMember {
  id: string
  parentId: string
  url: string
  title: string
}

export interface AiFolderEvidence extends AiFolderMember {
  excerpt: string
  topics: string[]
  missingOrigin?: string
}

interface FolderReadOptions {
  backgroundHtml?: (html: string, url: URL) => ContentSnapshotSourceContext | null
  readMissing?: boolean
  signal?: AbortSignal | null
  excludeUrl?: string
  onProgress?: (completed: number, total: number) => void
  onMissingOrigins?: (origins: string[]) => void
}

interface Capture {
  bookmark: AiFolderMember
  context: ContentSnapshotSourceContext
  previous?: ContentSnapshotRecord
}

const CONCURRENCY = 4
const BATCH_SIZE = 24
const MAX_RESPONSE_BYTES = 512 * 1024
const READ_TIMEOUT_MS = 6000
const EXCERPT_LIMIT = 320
const PRIVATE_PAGE = Symbol('private page')
const URL_TEXT = /(?:\b[a-z][\w+.-]{0,30}:\/\/|(?:mailto|tel|data|about|blob|javascript):|\/\/|www\.)[^\s<>"“”]+|\b(?:[\w-]+\.)+[a-z\d-]{2,}(?::\d+)?[/?#][^\s<>"“”]*|\b[\w.+-]+@[\w.-]+\.[a-z]{2,}/gi

export async function readUploadPolicy(): Promise<ContentSnapshotSettings> {
  let raw: unknown
  try {
    const key = STORAGE_KEYS.contentSnapshotSettings
    const stored = await getLocalStorage([key], { requireSnapshot: true })
    raw = stored[key]
    if (Object.hasOwn(stored, key)) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error()
      const fields = raw as Record<string, unknown>
      if (('version' in fields && fields.version !== 1) || ['enabled', 'saveFullText', 'localOnlyNoAiUpload']
        .some(field => field in fields && typeof fields[field] !== 'boolean')) throw new Error()
    }
  } catch {
    throw new Error('无法读取网页内容的隐私设置，已停止智能分类。请检查本地存储后重试。')
  }
  const settings = normalizeContentSnapshotSettings(raw)
  if (settings.localOnlyNoAiUpload) throw new Error('已开启仅本地保存，不能向 AI 发送网页内容。')
  return settings
}

export async function assertAiFolderUploadAllowed(includesFolderContext = false): Promise<void> {
  const policy = await readUploadPolicy()
  if (includesFolderContext && !policy.enabled) throw new Error('网页内容索引已关闭，已停止发送之前的目录资料。')
}

function untilAborted<T>(work: Promise<T>, signal?: AbortSignal | null): Promise<T> {
  if (!signal) return work
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason)
    signal.addEventListener('abort', abort, { once: true })
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort))
    if (signal.aborted) abort()
  })
}

function publicPage(value: string): URL | undefined {
  if (!isSafeHttpUrl(value) || !isExternallyCheckableUrl(value) || isAuthenticationEntryUrl(value)) return
  const url = new URL(value)
  const host = url.hostname.toLowerCase().replace(/\.$/, '')
  if ((!host.includes('.') && !host.includes(':')) || /(?:^|\.)(?:accounts?|auth|oauth2?|sso|login|signin|internal|intranet|corp)(?:\.|$)/i.test(host) ||
    /(?:\.(?:home|private|onion|invalid)|^r\.jina\.ai)$/.test(host)) return
  try {
    const route = decodeURIComponent(url.hash.slice(1)).replace(/^!/, '')
    if (route.startsWith('/') && !isExternallyCheckableUrl(url.origin + route)) return
    const privatePath = /(?:^|\/)(?:my[-_]?account|profile|settings|admin|webmail|dashboard|accounts?\.(?:aspx?|php|html?))(?:[/?#]|$)/i
    if (privatePath.test(decodeURIComponent(url.pathname)) || privatePath.test(route)) return
  } catch { return }
  return url
}

export function canIndexFolderMember(url: string): boolean { return Boolean(publicPage(url)) }

function cleanField(value: string | undefined, limit: number): string {
  return (value || '').slice(0, 8192).replace(URL_TEXT, ' ').replace(/[\u0000-\u001f\u007f\s]+/g, ' ').trim().slice(0, limit).trim()
}

function excerptOf(value: string | undefined, ...titles: string[]): string {
  const text = cleanField(value, EXCERPT_LIMIT)
  const key = text.toLowerCase()
  if (text.length < 64 && /^(?:欢迎(?:使用|访问|光临).*|welcome(?: to .*)?|首页|主页|home(?:page)?)[.!。！\s]*$/i.test(text)) return ''
  return titles.some(title => cleanField(title, EXCERPT_LIMIT).toLowerCase() === key) ? '' : text
}

function combineExcerpts(...parts: string[]): string {
  let result = ''
  for (const part of parts) {
    if (!part || result.includes(part)) continue
    result = part.startsWith(result) ? part : result + ' ' + part
    if (result.length >= EXCERPT_LIMIT) break
  }
  return result.slice(0, EXCERPT_LIMIT).trim()
}

function currentRecord<T extends { bookmarkId: string; url: string }>(record: T | undefined, member: AiFolderMember): T | undefined {
  return record?.bookmarkId === member.id && record.url === member.url ? record : undefined
}

function snapshotBodyOwners(records: Record<string, ContentSnapshotRecord>): Map<string, string> {
  const owners = new Map<string, string>()
  for (const record of Object.values(records)) {
    for (const ref of [record.snapshotId, record.fullTextRef]) {
      if (!ref) continue
      const owner = owners.get(ref)
      owners.set(ref, owner === undefined || owner === record.bookmarkId ? record.bookmarkId : '')
    }
  }
  return owners
}

function hasPrivateDestination(page: ContentSnapshotSourceContext): boolean {
  return [page.finalUrl, page.canonicalUrl].some(url => Boolean(url && !publicPage(url)))
}

function parsePage(raw: string, mime: string, url: URL): ContentSnapshotSourceContext | typeof PRIVATE_PAGE {
  const context: ContentSnapshotSourceContext = { finalUrl: url.href, source: 'html', extractionStatus: 'ok', contentType: mime }
  if (mime === 'text/plain') return { ...context, source: 'text', mainText: raw.trim() }

  const template = document.createElement('template')
  template.innerHTML = raw
  const root = template.content
  const title = root.querySelector('title')?.textContent?.trim() || ''
  if (root.querySelector('input[type="password" i],input[autocomplete="current-password" i]') ||
    /^(?:sign\s?in|log\s?in|登录|登入)(?:\s*[|:·–—-]|\s+(?:to|with)\b|$)/i.test(title)) return PRIVATE_PAGE
  const canonical = root.querySelector('link[rel~="canonical" i]')?.getAttribute('href')
  if (canonical) {
    context.canonicalUrl = new URL(canonical, url).href
    if (!publicPage(context.canonicalUrl)) return PRIVATE_PAGE
  }
  context.title = title
  context.description = root.querySelector('meta[name="description" i]')?.getAttribute('content') ||
    root.querySelector('meta[property="og:description" i]')?.getAttribute('content') || ''
  root.querySelectorAll('title,script,style,noscript,template,iframe,object,embed,svg,canvas,form,input,button,select,textarea,nav,header,footer,aside,[hidden],[aria-hidden="true"]').forEach(node => node.remove())
  const main = root.querySelector('article,main,[role="main"],.markdown-body') || root
  context.headings = Array.from(main.querySelectorAll('h1,h2,h3'), node => node.textContent || '').slice(0, 28)
  const all = (main.textContent || '').trim()
  const paragraphs = Array.from(main.querySelectorAll('p,li,pre,blockquote'), node => node.textContent).join(' ').trim()
  const headings = context.headings.join('').replace(/\s/g, '')
  context.mainText = paragraphs && paragraphs.length >= all.length * 0.65 ? paragraphs :
    all.replace(/\s/g, '') === headings ? '' : all
  return context
}

type PermissionChecks = Map<string, Promise<boolean | undefined>>

async function hasOrigin(origin: string, checks: PermissionChecks, signal: AbortSignal): Promise<boolean | undefined> {
  while (!signal.aborted) {
    let check = checks.get(origin)
    if (!check) {
      check = Promise.resolve().then(() => chrome.permissions.contains({ origins: [origin] })).catch(() => undefined)
      checks.set(origin, check)
    }
    const granted = await untilAborted(check, signal)
    if (check === checks.get(origin)) return granted
  }
  signal.throwIfAborted()
}

function enforcesAddressSpace(request: Request & { targetAddressSpace?: string }, recognized: boolean): boolean {
  if (request.targetAddressSpace !== undefined) return request.targetAddressSpace === 'public'
  if (!recognized) return false
  try {
    const invalid: RequestInit & { targetAddressSpace: string } = { targetAddressSpace: 'invalid-address-space' }
    new Request(request.url, invalid)
    return false
  } catch (error) { return error instanceof TypeError }
}

async function readPage(url: URL, checks: PermissionChecks, denied: Set<string>, signal: AbortSignal, backgroundHtml?: FolderReadOptions['backgroundHtml']): Promise<ContentSnapshotSourceContext | typeof PRIVATE_PAGE | undefined> {
  const controller = new AbortController()
  const stop = () => controller.abort()
  const timer = setTimeout(stop, READ_TIMEOUT_MS)
  signal?.addEventListener('abort', stop, { once: true })
  try {
    signal?.throwIfAborted()
    const target = new URL(url)
    target.hash = ''
    let addressSpaceRecognized = false
    const request: RequestInit & { targetAddressSpace: 'public' } = {
      method: 'GET', credentials: 'omit', redirect: 'error', cache: 'no-store',
      referrerPolicy: 'no-referrer', signal: controller.signal,
      get targetAddressSpace() { addressSpaceRecognized = true; return 'public' as const }
    }
    const bounded = new Request(target, request) as Request & { targetAddressSpace?: string }
    if (!enforcesAddressSpace(bounded, addressSpaceRecognized) && !isPublicNetworkAddress(target.hostname)) return
    const origin = url.origin + '/*'
    const granted = await hasOrigin(origin, checks, controller.signal)
    controller.signal.throwIfAborted()
    if (granted !== true) {
      if (granted === false) denied.add(origin)
      return
    }
    const response = await untilAborted(fetch(bounded, request), controller.signal)
    const mime = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() || ''
    const wrongPage = response.redirected || Boolean(response.url && response.url !== target.href)
    if (wrongPage || !response.ok || !['text/html', 'application/xhtml+xml', 'text/plain'].includes(mime) ||
      Number(response.headers.get('content-length')) > MAX_RESPONSE_BYTES || !response.body) {
      void response.body?.cancel().catch(() => {})
      return wrongPage ? PRIVATE_PAGE : undefined
    }
    const reader = response.body.getReader()
    const cancel = () => { void reader.cancel().catch(() => {}) }
    controller.signal.addEventListener('abort', cancel, { once: true })
    try {
      const decoder = new TextDecoder()
      const parts: string[] = []
      let bytes = 0
      while (true) {
        controller.signal.throwIfAborted()
        const { value, done } = await reader.read()
        if (done) break
        bytes += value.byteLength
        if (bytes > MAX_RESPONSE_BYTES) return
        parts.push(decoder.decode(value, { stream: true }))
      }
      controller.signal.throwIfAborted()
      const body = parts.join('') + decoder.decode()
      if (backgroundHtml && mime !== 'text/plain') {
        const parsed = backgroundHtml(body, url)
        return parsed && !hasPrivateDestination(parsed) ? parsed : PRIVATE_PAGE
      }
      return parsePage(body, mime, url)
    } finally {
      controller.signal.removeEventListener('abort', cancel)
      cancel()
      reader.releaseLock()
    }
  } catch {
    signal?.throwIfAborted()
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', stop)
    stop()
  }
}

async function saveCaptures(captures: Capture[], signal?: AbortSignal | null): Promise<void> {
  await withLocalStorageTransaction(async transaction => {
    signal?.throwIfAborted()
    const settings = await readUploadPolicy()
    if (!settings.enabled) return
    try {
      const current = await loadContentSnapshotIndexFromRepository(transaction)
      signal?.throwIfAborted()
      const entries = captures.flatMap(({ bookmark, context, previous }) => {
        const live = current.records[bookmark.id]
        if (live?.snapshotId !== previous?.snapshotId || live?.url !== previous?.url || live?.bookmarkId !== previous?.bookmarkId ||
          live?.summary !== previous?.summary || live?.hasFullText !== previous?.hasFullText ||
          live?.fullTextStorage !== previous?.fullTextStorage || live?.fullTextRef !== previous?.fullTextRef || live?.fullText !== previous?.fullText) return []
        const now = Math.max(Date.now(), (live?.extractedAt || 0) + 1)
        return [buildContentSnapshotRecord({ bookmark, context, settings, now })]
      })
      if (!entries.length) return
      const upserts = entries.map(entry => entry.record)
      const bodies = entries.flatMap(entry => entry.fullTextRecord ? [entry.fullTextRecord] : [])
      const previousRefs = new Set(Object.values(current.records).map(record => record.fullTextRef).filter(Boolean))
      try {
        await writeContentSnapshotFullTexts(bodies)
        signal?.throwIfAborted()
        const next = await applyContentSnapshotRecordsDeltaInRepository(current, { upserts }, transaction)
        const retained = new Set(Object.values(next.records).map(record => record.fullTextRef))
        const obsolete = upserts.flatMap(record => {
          const ref = current.records[record.bookmarkId]?.fullTextRef
          return ref && !retained.has(ref) ? [ref] : []
        })
        await deleteContentSnapshotFullTexts(obsolete).catch(() => {})
      } catch (error) {
        await deleteContentSnapshotFullTexts(bodies.map(body => body.snapshotId).filter(ref => !previousRefs.has(ref))).catch(() => {})
        throw error
      }
    } catch {
      signal?.throwIfAborted()
    }
  })
}

export async function loadAiFolderEvidence(bookmarks: readonly AiFolderMember[], options: FolderReadOptions = {}): Promise<AiFolderEvidence[]> {
  options.signal?.throwIfAborted()
  const controller = new AbortController()
  const abort = () => controller.abort(options.signal?.reason)
  const policyChanged = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
    if (area === 'local' && Object.hasOwn(changes, STORAGE_KEYS.contentSnapshotSettings)) {
      controller.abort(new Error('网页内容的隐私设置已更改，请重新开始智能分类。'))
    }
  }
  const checks: PermissionChecks = new Map()
  const invalidate = () => checks.clear()
  const storageEvents = globalThis.chrome?.storage?.onChanged
  const permissions = options.readMissing ? globalThis.chrome?.permissions : undefined
  try {
    options.signal?.addEventListener('abort', abort, { once: true })
    storageEvents?.addListener(policyChanged)
    permissions?.onAdded?.addListener(invalidate)
    permissions?.onRemoved?.addListener(invalidate)
    return await untilAborted(collectEvidence(bookmarks, options, controller.signal, checks), controller.signal)
  } finally {
    options.signal?.removeEventListener('abort', abort)
    storageEvents?.removeListener(policyChanged)
    permissions?.onAdded?.removeListener(invalidate)
    permissions?.onRemoved?.removeListener(invalidate)
  }
}

async function folderSourceRows(ids: string[]) {
  const stored = await getLocalStorage([STORAGE_KEYS.contentSnapshotIndex, STORAGE_KEYS.bookmarkTagIndex, STORAGE_KEYS.autoAnalyzeQueue], { requireSnapshot: true })
  const queue = stored[STORAGE_KEYS.autoAnalyzeQueue] as { entries?: Array<{ bookmarkId: string; url: string }> } | undefined
  const capturing = new Map<string, string>()
  if (Array.isArray(queue?.entries)) {
    for (const entry of queue.entries) if (entry?.bookmarkId && entry.url) capturing.set(entry.bookmarkId, entry.url)
  }
  async function select(key: string, store: 'bookmarkTags' | 'contentSnapshots') {
    const raw = stored[key] as { migratedTo?: string; records?: Record<string, unknown>; recordCount?: number; revision?: string; updatedAt?: number } | undefined
    if (raw?.migratedTo === 'indexedDB') return readCuratorRecordsById<unknown>(store, ids, raw)
    return ids.flatMap(id => {
      const row = raw?.records && Object.hasOwn(raw.records, id) ? raw.records[id] : null
      return row && typeof row === 'object' && 'bookmarkId' in row && row.bookmarkId === id ? [row] : []
    })
  }
  const [pages, labels] = await Promise.all([select(STORAGE_KEYS.contentSnapshotIndex, 'contentSnapshots'), select(STORAGE_KEYS.bookmarkTagIndex, 'bookmarkTags')])
  return [
    { records: Object.fromEntries(pages.map(normalizeContentSnapshotRecord).map(row => [row.bookmarkId, row])) },
    { records: Object.fromEntries(labels.map(raw => normalizeBookmarkTagRecord(raw)).flatMap(row => row ? [[row.bookmarkId, row]] : [])) },
    capturing
  ] as const
}

async function collectEvidence(bookmarks: readonly AiFolderMember[], { readMissing, excludeUrl, onProgress, onMissingOrigins, backgroundHtml }: FolderReadOptions, signal: AbortSignal, checks: PermissionChecks): Promise<AiFolderEvidence[]> {
  const initial = await readUploadPolicy()
  signal?.throwIfAborted()
  const total = bookmarks.length
  onProgress?.(0, total)
  if (!total) return []
  if (backgroundHtml && !initial.enabled) throw new Error('网页内容索引已关闭。')
  const [snapshots, tags, capturing] = backgroundHtml ? await folderSourceRows(bookmarks.map(member => member.id)) : await Promise.all([
    initial.enabled ? loadContentSnapshotIndex().catch(() => null) : null,
    loadBookmarkTagIndexReadOnly().catch(() => null)
  ])
  const coldReads = readMissing === true && (backgroundHtml ? initial.autoCaptureOnBookmarkCreate : typeof document !== 'undefined')
  const excluded = excludeUrl ? publicPage(excludeUrl)?.href : undefined
  const evidence = new Array<AiFolderEvidence | undefined>(total)
  const pending = new Map<string, Capture>()
  const denied = new Set<string>()
  let bodyOwners: Map<string, string> | undefined
  let checked = 0

  async function visit(index: number, policy: ContentSnapshotSettings) {
    const member = bookmarks[index]
    const { id, parentId, url, title } = member
    const page = publicPage(url)
    if (!id || !parentId || !page || page.href === excluded || ['__proto__', 'constructor', 'prototype'].includes(id)) return
    const previous = snapshots?.records[id]
    const snapshot = currentRecord(previous, member)
    if (snapshot && hasPrivateDestination(snapshot)) return
    const tag = currentRecord(tags?.records[id], member)
    const topics = normalizeTagTextList([...(tag?.manualTags || []), ...(tag?.topics || []), ...(tag?.tags || [])]
      .map(topic => cleanField(topic, 40)), 32, 40)
    const titles = [title, snapshot?.title || '', tag?.title || '']
    const storedPage = policy.enabled ? snapshot : undefined
    let mayFill = !snapshot?.hasFullText && !snapshot?.fullText && !snapshot?.fullTextRef
    let bodyExcerpt = ''
    if (storedPage && storedPage.extractionStatus !== 'failed') {
      let body = storedPage.fullText
      if (storedPage.fullTextStorage === 'idb' && storedPage.fullTextRef) {
        if (backgroundHtml) body = storedPage.fullTextRef === storedPage.snapshotId ? await getContentFullText(storedPage.fullTextRef, id).catch(() => '') : ''
        else {
          bodyOwners ??= snapshotBodyOwners(snapshots!.records)
          if (bodyOwners.get(storedPage.fullTextRef) === id) body = await readContentSnapshotFullText(storedPage.fullTextRef).catch(() => '')
        }
      }
      if (body) {
        bodyExcerpt = excerptOf(body, ...titles)
        if (!bodyExcerpt && titles.some(name => name && body!.trim().toLowerCase() === name.trim().toLowerCase())) mayFill = true
      }
    }
    let excerpt = combineExcerpts(bodyExcerpt, excerptOf(/^(?:failed|fallback)$/i.test(storedPage?.extractionStatus || '') ? '' : storedPage?.summary, ...titles),
      excerptOf(/^(?:failed|fallback)$/i.test(tag?.extraction.status || '') ? '' : tag?.summary, ...titles))
    signal?.throwIfAborted()
    if (!excerpt && coldReads && capturing?.get(id) !== url) {
      const context = await readPage(page, checks, denied, signal, backgroundHtml)
      signal?.throwIfAborted()
      if (context === PRIVATE_PAGE) return
      if (context) {
        const pageTitles = [title, context.title || '']
        bodyExcerpt = excerptOf(context.mainText, ...pageTitles)
        excerpt = combineExcerpts(bodyExcerpt, excerptOf(context.description, ...pageTitles))
        if (!backgroundHtml && excerpt && snapshots && policy.enabled && mayFill) {
          context.description = excerpt
          if (!bodyExcerpt || !initial.saveFullText || !policy.saveFullText) context.mainText = ''
          pending.set(id, { bookmark: member, context, previous })
        }
      }
    }
    const origin = page.origin + '/*'
    evidence[index] = { id, parentId, url, title, excerpt, topics, ...(backgroundHtml && !excerpt && denied.has(origin) ? { missingOrigin: origin } : {}) }
  }

  for (let start = 0; start < total; start += BATCH_SIZE) {
    const policy = start && coldReads ? await readUploadPolicy() : initial
    let next = start
    const end = Math.min(start + BATCH_SIZE, total)
    await Promise.all(Array.from({ length: Math.min(backgroundHtml ? 2 : CONCURRENCY, end - start) }, async () => {
      while (next < end) {
        signal?.throwIfAborted()
        await visit(next++, policy)
        signal?.throwIfAborted()
        onProgress?.(++checked, total)
      }
    }))
    if (pending.size) {
      await saveCaptures([...pending.values()], signal)
      pending.clear()
    }
  }
  const missing: string[] = []
  if (onMissingOrigins) {
    for (const origin of denied) if (await hasOrigin(origin, checks, signal) === false) missing.push(origin)
  }
  await assertAiFolderUploadAllowed()
  signal?.throwIfAborted()
  if (missing.length) onMissingOrigins?.(missing.sort())
  return evidence.filter((record): record is AiFolderEvidence => Boolean(record))
}
