import { observedPendingStamp, stillObserved } from './bookmark-availability-read.js'

type Row = Record<string, unknown>

interface DetectionRunRef {
  runId: string
  scopeKey: string
  scopeType: string
  completedAt: number | null
}

interface HistoryFailureReceipt extends DetectionRunRef { observation: string; newObservation: string | null }
interface PendingFailureReceipt { observation: string; checkId: string; readStamp: string | null }
export interface FailureReceipts {
  historyRun: HistoryFailureReceipt | null
  pendingReceipt: PendingFailureReceipt | null
}

export const asRow = (value: unknown): Row | null => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Row : null
const text = (value: unknown) => typeof value === 'string' ? value.trim() : ''

export function evidenceRows(value: unknown, field: 'results' | 'runs'): unknown[] {
  const list = Array.isArray(value) ? value : asRow(value)?.[field]
  return Array.isArray(list) ? list : []
}

export function sameCheckedBookmark(value: unknown, id: string, url: string): boolean {
  const row = asRow(value)
  return Boolean(id && url && text(row?.id) === id && text(row?.url) === url)
}

export function brokenStatus(value: unknown): 'failed' | 'broken' | null {
  const status = text(value).toLowerCase()
  return status === 'failed' || status === 'broken' ? status : null
}

function sourceOf(value: unknown): DetectionRunRef | null {
  const row = asRow(value), scope = asRow(row?.scope)
  if (row?.scope != null && typeof row.scope !== 'string' && !scope) return null
  const labels = [row?.runId, row?.scopeKey, scope?.key, scope?.folderId, scope?.type, scope?.mode]
  if (labels.some(field => field != null && typeof field !== 'string')) return null
  const folder = text(scope?.folderId)
  const scopeKeys = new Set([text(row?.scopeKey), text(row?.scope), text(scope?.key), folder ? 'folder:' + folder : ''].filter(Boolean))
  const scopeKey = [...scopeKeys][0] || ''
  const kinds = new Set([text(scope?.type), text(scope?.mode), scopeKey === 'all' ? 'all' : scopeKey.startsWith('folder:') ? 'folder' : ''].filter(Boolean))
  if (scopeKeys.size > 1 || scopeKey === 'folder:' || kinds.size > 1 || [...kinds].some(kind => kind !== 'folder' && kind !== 'all')) return null
  const timestamps = [row?.runCompletedAt, row?.completedAt].filter(time => time != null)
  if (timestamps.some(time => typeof time !== 'number' && !(typeof time === 'string' && /^\d+(?:\.\d+)?$/.test(time.trim())))) return null
  const times = timestamps.map(Number)
  if (new Set(times).size > 1 || times.some(time => !Number.isFinite(time) || time < 0)) return null
  const scopeType = [...kinds][0] || ''
  if (scopeType === 'all' && scopeKey && scopeKey !== 'all') return null
  return { runId: text(row?.runId), scopeKey: scopeKey || (scopeType === 'all' ? 'all' : ''), scopeType, completedAt: times[0] ?? null }
}

function fitsRun(claim: DetectionRunRef, run: DetectionRunRef): boolean {
  return (!claim.runId || claim.runId === run.runId) && (!claim.scopeKey || claim.scopeKey === run.scopeKey) &&
    (!claim.scopeType || claim.scopeType === run.scopeType) && (claim.completedAt === null || claim.completedAt === run.completedAt)
}

function combinedSource(row: unknown, envelope: unknown): DetectionRunRef | null {
  const item = sourceOf(row), group = sourceOf(envelope)
  if (!item || !group) return null
  const joined = { runId: item.runId || group.runId, scopeKey: item.scopeKey || group.scopeKey, scopeType: item.scopeType || group.scopeType,
    completedAt: item.completedAt ?? group.completedAt }
  return fitsRun(item, joined) && fitsRun(group, joined) ? joined : null
}

function uniqueRun(history: unknown, matches: (ref: DetectionRunRef) => boolean): Row | null {
  let found: Row | null = null
  for (const raw of evidenceRows(history, 'runs')) {
    const run = asRow(raw), ref = sourceOf(run)
    if (!run || !ref || !matches(ref)) continue
    if (found) return null
    found = run
  }
  return found
}

function storedSignature(value: unknown): string | null {
  try {
    return JSON.stringify(value, (_key, item: unknown) => {
      if (item === null || typeof item === 'string' || typeof item === 'boolean' ||
        (typeof item === 'number' && Number.isFinite(item)) || Array.isArray(item)) return item
      const record = asRow(item)
      if (!record) throw new TypeError('Invalid detection evidence')
      return Object.fromEntries(Object.keys(record).sort().map(key => [key, record[key]]))
    })
  } catch { return null }
}

const descriptiveFields = new Set(['id', 'url', 'title', 'path', 'runId', 'scope', 'scopeKey', 'completedAt', 'runCompletedAt'])

function httpStatus(value: unknown): number | null {
  if (typeof value === 'number') return Number.isInteger(value) && value >= 100 && value <= 599 ? value : null
  if (typeof value !== 'string') return null
  const digits = value.trim()
  return /^[1-5][0-9]{2}$/.test(digits) ? Number(digits) : null
}

