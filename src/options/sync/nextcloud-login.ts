const POLL_INTERVAL_MS = 1000
// Nextcloud keeps a login token for twenty minutes.
const LOGIN_TIMEOUT_MS = 20 * 60 * 1000

function waitForPoll(signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted()
    const abort = () => {
      clearTimeout(timer)
      reject(new DOMException('Aborted', 'AbortError'))
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', abort)
      resolve()
    }, POLL_INTERVAL_MS)
    signal.addEventListener('abort', abort, { once: true })
  })
}

/**
 * Nextcloud's browser login (Login Flow v2): the user signs in on the server's
 * own page, in a tab, and the server hands back an app password for this device.
 */
export async function runNextcloudLogin(
  serverUrl: string,
  signal: AbortSignal
): Promise<{ username: string; password: string }> {
  const failure = new Error('无法开始 Nextcloud 登录，请检查地址。')
  let serverOrigin: string
  let normalizedServerUrl: string
  try {
    const parsedServer = new URL(serverUrl)
    if (
      (parsedServer.protocol !== 'http:' && parsedServer.protocol !== 'https:') ||
      parsedServer.username ||
      parsedServer.password
    ) {
      throw failure
    }
    serverOrigin = parsedServer.origin
    normalizedServerUrl = parsedServer.href.replace(/\/+$/, '')
  } catch {
    throw failure
  }

  let flow: { login?: string; poll?: { token?: string; endpoint?: string } }
  try {
    const response = await fetch(`${normalizedServerUrl}/index.php/login/v2`, {
      method: 'POST',
      credentials: 'omit',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
      signal
    })
    if (response.status !== 200) throw failure
    flow = await response.json()
  } catch (error) {
    if (signal.aborted) throw error
    throw failure
  }
  const { login, poll } = flow || {}
  if (
    typeof login !== 'string' ||
    typeof poll?.token !== 'string' ||
    !poll.token.trim() ||
    typeof poll.endpoint !== 'string'
  ) {
    throw failure
  }

  // Both the interactive login page and the app-password poll endpoint must
  // belong to the exact server origin the user authorized (no phishing redirects
  // and no credential-bearing URLs).
  let loginUrl: URL
  let pollUrl: URL
  try {
    loginUrl = new URL(login)
    pollUrl = new URL(poll.endpoint)
  } catch {
    throw failure
  }
  if (
    (loginUrl.protocol !== 'http:' && loginUrl.protocol !== 'https:') ||
    (pollUrl.protocol !== 'http:' && pollUrl.protocol !== 'https:') ||
    loginUrl.username ||
    loginUrl.password ||
    pollUrl.username ||
    pollUrl.password ||
    loginUrl.origin !== serverOrigin ||
    pollUrl.origin !== serverOrigin
  ) {
    throw failure
  }

  await chrome.tabs.create({ url: loginUrl.href })
  const deadline = Date.now() + LOGIN_TIMEOUT_MS
  while (Date.now() < deadline) {
    await waitForPoll(signal)
    const response = await fetch(pollUrl.href, {
      method: 'POST',
      body: `token=${encodeURIComponent(poll.token)}`,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      signal
    })
    // 404 until the user has signed in
    if (response.status === 404) continue
    if (response.status !== 200) break
    const result = await response.json().catch(() => null) as { loginName?: string; appPassword?: string } | null
    if (typeof result?.loginName === 'string' && result.loginName && typeof result.appPassword === 'string' && result.appPassword) {
      return { username: result.loginName, password: result.appPassword }
    }
    break
  }
  throw new Error('Nextcloud 登录未完成，请重试。')
}
