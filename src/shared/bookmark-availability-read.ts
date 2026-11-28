import { STORAGE_KEYS } from './constants.js'
import { getLocalStorage } from './storage.js'

const pendingKey = STORAGE_KEYS.pendingAvailabilityResults
const reads = new WeakMap<object, string>()
let watch: { events: typeof chrome.storage.onChanged; documentId: string; revision: number; changed: (changes: Record<string, unknown>, area: string) => void } | null = null

function liveStamp(): string | null {
  try {
    if (!watch || watch.events !== globalThis.chrome?.storage?.onChanged || !watch.events.hasListener?.(watch.changed)) return null
    return watch.documentId + ':' + watch.revision
  } catch { return null }
}

function startRead(): string | null {
  const active = liveStamp()
  if (active) return active
  try { watch?.events.removeListener?.(watch.changed) } catch {}
  watch = null
  const events = globalThis.chrome?.storage?.onChanged
  if (!events?.addListener || !events.hasListener || !globalThis.crypto?.randomUUID) return null
  const current = { events, documentId: crypto.randomUUID(), revision: 0, changed(changes: Record<string, unknown>, area: string) {
    if (area === 'local' && Object.hasOwn(changes, pendingKey)) current.revision++
  } }
  try { events.addListener(current.changed) } catch { return null }
  watch = current
  return liveStamp()
}

export async function readAvailabilityEvidence() {
  const stamp = startRead()
  const stored = await getLocalStorage([STORAGE_KEYS.detectionHistory, pendingKey], { requireSnapshot: true })
  const pending = stored[pendingKey]
  if (stamp && liveStamp() === stamp && pending && typeof pending === 'object') reads.set(pending, stamp)
  return stored
}

export function observedPendingStamp(pending: unknown): string | null {
  const stamp = pending && typeof pending === 'object' ? reads.get(pending) : null
  return stamp && stamp === liveStamp() ? stamp : null
}

export function stillObserved(stamp: string | null): boolean {
  return Boolean(stamp && stamp === liveStamp())
}

export function retirePendingRead(): void {
  if (watch) watch.revision++
}
