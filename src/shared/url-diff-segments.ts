import { MAX_BULK_URL_REGEX_LENGTH, MAX_BULK_URL_REGEX_URL_LENGTH, hasUnsafeNestedQuantifiers } from './url-bulk-replace.js'
export { buildParameterizedUrlSegments } from './parameterized-bookmark.js'

export type TextDiffSegmentKind = 'unchanged' | 'removed' | 'added'
export interface TextDiffSegment { kind: TextDiffSegmentKind; text: string }
export interface StringDiffSegmentsResult { before: TextDiffSegment[]; after: TextDiffSegment[]; changed: boolean }
export interface InlineRegexMatchSpan { start: number; end: number; text: string; groups: string[] }
export interface InlineRegexSampleResult {
  status: 'empty' | 'invalid' | 'no-match' | 'matched'
  error?: string
  sampleText: string
  replacedText: string
  matchCount: number
  highlightSegments: Array<{ text: string; matched: boolean }>
  diff: StringDiffSegmentsResult
  matches: InlineRegexMatchSpan[]
}

const MAX_INLINE_REGEX_MATCHES = 64

function pushSegment(target: TextDiffSegment[], kind: TextDiffSegmentKind, text: string): void {
  if (!text) return
  const prev = target[target.length - 1]
  if (prev && prev.kind === kind) prev.text += text
  else target.push({ kind, text })
}

function commonLengths(previous: string[], next: string[]): Uint32Array {
  const lengths = new Uint32Array(next.length + 1)
  for (const char of previous) {
    let diagonal = 0
    for (let column = 1; column <= next.length; column += 1) {
      const above = lengths[column]
      lengths[column] = char === next[column - 1] ? diagonal + 1 : Math.max(lengths[column - 1], above)
      diagonal = above
    }
  }
  return lengths
}

export function computeStringDiffSegments(beforeRaw: string, afterRaw: string): StringDiffSegmentsResult {
  const before = String(beforeRaw ?? '')
  const after = String(afterRaw ?? '')
  if (before === after) {
    const segs: TextDiffSegment[] = before ? [{ kind: 'unchanged', text: before }] : []
    return { before: segs, after: segs.map((s) => ({ ...s })), changed: false }
  }
  const leftChars = Array.from(before)
  const rightChars = Array.from(after)
  const minLen = Math.min(leftChars.length, rightChars.length)
  let prefixLen = 0
  while (prefixLen < minLen && leftChars[prefixLen] === rightChars[prefixLen]) prefixLen += 1
  let suffixLen = 0
  while (suffixLen < minLen - prefixLen && leftChars[leftChars.length - 1 - suffixLen] === rightChars[rightChars.length - 1 - suffixLen]) suffixLen += 1

  const prefix = leftChars.slice(0, prefixLen).join('')
  const suffix = suffixLen > 0 ? leftChars.slice(leftChars.length - suffixLen).join('') : ''
  const beforeSegments: TextDiffSegment[] = []
  const afterSegments: TextDiffSegment[] = []
  pushSegment(beforeSegments, 'unchanged', prefix)
  pushSegment(afterSegments, 'unchanged', prefix)
  function compare(previous: string[], next: string[]): void {
    const removed = previous.length >= next.length
    const longer = (removed ? previous : next).join('')
    const shorter = (removed ? next : previous).join('')
    const start = longer.indexOf(shorter)
    if (start >= 0) {
      const target = removed ? beforeSegments : afterSegments
      const change = removed ? 'removed' : 'added'
      pushSegment(target, change, longer.slice(0, start))
      pushSegment(beforeSegments, 'unchanged', shorter)
      pushSegment(afterSegments, 'unchanged', shorter)
      pushSegment(target, change, longer.slice(start + shorter.length))
      return
    }
    const middle = Math.floor(previous.length / 2)
    const head = previous.slice(0, middle), tail = previous.slice(middle)
    const distinct = new Set(previous)
    if (middle && next.length > 1 && next.some(char => distinct.has(char))) {
      const forward = commonLengths(head, next)
      const backward = commonLengths(tail.slice().reverse(), next.slice().reverse())
      let best = 0, split = 0
      for (let column = 0; column <= next.length; column += 1) {
        const score = forward[column] + backward[next.length - column]
        if (score > best) { best = score; split = column }
      }
      if (best) {
        compare(head, next.slice(0, split))
        compare(tail, next.slice(split))
        return
      }
    }
    pushSegment(beforeSegments, 'removed', previous.join(''))
    pushSegment(afterSegments, 'added', next.join(''))
  }
  compare(leftChars.slice(prefixLen, leftChars.length - suffixLen), rightChars.slice(prefixLen, rightChars.length - suffixLen))
  pushSegment(beforeSegments, 'unchanged', suffix)
  pushSegment(afterSegments, 'unchanged', suffix)
  return { before: beforeSegments, after: afterSegments, changed: true }
}

