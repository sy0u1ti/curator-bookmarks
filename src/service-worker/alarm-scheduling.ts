const BROWSER_SHUTDOWN_ALARM_ERROR_RE = /browser is shutting down/i

export interface AlarmSchedulingDeps {
  alarms?: Pick<typeof chrome.alarms, 'create'>
  runtime?: Pick<typeof chrome.runtime, 'lastError'>
  logger?: Pick<Console, 'warn' | 'error'>
  logRuntimeError?: boolean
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

function createAlarmRuntimeError(
  name: string,
  error: unknown,
  logger: Pick<Console, 'warn' | 'error'>,
  shouldLog: boolean
): Error {
  const msg = `[Curator] 创建闹钟失败（${name}）: ${getErrorMessage(error)}`
  const fatal = new Error(msg, error instanceof Error ? { cause: error } : undefined)
  if (shouldLog) logger.error(msg, error)
  return fatal
}

/**
 * Schedules a Chrome MV3 alarm, suppressing only browser-shutdown errors while surfacing runtime and missing-API failures.
 */
export function scheduleAlarmSafely(
  name: string,
  alarmInfo: chrome.alarms.AlarmCreateInfo,
  deps: AlarmSchedulingDeps = {}
): Promise<void> {
  const alarms = 'alarms' in deps ? deps.alarms : (typeof chrome !== 'undefined' ? chrome.alarms : undefined)
  const runtime = 'runtime' in deps ? deps.runtime : (typeof chrome !== 'undefined' ? chrome.runtime : undefined)
  const logger = deps.logger ?? console
  const shouldLog = deps.logRuntimeError !== false

  if (!alarms?.create) {
    return Promise.reject(
      createAlarmRuntimeError(name, new Error('chrome.alarms.create API 不可用'), logger, shouldLog)
    )
  }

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
      reject(createAlarmRuntimeError(name, error, logger, shouldLog))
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

/**
 * Schedules a non-blocking background alarm while explicitly catching and logging runtime failures with zero unhandledRejection.
 */
export function scheduleBackgroundAlarmSafely(
  name: string,
  alarmInfo: chrome.alarms.AlarmCreateInfo,
  deps: AlarmSchedulingDeps = {}
): Promise<void> {
  const logger = deps.logger ?? console
  return scheduleAlarmSafely(name, alarmInfo, { ...deps, logRuntimeError: false }).catch((error) => {
    logger.error(`[Curator] 后台闹钟调度失败（${name}）`, error)
  })
}
