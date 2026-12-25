const URL_SCHEME_PATTERN = /^[a-z][a-z\d+.-]*:\/\//i
const BARE_ASCII_DOMAIN_PATTERN = /^(?:\*\.|\.)*[a-z\d_-]+(?:\.[a-z\d_-]+)*\.?$/i
const VALID_DOMAIN_LABEL_PATTERN = /^[a-z\d](?:[a-z\d_-]*[a-z\d])?$/
const VALID_IPV6_HOST_PATTERN = /^\[[0-9a-f:.]+\]$/i

export interface ParsedDomainRulePattern {
  valid: boolean
  normalized: string
}

function finalizeCanonicalHost(rawHost: string): ParsedDomainRulePattern {
  const normalized = rawHost
    .toLowerCase()
    .replace(/^(?:\*\.|\.)+/, '')
    .replace(/^(?:www\.)+/, '')
    .replace(/\.+$/, '')

  if (!normalized) {
    return { valid: false, normalized: '' }
  }
  if (VALID_IPV6_HOST_PATTERN.test(normalized)) {
    return { valid: true, normalized }
  }
  if (normalized.includes('..') || normalized.includes('*')) {
    return { valid: false, normalized: '' }
  }
  if (!normalized.split('.').every((label) => VALID_DOMAIN_LABEL_PATTERN.test(label))) {
    return { valid: false, normalized: '' }
  }
  return { valid: true, normalized }
}

/** Validates and idempotently normalizes a domain rule pattern or pasted URL into a canonical host. */
export function parseDomainRulePattern(rawValue: string): ParsedDomainRulePattern {
  const trimmed = String(rawValue ?? '').trim()
  if (!trimmed || /[\s\u0000-\u001f]/.test(trimmed)) {
    return { valid: false, normalized: '' }
  }

  const hasScheme = URL_SCHEME_PATTERN.test(trimmed)
  const isProtocolRelative = !hasScheme && trimmed.startsWith('//')
  if (isProtocolRelative && trimmed.startsWith('///')) {
    return { valid: false, normalized: '' }
  }
  if (
    !hasScheme &&
    !isProtocolRelative &&
    (trimmed.startsWith('/') || trimmed.startsWith('?') || trimmed.startsWith('#'))
  ) {
    return { valid: false, normalized: '' }
  }

  // Keep bare ASCII domain segments literal so numeric labels (123, 2024, 08) bypass URL IPv4 parsing.
  if (!hasScheme && !isProtocolRelative && BARE_ASCII_DOMAIN_PATTERN.test(trimmed)) {
    return finalizeCanonicalHost(trimmed)
  }

  const withoutPrefix = hasScheme
    ? trimmed.replace(URL_SCHEME_PATTERN, '')
    : isProtocolRelative
      ? trimmed.slice(2)
      : trimmed
  const rawAuthority = withoutPrefix.split(/[/?#]/, 1)[0] ?? ''
  if (!rawAuthority || rawAuthority.includes('@')) {
    return { valid: false, normalized: '' }
  }

  const candidate = hasScheme
    ? trimmed
    : isProtocolRelative
      ? `https:${trimmed}`
      : `https://${trimmed.replace(/^(?:\*\.|\.)+/, '')}`

  let parsed: URL
  try {
    parsed = new URL(candidate)
  } catch {
    return { valid: false, normalized: '' }
  }

  if (parsed.username || parsed.password) {
    return { valid: false, normalized: '' }
  }
  if (parsed.port !== '' && Number(parsed.port) <= 0) {
    return { valid: false, normalized: '' }
  }

  return finalizeCanonicalHost(parsed.hostname)
}
