const NON_ASCII_PATTERN = /[^\x00-\x7F]/
const LATIN_DIACRITIC_TEST_PATTERN = /[\u00C0-\u024F\u1E00-\u1EFF\u0300-\u036F]/
const LATIN_DIACRITIC_SPAN_PATTERN = /[\u00C0-\u024F\u1E00-\u1EFF\u0300-\u036F]+/g
const COMBINING_DIACRITICAL_PATTERN = /[\u0300-\u036F]+/g
const LATIN_SPECIAL_FOLD_MAP: Record<string, string> = {
  ß: 'ss',
  ẞ: 'SS',
  æ: 'ae',
  Æ: 'AE',
  œ: 'oe',
  Œ: 'OE',
  ø: 'o',
  Ø: 'O',
  ł: 'l',
  Ł: 'L',
  đ: 'd',
  Đ: 'D',
  ð: 'd',
  Ð: 'D',
  þ: 'th',
  Þ: 'TH'
}
const SIMPLE_FILTER_TOKEN_PATTERN = /(?:(-)?(?:"([^"]*)(?:"|$)|'([^']*)')|(\S+))/g
const ASCII_COMPACT_STRIP_PATTERN = /[^a-z0-9+#]+/g
const UNICODE_COMPACT_STRIP_PATTERN = /[^\p{L}\p{N}+#]+/gu
const WHITESPACE_COLLAPSE_PATTERN = /[\t\r\n\f\v\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]| {2}/

/**
 * Folds Latin diacritics and common ligatures to plain ASCII equivalents
 * (inspired by Lucene ASCIIFoldingFilter / Meilisearch Charabia) while leaving
 * CJK characters, Japanese kana voicing marks (dakuten/handakuten), and Hangul
 * completely untouched.
 */
export function foldSearchDiacritics(value: string): string {
  if (!value || !LATIN_DIACRITIC_TEST_PATTERN.test(value)) {
    return value
  }
  return value.replace(LATIN_DIACRITIC_SPAN_PATTERN, (segment) => {
    let out = ''
    for (const ch of segment) {
      const mapped = LATIN_SPECIAL_FOLD_MAP[ch]
      if (mapped) {
        out += mapped
      } else {
        out += ch.normalize('NFD').replace(COMBINING_DIACRITICAL_PATTERN, '')
      }
    }
    return out
  })
}

export function parseSimpleFilterQuery(rawQuery: string): { include: string[]; exclude: string[] } {
  const include: string[] = []
  const exclude: string[] = []
  const input = String(rawQuery ?? '').trim()
  if (!input) {
    return { include, exclude }
  }
  SIMPLE_FILTER_TOKEN_PATTERN.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = SIMPLE_FILTER_TOKEN_PATTERN.exec(input)) !== null) {
    const quoted = match[2] ?? match[3]
    if (quoted !== undefined) {
      const value = foldSearchDiacritics(quoted).trim().toLowerCase()
      if (value) (match[1] ? exclude : include).push(value)
      continue
    }
    const rawToken = match[4] ?? ''
    if (!rawToken || rawToken === '-') continue
    const negated = rawToken.startsWith('-') && rawToken.length > 1
    const value = foldSearchDiacritics(negated ? rawToken.slice(1) : rawToken).trim().toLowerCase()
    if (value) (negated ? exclude : include).push(value)
  }
  return { include, exclude }
}

export function normalizeText(value: unknown): string {
  if (!value) {
    return ''
  }
  const raw = typeof value === 'string' ? value : String(value)
  const trimmed = raw.trim()
  if (!trimmed) {
    return ''
  }
  const lowered = trimmed.toLowerCase()
  return WHITESPACE_COLLAPSE_PATTERN.test(lowered)
    ? lowered.replace(/\s+/g, ' ')
    : lowered
}

export function isBareWebAddress(value: string): boolean {
  return /^(?:(?:[\p{L}\p{N}-]+\.)+[\p{L}]{2,}|localhost|\d{1,3}(?:\.\d{1,3}){3})(?::\d+)?(?:[/?#]\S*)?$/iu.test(value)
}

export function stripCommonUrlPrefix(value: unknown): string {
  if (!value) {
    return ''
  }
  const raw = typeof value === 'string' ? value : String(value)
  return raw.replace(/^\s*(https?:\/\/)?(www\.)?/i, '')
}

export function normalizeUrl(url: unknown): string {
  return normalizeText(stripCommonUrlPrefix(url))
}

export function normalizeSearchTextCompact(value: unknown): string {
  if (!value) {
    return ''
  }
  const raw = typeof value === 'string' ? value : String(value)
  if (!NON_ASCII_PATTERN.test(raw)) {
    return stripCommonUrlPrefix(raw)
      .toLowerCase()
      .replace(ASCII_COMPACT_STRIP_PATTERN, '')
  }
  return normalizeText(stripCommonUrlPrefix(foldSearchDiacritics(raw.normalize('NFKC'))))
    .replace(UNICODE_COMPACT_STRIP_PATTERN, '')
    .trim()
}

export function displayUrl(url: unknown): string {
  return String(url || '')
    .replace(/^(https?:\/\/)?(www\.)?/i, '')
    .replace(/\/$/, '')
}

export function extractDomain(url: unknown): string {
  try {
    return new URL(String(url || ''))
      .hostname.replace(/^www\./i, '')
      .toLowerCase()
  } catch {
    return ''
  }
}

export function buildDuplicateKey(url: unknown): string {
  const rawUrl = String(url ?? '').trim()
  try {
    // Cleanup and quick-save reuse need URL identity, not search normalization.
    // Paths, ports, query values, trailing slashes and fragment routes can all
    // identify different resources. URL only normalizes protocol/host casing,
    // default ports and other equivalences defined by the URL standard.
    return new URL(rawUrl).href
  } catch {
    return rawUrl
  }
}

// Same results as buildDuplicateKey and extractDomain, parsing the URL once.
export function extractUrlIdentity(url: unknown): { duplicateKey: string; domain: string } {
  const text = String(url ?? '')
  const rawUrl = text.trim()
  if (rawUrl !== text || text !== String(url || '')) {
    return { duplicateKey: buildDuplicateKey(url), domain: extractDomain(url) }
  }

  try {
    const parsedUrl = new URL(rawUrl)
    return {
      duplicateKey: parsedUrl.href,
      domain: parsedUrl.hostname.replace(/^www\./i, '').toLowerCase()
    }
  } catch {
    return { duplicateKey: rawUrl, domain: '' }
  }
}

