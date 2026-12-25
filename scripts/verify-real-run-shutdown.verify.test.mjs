import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { mock, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { DEFAULT_CDP_COMMAND_TIMEOUT_MS } from './verify-real-run-cdp.mjs'
import { FakeContext, createClosePhaseSwInjector } from './verify-real-run-fakes.mjs'
import { runVerifyRealRun } from './verify-real-run.mjs'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

async function runToFailure(options) {
  const runId = `sh-${randomUUID().slice(0, 6)}`
  let failure = null
  try {
    await runVerifyRealRun({ rootDir: REPO_ROOT, runId, headless: true, log: () => {}, ...options })
  } catch (error) {
    failure = error
  }
  assert.ok(failure, 'the run must fail')
  assert.match(failure.message, /stop-after-launch/)
  assert.equal(existsSync(path.join(REPO_ROOT, '.tmp-test', runId)), false)
  return failure.message
}

const runWithContext = (context) =>
  runToFailure({ chromiumLauncher: { launchPersistentContext: (...args) => context.launch(...args) } })

test('every open page finishes pagehide before the browser is closed, including pages opened meanwhile', async () => {
  const context = new FakeContext()
  context.addPage('first')
  context.addPage('second', { onPagehide: () => context.addPage('late') })
  const message = await runWithContext(context)
  for (const name of ['first', 'second', 'late']) {
    assert.ok(message.includes(`pagehide-error-${name}`), message)
    assert.ok(message.includes(`https://leak-${name}.invalid/bye`), message)
  }
  assert.deepEqual(context.events, ['pagehide:first', 'pagehide:second', 'pagehide:late', 'context-close'])
  assert.doesNotMatch(message, /cleanup failed/)
})

test('a page that fails to close neither stops the others nor hides the browser close failure', async () => {
  const context = new FakeContext({
    onClose: () => {
      throw new Error('context-close-boom')
    }
  })
  context.addPage('stuck', { closeError: new Error('page-close-boom') })
  context.addPage('healthy')
  const message = await runWithContext(context)
  assert.match(message, /page cleanup \(http:\/\/127\.0\.0\.1\/stuck\): page-close-boom/)
  assert.match(message, /context close: context-close-boom/)
  assert.match(message, /pagehide-error-healthy/)
  assert.match(message, /leak-healthy\.invalid/)
  assert.deepEqual(context.events, ['pagehide:healthy', 'context-close'])
})

test('a page already gone is not a cleanup failure, but an unexpected close error always is', async () => {
  const gone = new FakeContext()
  gone.addPage('gone', {
    closeError: new Error('page.close: Target page, context or browser has been closed'),
    closedDespiteError: true
  })
  gone.addPage('healthy')
  const goneMessage = await runWithContext(gone)
  assert.doesNotMatch(goneMessage, /cleanup failed/)
  assert.match(goneMessage, /pagehide-error-healthy/)

  const broken = new FakeContext()
  broken.addPage('broken', { closeError: new Error('protocol-boom'), closedDespiteError: true })
  assert.match(await runWithContext(broken), /page cleanup \(\S+broken\): protocol-boom/)
})

test('a slow browser close cannot use up the install deadline of a service worker that appears during it', async () => {
  mock.timers.enable({ apis: ['setTimeout'] })
  try {
    let fixtureUrl = null
    const context = new FakeContext({
      onNewPage: () => fetch(fixtureUrl).then((response) => response.text()),
      onClose: async () => {
        await new Promise((resolve) => setImmediate(resolve))
        mock.timers.tick(DEFAULT_CDP_COMMAND_TIMEOUT_MS * 3)
      }
    })
    const injector = createClosePhaseSwInjector((...args) => context.launch(...args), 'late-sw-install-failed')
    const message = await runToFailure({
      ...injector,
      log: (line) => {
        fixtureUrl ??= line.match(/fixture=(\S+)/)?.[1] ?? null
      }
    })
    assert.match(message, /close-phase-late-sw\.js\): late-sw-install-failed/)
    assert.doesNotMatch(message, /timed out/)
  } finally {
    mock.timers.reset()
  }
})
