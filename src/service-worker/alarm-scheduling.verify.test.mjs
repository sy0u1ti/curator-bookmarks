import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const MODULE_PATH = fileURLToPath(new URL('./alarm-scheduling.ts', import.meta.url))

async function loadAlarmSchedulingModule() {
  const bundled = await build({
    entryPoints: [MODULE_PATH],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'node'
  })
  const code = bundled.outputFiles[0].text
  const dataUrl = `data:text/javascript;base64,${Buffer.from(code, 'utf8').toString('base64')}`
  return import(dataUrl)
}

function createFakeLogger() {
  const warnings = []
  const errors = []
  return {
    warnings,
    errors,
    logger: {
      warn: (...args) => warnings.push(args),
      error: (...args) => errors.push(args)
    }
  }
}

test('scheduleAlarmSafely succeeds for both callback and Promise MV3 forms', async () => {
  const { scheduleAlarmSafely } = await loadAlarmSchedulingModule()
  const { warnings, errors, logger } = createFakeLogger()
  const calls = []

  await scheduleAlarmSafely(
    'cb-success-alarm',
    { delayInMinutes: 1 },
    {
      alarms: {
        create(name, info, callback) {
          calls.push({ mode: 'callback', name, info })
          callback?.()
        }
      },
      runtime: { lastError: undefined },
      logger
    }
  )

  await scheduleAlarmSafely(
    'promise-success-alarm',
    { periodInMinutes: 30 },
    {
      alarms: {
        async create(name, info) {
          calls.push({ mode: 'promise', name, info })
        }
      },
      runtime: { lastError: undefined },
      logger
    }
  )

  assert.equal(calls.length, 2)
  assert.deepEqual(calls[0], { mode: 'callback', name: 'cb-success-alarm', info: { delayInMinutes: 1 } })
  assert.deepEqual(calls[1], {
    mode: 'promise',
    name: 'promise-success-alarm',
    info: { periodInMinutes: 30 }
  })
  assert.equal(warnings.length, 0)
  assert.equal(errors.length, 0)
})

test('scheduleAlarmSafely suppresses only browser-shutdown errors with alarm-scoped warning logs', async () => {
  const { scheduleAlarmSafely, isBrowserShutdownAlarmError } = await loadAlarmSchedulingModule()
  assert.equal(isBrowserShutdownAlarmError(new Error('The browser is shutting down.')), true)
  assert.equal(isBrowserShutdownAlarmError({ message: 'The browser is shutting down.' }), true)
  assert.equal(isBrowserShutdownAlarmError(new Error('Alarm quota exceeded')), false)

  // Callback lastError form during browser shutdown.
  const cbLogs = createFakeLogger()
  const cbRuntime = { lastError: undefined }
  await scheduleAlarmSafely(
    'shutdown-cb-alarm',
    { delayInMinutes: 1 },
    {
      alarms: {
        create(_name, _info, callback) {
          cbRuntime.lastError = { message: 'The browser is shutting down.' }
          callback?.()
          cbRuntime.lastError = undefined
        }
      },
      runtime: cbRuntime,
      logger: cbLogs.logger
    }
  )
  assert.equal(cbLogs.errors.length, 0)
  assert.equal(cbLogs.warnings.length, 1)
  assert.match(String(cbLogs.warnings[0][0]), /shutdown-cb-alarm/)

  // Promise rejection form during browser shutdown.
  const promiseLogs = createFakeLogger()
  await scheduleAlarmSafely(
    'shutdown-promise-alarm',
    { delayInMinutes: 1 },
    {
      alarms: {
        create() {
          return Promise.reject(new Error('The browser is shutting down.'))
        }
      },
      runtime: { lastError: undefined },
      logger: promiseLogs.logger
    }
  )
  assert.equal(promiseLogs.errors.length, 0)
  assert.equal(promiseLogs.warnings.length, 1)
  assert.match(String(promiseLogs.warnings[0][0]), /shutdown-promise-alarm/)
})

test('scheduleAlarmSafely never swallows normal runtime errors in callback or Promise forms', async () => {
  const { scheduleAlarmSafely } = await loadAlarmSchedulingModule()

  // Callback lastError form with normal runtime failure (e.g. Alarm quota exceeded).
  const cbLogs = createFakeLogger()
  const cbRuntime = { lastError: undefined }
  await assert.rejects(
    () =>
      scheduleAlarmSafely(
        'quota-cb-alarm',
        { delayInMinutes: 1 },
        {
          alarms: {
            create(_name, _info, callback) {
              cbRuntime.lastError = { message: 'Alarm quota exceeded' }
              callback?.()
              cbRuntime.lastError = undefined
            }
          },
          runtime: cbRuntime,
          logger: cbLogs.logger
        }
      ),
    (error) => {
      assert.match(error.message, /quota-cb-alarm/)
      assert.match(error.message, /Alarm quota exceeded/)
      return true
    }
  )
  assert.equal(cbLogs.warnings.length, 0)
  assert.equal(cbLogs.errors.length, 1)
  assert.match(String(cbLogs.errors[0][0]), /quota-cb-alarm/)
  assert.match(String(cbLogs.errors[0][0]), /Alarm quota exceeded/)

  // Promise rejection form with normal runtime failure.
  const promiseLogs = createFakeLogger()
  await assert.rejects(
    () =>
      scheduleAlarmSafely(
        'quota-promise-alarm',
        { periodInMinutes: 15 },
        {
          alarms: {
            create() {
              return Promise.reject(new Error('Alarm quota exceeded'))
            }
          },
          runtime: { lastError: undefined },
          logger: promiseLogs.logger
        }
      ),
    (error) => {
      assert.match(error.message, /quota-promise-alarm/)
      assert.match(error.message, /Alarm quota exceeded/)
      return true
    }
  )
  assert.equal(promiseLogs.warnings.length, 0)
  assert.equal(promiseLogs.errors.length, 1)
  assert.match(String(promiseLogs.errors[0][0]), /quota-promise-alarm/)
  assert.match(String(promiseLogs.errors[0][0]), /Alarm quota exceeded/)

  // Synchronous throw form with normal runtime failure.
  const syncLogs = createFakeLogger()
  await assert.rejects(
    () =>
      scheduleAlarmSafely(
        'sync-throw-alarm',
        { delayInMinutes: 1 },
        {
          alarms: {
            create() {
              throw new Error('Invalid alarm info')
            }
          },
          runtime: { lastError: undefined },
          logger: syncLogs.logger
        }
      ),
    (error) => {
      assert.match(error.message, /sync-throw-alarm/)
      assert.match(error.message, /Invalid alarm info/)
      return true
    }
  )
  assert.equal(syncLogs.errors.length, 1)
})
