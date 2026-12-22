import {
  AVAILABILITY_CONCURRENCY,
  NAVIGATION_RETRY_TIMEOUT_MS,
  NAVIGATION_TIMEOUT_MS
} from '../shared-options/constants.js'
import { AVAILABILITY_NAVIGATION_CONCURRENCY_LIMIT } from '../../shared/messages.js'
import { FETCH_TIMEOUT_MS } from './classifier.js'

export type AvailabilitySpeedProfileName = 'balanced'
export type AvailabilityRunnerUserSettings = Partial<Pick<
  AvailabilitySpeedProfile,
  'concurrency' | 'navigationTimeoutMs'
>>

export interface AvailabilitySpeedProfile {
  name: AvailabilitySpeedProfileName
  label: string
  concurrency: number
  domainConcurrency: number
  navigationTimeoutMs: number
  retryNavigationTimeoutMs: number
  probeTimeoutMs: number
  timeoutCooldownMs: number
  throttleCooldownMs: number
  maxCooldownMs: number
  pollIntervalMs: number
}

export interface AvailabilityRunOutcome {
  kind?: 'success' | 'timeout' | 'throttle' | 'http' | 'network' | 'unknown'
  statusCode?: number
  errorCode?: string
  detail?: string
  timedOut?: boolean
  retryAfterMs?: number
}

export interface AvailabilityTimeoutPolicy {
  navigationTimeoutMs: number
  retryNavigationTimeoutMs: number
  probeTimeoutMs: number
}

export interface AvailabilityRunnerSnapshot extends AvailabilityTimeoutPolicy {
  profileName: AvailabilitySpeedProfileName
  profileLabel: string
  concurrency: number
  domainConcurrency: number
  activeCount: number
  slowedDomainCount: number
  lastSlowdownReason: string
}

interface DomainRunState {
  activeCount: number
  cooldownUntil: number
  timeoutSignals: number
  throttleSignals: number
  lastSlowdownReason: string
}

interface AvailabilityRunLease {
  release: () => void
}

export type AvailabilityRunnerWait = (
  ms: number,
  signal?: AbortSignal | null
) => Promise<void>

export interface AvailabilityCooldownWaitOptions {
  signal?: AbortSignal | null
  shouldContinue?: () => boolean | Promise<boolean>
  wait?: AvailabilityRunnerWait
  onWait?: (snapshot: AvailabilityRunnerSnapshot) => void
}

export interface AvailabilityRunScheduler {
  getProfile: () => AvailabilitySpeedProfile
  getConcurrency: () => number
  getTimeoutPolicy: (_url?: unknown) => AvailabilityTimeoutPolicy
  getCooldownDelay: (url: unknown) => number
  getDeferralDelay: (url: unknown) => number
  getAcquireDelay: (url: unknown) => number
  tryAcquire: (url: unknown) => AvailabilityRunLease | null
  recordOutcome: (url: unknown, outcome?: AvailabilityRunOutcome | null) => void
  waitForCooldown: (
    url: unknown,
    options?: AvailabilityCooldownWaitOptions
  ) => Promise<boolean>
  getSnapshot: () => AvailabilityRunnerSnapshot
}

export interface AvailabilityRunSchedulerOptions {
  profile?: Partial<AvailabilitySpeedProfile> | AvailabilitySpeedProfileName
  now?: () => number
}

export interface AvailabilityQueueOptions<TItem> {
  items: TItem[]
  scheduler: AvailabilityRunScheduler
  getUrl: (item: TItem) => unknown
  processItem: (
    item: TItem,
    context: { index: number; scheduler: AvailabilityRunScheduler }
  ) => Promise<void> | void
  shouldContinue?: () => boolean | Promise<boolean>
  shouldSkip?: (item: TItem) => boolean
  wait?: AvailabilityRunnerWait
  signal?: AbortSignal | null
  onFatalError?: (error: unknown) => void
  onDeferred?: (item: TItem, context: { index: number; retryAfterMs: number }) => Promise<void> | void
  onWait?: (snapshot: AvailabilityRunnerSnapshot) => void
  onItemSettled?: (item: TItem, index: number) => void
}

