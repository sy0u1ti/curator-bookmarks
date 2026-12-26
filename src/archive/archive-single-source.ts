import { isSameArchivePageUrl } from './archive-bundle-helpers.js'

function getFragment(url: URL): string {
  return url.hash.split(':~:')[0].slice(1)
}

/** Unlike the bookmark match, this never forgives another origin, path or explicit fragment: the user allowed exactly this page. */
export function isAuthorizedArchivePage(authorizedUrl: string, actualUrl: string): boolean {
  if (!isSameArchivePageUrl(authorizedUrl, actualUrl)) return false
  const authorized = new URL(authorizedUrl)
  const actual = new URL(actualUrl)
  if (authorized.origin !== actual.origin || authorized.pathname !== actual.pathname) return false
  const expectedFragment = getFragment(authorized)
  const actualFragment = getFragment(actual)
  return !expectedFragment || !actualFragment || expectedFragment === actualFragment
}

const MHTML_HEADER_BYTES = 256 * 1024

/** Returns null unless every line is one well-formed, unique header or an indented continuation. */
function parseMimeHeaders(block: string): Map<string, string> | null {
  const headers = new Map<string, string>()
  let current = ''
  for (const line of block.split('\r\n')) {
    if (/[\r\n]/.test(line) || /^https?:/i.test(line)) return null
    if (/^[ \t]/.test(line)) {
      if (!current) return null
      headers.set(current, `${headers.get(current)} ${line.trim()}`)
      continue
    }
    const header = /^([\w-]+):(.*)$/.exec(line)
    if (!header) return null
    current = header[1].toLowerCase()
    if (headers.has(current)) return null
    headers.set(current, header[2].trim())
  }
  return headers
}

function matchCapturedAddress(sourceUrl: string, headerValue: string | undefined): 'same' | 'changed' | 'invalid' {
  let captured: URL
  try {
    captured = new URL(String(headerValue || ''))
  } catch {
    return 'invalid'
  }
  if (captured.hash) return isAuthorizedArchivePage(sourceUrl, captured.href) ? 'same' : 'changed'
  const withoutHash = new URL(sourceUrl)
  withoutHash.hash = ''
  return isAuthorizedArchivePage(withoutHash.href, captured.href) ? 'same' : 'changed'
}

/** Checks the file and root document addresses that Chrome wrote into the capture; an omitted fragment is not a conflict. */
export async function inspectMhtmlSource(blob: Blob, sourceUrl: string): Promise<'same' | 'changed' | 'invalid'> {
  const text = await blob.slice(0, MHTML_HEADER_BYTES).text()
  const fileEnd = text.indexOf('\r\n\r\n')
  const file = fileEnd < 0 ? null : parseMimeHeaders(text.slice(0, fileEnd))
  const boundary = /^multipart\/related;.*\bboundary="([^"]+)"/i.exec(file?.get('content-type') || '')?.[1]
  if (!file || !boundary) return 'invalid'

  const marker = `--${boundary}\r\n`
  const rootStart = text.indexOf(marker, fileEnd)
  const rootEnd = text.indexOf('\r\n\r\n', rootStart)
  const root = rootStart < 0 || rootEnd < 0 ? null : parseMimeHeaders(text.slice(rootStart + marker.length, rootEnd))
  if (!root) return 'invalid'

  const results = [
    matchCapturedAddress(sourceUrl, file.get('snapshot-content-location')),
    matchCapturedAddress(sourceUrl, root.get('content-location'))
  ]
  return results.includes('invalid') ? 'invalid' : results.includes('changed') ? 'changed' : 'same'
}
