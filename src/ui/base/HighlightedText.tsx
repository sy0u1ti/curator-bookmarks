import { foldSearchDiacritics } from '../../shared/text.js'

// Highlights decorate text without changing its font metrics or spacing.
const HIGHLIGHT_MARK_CLASS = 'curator-search-match inline box-decoration-clone rounded-[0.12em] bg-ds-text-primary/[0.12] p-0 align-baseline text-ds-text-primary shadow-none [font:inherit]'
const HAS_LATIN_DIACRITICS = /[\u00C0-\u024F\u1E00-\u1EFF\u0300-\u036F]/

/** Renders `text` with every occurrence of the search terms wrapped in a mark.
 * The popup and the options folder picker share this so their highlight rules
 * cannot drift apart. */
export function HighlightedText({ terms, text }: { terms: string[]; text: string }) {
  return (
    <>
      {splitHighlightText(text, terms).map((part, index) => {
        const key = `${index}:${part.text}`
        return part.highlight
          ? <mark className={HIGHLIGHT_MARK_CLASS} key={key}>{part.text}</mark>
          : <span key={key}>{part.text}</span>
      })}
    </>
  )
}

/** Whitespace-separated, de-duplicated highlight terms. Callers normalize the
 * query first (popup search and options use different normalizers). */
export function getHighlightTerms(query: string): string[] {
  return [...new Set(String(query || '').split(/\s+/).filter(Boolean))]
}

/** Splits `text` into plain and highlighted parts for the given terms. Terms
 * are matched case-insensitively; overlapping ranges merge into one mark.
 * @esbuild-test
 */
export function splitHighlightText(text: string, terms: string[]): Array<{ highlight: boolean; text: string }> {
  const safeText = String(text || '')
  const normalizedTerms = Array.from(new Set(terms.flatMap((term) => {
    const normalized = String(term || '').trim().toLowerCase()
    return normalized ? [normalized] : []
  })))

  if (!normalizedTerms.length || !safeText) {
    return [{ highlight: false, text: safeText }]
  }

  const useFolded = HAS_LATIN_DIACRITICS.test(safeText) || normalizedTerms.some((term) => HAS_LATIN_DIACRITICS.test(term))
  let searchableText: string
  let charStarts: number[] | null = null
  let charEnds: number[] | null = null
  let effectiveTerms = normalizedTerms

  if (!useFolded) {
    searchableText = safeText.toLowerCase()
  } else {
    let built = ''
    const starts: number[] = []
    const ends: number[] = []
    for (let index = 0; index < safeText.length; index += 1) {
      const code = safeText.charCodeAt(index)
      const step = code >= 0xd800 && code <= 0xdbff && index + 1 < safeText.length ? 2 : 1
      const piece = foldSearchDiacritics(safeText.slice(index, index + step)).toLowerCase()
      for (let offset = 0; offset < piece.length; offset += 1) {
        starts.push(index)
        ends.push(index + step)
      }
      built += piece
      if (step === 2) index += 1
    }
    searchableText = built
    charStarts = starts
    charEnds = ends
    effectiveTerms = Array.from(new Set(normalizedTerms.map((term) => foldSearchDiacritics(term)).filter(Boolean)))
  }

  const ranges: Array<[number, number]> = []

  for (const term of effectiveTerms.sort((left, right) => right.length - left.length)) {
    let fromIndex = 0
    while (fromIndex < searchableText.length) {
      const matchIndex = searchableText.indexOf(term, fromIndex)
      if (matchIndex === -1) {
        break
      }
      const matchEnd = matchIndex + term.length
      if (charStarts && charEnds) {
        const origStart = charStarts[matchIndex] ?? safeText.length
        const origEnd = charEnds[matchEnd - 1] ?? safeText.length
        if (origEnd > origStart) {
          ranges.push([origStart, origEnd])
        }
      } else {
        ranges.push([Math.min(safeText.length, matchIndex), Math.min(safeText.length, matchEnd)])
      }
      fromIndex = matchEnd
    }
  }

  if (!ranges.length) {
    return [{ highlight: false, text: safeText }]
  }

  ranges.sort((left, right) => left[0] - right[0])
  const mergedRanges: Array<[number, number]> = []

  for (const currentRange of ranges) {
    const previousRange = mergedRanges.at(-1)
    if (!previousRange || currentRange[0] > previousRange[1]) {
      mergedRanges.push([...currentRange])
      continue
    }

    previousRange[1] = Math.max(previousRange[1], currentRange[1])
  }

  const parts: Array<{ highlight: boolean; text: string }> = []
  let cursor = 0

  for (const [start, end] of mergedRanges) {
    if (start > cursor) {
      parts.push({ highlight: false, text: safeText.slice(cursor, start) })
    }
    parts.push({ highlight: true, text: safeText.slice(start, end) })
    cursor = end
  }

  if (cursor < safeText.length) {
    parts.push({ highlight: false, text: safeText.slice(cursor) })
  }

  return parts.length ? parts : [{ highlight: false, text: safeText }]
}