const BALANCED_PROFILE: AvailabilitySpeedProfile = {
  name: 'balanced',
  label: '平衡模式',
  concurrency: AVAILABILITY_CONCURRENCY,
  domainConcurrency: 1,
  navigationTimeoutMs: NAVIGATION_TIMEOUT_MS,
  retryNavigationTimeoutMs: NAVIGATION_RETRY_TIMEOUT_MS,
  probeTimeoutMs: FETCH_TIMEOUT_MS,
  timeoutCooldownMs: 3500,
  throttleCooldownMs: 8000,
  maxCooldownMs: 15000,
  pollIntervalMs: 250
}

const AVAILABILITY_SPEED_PROFILES: Record<AvailabilitySpeedProfileName, AvailabilitySpeedProfile> = {
  balanced: BALANCED_PROFILE
}

export function getDefaultAvailabilityRunnerUserSettings(): Required<AvailabilityRunnerUserSettings> {
  return {
    concurrency: BALANCED_PROFILE.concurrency,
    navigationTimeoutMs: BALANCED_PROFILE.navigationTimeoutMs
  }
}

export function normalizeAvailabilityRunnerUserSettings(
  value: unknown
): Required<AvailabilityRunnerUserSettings> {
  const source = value && typeof value === 'object'
    ? value as AvailabilityRunnerUserSettings
    : {}

  return {
    concurrency: clampInteger(
      source.concurrency,
      1,
      AVAILABILITY_NAVIGATION_CONCURRENCY_LIMIT,
      BALANCED_PROFILE.concurrency
    ),
    navigationTimeoutMs: clampInteger(
      source.navigationTimeoutMs,
      5000,
      120000,
      BALANCED_PROFILE.navigationTimeoutMs
    )
  }
}

export function buildAvailabilityProfileFromUserSettings(
  value: unknown
): AvailabilitySpeedProfile {
  const settings = normalizeAvailabilityRunnerUserSettings(value)
  const retryNavigationTimeoutMs = Math.max(
    settings.navigationTimeoutMs,
    Math.round(settings.navigationTimeoutMs * 1.5)
  )
  const probeTimeoutMs = Math.max(
    5000,
    Math.min(FETCH_TIMEOUT_MS, settings.navigationTimeoutMs)
  )

  return normalizeAvailabilitySpeedProfile({
    concurrency: settings.concurrency,
    navigationTimeoutMs: settings.navigationTimeoutMs,
    retryNavigationTimeoutMs,
    probeTimeoutMs
  })
}

function normalizeAvailabilitySpeedProfile(
  profile: Partial<AvailabilitySpeedProfile> | AvailabilitySpeedProfileName = 'balanced'
): AvailabilitySpeedProfile {
  const source = typeof profile === 'string'
    ? AVAILABILITY_SPEED_PROFILES[profile] || BALANCED_PROFILE
    : { ...BALANCED_PROFILE, ...profile }

  return {
    name: source.name === 'balanced' ? source.name : 'balanced',
    label: String(source.label || BALANCED_PROFILE.label),
    concurrency: clampInteger(
      source.concurrency,
      1,
      AVAILABILITY_NAVIGATION_CONCURRENCY_LIMIT,
      BALANCED_PROFILE.concurrency
    ),
    domainConcurrency: clampInteger(source.domainConcurrency, 1, 3, BALANCED_PROFILE.domainConcurrency),
    navigationTimeoutMs: clampInteger(source.navigationTimeoutMs, 5000, 120000, BALANCED_PROFILE.navigationTimeoutMs),
    retryNavigationTimeoutMs: clampInteger(
      source.retryNavigationTimeoutMs,
      5000,
      120000,
      BALANCED_PROFILE.retryNavigationTimeoutMs
    ),
    probeTimeoutMs: clampInteger(source.probeTimeoutMs, 5000, 120000, BALANCED_PROFILE.probeTimeoutMs),
    timeoutCooldownMs: clampInteger(source.timeoutCooldownMs, 0, 60000, BALANCED_PROFILE.timeoutCooldownMs),
    throttleCooldownMs: clampInteger(source.throttleCooldownMs, 0, 120000, BALANCED_PROFILE.throttleCooldownMs),
    maxCooldownMs: clampInteger(source.maxCooldownMs, 0, 180000, BALANCED_PROFILE.maxCooldownMs),
    pollIntervalMs: clampInteger(source.pollIntervalMs, 25, 1000, BALANCED_PROFILE.pollIntervalMs)
  }
}