function emptyInlineRegexResult(
  status: 'empty' | 'invalid' | 'no-match',
  sampleText: string,
  error?: string
): InlineRegexSampleResult {
  return {
    status,
    ...(error ? { error } : {}),
    sampleText,
    replacedText: sampleText,
    matchCount: 0,
    highlightSegments: sampleText ? [{ text: sampleText, matched: false }] : [],
    diff: computeStringDiffSegments(sampleText, sampleText),
    matches: []
  }
}

export function evaluateInlineRegexSample(input: {
  sampleUrl: string
  pattern: string
  replacement: string
  caseSensitive?: boolean
}): InlineRegexSampleResult {
  const sampleText = String(input.sampleUrl ?? '')
  const pattern = String(input.pattern ?? '')
  const replacement = String(input.replacement ?? '')
  if (!pattern.trim()) return emptyInlineRegexResult('empty', sampleText)
  if (sampleText.length > MAX_BULK_URL_REGEX_URL_LENGTH) {
    return emptyInlineRegexResult('invalid', sampleText, `样本网址超过 ${MAX_BULK_URL_REGEX_URL_LENGTH} 个字符，批量扫描会跳过。`)
  }
  if (pattern.length > MAX_BULK_URL_REGEX_LENGTH) {
    return emptyInlineRegexResult('invalid', sampleText, '正则表达式长度不能超过 ' + MAX_BULK_URL_REGEX_LENGTH + ' 个字符。')
  }
  if (hasUnsafeNestedQuantifiers(pattern)) {
    return emptyInlineRegexResult('invalid', sampleText, '检测到可能引发回溯卡顿的嵌套量词，请简化正则表达式。')
  }
  let regex: RegExp
  try {
    regex = new RegExp(pattern, input.caseSensitive ? 'g' : 'gi')
  } catch (error) {
    const msg = error instanceof Error ? error.message : '语法无效'
    return emptyInlineRegexResult('invalid', sampleText, '正则表达式语法无效：' + msg)
  }

  const matches: InlineRegexMatchSpan[] = []
  const highlightSegments: Array<{ text: string; matched: boolean }> = []
  let cursor = 0
  let matchCount = 0
  for (const match of sampleText.matchAll(regex)) {
    matchCount += 1
    if (matches.length >= MAX_INLINE_REGEX_MATCHES) continue
    const text = match[0]
    const start = match.index
    const end = start + text.length
    matches.push({ start, end, text, groups: match.slice(1).map(group => group ?? '') })
    if (start > cursor) highlightSegments.push({ text: sampleText.slice(cursor, start), matched: false })
    if (text) highlightSegments.push({ text, matched: true })
    cursor = Math.max(cursor, end)
  }
  if (cursor < sampleText.length) highlightSegments.push({ text: sampleText.slice(cursor), matched: false })
  if (matches.length === 0) return emptyInlineRegexResult('no-match', sampleText)

  const replacedText = sampleText.replace(regex, replacement)
  return {
    status: 'matched',
    sampleText,
    replacedText,
    matchCount,
    highlightSegments,
    diff: computeStringDiffSegments(sampleText, replacedText),
    matches
  }
}