function createHistoryAgreement(): (row: Row) => boolean {
  const codes = new Set<number>(), reasons = new Set<string>(), otherFields = new Map<string, string>()
  return row => {
    for (const [key, value] of Object.entries(row)) {
      if (descriptiveFields.has(key)) continue
      if (key === 'statusCode' || key === 'httpStatus') {
        const code = httpStatus(value)
        if (code === null) return false
        codes.add(code)
      } else if (key === 'reason' || key === 'error' || key === 'message') {
        if (value == null) continue
        if (typeof value !== 'string') return false
        const reason = value.trim()
        if (!reason) continue
        const literal = /^HTTP\s+([0-9]{3})$/i.exec(reason)
        if (literal) {
          const code = httpStatus(literal[1])
          if (code === null) return false
          codes.add(code)
        } else reasons.add(reason)
      } else {
        const signature = storedSignature(value)
        if (signature === null || (otherFields.has(key) && otherFields.get(key) !== signature)) return false
        otherFields.set(key, signature)
      }
    }
    return codes.size <= 1 && reasons.size <= 1
  }
}

interface HistoryObservation {
  entry: Row
  resultIndex: number
  newEntry: Row | null
  newIndex: number
  observation: string
  newObservation: string | null
}

function historyObservation(run: Row, id: string, url: string, accepts = createHistoryAgreement()): HistoryObservation | null {
  const ref = sourceOf(run)
  if (!ref || !Array.isArray(run.results) || (Object.hasOwn(run, 'newResults') && !Array.isArray(run.newResults)) ||
    (Object.hasOwn(run, 'recoveredResults') && !Array.isArray(run.recoveredResults)) || (Object.hasOwn(run, 'summary') && !asRow(run.summary))) return null
  const results = run.results, newResults = Array.isArray(run.newResults) ? run.newResults : [], recovered = Array.isArray(run.recoveredResults) ? run.recoveredResults : []
  for (const rows of [results, newResults, recovered]) {
    for (const value of rows) if (!text(asRow(value)?.id)) return null
  }
  const same = (row: unknown) => sameCheckedBookmark(row, id, url)
  if (recovered.some(same)) return null
  const resultIndex = results.findIndex(same), newIndex = newResults.findIndex(same)
  if (resultIndex < 0 || results.some((row, index) => index > resultIndex && same(row)) || newResults.some((row, index) => index > newIndex && same(row))) return null
  const entry = asRow(results[resultIndex])!, newEntry = newIndex >= 0 ? asRow(newResults[newIndex])! : null
  const source = sourceOf(entry), newSource = sourceOf(newEntry)
  if (!brokenStatus(entry.status) || !source || !fitsRun(source, ref) || !newSource || !fitsRun(newSource, ref)) return null
  if (!accepts(entry) || (newEntry && !accepts(newEntry))) return null
  const observation = storedSignature(entry), newObservation = newEntry && storedSignature(newEntry)
  if (!observation || (newEntry && !newObservation)) return null
  return { entry, resultIndex, newEntry, newIndex, observation, newObservation }
}

function locateRun(history: unknown, ref: DetectionRunRef): Row | null {
  if (!ref.runId && !(ref.completedAt && ref.completedAt > 0 && ref.scopeKey)) return null
  return uniqueRun(history, other => other.runId === ref.runId && other.scopeKey === ref.scopeKey && other.scopeType === ref.scopeType && other.completedAt === ref.completedAt)
}

export function confirmedHistoryFailure(history: unknown, receipt: HistoryFailureReceipt | null, id: string, url: string) {
  if (!receipt) return null
  const run = locateRun(history, receipt), found = run && historyObservation(run, id, url)
  return run && found && found.observation === receipt.observation && found.newObservation === receipt.newObservation ? { run, ...found } : null
}

function pendingSignature(entry: Row, pending: unknown): string | null {
  if (!combinedSource(entry, pending)) return null
  const header = Object.fromEntries(Object.entries(asRow(pending) || {}).filter(([key]) => key !== 'results'))
  return storedSignature([entry, header])
}

function distinctChecks(left: Row, right: Row): boolean {
  const leftId = text(left.checkId), rightId = text(right.checkId)
  if (leftId && rightId) return leftId !== rightId
  const leftTime = left.checkedAt, rightTime = right.checkedAt
  return typeof leftTime === 'number' && Number.isFinite(leftTime) && leftTime > 0 &&
    typeof rightTime === 'number' && Number.isFinite(rightTime) && rightTime > 0 && leftTime !== rightTime
}

function findPendingIndex(pending: unknown, id: string, url: string, checkId: string, signature: string): number {
  const rows = evidenceRows(pending, 'results')
  let found = -1
  for (const [index, value] of rows.entries()) {
    const row = asRow(value)
    if (!row || !sameCheckedBookmark(row, id, url)) continue
    if (checkId ? text(row.checkId) !== checkId : pendingSignature(row, pending) !== signature) continue
    if (found !== -1) return -1
    found = index
  }
  const entry = asRow(rows[found])
  if (!entry || !brokenStatus(entry.status) || pendingSignature(entry, pending) !== signature) return -1
  const ambiguous = rows.some((other, index) => index !== found && sameCheckedBookmark(other, id, url) && !distinctChecks(entry, asRow(other)!))
  return ambiguous ? -1 : found
}