export function createAvailabilityRunScheduler(
  options: AvailabilityRunSchedulerOptions = {}
): AvailabilityRunScheduler {
  const profile = normalizeAvailabilitySpeedProfile(options.profile)
  const now = typeof options.now === 'function' ? options.now : () => Date.now()
  const domainStates = new Map<string, DomainRunState>()
  const slowedStates = new Set<DomainRunState>()
  let activeCount = 0
  let lastSlowdownReason = ''

  function getOrCreateDomainState(url: unknown): DomainRunState {
    const domain = getAvailabilityDomainKey(url)
    let state = domainStates.get(domain)

    if (!state) {
      state = {
        activeCount: 0,
        cooldownUntil: 0,
        timeoutSignals: 0,
        throttleSignals: 0,
        lastSlowdownReason: ''
      }
      domainStates.set(domain, state)
    }

    return state
  }

  function getAcquireDelay(url: unknown): number {
    const state = getOrCreateDomainState(url)
    if (activeCount >= profile.concurrency || state.activeCount >= profile.domainConcurrency) {
      return profile.pollIntervalMs
    }

    return getCooldownDelay(url)
  }

  function getCooldownDelay(url: unknown): number {
    const state = getOrCreateDomainState(url)
    return Math.max(0, state.cooldownUntil - now())
  }

  function tryAcquire(url: unknown): AvailabilityRunLease | null {
    const state = getOrCreateDomainState(url)
    if (activeCount >= profile.concurrency || state.activeCount >= profile.domainConcurrency || state.cooldownUntil > now()) {
      return null
    }

    activeCount += 1
    state.activeCount += 1
    let released = false

    return {
      release() {
        if (released) {
          return
        }

        released = true
        activeCount = Math.max(0, activeCount - 1)
        state.activeCount = Math.max(0, state.activeCount - 1)
      }
    }
  }

  function recordOutcome(url: unknown, outcome: AvailabilityRunOutcome | null = {}): void {
    const state = getOrCreateDomainState(url)
    const normalized = normalizeAvailabilityRunOutcome(outcome)

    if (normalized.kind === 'throttle') {
      state.throttleSignals += 1
      state.timeoutSignals = Math.max(0, state.timeoutSignals - 1)
      state.lastSlowdownReason = 'HTTP ' + (normalized.statusCode || 429)
      lastSlowdownReason = state.lastSlowdownReason
      const retryAfterMs = Number(normalized.retryAfterMs)
      const cooldown = Number.isFinite(retryAfterMs) && retryAfterMs >= 0 ? Math.min(retryAfterMs, 86400000)
        : getCooldownMs(profile.throttleCooldownMs, state.throttleSignals, profile.maxCooldownMs)
      state.cooldownUntil = Math.max(state.cooldownUntil, now() + cooldown)
      slowedStates.add(state)
      return
    }

    if (normalized.kind === 'timeout') {
      state.timeoutSignals += 1
      state.throttleSignals = Math.max(0, state.throttleSignals - 1)
      state.lastSlowdownReason = '超时'
      lastSlowdownReason = '超时'
      slowedStates.add(state)
      state.cooldownUntil = Math.max(
        state.cooldownUntil,
        now() + getCooldownMs(profile.timeoutCooldownMs, state.timeoutSignals, profile.maxCooldownMs)
      )
      return
    }

    if (normalized.kind === 'success') {
      state.timeoutSignals = Math.max(0, state.timeoutSignals - 1)
      state.throttleSignals = 0
      if (!state.timeoutSignals && !state.throttleSignals && state.cooldownUntil <= now()) {
        state.lastSlowdownReason = ''
      }
    }
  }

  function getSnapshot(): AvailabilityRunnerSnapshot {
    const timestamp = now()
    let latestReason = ''
    for (const state of slowedStates) {
      if (state.cooldownUntil <= timestamp && state.throttleSignals < 2) slowedStates.delete(state)
      else latestReason = state.lastSlowdownReason || latestReason
    }
    return {
      profileName: profile.name, profileLabel: profile.label,
      concurrency: profile.concurrency, domainConcurrency: profile.domainConcurrency,
      navigationTimeoutMs: profile.navigationTimeoutMs, retryNavigationTimeoutMs: profile.retryNavigationTimeoutMs,
      probeTimeoutMs: profile.probeTimeoutMs, activeCount, slowedDomainCount: slowedStates.size,
      lastSlowdownReason: latestReason || lastSlowdownReason
    }
  }

  function getDeferralDelay(url: unknown): number {
    const state = getOrCreateDomainState(url)
    const delay = Math.max(0, state.cooldownUntil - now())
    // Long server waits or repeated throttling are deferred, never called dead links.
    return delay > profile.maxCooldownMs || state.throttleSignals >= 2
      ? Math.max(delay, profile.throttleCooldownMs) : 0
  }

  async function waitForCooldown(
    url: unknown,
    {
      signal = null,
      shouldContinue,
      wait = waitForAvailabilityRunnerDelay,
      onWait
    }: AvailabilityCooldownWaitOptions = {}
  ): Promise<boolean> {
    while (true) {
      if (signal?.aborted) {
        return false
      }
      if (shouldContinue && !(await shouldContinue())) {
        return false
      }

      const delayMs = getCooldownDelay(url)
      if (delayMs <= 0) {
        return true
      }

      onWait?.(getSnapshot())
      try {
        await wait(delayMs, signal)
      } catch (error) {
        if (signal?.aborted || isAbortError(error)) {
          return false
        }
        throw error
      }
    }
  }

  return {
    getProfile: () => profile,
    getConcurrency: () => profile.concurrency,
    getTimeoutPolicy: () => ({
      navigationTimeoutMs: profile.navigationTimeoutMs,
      retryNavigationTimeoutMs: profile.retryNavigationTimeoutMs,
      probeTimeoutMs: profile.probeTimeoutMs
    }),
    getCooldownDelay,
    getDeferralDelay,
    getAcquireDelay,
    tryAcquire,
    recordOutcome,
    waitForCooldown,
    getSnapshot
  }
}

