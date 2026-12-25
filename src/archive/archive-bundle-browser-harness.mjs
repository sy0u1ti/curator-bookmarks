export function formatError(error) {
  return error instanceof Error ? error.message : String(error)
}

export function isExpectedClosingError(error) {
  const message = formatError(error)
  if (/Protocol error/i.test(message)) {
    return false
  }
  return /Target page, context or browser has been closed|Session closed|Browser has been closed|Connection closed|Target closed/i.test(
    message
  )
}

export function closeHttpServerStrict(server) {
  return new Promise((resolve, reject) => {
    server.close((error) => {
      if (error) {
        reject(error)
        return
      }
      resolve()
    })
  })
}

export async function runOfflinePageCheck({ context, run, onCleanupError }) {
  await context.setOffline(true)
  let page = null
  try {
    page = await context.newPage()
    await run(page)
  } finally {
    if (page) {
      try {
        await page.close()
      } catch (error) {
        onCleanupError?.(error)
      }
    }
    try {
      await context.setOffline(false)
    } catch (error) {
      onCleanupError?.(error)
    }
  }
}

async function drainPendingRouteHandlers(pendingRouteHandlers, cleanupErrors) {
  for (let pass = 0; pass < 4 && pendingRouteHandlers.size > 0; pass += 1) {
    const batch = Array.from(pendingRouteHandlers)
    for (const task of batch) {
      pendingRouteHandlers.delete(task)
    }
    const results = await Promise.allSettled(batch)
    for (const result of results) {
      if (result.status === 'rejected') {
        cleanupErrors.push(result.reason)
      }
    }
  }
}

async function drainSwMonitorInstalls(swMonitor, cleanupErrors) {
  if (!swMonitor || typeof swMonitor.waitForPendingInstalls !== 'function') return
  try {
    await swMonitor.waitForPendingInstalls()
  } catch (error) {
    cleanupErrors.push(error)
  }
}

export async function finalizeBrowserTestRun({
  primaryError = null,
  outboundRequests = [],
  runtimeErrors = [],
  pendingRouteHandlers = new Set(),
  swMonitor = null,
  session = null,
  fixture = null,
  outboundProxy = null,
  cleanupErrors = []
}) {
  const collectedCleanupErrors = [...cleanupErrors]

  await drainPendingRouteHandlers(pendingRouteHandlers, collectedCleanupErrors)
  await drainSwMonitorInstalls(swMonitor, collectedCleanupErrors)

  if (session) {
    try {
      await session.close()
    } catch (error) {
      collectedCleanupErrors.push(error)
    }
  }

  await drainPendingRouteHandlers(pendingRouteHandlers, collectedCleanupErrors)
  await drainSwMonitorInstalls(swMonitor, collectedCleanupErrors)

  if (fixture) {
    try {
      await fixture.close()
    } catch (error) {
      collectedCleanupErrors.push(error)
    }
  }

  if (outboundProxy) {
    try {
      await outboundProxy.close()
    } catch (error) {
      collectedCleanupErrors.push(error)
    }
  }

  const allErrors = []
  if (primaryError) {
    allErrors.push(primaryError)
  }
  for (const cleanupErr of collectedCleanupErrors) {
    allErrors.push(cleanupErr)
  }
  if (outboundRequests.length > 0) {
    allErrors.push(new Error(`Unexpected outbound requests: ${outboundRequests.join(', ')}`))
  }
  if (runtimeErrors.length > 0) {
    allErrors.push(new Error(`Unexpected console/page/worker errors: ${runtimeErrors.join('; ')}`))
  }

  if (allErrors.length === 1) {
    throw allErrors[0]
  }
  if (allErrors.length > 1) {
    const summary = allErrors.map((err) => formatError(err)).join(' | ')
    throw new AggregateError(allErrors, summary)
  }
}
