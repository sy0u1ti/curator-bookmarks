import { EventEmitter } from 'node:events'
import { writeFile } from 'node:fs/promises'

export function createFakeWorker({ url, onEvaluate } = {}) {
  const listeners = new Map()
  return {
    url: () => url ?? 'chrome-extension://abcdefghijklmnopabcdefghijklmnop/service-worker-loader.js',
    on(event, handler) {
      if (!listeners.has(event)) listeners.set(event, new Set())
      listeners.get(event).add(handler)
    },
    emit(event, payload) {
      for (const handler of listeners.get(event) ?? []) handler(payload)
    },
    async evaluate(fn, arg) {
      if (onEvaluate) return onEvaluate(fn, arg)
      return []
    }
  }
}

/**
 * Wraps a launcher so a service worker shows up during browser close and its install fails once the fixture server closes.
 */
export function createClosePhaseSwInjector(launch, failureMessage) {
  let rejectEvaluate = null
  let fixtureCloseHooked = false
  return {
    chromiumLauncher: {
      async launchPersistentContext(userDataDir, options) {
        const context = await launch(userDataDir, options)
        const swListeners = []
        const origOn = context.on.bind(context)
        context.on = (event, handler) => {
          if (event === 'serviceworker') swListeners.push(handler)
          return origOn(event, handler)
        }
        const origClose = context.close.bind(context)
        const emitLateWorker = () => {
          const lateWorker = createFakeWorker({
            url: 'chrome-extension://abcdefghijklmnopabcdefghijklmnop/close-phase-late-sw.js',
            onEvaluate: () =>
              new Promise((_, reject) => {
                rejectEvaluate = reject
              })
          })
          for (const listener of swListeners) listener(lateWorker)
        }
        // The install deadline starts here, so a slow browser exit must not count towards it.
        context.close = async () => {
          try {
            return await origClose()
          } finally {
            emitLateWorker()
          }
        }
        return context
      }
    },
    onFixtureRequest(req) {
      if (!fixtureCloseHooked && req.socket?.server) {
        fixtureCloseHooked = true
        req.socket.server.once('close', () => {
          setImmediate(() => rejectEvaluate?.(new Error(failureMessage)))
        })
      }
      return false
    }
  }
}

/**
 * In-memory page: pagehide only fires while the browser is alive, and runBeforeUnload returns before it does.
 */
class FakePage extends EventEmitter {
  constructor(context, name, { onPagehide = null, closeError = null, closedDespiteError = false } = {}) {
    super()
    Object.assign(this, { context, name, onPagehide, closeError, closedDespiteError, closed: false })
  }

  url() {
    return `http://127.0.0.1/${this.name}`
  }

  isClosed() {
    return this.closed
  }

  finishClose() {
    if (this.closed || !this.context.alive) return
    this.context.events.push(`pagehide:${this.name}`)
    this.emit('console', { type: () => 'error', text: () => `pagehide-error-${this.name}` })
    this.context.emit('request', { url: () => `https://leak-${this.name}.invalid/bye` })
    this.onPagehide?.()
    this.closed = true
  }

  async close({ runBeforeUnload = false } = {}) {
    if (this.closeError) {
      this.closed = this.closedDespiteError
      throw this.closeError
    }
    if (runBeforeUnload) {
      setImmediate(() => this.finishClose())
      return
    }
    await new Promise((resolve) => setImmediate(resolve))
    this.finishClose()
  }
}

/**
 * In-memory browser context whose close() disconnects at once, dropping every pagehide that has not run yet.
 */
export class FakeContext extends EventEmitter {
  alive = true
  events = []
  openPages = []
  worker = createFakeWorker({ onEvaluate: async () => ({ installed: true, errors: [] }) })

  constructor({ onNewPage = null, onClose = null } = {}) {
    super()
    Object.assign(this, { onNewPage, onClose })
  }

  addPage(name, options) {
    const page = new FakePage(this, name, options)
    this.openPages.push(page)
    this.emit('page', page)
    return page
  }