export async function runAvailabilityQueue<TItem>({
  items, scheduler, getUrl, processItem, shouldContinue, shouldSkip,
  wait = waitForAvailabilityRunnerDelay, signal = null, onFatalError, onDeferred, onWait, onItemSettled
}: AvailabilityQueueOptions<TItem>): Promise<void> {
  type Entry = { item: TItem; index: number; url: unknown }
  type Bucket = { entries: Entry[]; next: number; order: number; lastDispatchedSeq: number }
  const domains = new Map<string, Bucket>()
  let bucketOrder = 0
  items.forEach((item, index) => {
    const url = getUrl(item)
    const key = getAvailabilityDomainKey(url)
    let bucket = domains.get(key)
    if (!bucket) {
      bucket = { entries: [], next: 0, order: bucketOrder++, lastDispatchedSeq: -1 }
      domains.set(key, bucket)
    }
    bucket.entries.push({ item, index, url })
  })

  // Longest-Processing-Time-First (LPT) binary max-heap inspired by Scrapy /
  // Crawlee domain schedulers: always pack domains with the most remaining URLs
  // early so heavy rate-limited hosts overlap with single-URL domains instead
  // of creating a single-threaded straggler tail. Equal-size buckets rotate
  // fairly by least-recently-dispatched sequence and initial insertion order.
  const heap: Bucket[] = []
  const isHigherPriority = (left: Bucket, right: Bucket): boolean => {
    const leftRemaining = left.entries.length - left.next
    const rightRemaining = right.entries.length - right.next
    if (leftRemaining !== rightRemaining) return leftRemaining > rightRemaining
    if (left.lastDispatchedSeq !== right.lastDispatchedSeq) {
      return left.lastDispatchedSeq < right.lastDispatchedSeq
    }
    return left.order < right.order
  }
  const heapPush = (bucket: Bucket): void => {
    heap.push(bucket)
    let index = heap.length - 1
    while (index > 0) {
      const parent = (index - 1) >> 1
      if (!isHigherPriority(heap[index], heap[parent])) break
      const swap = heap[parent]
      heap[parent] = heap[index]
      heap[index] = swap
      index = parent
    }
  }
  const heapPop = (): Bucket | undefined => {
    if (heap.length === 0) return undefined
    const top = heap[0]
    const last = heap.pop()!
    if (heap.length > 0) {
      heap[0] = last
      let index = 0
      const length = heap.length
      while (true) {
        const left = index * 2 + 1
        const right = left + 1
        let best = index
        if (left < length && isHigherPriority(heap[left], heap[best])) best = left
        if (right < length && isHigherPriority(heap[right], heap[best])) best = right
        if (best === index) break
        const swap = heap[index]
        heap[index] = heap[best]
        heap[best] = swap
        index = best
      }
    }
    return top
  }

  for (const bucket of domains.values()) {
    heapPush(bucket)
  }

  let dispatchSeq = 0
  let pending = items.length
  let failed = false
  let failure: unknown
  const wakeListeners = new Set<() => void>()
  const stopListeners = new Set<() => void>()
  const wake = () => { for (const listener of wakeListeners) listener() }
  const take = (): { entry: Entry; lease?: AvailabilityRunLease; deferredMs?: number } | null => {
    const blocked: Bucket[] = []
    let result: { entry: Entry; lease?: AvailabilityRunLease; deferredMs?: number } | null = null
    while (heap.length > 0) {
      const bucket = heapPop()!
      const prevNext = bucket.next
      while (bucket.next < bucket.entries.length && shouldSkip?.(bucket.entries[bucket.next].item)) {
        bucket.next += 1
        pending -= 1
      }
      if (bucket.next >= bucket.entries.length) continue
      if (bucket.next !== prevNext && heap.length > 0 && isHigherPriority(heap[0], bucket)) {
        heapPush(bucket)
        continue
      }
      const entry = bucket.entries[bucket.next]
      const deferredMs = onDeferred ? scheduler.getDeferralDelay(entry.url) : 0
      const lease = deferredMs > 0 ? undefined : scheduler.tryAcquire(entry.url) || undefined
      if (lease || deferredMs > 0) {
        bucket.next += 1
        pending -= 1
        bucket.lastDispatchedSeq = ++dispatchSeq
        if (bucket.next < bucket.entries.length) heapPush(bucket)
        result = { entry, lease, deferredMs }
        break
      }
      blocked.push(bucket)
    }
    for (const bucket of blocked) {
      heapPush(bucket)
    }
    return result
  }
  const computeWaitDelayMs = (): number => {
    const maxDelay = scheduler.getProfile().pollIntervalMs
    let bestDelay = maxDelay
    const scanLimit = Math.min(heap.length, 32)
    for (let index = 0; index < scanLimit; index += 1) {
      const bucket = heap[index]
      if (bucket.next >= bucket.entries.length) continue
      const delay = scheduler.getCooldownDelay(bucket.entries[bucket.next].url)
      if (delay > 0 && delay < bestDelay) {
        bestDelay = delay
      }
    }
    return Math.max(1, bestDelay)
  }
  const waitForWork = async () => {
    const controller = new AbortController()
    let notify: () => void = () => {}
    const changed = new Promise<void>((resolve) => { notify = resolve })
    const onChange = () => { notify(); controller.abort() }
    wakeListeners.add(onChange)
    signal?.addEventListener('abort', onChange, { once: true })
    try {
      if (signal?.aborted || failed || !pending) return
      onWait?.(scheduler.getSnapshot())
      // A released lease wakes idle workers immediately; no polling delay is
      // added to a healthy domain. Cooldown waits wake right at the earliest
      // domain deadline (bounded by pollIntervalMs for pause/resume callbacks).
      await Promise.race([
        changed,
        wait(computeWaitDelayMs(), controller.signal).catch((error) => {
          if (!controller.signal.aborted || !isAbortError(error)) throw error
        })
      ])
    } finally {
      wakeListeners.delete(onChange)
      signal?.removeEventListener('abort', onChange)
      controller.abort()
    }
  }
  const canContinue = async (): Promise<boolean> => {
    if (failed || signal?.aborted) return false
    if (!shouldContinue) return true
    let stop: () => void = () => {}
    const stopped = new Promise<boolean>((resolve) => { stop = () => resolve(false) })
    stopListeners.add(stop)
    signal?.addEventListener('abort', stop, { once: true })
    try { return await Promise.race([Promise.resolve().then(shouldContinue), stopped]) }
    finally { stopListeners.delete(stop); signal?.removeEventListener('abort', stop) }
  }
  const worker = async () => {
    let completedSinceYield = 0
    try {
      while (pending > 0 && !failed && !signal?.aborted) {
        if (!(await canContinue())) return
        if (failed || signal?.aborted) return
        const next = take()
        if (!next) { if (pending) await waitForWork(); continue }
        if (!pending) wake()
        const { entry, lease, deferredMs } = next
        try {
          if (deferredMs) await onDeferred!(entry.item, { index: entry.index, retryAfterMs: deferredMs })
          else await processItem(entry.item, { index: entry.index, scheduler })
        } finally {
          lease?.release()
          wake()
          onItemSettled?.(entry.item, entry.index)
        }
        // Cached results may complete in one microtask; yield so large runs
        // remain interruptible and can paint progress.
        if (++completedSinceYield >= 64) {
          completedSinceYield = 0
          await wait(1, signal)
        }
      }
    } catch (error) {
      if (signal?.aborted && isAbortError(error)) return
      if (!failed) {
        failed = true
        failure = error
        try { onFatalError?.(error) } catch { /* Keep the original failure and drain the workers. */ }
      }
      for (const stop of stopListeners) stop()
      wake()
    }
  }
  // Every worker is drained before the caller releases its run/mutation lock.
  await Promise.all(Array.from({ length: Math.min(scheduler.getConcurrency(), items.length) }, () => worker()))
  if (failed) throw failure
}

