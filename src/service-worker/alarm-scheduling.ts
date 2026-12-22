const BROWSER_SHUTDOWN_ALARM_ERROR_RE = /browser is shutting down/i

export interface AlarmSchedulingDeps {
  alarms?: Pick<typeof chrome.alarms, 'create'>
  runtime?: Pick<typeof chrome.runtime, 'lastError'>
  logger?: Pick<Console, 'warn' | 'error'>
}

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message
  if (typeof error === 'object' && error !== null && 'message' in error) {
    const message = (error as { message?: unknown }).message
    if (typeof message === 'string') return message
  }
  return String(error ?? 'Unknown error')
}

export function isBrowserShutdownAlarmError(error: unknown): boolean {
  return BROWSER_SHUTDOWN_ALARM_ERROR_RE.test(getErrorMessage(error))
}

/**
 * Schedules a Chrome MV3 alarm, suppressing only browser-shutdown errors while surfacing runtime failures.
 */
export function scheduleAlarmSafely(
  name: string,
  alarmInfo: chrome.alarms.AlarmCreateInfo,
  deps: AlarmSchedulingDeps = {}
): Promise<void> {
  const alarms = deps.alarms ?? (typeof chrome !== 'undefined' ? chrome.alarms : undefined)
  if (!alarms?.create) return Promise.resolve()
  const runtime = deps.runtime ?? (typeof chrome !== 'undefined' ? chrome.runtime : undefined)
  const logger = deps.logger ?? console

  return new Promise<void>((resolve, reject) => {
    let settled = false
    const done = () => { if (!settled) { settled = true; resolve() } }
    const fail = (error: unknown) => {
      if (settled) return
      settled = true
      if (isBrowserShutdownAlarmError(error)) {
        logger.warn(`[Curator] 浏览器关闭期间跳过闹钟调度（${name}）`, error)
        resolve()
        return
      }
      const msg = `[Curator] 创建闹钟失败（${name}）: ${getErrorMessage(error)}`
      const fatal = new Error(msg, error instanceof Error ? { cause: error } : undefined)
      logger.error(msg, error)
      reject(fatal)
    }
    try {
      const res = alarms.create(name, alarmInfo, () => (runtime?.lastError ? fail(runtime.lastError) : done())) as unknown
      if (res && typeof (res as PromiseLike<unknown>).then === 'function') {
        ;(res as PromiseLike<unknown>).then(done, fail)
      }
    } catch (error) {
      fail(error)
    }
  })
}