export function confirmedPendingIndex(pending: unknown, receipt: PendingFailureReceipt | null, id: string, url: string): number {
  if (!receipt || (!receipt.checkId && !stillObserved(receipt.readStamp))) return -1
  return findPendingIndex(pending, id, url, receipt.checkId, receipt.observation)
}

interface BrokenMatch {
  entry: Row
  status: 'failed' | 'broken'
  source: 'history' | 'pending'
  history: Row | null
}

export function currentBrokenMatches(bookmarks: readonly { id: string; url?: string }[], history: unknown, pending: unknown): Map<string, BrokenMatch> {
  const urls = new Map(bookmarks.map(bookmark => [text(bookmark?.id), text(bookmark?.url)]))
  const matches = new Map<string, BrokenMatch>()
  let latest: Row | null = null
  for (const raw of evidenceRows(history, 'runs')) {
    const run = asRow(raw)
    if (run && (!latest || (Number(run.completedAt) || 0) > (Number(latest.completedAt) || 0))) latest = run
  }
  const matchId = (row: unknown) => {
    const id = text(asRow(row)?.id)
    return sameCheckedBookmark(row, id, urls.get(id) || '') ? id : ''
  }
  const recovered = new Set(Array.isArray(latest?.recoveredResults) ? latest.recoveredResults.map(matchId) : [])
  for (const raw of evidenceRows(latest, 'results')) {
    const entry = asRow(raw), id = matchId(entry), status = brokenStatus(entry?.status)
    if (entry && id && status && !recovered.has(id) && !matches.has(id)) matches.set(id, { entry, status, source: 'history', history: latest })
  }
  for (const raw of evidenceRows(pending, 'results')) {
    const entry = asRow(raw), id = matchId(entry), status = brokenStatus(entry?.status)
    const prior = matches.get(id)
    if (entry && id && status && prior?.source !== 'pending') matches.set(id, { entry, status, source: 'pending', history: null })
  }
  return matches
}

function capturePendingReceipt(entry: Row, pending: unknown, id: string, url: string): PendingFailureReceipt | null {
  const observation = pendingSignature(entry, pending), checkId = text(entry.checkId)
  if (!observation || findPendingIndex(pending, id, url, checkId, observation) < 0) return null
  const readStamp = observedPendingStamp(pending)
  const timed = [entry.checkedAt, entry.updatedAt].some(time => typeof time === 'number' && Number.isFinite(time) && time > 0)
  return checkId || (timed && readStamp) ? { observation, checkId, readStamp } : null
}

function pendingRunClaim(entry: Row, pending: unknown, history: unknown) {
  const hint = combinedSource(entry, pending)
  if (!hint) return null
  if (hint.runId || (hint.scopeKey && hint.completedAt && hint.completedAt > 0)) {
    const run = uniqueRun(history, ref => fitsRun(hint, ref))
    return run ? { run, mirrorCheckId: '' } : null
  }
  const runs = evidenceRows(history, 'runs'), checkId = text(entry.checkId)
  const run = runs.length === 1 && checkId ? asRow(runs[0]) : null
  const ref = sourceOf(run)
  return run && ref && fitsRun(hint, ref) ? { run, mirrorCheckId: checkId } : null
}

function captureHistoryReceipt(match: BrokenMatch, history: unknown, pending: unknown, id: string, url: string): HistoryFailureReceipt | null {
  const selected = match.source === 'pending' ? pendingRunClaim(match.entry, pending, history) : null
  const run = selected?.run ?? match.history, ref = sourceOf(run)
  if (!run || !ref || locateRun(history, ref) !== run) return null
  const accepts = createHistoryAgreement()
  const found = historyObservation(run, id, url, accepts)
  if (!found) return null
  if (match.source === 'pending') {
    for (const raw of evidenceRows(pending, 'results')) {
      const peer = asRow(raw)
      if (!peer || !sameCheckedBookmark(peer, id, url) || distinctChecks(match.entry, peer)) continue
      const claim = peer === match.entry ? selected : pendingRunClaim(peer, pending, history)
      if (!claim || claim.run !== run || !storedSignature(peer)) return null
      if (claim.mirrorCheckId && claim.mirrorCheckId !== text(found.entry.checkId) && claim.mirrorCheckId !== text(found.newEntry?.checkId)) return null
      if (!accepts(peer)) return null
    }
  }
  return { ...ref, observation: found.observation, newObservation: found.newObservation }
}

export function captureFailureReceipts(match: BrokenMatch, history: unknown, pending: unknown, id: string, url: string): FailureReceipts {
  return {
    pendingReceipt: match.source === 'pending' ? capturePendingReceipt(match.entry, pending, id, url) : null,
    historyRun: captureHistoryReceipt(match, history, pending, id, url)
  }
}