function getAvailabilityDomainKey(url: unknown): string {
  try {
    return new URL(String(url || '')).hostname.replace(/^www\./i, '').toLowerCase() || '__unknown__'
  } catch {
    return '__unknown__'
  }
}

function normalizeAvailabilityRunOutcome(outcome: AvailabilityRunOutcome | null = {}): AvailabilityRunOutcome {
  const statusCode = Number(outcome?.statusCode) || 0
  const errorCode = String(outcome?.errorCode || '').trim()
  const detail = String(outcome?.detail || '').trim()

  if (outcome?.kind === 'throttle' || statusCode === 429 || statusCode === 503 && Number.isFinite(outcome?.retryAfterMs)) {
    return { ...outcome, kind: 'throttle' }
  }

  if (
    outcome?.kind === 'timeout' ||
    outcome?.timedOut ||
    ['timeout', 'net::ERR_TIMED_OUT', 'net::ERR_CONNECTION_TIMED_OUT'].includes(errorCode) ||
    /timeout|超时/i.test(detail)
  ) {
    return { ...outcome, kind: 'timeout' }
  }

  if (outcome?.kind === 'success' || (statusCode >= 200 && statusCode < 400)) {
    return { ...outcome, kind: 'success' }
  }

  return { ...outcome, kind: outcome?.kind || 'unknown' }
}