  pages() {
    return this.openPages.filter((page) => !page.closed)
  }

  serviceWorkers() {
    return [this.worker]
  }

  browser() {
    return null
  }

  setDefaultTimeout() {}

  async route() {}

  async newPage() {
    await this.onNewPage?.()
    throw new Error('stop-after-launch')
  }

  async close() {
    this.events.push('context-close')
    this.alive = false
    await this.onClose?.()
  }

  async launch(_userDataDir, { args }) {
    const netLogPath = args.find((arg) => arg.startsWith('--log-net-log=')).slice('--log-net-log='.length)
    const constants = { logEventTypes: { URL_REQUEST_START_JOB: 1 } }
    await writeFile(netLogPath, JSON.stringify({ constants, events: [] }))
    return this
  }
}

export const SHUTDOWN_ERROR = 'The browser is shutting down.'

/** In-memory DevTools browser: a worker that still runs when the browser exits gets its pending API call refused. */
export class MemoryBrowser extends EventEmitter {
  constructor(workers, { onPause = () => 'paused' } = {}) {
    super()
    this.workers = new Map(workers.map((id) => [id, 'running']))
    this.onPause = onPause
    this.undelivered = []
    this.cdp = new EventEmitter()
    this.cdp.send = async (method, params) => this.dispatch(method, params)
  }

  isConnected() { return false }

  async newBrowserCDPSession() { return this.cdp }

  target(id) { return { targetId: id, type: 'service_worker', url: `chrome-extension://memory/${id}.js` } }

  emitFrom(id, message) {
    this.cdp.emit('Target.receivedMessageFromTarget', { sessionId: `session-${id}`, message: JSON.stringify(message) })
  }

  throwIn(id, text) {
    this.emitFrom(id, { method: 'Runtime.exceptionThrown', params: { exceptionDetails: { exception: { description: `Error: ${text}` } } } })
  }

  /** Starts a worker after `turns` microtasks; `noticed` tells whether the auditor still looked at the targets afterwards. */
  async startLate(id, turns) {
    for (let turn = 0; turn < turns; turn += 1) await null
    this.workers.set(id, 'running')
    this.noticed = false
    this.cdp.emit('Target.targetCreated', { targetInfo: this.target(id) })
  }

  dispatch(method, params) {
    if (method === 'Target.getTargets') this.noticed = true
    if (method === 'Target.getTargets') return { targetInfos: [...this.workers.keys()].map((id) => this.target(id)) }
    if (method === 'Target.attachToTarget') return { sessionId: `session-${params.targetId}` }
    if (method !== 'Target.sendMessageToTarget') return {}
    const id = params.sessionId.slice('session-'.length)
    const command = JSON.parse(params.message)
    // Only the answer to an extension API call proves that queued events have reached the worker.
    if (command.params.expression?.startsWith('chrome.') && this.workers.get(id) === 'running') for (const deliver of this.undelivered.splice(0)) deliver(id)
    if (command.method === 'Runtime.evaluate' && this.workers.get(id) === 'pausing') {
      this.pausingCommandId = command.id
      const outcome = this.onPause(id, this)
      if (outcome === 'silent') return {}
      if (outcome === 'paused') {
        this.workers.set(id, 'paused')
        this.emitFrom(id, { method: 'Debugger.paused', params: {} })
        return {}
      }
      if (outcome === 'destroyed') {
        this.workers.delete(id)
        this.cdp.emit('Target.targetDestroyed', { targetId: id })
        return {}
      }
    }
    if (command.method === 'Debugger.pause') this.workers.set(id, 'pausing')
    this.emitFrom(id, { id: command.id, result: {} })
    return {}
  }

  answerWithError(id, message) {
    this.emitFrom(id, { id: this.pausingCommandId, error: { message } })
  }

  shutDown() {
    for (const [id, state] of this.workers) if (state !== 'paused') this.throwIn(id, SHUTDOWN_ERROR)
  }
}