function getCooldownMs(baseCooldownMs: number, signalCount: number, maxCooldownMs: number): number {
  if (!baseCooldownMs || !maxCooldownMs) {
    return 0
  }

  const multiplier = Math.max(1, Math.min(signalCount, 3))
  return Math.min(maxCooldownMs, baseCooldownMs * multiplier)
}

function clampInteger(value: unknown, min: number, max: number, fallback: number): number {
  const numericValue = Number(value)
  if (!Number.isFinite(numericValue)) {
    return fallback
  }

  return Math.max(min, Math.min(max, Math.round(numericValue)))
}

function waitForAvailabilityRunnerDelay(
  ms: number,
  signal: AbortSignal | null = null
): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(createAbortError())
      return
    }

    const timeoutId = setTimeout(() => {
      signal?.removeEventListener('abort', handleAbort)
      resolve()
    }, Math.max(1, Math.round(ms)))
    const handleAbort = () => {
      clearTimeout(timeoutId)
      signal?.removeEventListener('abort', handleAbort)
      reject(createAbortError())
    }
    signal?.addEventListener('abort', handleAbort, { once: true })
  })
}

function isAbortError(error: unknown): boolean {
  return Boolean(
    error &&
    typeof error === 'object' &&
    'name' in error &&
    error.name === 'AbortError'
  )
}

function createAbortError(): Error | DOMException {
  if (typeof DOMException === 'function') {
    return new DOMException('操作已取消。', 'AbortError')
  }

  const error = new Error('操作已取消。')
  error.name = 'AbortError'
  return error
}
