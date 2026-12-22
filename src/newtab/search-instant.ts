export interface NewtabSearchBang {
  key: string
  label: string
  domain: string
  buildUrl: (query: string) => string
}

export const NEWTAB_SEARCH_BANGS: readonly NewtabSearchBang[] = [
  {
    key: 'g',
    label: 'Google',
    domain: 'google.com',
    buildUrl: (query) => `https://www.google.com/search?q=${encodeURIComponent(query)}`
  },
  {
    key: 'bing',
    label: 'Bing',
    domain: 'bing.com',
    buildUrl: (query) => `https://www.bing.com/search?q=${encodeURIComponent(query)}`
  },
  {
    key: 'ddg',
    label: 'DuckDuckGo',
    domain: 'duckduckgo.com',
    buildUrl: (query) => `https://duckduckgo.com/?q=${encodeURIComponent(query)}`
  },
  {
    key: 'gh',
    label: 'GitHub',
    domain: 'github.com',
    buildUrl: (query) => `https://github.com/search?q=${encodeURIComponent(query)}`
  },
  {
    key: 'mdn',
    label: 'MDN Web Docs',
    domain: 'developer.mozilla.org',
    buildUrl: (query) => `https://developer.mozilla.org/en-US/search?q=${encodeURIComponent(query)}`
  },
  {
    key: 'npm',
    label: 'npm',
    domain: 'npmjs.com',
    buildUrl: (query) => `https://www.npmjs.com/search?q=${encodeURIComponent(query)}`
  },
  {
    key: 'pypi',
    label: 'PyPI',
    domain: 'pypi.org',
    buildUrl: (query) => `https://pypi.org/search/?q=${encodeURIComponent(query)}`
  },
  {
    key: 'so',
    label: 'Stack Overflow',
    domain: 'stackoverflow.com',
    buildUrl: (query) => `https://stackoverflow.com/search?q=${encodeURIComponent(query)}`
  },
  {
    key: 'b',
    label: '哔哩哔哩',
    domain: 'search.bilibili.com',
    buildUrl: (query) => `https://search.bilibili.com/all?keyword=${encodeURIComponent(query)}`
  },
  {
    key: 'zh',
    label: '知乎',
    domain: 'zhihu.com',
    buildUrl: (query) => `https://www.zhihu.com/search?type=content&q=${encodeURIComponent(query)}`
  },
  {
    key: 'yt',
    label: 'YouTube',
    domain: 'youtube.com',
    buildUrl: (query) => `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}`
  },
  {
    key: 'wiki',
    label: '维基百科',
    domain: 'zh.wikipedia.org',
    buildUrl: (query) => `https://zh.wikipedia.org/w/index.php?search=${encodeURIComponent(query)}`
  },
  {
    key: 'dict',
    label: '剑桥词典',
    domain: 'dictionary.cambridge.org',
    buildUrl: (query) => `https://dictionary.cambridge.org/search/direct/?datasetsearch=english-chinese-simplified&q=${encodeURIComponent(query)}`
  },
  {
    key: 'x',
    label: 'X',
    domain: 'x.com',
    buildUrl: (query) => `https://x.com/search?q=${encodeURIComponent(query)}`
  }
]

export type NewtabInstantSearchCopyItem = {
  kind: 'copy'
  id: string
  mark: string
  title: string
  meta: string
  copyValue: string
  swatchColor?: string
  submitOnEnter?: boolean
}

export type NewtabInstantSearchItem =
  | {
      kind: 'bang'
      id: string
      mark: string
      title: string
      meta: string
      url: string
      bangKey: string
      query: string
    }
  | {
      kind: 'bang-help'
      id: string
      mark: string
      title: string
      meta: string
      prefix: string
      bangKey: string
    }
  | NewtabInstantSearchCopyItem

export interface InstantSearchOptions {
  now?: number
  generateUuid?: () => string
  getRandomBytes?: (length: number) => Uint8Array
}

const MAX_EXPRESSION_LENGTH = 200
const MAX_PARSE_DEPTH = 64
const MAX_BANG_HELP_ITEMS = 6

const BANG_BY_KEY = new Map<string, NewtabSearchBang>(
  NEWTAB_SEARCH_BANGS.map((bang) => [bang.key.toLowerCase(), bang])
)

type MathTokenKind = 'number' | 'identifier' | 'operator' | 'lparen' | 'rparen' | 'comma'

interface MathToken {
  kind: MathTokenKind
  text: string
  numericValue?: number
  leadingSpace: boolean
}

const MATH_CONSTANTS: Record<string, number> = {
  pi: Math.PI,
  tau: Math.PI * 2,
  e: Math.E
}

const UNARY_MATH_FUNCTIONS: Record<string, (operand: number) => number> = {
  sqrt: (operand) => Math.sqrt(operand),
  cbrt: (operand) => Math.cbrt(operand),
  abs: (operand) => Math.abs(operand),
  round: (operand) => Math.round(operand),
  floor: (operand) => Math.floor(operand),
  ceil: (operand) => Math.ceil(operand),
  trunc: (operand) => Math.trunc(operand),
  sign: (operand) => Math.sign(operand),
  sin: (operand) => Math.sin(operand),
  cos: (operand) => Math.cos(operand),
  tan: (operand) => Math.tan(operand),
  log: (operand) => Math.log10(operand),
  log10: (operand) => Math.log10(operand),
  log2: (operand) => Math.log2(operand),
  ln: (operand) => Math.log(operand),
  exp: (operand) => Math.exp(operand)
}

const MAX_FACTORIAL_INPUT = 170

function computeFactorial(value: number): number {
  if (!Number.isInteger(value) || value < 0 || value > MAX_FACTORIAL_INPUT) {
    throw new Error('Invalid factorial operand')
  }
  let result = 1
  for (let factor = 2; factor <= value; factor += 1) {
    result *= factor
  }
  return result
}

function normalizeMathOperators(rawInput: string): string {
  return rawInput
    .replace(/×/g, '*')
    .replace(/÷/g, '/')
    .replace(/（/g, '(')
    .replace(/）/g, ')')
    .replace(/＋/g, '+')
    .replace(/[－−]/g, '-')
    .replace(/，/g, ',')
    .replace(/％/g, '%')
    .replace(/＾/g, '^')
    .replace(/！/g, '!')
}

function tokenizeMathExpression(input: string): MathToken[] | null {
  const tokens: MathToken[] = []
  let cursor = 0
  const length = input.length

  while (cursor < length) {
    let sawSpace = false
    while (cursor < length && /\s/.test(input[cursor])) {
      sawSpace = true
      cursor += 1
    }
    if (cursor >= length) {
      break
    }

    const currentChar = input[cursor]

    if ((currentChar >= '0' && currentChar <= '9') || currentChar === '.') {
      const start = cursor
      let sawDot = false
      let sawDigit = false
      let prevWasDigit = false

      while (cursor < length) {
        const digitChar = input[cursor]
        if (digitChar >= '0' && digitChar <= '9') {
          sawDigit = true
          prevWasDigit = true
          cursor += 1
        } else if (
          digitChar === '_' &&
          prevWasDigit &&
          cursor + 1 < length &&
          input[cursor + 1] >= '0' &&
          input[cursor + 1] <= '9'
        ) {
          prevWasDigit = false
          cursor += 1
        } else if (digitChar === '.' && !sawDot) {
          sawDot = true
          prevWasDigit = false
          cursor += 1
        } else {
          break
        }
      }

      if (!sawDigit) {
        return null
      }

      const rawNumber = input.slice(start, cursor)
      const parsedValue = Number(rawNumber.replace(/_/g, ''))
      if (!Number.isFinite(parsedValue)) {
        return null
      }

      tokens.push({
        kind: 'number',
        text: rawNumber,
        numericValue: parsedValue,
        leadingSpace: sawSpace
      })
      continue
    }

    if ((currentChar >= 'a' && currentChar <= 'z') || (currentChar >= 'A' && currentChar <= 'Z')) {
      const start = cursor
      while (
        cursor < length &&
        ((input[cursor] >= 'a' && input[cursor] <= 'z') ||
          (input[cursor] >= 'A' && input[cursor] <= 'Z') ||
          (input[cursor] >= '0' && input[cursor] <= '9'))
      ) {
        cursor += 1
      }
      tokens.push({
        kind: 'identifier',
        text: input.slice(start, cursor).toLowerCase(),
        leadingSpace: sawSpace
      })
      continue
    }

    if (currentChar === '*' && input[cursor + 1] === '*') {
      tokens.push({
        kind: 'operator',
        text: '**',
        leadingSpace: sawSpace
      })
      cursor += 2
      continue
    }

    if (
      currentChar === '+' ||
      currentChar === '-' ||
      currentChar === '*' ||
      currentChar === '/' ||
      currentChar === '%' ||
      currentChar === '^' ||
      currentChar === '!'
    ) {
      tokens.push({
        kind: 'operator',
        text: currentChar,
        leadingSpace: sawSpace
      })
      cursor += 1
      continue
    }

    if (currentChar === '(') {
      tokens.push({ kind: 'lparen', text: '(', leadingSpace: sawSpace })
      cursor += 1
      continue
    }

    if (currentChar === ')') {
      tokens.push({ kind: 'rparen', text: ')', leadingSpace: sawSpace })
      cursor += 1
      continue
    }

    if (currentChar === ',') {
      tokens.push({ kind: 'comma', text: ',', leadingSpace: sawSpace })
      cursor += 1
      continue
    }

    return null
  }

  return tokens
}

function expandExponentialToDecimal(numericValue: number): string {
  const sign = numericValue < 0 ? '-' : ''
  const expParts = Math.abs(numericValue).toExponential().split('e')
  const mantissa = expParts[0]
  const exponent = Number(expParts[1])
  const dotIndex = mantissa.indexOf('.')
  const digits = dotIndex === -1 ? mantissa : mantissa.slice(0, dotIndex) + mantissa.slice(dotIndex + 1)
  const decimalPosition = (dotIndex === -1 ? mantissa.length : dotIndex) + exponent

  if (decimalPosition <= 0) {
    return `${sign}0.${'0'.repeat(-decimalPosition)}${digits}`.replace(/\.?0+$/, '')
  }

  if (decimalPosition >= digits.length) {
    return `${sign}${digits}${'0'.repeat(decimalPosition - digits.length)}`
  }

  const wholePart = digits.slice(0, decimalPosition)
  const fractionPart = digits.slice(decimalPosition).replace(/0+$/, '')
  return fractionPart ? `${sign}${wholePart}.${fractionPart}` : `${sign}${wholePart}`
}

function formatCleanMathNumber(rawValue: number): { formatted: string; numericValue: number } | null {
  if (!Number.isFinite(rawValue)) {
    return null
  }

  const normalizedZero = Object.is(rawValue, -0) || rawValue === 0 ? 0 : rawValue
  if (normalizedZero === 0) {
    return { formatted: '0', numericValue: 0 }
  }

  const magnitude = Math.abs(normalizedZero)
  if (Number.isInteger(normalizedZero) && magnitude <= Number.MAX_SAFE_INTEGER) {
    return { formatted: String(normalizedZero), numericValue: normalizedZero }
  }

  const cleaned = Number(normalizedZero.toPrecision(12))
  if (!Number.isFinite(cleaned)) {
    return null
  }

  const finalValue = Object.is(cleaned, -0) || cleaned === 0 ? 0 : cleaned
  if (finalValue === 0) {
    return { formatted: '0', numericValue: 0 }
  }

  const cleanedMagnitude = Math.abs(finalValue)
  const rawString = String(finalValue)
  if (
    (rawString.includes('e') || rawString.includes('E')) &&
    cleanedMagnitude >= 1e-9 &&
    cleanedMagnitude < 1e15
  ) {
    return { formatted: expandExponentialToDecimal(finalValue), numericValue: finalValue }
  }

  return { formatted: rawString, numericValue: finalValue }
}

class SafeMathParser {
  private readonly tokens: MathToken[]
  private index = 0
  private depth = 0
  public hasOperation = false

  constructor(tokens: MathToken[]) {
    this.tokens = tokens
  }

  public parse(): number {
    const value = this.parseAdditive()
    if (this.index !== this.tokens.length) {
      throw new Error('Unexpected trailing token')
    }
    return value
  }

  private peek(offset = 0): MathToken | undefined {
    return this.tokens[this.index + offset]
  }

  private consume(): MathToken {
    const token = this.tokens[this.index]
    this.index += 1
    return token
  }

  private enterDepth(): void {
    this.depth += 1
    if (this.depth > MAX_PARSE_DEPTH) {
      throw new Error('Expression nesting too deep')
    }
  }

  private leaveDepth(): void {
    this.depth -= 1
  }

  private isModuloToken(token: MathToken | undefined): boolean {
    if (!token || token.kind !== 'operator' || token.text !== '%') {
      return false
    }

    const nextToken = this.peek(1)
    if (!nextToken) {
      return false
    }

    if (
      nextToken.kind === 'number' ||
      nextToken.kind === 'identifier' ||
      nextToken.kind === 'lparen'
    ) {
      return true
    }

    if (
      token.leadingSpace &&
      nextToken.kind === 'operator' &&
      (nextToken.text === '+' || nextToken.text === '-')
    ) {
      const afterUnary = this.peek(2)
      if (
        afterUnary &&
        !afterUnary.leadingSpace &&
        (afterUnary.kind === 'number' ||
          afterUnary.kind === 'identifier' ||
          afterUnary.kind === 'lparen')
      ) {
        return true
      }
    }

    return false
  }

  private parseAdditive(): number {
    let leftValue = this.parseMultiplicative()

    while (true) {
      const token = this.peek()
      if (!token || token.kind !== 'operator' || (token.text !== '+' && token.text !== '-')) {
        break
      }

      this.consume()
      this.hasOperation = true
      const rightValue = this.parseMultiplicative()
      leftValue = token.text === '+' ? leftValue + rightValue : leftValue - rightValue
    }

    return leftValue
  }

  private parseMultiplicative(): number {
    let leftValue = this.parseUnary()

    while (true) {
      const token = this.peek()
      if (!token) {
        break
      }

      if (token.kind === 'lparen' || token.kind === 'identifier') {
        this.hasOperation = true
        const rightValue = this.parsePower()
        leftValue = leftValue * rightValue
        continue
      }

      if (token.kind !== 'operator') {
        break
      }

      if (token.text === '*' || token.text === '/') {
        this.consume()
        this.hasOperation = true
        const rightValue = this.parseUnary()
        if (token.text === '/') {
          if (rightValue === 0) {
            throw new Error('Division by zero')
          }
          leftValue = leftValue / rightValue
        } else {
          leftValue = leftValue * rightValue
        }
        continue
      }

      if (this.isModuloToken(token)) {
        this.consume()
        this.hasOperation = true
        const rightValue = this.parseUnary()
        if (rightValue === 0) {
          throw new Error('Modulo by zero')
        }
        leftValue = leftValue % rightValue
        continue
      }

      break
    }

    return leftValue
  }

  private parseUnary(): number {
    const token = this.peek()
    if (token && token.kind === 'operator' && (token.text === '+' || token.text === '-')) {
      this.consume()
      this.enterDepth()
      const operand = this.parseUnary()
      this.leaveDepth()
      return token.text === '-' ? -operand : operand
    }

    return this.parsePower()
  }

  private parsePower(): number {
    const baseValue = this.parsePostfix()
    const token = this.peek()

    if (token && token.kind === 'operator' && (token.text === '^' || token.text === '**')) {
      this.consume()
      this.hasOperation = true
      this.enterDepth()
      const exponentValue = this.parseUnary()
      this.leaveDepth()
      const powered = Math.pow(baseValue, exponentValue)
      if (!Number.isFinite(powered)) {
        throw new Error('Non-finite power result')
      }
      return powered
    }

    return baseValue
  }

  private parsePostfix(): number {
    let currentValue = this.parsePrimary()

    while (true) {
      const token = this.peek()
      if (!token || token.kind !== 'operator') {
        break
      }
      if (token.text === '!') {
        this.consume()
        this.hasOperation = true
        currentValue = computeFactorial(currentValue)
        continue
      }
      if (token.text !== '%' || this.isModuloToken(token)) {
        break
      }
      this.consume()
      this.hasOperation = true
      currentValue = currentValue / 100
    }

    return currentValue
  }

  private parsePrimary(): number {
    const token = this.peek()
    if (!token) {
      throw new Error('Unexpected end of expression')
    }

    if (token.kind === 'number') {
      this.consume()
      return token.numericValue as number
    }

    if (token.kind === 'lparen') {
      this.consume()
      this.enterDepth()
      const innerValue = this.parseAdditive()
      this.leaveDepth()
      const closing = this.peek()
      if (!closing || closing.kind !== 'rparen') {
        throw new Error('Missing closing parenthesis')
      }
      this.consume()
      return innerValue
    }

    if (token.kind === 'identifier') {
      this.consume()
      const name = token.text
      const nextToken = this.peek()

      if (nextToken && nextToken.kind === 'lparen') {
        return this.parseFunctionCall(name)
      }

      if (Object.hasOwn(MATH_CONSTANTS, name)) {
        return MATH_CONSTANTS[name]
      }

      throw new Error(`Unknown identifier: ${name}`)
    }

    throw new Error(`Unexpected token: ${token.text}`)
  }

  private parseFunctionCall(functionName: string): number {
    this.consume()
    this.hasOperation = true
    this.enterDepth()

    const args: number[] = []
    const maybeClose = this.peek()
    if (!maybeClose || maybeClose.kind === 'rparen') {
      this.leaveDepth()
      throw new Error(`Missing arguments for ${functionName}`)
    }

    args.push(this.parseAdditive())
    while (true) {
      const separator = this.peek()
      if (!separator || separator.kind !== 'comma') {
        break
      }
      this.consume()
      args.push(this.parseAdditive())
    }

    const closing = this.peek()
    if (!closing || closing.kind !== 'rparen') {
      this.leaveDepth()
      throw new Error(`Unclosed function call ${functionName}`)
    }
    this.consume()
    this.leaveDepth()

    if (Object.hasOwn(UNARY_MATH_FUNCTIONS, functionName)) {
      if (args.length !== 1) {
        throw new Error(`Function ${functionName} expects 1 argument`)
      }
      return UNARY_MATH_FUNCTIONS[functionName](args[0])
    }

    if (functionName === 'pow') {
      if (args.length !== 2) {
        throw new Error('Function pow expects 2 arguments')
      }
      return Math.pow(args[0], args[1])
    }

    if (functionName === 'min') {
      return Math.min(...args)
    }

    if (functionName === 'max') {
      return Math.max(...args)
    }

    throw new Error(`Unknown function: ${functionName}`)
  }
}

export function evaluateSafeMathExpression(
  rawInput: string
): { expression: string; formatted: string; numericValue: number } | null {
  if (typeof rawInput !== 'string') {
    return null
  }

  const trimmed = rawInput.trim()
  if (!trimmed || trimmed.length > MAX_EXPRESSION_LENGTH) {
    return null
  }

  const normalized = normalizeMathOperators(trimmed)
  const tokens = tokenizeMathExpression(normalized)
  if (!tokens || tokens.length === 0) {
    return null
  }

  try {
    const parser = new SafeMathParser(tokens)
    const computedValue = parser.parse()
    if (!parser.hasOperation || !Number.isFinite(computedValue)) {
      return null
    }

    const formattedResult = formatCleanMathNumber(computedValue)
    if (!formattedResult) {
      return null
    }

    return {
      expression: trimmed,
      formatted: formattedResult.formatted,
      numericValue: formattedResult.numericValue
    }
  } catch {
    return null
  }
}

type UnitCategory = 'length' | 'mass' | 'temp' | 'data' | 'time' | 'speed' | 'area' | 'volume'

interface UnitDefinition {
  canonical: string
  category: UnitCategory
  displayLabel: string
  factorToBase: number
  defaultTarget: string
  compactCopy?: boolean
}

const CSS_PIXEL_METERS = 0.0254 / 96

const CANONICAL_UNITS: Record<string, UnitDefinition> = {
  mm: { canonical: 'mm', category: 'length', displayLabel: 'mm', factorToBase: 0.001, defaultTarget: 'in' },
  cm: { canonical: 'cm', category: 'length', displayLabel: 'cm', factorToBase: 0.01, defaultTarget: 'in' },
  m: { canonical: 'm', category: 'length', displayLabel: 'm', factorToBase: 1, defaultTarget: 'ft' },
  km: { canonical: 'km', category: 'length', displayLabel: 'km', factorToBase: 1000, defaultTarget: 'mi' },
  in: { canonical: 'in', category: 'length', displayLabel: 'in', factorToBase: 0.0254, defaultTarget: 'cm' },
  ft: { canonical: 'ft', category: 'length', displayLabel: 'ft', factorToBase: 0.3048, defaultTarget: 'm' },
  yd: { canonical: 'yd', category: 'length', displayLabel: 'yd', factorToBase: 0.9144, defaultTarget: 'm' },
  mi: { canonical: 'mi', category: 'length', displayLabel: 'mi', factorToBase: 1609.344, defaultTarget: 'km' },
  px: { canonical: 'px', category: 'length', displayLabel: 'px', factorToBase: CSS_PIXEL_METERS, defaultTarget: 'rem', compactCopy: true },
  rem: { canonical: 'rem', category: 'length', displayLabel: 'rem', factorToBase: CSS_PIXEL_METERS * 16, defaultTarget: 'px', compactCopy: true },

  mg: { canonical: 'mg', category: 'mass', displayLabel: 'mg', factorToBase: 0.001, defaultTarget: 'g' },
  g: { canonical: 'g', category: 'mass', displayLabel: 'g', factorToBase: 1, defaultTarget: 'oz' },
  kg: { canonical: 'kg', category: 'mass', displayLabel: 'kg', factorToBase: 1000, defaultTarget: 'lb' },
  oz: { canonical: 'oz', category: 'mass', displayLabel: 'oz', factorToBase: 28.349523125, defaultTarget: 'g' },
  lb: { canonical: 'lb', category: 'mass', displayLabel: 'lb', factorToBase: 453.59237, defaultTarget: 'kg' },
  jin: { canonical: 'jin', category: 'mass', displayLabel: '斤', factorToBase: 500, defaultTarget: 'kg' },

  c: { canonical: 'c', category: 'temp', displayLabel: '°C', factorToBase: 1, defaultTarget: 'f' },
  f: { canonical: 'f', category: 'temp', displayLabel: '°F', factorToBase: 1, defaultTarget: 'c' },
  k: { canonical: 'k', category: 'temp', displayLabel: 'K', factorToBase: 1, defaultTarget: 'c' },

  b: { canonical: 'b', category: 'data', displayLabel: 'B', factorToBase: 1, defaultTarget: 'kb' },
  kb: { canonical: 'kb', category: 'data', displayLabel: 'KB', factorToBase: 1024, defaultTarget: 'mb' },
  mb: { canonical: 'mb', category: 'data', displayLabel: 'MB', factorToBase: 1024 ** 2, defaultTarget: 'gb' },
  gb: { canonical: 'gb', category: 'data', displayLabel: 'GB', factorToBase: 1024 ** 3, defaultTarget: 'mb' },
  tb: { canonical: 'tb', category: 'data', displayLabel: 'TB', factorToBase: 1024 ** 4, defaultTarget: 'gb' },

  ms: { canonical: 'ms', category: 'time', displayLabel: 'ms', factorToBase: 0.001, defaultTarget: 's' },
  s: { canonical: 's', category: 'time', displayLabel: 's', factorToBase: 1, defaultTarget: 'min' },
  min: { canonical: 'min', category: 'time', displayLabel: 'min', factorToBase: 60, defaultTarget: 'h' },
  h: { canonical: 'h', category: 'time', displayLabel: 'h', factorToBase: 3600, defaultTarget: 'min' },
  d: { canonical: 'd', category: 'time', displayLabel: 'd', factorToBase: 86400, defaultTarget: 'h' },

  mps: { canonical: 'mps', category: 'speed', displayLabel: 'm/s', factorToBase: 1, defaultTarget: 'kmh' },
  kmh: { canonical: 'kmh', category: 'speed', displayLabel: 'km/h', factorToBase: 1000 / 3600, defaultTarget: 'mph' },
  mph: { canonical: 'mph', category: 'speed', displayLabel: 'mph', factorToBase: 1609.344 / 3600, defaultTarget: 'kmh' },
  kn: { canonical: 'kn', category: 'speed', displayLabel: 'kn', factorToBase: 1852 / 3600, defaultTarget: 'kmh' },

  m2: { canonical: 'm2', category: 'area', displayLabel: 'm²', factorToBase: 1, defaultTarget: 'ft2' },
  ft2: { canonical: 'ft2', category: 'area', displayLabel: 'ft²', factorToBase: 0.09290304, defaultTarget: 'm2' },
  km2: { canonical: 'km2', category: 'area', displayLabel: 'km²', factorToBase: 1_000_000, defaultTarget: 'ha' },
  ha: { canonical: 'ha', category: 'area', displayLabel: 'ha', factorToBase: 10_000, defaultTarget: 'acre' },
  acre: { canonical: 'acre', category: 'area', displayLabel: 'acre', factorToBase: 4046.8564224, defaultTarget: 'm2' },
  mu: { canonical: 'mu', category: 'area', displayLabel: '亩', factorToBase: 2000 / 3, defaultTarget: 'm2' },

  ml: { canonical: 'ml', category: 'volume', displayLabel: 'mL', factorToBase: 1, defaultTarget: 'floz' },
  l: { canonical: 'l', category: 'volume', displayLabel: 'L', factorToBase: 1000, defaultTarget: 'gal' },
  gal: { canonical: 'gal', category: 'volume', displayLabel: 'gal', factorToBase: 3785.411784, defaultTarget: 'l' },
  floz: { canonical: 'floz', category: 'volume', displayLabel: 'fl oz', factorToBase: 29.5735295625, defaultTarget: 'ml' },
  cup: { canonical: 'cup', category: 'volume', displayLabel: 'cup', factorToBase: 236.5882365, defaultTarget: 'ml' }
}

const UNIT_ALIAS_MAP: Record<string, string> = {
  mm: 'mm',
  毫米: 'mm',
  cm: 'cm',
  厘米: 'cm',
  m: 'm',
  米: 'm',
  km: 'km',
  千米: 'km',
  公里: 'km',
  in: 'in',
  英寸: 'in',
  ft: 'ft',
  英尺: 'ft',
  yd: 'yd',
  码: 'yd',
  mi: 'mi',
  英里: 'mi',
  px: 'px',
  rem: 'rem',
  mg: 'mg',
  毫克: 'mg',
  g: 'g',
  克: 'g',
  kg: 'kg',
  千克: 'kg',
  公斤: 'kg',
  oz: 'oz',
  盎司: 'oz',
  lb: 'lb',
  lbs: 'lb',
  磅: 'lb',
  jin: 'jin',
  斤: 'jin',
  c: 'c',
  '°c': 'c',
  '℃': 'c',
  摄氏度: 'c',
  f: 'f',
  '°f': 'f',
  '℉': 'f',
  华氏度: 'f',
  k: 'k',
  开尔文: 'k',
  b: 'b',
  kb: 'kb',
  kib: 'kb',
  mb: 'mb',
  mib: 'mb',
  gb: 'gb',
  gib: 'gb',
  tb: 'tb',
  tib: 'tb',
  ms: 'ms',
  毫秒: 'ms',
  s: 's',
  sec: 's',
  秒: 's',
  min: 'min',
  分钟: 'min',
  h: 'h',
  hr: 'h',
  小时: 'h',
  d: 'd',
  day: 'd',
  天: 'd',
  mps: 'mps',
  'm/s': 'mps',
  kmh: 'kmh',
  kph: 'kmh',
  'km/h': 'kmh',
  mph: 'mph',
  kn: 'kn',
  knot: 'kn',
  节: 'kn',
  m2: 'm2',
  'm²': 'm2',
  sqm: 'm2',
  平方米: 'm2',
  平米: 'm2',
  ft2: 'ft2',
  'ft²': 'ft2',
  sqft: 'ft2',
  平方英尺: 'ft2',
  km2: 'km2',
  'km²': 'km2',
  平方公里: 'km2',
  ha: 'ha',
  公顷: 'ha',
  acre: 'acre',
  acres: 'acre',
  英亩: 'acre',
  mu: 'mu',
  亩: 'mu',
  ml: 'ml',
  毫升: 'ml',
  l: 'l',
  升: 'l',
  gal: 'gal',
  加仑: 'gal',
  floz: 'floz',
  液盎司: 'floz',
  cup: 'cup',
  杯: 'cup'
}

function resolveUnitDefinition(rawUnit: string): UnitDefinition | null {
  const normalized = rawUnit.trim().toLowerCase()
  const canonicalKey = UNIT_ALIAS_MAP[normalized]
  if (!canonicalKey) {
    return null
  }
  return CANONICAL_UNITS[canonicalKey] ?? null
}

function convertTemperatureValue(value: number, fromKey: string, toKey: string): number {
  let celsiusValue = value
  if (fromKey === 'f') {
    celsiusValue = ((value - 32) * 5) / 9
  } else if (fromKey === 'k') {
    celsiusValue = value - 273.15
  }

  if (toKey === 'c') {
    return celsiusValue
  }
  if (toKey === 'f') {
    return (celsiusValue * 9) / 5 + 32
  }
  return celsiusValue + 273.15
}

function formatUnitNumber(rawValue: number): string | null {
  if (!Number.isFinite(rawValue)) {
    return null
  }

  const normalizedZero = Object.is(rawValue, -0) || rawValue === 0 ? 0 : rawValue
  if (normalizedZero === 0) {
    return '0'
  }

  const magnitude = Math.abs(normalizedZero)
  if (magnitude >= 0.01 && magnitude < 1e12) {
    const rounded = Number(normalizedZero.toFixed(4))
    const safeRounded = Object.is(rounded, -0) ? 0 : rounded
    return String(safeRounded)
  }

  const cleaned = Number(normalizedZero.toPrecision(4))
  const safeCleaned = Object.is(cleaned, -0) ? 0 : cleaned
  const rawString = String(safeCleaned)
  if (
    (rawString.includes('e') || rawString.includes('E')) &&
    Math.abs(safeCleaned) >= 1e-8 &&
    Math.abs(safeCleaned) < 1e12
  ) {
    return expandExponentialToDecimal(safeCleaned)
  }

  return rawString
}

const EXPLICIT_UNIT_PATTERN =
  /^([+-]?(?:\d+(?:\.\d+)?|\.\d+))\s*([a-z°℃℉²\u4e00-\u9fff][a-z0-9/°℃℉²\u4e00-\u9fff]*)(?:\s+(?:to|in)\s+|\s*(?:->|=>|=|转|换算成|换算)\s*)([a-z°℃℉²\u4e00-\u9fff][a-z0-9/°℃℉²\u4e00-\u9fff]*)$/i

const SINGLE_UNIT_PATTERN =
  /^([+-]?(?:\d+(?:\.\d+)?|\.\d+))\s*([a-z°℃℉²\u4e00-\u9fff][a-z0-9/°℃℉²\u4e00-\u9fff]*)$/i

export function convertOfflineUnit(
  rawInput: string
): { fromLabel: string; toLabel: string; copyValue: string } | null {
  if (typeof rawInput !== 'string') {
    return null
  }

  const trimmed = rawInput.trim()
  if (!trimmed || trimmed.length > MAX_EXPRESSION_LENGTH) {
    return null
  }

  let rawNumberText: string
  let fromUnit: UnitDefinition | null
  let toUnit: UnitDefinition | null

  const explicitMatch = EXPLICIT_UNIT_PATTERN.exec(trimmed)
  if (explicitMatch) {
    rawNumberText = explicitMatch[1]
    fromUnit = resolveUnitDefinition(explicitMatch[2])
    toUnit = resolveUnitDefinition(explicitMatch[3])
  } else {
    const singleMatch = SINGLE_UNIT_PATTERN.exec(trimmed)
    if (!singleMatch) {
      return null
    }
    rawNumberText = singleMatch[1]
    fromUnit = resolveUnitDefinition(singleMatch[2])
    toUnit = fromUnit ? CANONICAL_UNITS[fromUnit.defaultTarget] ?? null : null
  }

  if (!fromUnit || !toUnit) {
    return null
  }

  if (fromUnit.category !== toUnit.category || fromUnit.canonical === toUnit.canonical) {
    return null
  }

  const numericInput = Number(rawNumberText)
  if (!Number.isFinite(numericInput)) {
    return null
  }

  let convertedValue: number
  if (fromUnit.category === 'temp') {
    convertedValue = convertTemperatureValue(numericInput, fromUnit.canonical, toUnit.canonical)
  } else if (fromUnit.canonical === 'px' && toUnit.canonical === 'rem') {
    convertedValue = numericInput / 16
  } else if (fromUnit.canonical === 'rem' && toUnit.canonical === 'px') {
    convertedValue = numericInput * 16
  } else {
    convertedValue = (numericInput * fromUnit.factorToBase) / toUnit.factorToBase
  }

  const formattedInput = formatUnitNumber(numericInput)
  const formattedOutput = formatUnitNumber(convertedValue)
  if (!formattedInput || !formattedOutput) {
    return null
  }

  const fromLabel = `${formattedInput} ${fromUnit.displayLabel}`
  const toLabel = `${formattedOutput} ${toUnit.displayLabel}`
  const copyValue = toUnit.compactCopy
    ? `${formattedOutput}${toUnit.displayLabel}`
    : toLabel

  return {
    fromLabel,
    toLabel,
    copyValue
  }
}

function toHexChannel(channelValue: number): string {
  return channelValue.toString(16).padStart(2, '0')
}

function rgbToHslChannels(red: number, green: number, blue: number): {
  hue: number
  saturation: number
  lightness: number
} {
  const redRatio = red / 255
  const greenRatio = green / 255
  const blueRatio = blue / 255

  const maxChannel = Math.max(redRatio, greenRatio, blueRatio)
  const minChannel = Math.min(redRatio, greenRatio, blueRatio)
  const delta = maxChannel - minChannel
  const lightRatio = (maxChannel + minChannel) / 2

  let hueDegrees = 0
  let satRatio = 0

  if (delta !== 0) {
    satRatio = delta / (1 - Math.abs(2 * lightRatio - 1))
    if (maxChannel === redRatio) {
      hueDegrees = 60 * (((greenRatio - blueRatio) / delta) % 6)
    } else if (maxChannel === greenRatio) {
      hueDegrees = 60 * ((blueRatio - redRatio) / delta + 2)
    } else {
      hueDegrees = 60 * ((redRatio - greenRatio) / delta + 4)
    }
  }

  const normalizedHue = Math.round((hueDegrees + 360) % 360) % 360
  return {
    hue: normalizedHue,
    saturation: Math.round(satRatio * 100),
    lightness: Math.round(lightRatio * 100)
  }
}

function hslToRgbChannels(
  hue: number,
  saturation: number,
  lightness: number
): { red: number; green: number; blue: number } {
  const normalizedHue = hue % 360
  const satRatio = saturation / 100
  const lightRatio = lightness / 100

  const chroma = (1 - Math.abs(2 * lightRatio - 1)) * satRatio
  const secondComponent = chroma * (1 - Math.abs(((normalizedHue / 60) % 2) - 1))
  const matchValue = lightRatio - chroma / 2

  let rawRed = 0
  let rawGreen = 0
  let rawBlue = 0

  if (normalizedHue < 60) {
    rawRed = chroma
    rawGreen = secondComponent
  } else if (normalizedHue < 120) {
    rawRed = secondComponent
    rawGreen = chroma
  } else if (normalizedHue < 180) {
    rawGreen = chroma
    rawBlue = secondComponent
  } else if (normalizedHue < 240) {
    rawGreen = secondComponent
    rawBlue = chroma
  } else if (normalizedHue < 300) {
    rawRed = secondComponent
    rawBlue = chroma
  } else {
    rawRed = chroma
    rawBlue = secondComponent
  }

  return {
    red: Math.round((rawRed + matchValue) * 255),
    green: Math.round((rawGreen + matchValue) * 255),
    blue: Math.round((rawBlue + matchValue) * 255)
  }
}

const HEX_SHORT_PATTERN = /^#([0-9a-f]{3})$/i
const HEX_FULL_PATTERN = /^#([0-9a-f]{6})$/i
const RGB_COMMA_PATTERN = /^rgb\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)$/i
const RGB_SPACE_PATTERN = /^rgb\(\s*(\d+)\s+(\d+)\s+(\d+)\s*\)$/i
const HSL_COMMA_PATTERN = /^hsl\(\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)%\s*,\s*(\d+(?:\.\d+)?)%\s*\)$/i
const HSL_SPACE_PATTERN = /^hsl\(\s*(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)%\s+(\d+(?:\.\d+)?)%\s*\)$/i

export function convertColorLiteral(
  rawInput: string
): { hex: string; rgb: string; hsl: string; swatchColor: string } | null {
  if (typeof rawInput !== 'string') {
    return null
  }

  const trimmed = rawInput.trim()
  if (!trimmed) {
    return null
  }

  let red: number
  let green: number
  let blue: number

  const shortHexMatch = HEX_SHORT_PATTERN.exec(trimmed)
  const fullHexMatch = !shortHexMatch ? HEX_FULL_PATTERN.exec(trimmed) : null
  const rgbMatch =
    !shortHexMatch && !fullHexMatch
      ? RGB_COMMA_PATTERN.exec(trimmed) ?? RGB_SPACE_PATTERN.exec(trimmed)
      : null
  const hslMatch =
    !shortHexMatch && !fullHexMatch && !rgbMatch
      ? HSL_COMMA_PATTERN.exec(trimmed) ?? HSL_SPACE_PATTERN.exec(trimmed)
      : null

  if (shortHexMatch) {
    const digits = shortHexMatch[1].toLowerCase()
    red = parseInt(digits[0] + digits[0], 16)
    green = parseInt(digits[1] + digits[1], 16)
    blue = parseInt(digits[2] + digits[2], 16)
  } else if (fullHexMatch) {
    const digits = fullHexMatch[1].toLowerCase()
    red = parseInt(digits.slice(0, 2), 16)
    green = parseInt(digits.slice(2, 4), 16)
    blue = parseInt(digits.slice(4, 6), 16)
  } else if (rgbMatch) {
    red = Number(rgbMatch[1])
    green = Number(rgbMatch[2])
    blue = Number(rgbMatch[3])
    if (
      !Number.isInteger(red) ||
      !Number.isInteger(green) ||
      !Number.isInteger(blue) ||
      red < 0 ||
      red > 255 ||
      green < 0 ||
      green > 255 ||
      blue < 0 ||
      blue > 255
    ) {
      return null
    }
  } else if (hslMatch) {
    const hue = Number(hslMatch[1])
    const saturation = Number(hslMatch[2])
    const lightness = Number(hslMatch[3])
    if (
      !Number.isFinite(hue) ||
      !Number.isFinite(saturation) ||
      !Number.isFinite(lightness) ||
      hue < 0 ||
      hue > 360 ||
      saturation < 0 ||
      saturation > 100 ||
      lightness < 0 ||
      lightness > 100
    ) {
      return null
    }
    const rgbChannels = hslToRgbChannels(hue, saturation, lightness)
    red = rgbChannels.red
    green = rgbChannels.green
    blue = rgbChannels.blue
  } else {
    return null
  }

  const hex = `#${toHexChannel(red)}${toHexChannel(green)}${toHexChannel(blue)}`
  const rgb = `rgb(${red}, ${green}, ${blue})`
  const hslChannels = rgbToHslChannels(red, green, blue)
  const hsl = `hsl(${hslChannels.hue}, ${hslChannels.saturation}%, ${hslChannels.lightness}%)`

  return {
    hex,
    rgb,
    hsl,
    swatchColor: hex
  }
}

const BANG_QUERY_PATTERN = /^!([a-z0-9]+)\s+([\s\S]+)$/i
const BANG_PREFIX_PATTERN = /^!([a-z0-9]*)$/i
const TIMESTAMP_NOW_PATTERN = /^(?:ts|now|时间戳)$/i
const TIMESTAMP_PREFIX_EPOCH_PATTERN = /^ts\s+(\d{1,13})$/i
const TIMESTAMP_BARE_EPOCH_PATTERN = /^(?:[1-9]\d{9}|[1-9]\d{12})$/
const TIMESTAMP_DATE_PATTERN = /^ts\s+(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/i
const DAYS_RANGE_PATTERN = /^days\s+(\d{4})-(\d{1,2})-(\d{1,2})(?:\s+(?:to|-|至|到)\s+|\s*~\s*)(\d{4})-(\d{1,2})-(\d{1,2})$/i
const DAYS_COUNTDOWN_PATTERN = /^days\s+(\d{4})-(\d{1,2})-(\d{1,2})$/i
const DATE_OFFSET_PATTERN = /^date\s+([+-])\s*(\d+)\s*([dwmy])$/i
const UUID_COMMAND_PATTERN = /^(?:uuid|guid)$/i
const PASSWORD_COMMAND_PATTERN = /^(?:pwd|pass)(?:\s+(\d+))?$/i
const CODEC_COMMAND_PATTERN = /^(b64|b64d|url|urld)\s+([\s\S]+)$/i
const TEXT_LEN_COMMAND_PATTERN = /^len\s+([\s\S]+)$/i
const STRICT_BASE64_PATTERN = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/
const BASE64URL_PATTERN = /^[A-Za-z0-9_-]{4,}$/
const BINARY_CONTROL_CHAR_PATTERN = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/
const EXPLICIT_BASE_CONVERT_PATTERN =
  /^(0x[0-9a-f][0-9a-f_]*|0b[01][01_]*|0o[0-7][0-7_]*|\d[\d_]*)(?:\s+(?:to|in)\s+|\s*(?:->|=>|=|转|换算成|换算)\s*)(hex|hexadecimal|bin|binary|oct|octal|dec|decimal|16进制|十六进制|2进制|二进制|8进制|八进制|10进制|十进制)$/i
const BARE_RADIX_LITERAL_PATTERN = /^(0x[0-9a-f][0-9a-f_]*|0b[01][01_]*|0o[0-7][0-7_]*)$/i

type RadixTarget = 'hex' | 'bin' | 'oct' | 'dec'

const RADIX_TARGET_MAP: Record<string, RadixTarget> = {
  hex: 'hex',
  hexadecimal: 'hex',
  '16进制': 'hex',
  十六进制: 'hex',
  bin: 'bin',
  binary: 'bin',
  '2进制': 'bin',
  二进制: 'bin',
  oct: 'oct',
  octal: 'oct',
  '8进制': 'oct',
  八进制: 'oct',
  dec: 'dec',
  decimal: 'dec',
  '10进制': 'dec',
  十进制: 'dec'
}

function parseNonNegativeRadixLiteral(rawLiteral: string): { value: number; sourceBase: RadixTarget } | null {
  const cleaned = rawLiteral.replace(/_/g, '').toLowerCase()
  let radix = 10
  let digits = cleaned
  let sourceBase: RadixTarget = 'dec'
  if (cleaned.startsWith('0x')) {
    radix = 16
    digits = cleaned.slice(2)
    sourceBase = 'hex'
  } else if (cleaned.startsWith('0b')) {
    radix = 2
    digits = cleaned.slice(2)
    sourceBase = 'bin'
  } else if (cleaned.startsWith('0o')) {
    radix = 8
    digits = cleaned.slice(2)
    sourceBase = 'oct'
  }
  if (!digits || digits.length > 53) {
    return null
  }
  const value = Number.parseInt(digits, radix)
  if (!Number.isSafeInteger(value) || value < 0 || value.toString(radix) !== digits.replace(/^0+(?=.)/, '')) {
    return null
  }
  return { value, sourceBase }
}

function formatNumberInRadix(value: number, target: RadixTarget): string {
  if (target === 'hex') return `0x${value.toString(16)}`
  if (target === 'bin') return `0b${value.toString(2)}`
  if (target === 'oct') return `0o${value.toString(8)}`
  return String(value)
}

export function convertNumberBase(
  rawInput: string
): { mark: string; title: string; meta: string; copyValue: string } | null {
  if (typeof rawInput !== 'string') {
    return null
  }
  const trimmed = rawInput.trim()
  if (!trimmed || trimmed.length > MAX_EXPRESSION_LENGTH) {
    return null
  }

  const explicitMatch = EXPLICIT_BASE_CONVERT_PATTERN.exec(trimmed)
  if (explicitMatch) {
    const parsed = parseNonNegativeRadixLiteral(explicitMatch[1])
    const target = RADIX_TARGET_MAP[explicitMatch[2].toLowerCase()]
    if (!parsed || !target || parsed.sourceBase === target) {
      return null
    }
    const formatted = formatNumberInRadix(parsed.value, target)
    const sourceLabel = formatNumberInRadix(parsed.value, parsed.sourceBase)
    return {
      mark: target.toUpperCase(),
      title: formatted,
      meta: `${sourceLabel} = ${formatted} · 点击复制`,
      copyValue: formatted
    }
  }

  const bareMatch = BARE_RADIX_LITERAL_PATTERN.exec(trimmed)
  if (!bareMatch) {
    return null
  }
  const parsed = parseNonNegativeRadixLiteral(bareMatch[1])
  if (!parsed) {
    return null
  }
  const decimalText = String(parsed.value)
  const hexText = formatNumberInRadix(parsed.value, 'hex')
  const binText = formatNumberInRadix(parsed.value, 'bin')
  const octText = formatNumberInRadix(parsed.value, 'oct')
  const summaryParts = parsed.sourceBase === 'hex'
    ? [hexText, binText, octText]
    : parsed.sourceBase === 'bin'
      ? [binText, hexText, octText]
      : [octText, hexText, binText]
  return {
    mark: 'DEC',
    title: decimalText,
    meta: `${summaryParts.join(' · ')} · 点击复制`,
    copyValue: decimalText
  }
}

const MS_PER_DAY = 86_400_000
const MAX_SAFE_EPOCH_MS = 9_999_999_999_999
const MIN_EPOCH_MS_THRESHOLD = 1_000_000_000_000
const MAX_DATE_OFFSET_AMOUNT = 100_000
const DEFAULT_PASSWORD_LENGTH = 16
const MIN_PASSWORD_LENGTH = 8
const MAX_PASSWORD_LENGTH = 64
const PASSWORD_UPPERCASE = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'
const PASSWORD_LOWERCASE = 'abcdefghijklmnopqrstuvwxyz'
const PASSWORD_DIGITS = '0123456789'
const PASSWORD_SYMBOLS = '!@#$%^&*-_=+'
const PASSWORD_ALL_CHARS = PASSWORD_UPPERCASE + PASSWORD_LOWERCASE + PASSWORD_DIGITS + PASSWORD_SYMBOLS
const CHINESE_WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'] as const

interface ParsedCalendarDate {
  year: number
  month: number
  day: number
  hour: number
  minute: number
  second: number
  date: Date
}

function resolveNowMs(options?: InstantSearchOptions): number {
  if (typeof options?.now === 'number' && Number.isFinite(options.now)) {
    return Math.trunc(options.now)
  }
  return Date.now()
}

function padTwoDigits(value: number): string {
  return String(value).padStart(2, '0')
}

function padFourDigits(value: number): string {
  return String(value).padStart(4, '0')
}

function formatLocalDate(date: Date): string {
  return `${padFourDigits(date.getFullYear())}-${padTwoDigits(date.getMonth() + 1)}-${padTwoDigits(date.getDate())}`
}

function formatLocalDateTime(date: Date): string {
  return `${formatLocalDate(date)} ${padTwoDigits(date.getHours())}:${padTwoDigits(date.getMinutes())}:${padTwoDigits(date.getSeconds())}`
}

function createLocalCalendarDate(year: number, monthIndex: number, day: number): Date {
  const date = new Date(2000, 0, 1)
  date.setFullYear(year, monthIndex, day)
  return date
}

function parseStrictCalendarDate(
  yearText: string,
  monthText: string,
  dayText: string,
  hourText?: string,
  minuteText?: string,
  secondText?: string
): ParsedCalendarDate | null {
  const year = Number(yearText)
  const month = Number(monthText)
  const day = Number(dayText)
  const hour = hourText !== undefined ? Number(hourText) : 0
  const minute = minuteText !== undefined ? Number(minuteText) : 0
  const second = secondText !== undefined ? Number(secondText) : 0

  if (
    !Number.isInteger(year) ||
    !Number.isInteger(month) ||
    !Number.isInteger(day) ||
    !Number.isInteger(hour) ||
    !Number.isInteger(minute) ||
    !Number.isInteger(second)
  ) {
    return null
  }

  if (
    year < 1000 ||
    year > 9999 ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31 ||
    hour < 0 ||
    hour > 23 ||
    minute < 0 ||
    minute > 59 ||
    second < 0 ||
    second > 59
  ) {
    return null
  }

  const date = new Date(year, month - 1, day, hour, minute, second, 0)
  if (
    !Number.isFinite(date.getTime()) ||
    date.getFullYear() !== year ||
    date.getMonth() !== month - 1 ||
    date.getDate() !== day ||
    date.getHours() !== hour ||
    date.getMinutes() !== minute ||
    date.getSeconds() !== second
  ) {
    return null
  }

  return { year, month, day, hour, minute, second, date }
}

function readRandomBytes(length: number, options?: InstantSearchOptions): Uint8Array | null {
  if (length <= 0) {
    return new Uint8Array(0)
  }
  if (typeof options?.getRandomBytes === 'function') {
    const provided = options.getRandomBytes(length)
    if (!(provided instanceof Uint8Array) || provided.length < length) {
      return null
    }
    return provided
  }
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    const buffer = new Uint8Array(length)
    globalThis.crypto.getRandomValues(buffer)
    return buffer
  }
  return null
}

function formatUuidV4FromBytes(sourceBytes: Uint8Array): string {
  const bytes = new Uint8Array(16)
  for (let index = 0; index < 16; index += 1) {
    bytes[index] = sourceBytes[index]
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40
  bytes[8] = (bytes[8] & 0x3f) | 0x80

  const hexParts: string[] = []
  for (let index = 0; index < 16; index += 1) {
    hexParts.push(bytes[index].toString(16).padStart(2, '0'))
  }

  return [
    hexParts.slice(0, 4).join(''),
    hexParts.slice(4, 6).join(''),
    hexParts.slice(6, 8).join(''),
    hexParts.slice(8, 10).join(''),
    hexParts.slice(10, 16).join('')
  ].join('-')
}

export function generateUuidV4(options?: InstantSearchOptions): string | null {
  if (typeof options?.generateUuid === 'function') {
    const customUuid = options.generateUuid()
    return typeof customUuid === 'string' && customUuid.length > 0 ? customUuid : null
  }
  if (typeof options?.getRandomBytes === 'function') {
    const customBytes = readRandomBytes(16, options)
    return customBytes ? formatUuidV4FromBytes(customBytes) : null
  }
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID()
  }
  const fallbackBytes = readRandomBytes(16)
  return fallbackBytes ? formatUuidV4FromBytes(fallbackBytes) : null
}

export function generateStrongPassword(
  requestedLength = DEFAULT_PASSWORD_LENGTH,
  options?: InstantSearchOptions
): string | null {
  if (!Number.isFinite(requestedLength)) {
    return null
  }
  const targetLength = Math.min(
    MAX_PASSWORD_LENGTH,
    Math.max(MIN_PASSWORD_LENGTH, Math.trunc(requestedLength))
  )

  let bytePool: Uint8Array = new Uint8Array(0)
  let byteCursor = 0

  const nextByte = (): number | null => {
    if (byteCursor >= bytePool.length) {
      const refilled = readRandomBytes(32, options)
      if (!refilled || refilled.length === 0) {
        return null
      }
      bytePool = refilled
      byteCursor = 0
    }
    const byteValue = bytePool[byteCursor]
    byteCursor += 1
    return byteValue
  }

  const nextUniformInt = (range: number): number | null => {
    if (range <= 1) {
      return 0
    }
    const maxUnbiased = Math.floor(256 / range) * range
    let lastByte = 0
    for (let attempt = 0; attempt < 256; attempt += 1) {
      const sample = nextByte()
      if (sample === null) {
        return null
      }
      lastByte = sample
      if (sample < maxUnbiased) {
        return sample % range
      }
    }
    return lastByte % range
  }

  const requiredPools = [
    PASSWORD_UPPERCASE,
    PASSWORD_LOWERCASE,
    PASSWORD_DIGITS,
    PASSWORD_SYMBOLS
  ]
  const characters: string[] = []

  for (const pool of requiredPools) {
    const pickedIndex = nextUniformInt(pool.length)
    if (pickedIndex === null) {
      return null
    }
    characters.push(pool[pickedIndex])
  }

  for (let index = requiredPools.length; index < targetLength; index += 1) {
    const pickedIndex = nextUniformInt(PASSWORD_ALL_CHARS.length)
    if (pickedIndex === null) {
      return null
    }
    characters.push(PASSWORD_ALL_CHARS[pickedIndex])
  }

  for (let index = characters.length - 1; index > 0; index -= 1) {
    const swapIndex = nextUniformInt(index + 1)
    if (swapIndex === null) {
      return null
    }
    const currentChar = characters[index]
    characters[index] = characters[swapIndex]
    characters[swapIndex] = currentChar
  }

  return characters.join('')
}

export function encodeBase64Utf8(text: string): string {
  const bytes = new TextEncoder().encode(text)
  const chunks: string[] = []
  const chunkSize = 0x8000
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    const slice = bytes.subarray(offset, offset + chunkSize)
    chunks.push(String.fromCharCode(...slice))
  }
  return btoa(chunks.join(''))
}

export function decodeBase64Utf8(rawEncoded: string): string | null {
  if (typeof rawEncoded !== 'string') {
    return null
  }
  const compact = rawEncoded.trim()
  if (!compact) {
    return null
  }

  let normalized = compact
  let isUnpaddedBase64Url = false
  if (!STRICT_BASE64_PATTERN.test(compact)) {
    const looksBase64Url =
      BASE64URL_PATTERN.test(compact) &&
      compact.length % 4 !== 1 &&
      (compact.includes('-') || compact.includes('_') || compact.length >= 8)
    if (!looksBase64Url) {
      return null
    }
    isUnpaddedBase64Url = true
    const standardChars = compact.replace(/-/g, '+').replace(/_/g, '/')
    const remainder = standardChars.length % 4
    normalized = remainder === 0 ? standardChars : standardChars + '='.repeat(4 - remainder)
  }

  try {
    const binaryText = atob(normalized)
    const bytes = new Uint8Array(binaryText.length)
    for (let index = 0; index < binaryText.length; index += 1) {
      bytes[index] = binaryText.charCodeAt(index)
    }
    const decoded = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    if (isUnpaddedBase64Url && BINARY_CONTROL_CHAR_PATTERN.test(decoded)) {
      return null
    }
    return decoded
  } catch {
    return null
  }
}

function evaluateUnixTimestampUtility(
  trimmed: string,
  options?: InstantSearchOptions
): NewtabInstantSearchItem | null {
  if (TIMESTAMP_NOW_PATTERN.test(trimmed)) {
    const nowMs = resolveNowMs(options)
    const unixSeconds = Math.floor(nowMs / 1000)
    const localText = formatLocalDateTime(new Date(nowMs))
    return {
      kind: 'copy',
      id: 'instant-ts:now',
      mark: 'TS',
      title: String(unixSeconds),
      meta: `${nowMs} ms · ${localText} · 点击复制`,
      copyValue: String(unixSeconds),
      submitOnEnter: false
    }
  }

  const prefixedEpochMatch = TIMESTAMP_PREFIX_EPOCH_PATTERN.exec(trimmed)
  const bareEpochMatch = !prefixedEpochMatch ? TIMESTAMP_BARE_EPOCH_PATTERN.exec(trimmed) : null
  if (prefixedEpochMatch || bareEpochMatch) {
    const digitText = prefixedEpochMatch ? prefixedEpochMatch[1] : bareEpochMatch![0]
    const rawNumber = Number(digitText)
    if (!Number.isSafeInteger(rawNumber) || rawNumber < 0 || rawNumber > MAX_SAFE_EPOCH_MS) {
      return null
    }
    const isMilliseconds = digitText.length === 13 || rawNumber >= MIN_EPOCH_MS_THRESHOLD
    const epochMs = isMilliseconds ? rawNumber : rawNumber * 1000
    const date = new Date(epochMs)
    if (
      !Number.isFinite(date.getTime()) ||
      date.getUTCFullYear() < 1970 ||
      date.getUTCFullYear() > 9999 ||
      date.getFullYear() < 1000 ||
      date.getFullYear() > 9999
    ) {
      return null
    }
    const localText = formatLocalDateTime(date)
    const unitLabel = isMilliseconds ? `${rawNumber} ms` : `${rawNumber} s`
    return {
      kind: 'copy',
      id: `instant-ts:${epochMs}`,
      mark: 'TS',
      title: localText,
      meta: `${unitLabel} · UTC ${date.toISOString()} · 点击复制`,
      copyValue: localText,
      submitOnEnter: false
    }
  }

  const dateStringMatch = TIMESTAMP_DATE_PATTERN.exec(trimmed)
  if (dateStringMatch) {
    const parsed = parseStrictCalendarDate(
      dateStringMatch[1],
      dateStringMatch[2],
      dateStringMatch[3],
      dateStringMatch[4],
      dateStringMatch[5],
      dateStringMatch[6]
    )
    if (!parsed) {
      return null
    }
    const epochMs = parsed.date.getTime()
    const unixSeconds = Math.floor(epochMs / 1000)
    return {
      kind: 'copy',
      id: `instant-ts-date:${unixSeconds}`,
      mark: 'TS',
      title: String(unixSeconds),
      meta: `${epochMs} ms · ${parsed.date.toISOString()} · 点击复制`,
      copyValue: String(unixSeconds),
      submitOnEnter: false
    }
  }

  return null
}

function evaluateDateUtility(
  trimmed: string,
  options?: InstantSearchOptions
): NewtabInstantSearchItem | null {
  const rangeMatch = DAYS_RANGE_PATTERN.exec(trimmed)
  if (rangeMatch) {
    const startParsed = parseStrictCalendarDate(rangeMatch[1], rangeMatch[2], rangeMatch[3])
    const endParsed = parseStrictCalendarDate(rangeMatch[4], rangeMatch[5], rangeMatch[6])
    if (!startParsed || !endParsed) {
      return null
    }
    const startUtc = Date.UTC(startParsed.year, startParsed.month - 1, startParsed.day)
    const endUtc = Date.UTC(endParsed.year, endParsed.month - 1, endParsed.day)
    const diffDays = Math.abs(Math.round((endUtc - startUtc) / MS_PER_DAY))
    const startText = formatLocalDate(startParsed.date)
    const endText = formatLocalDate(endParsed.date)
    return {
      kind: 'copy',
      id: `instant-days-range:${startText}:${endText}`,
      mark: 'DAY',
      title: `${diffDays} 天`,
      meta: `${startText} 至 ${endText} 相差 ${diffDays} 天 · 点击复制`,
      copyValue: String(diffDays),
      submitOnEnter: false
    }
  }

  const countdownMatch = DAYS_COUNTDOWN_PATTERN.exec(trimmed)
  if (countdownMatch) {
    const targetParsed = parseStrictCalendarDate(
      countdownMatch[1],
      countdownMatch[2],
      countdownMatch[3]
    )
    if (!targetParsed) {
      return null
    }
    const nowDate = new Date(resolveNowMs(options))
    const todayUtc = Date.UTC(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate())
    const targetUtc = Date.UTC(targetParsed.year, targetParsed.month - 1, targetParsed.day)
    const diffDays = Math.round((targetUtc - todayUtc) / MS_PER_DAY)
    const targetText = formatLocalDate(targetParsed.date)
    const todayText = formatLocalDate(nowDate)
    const weekdayText = CHINESE_WEEKDAYS[targetParsed.date.getDay()]

    let title: string
    let copyValue: string
    if (diffDays > 0) {
      title = `距离 ${targetText} 还有 ${diffDays} 天`
      copyValue = String(diffDays)
    } else if (diffDays < 0) {
      const elapsedDays = Math.abs(diffDays)
      title = `距离 ${targetText} 已过去 ${elapsedDays} 天`
      copyValue = String(elapsedDays)
    } else {
      title = `${targetText} 就是今天`
      copyValue = '0'
    }

    return {
      kind: 'copy',
      id: `instant-days:${targetText}`,
      mark: 'DAY',
      title,
      meta: `今天 ${todayText} · ${targetText}（${weekdayText}） · 点击复制天数`,
      copyValue,
      submitOnEnter: false
    }
  }

  const offsetMatch = DATE_OFFSET_PATTERN.exec(trimmed)
  if (offsetMatch) {
    const signChar = offsetMatch[1]
    const sign = signChar === '-' ? -1 : 1
    const amount = Number(offsetMatch[2])
    const unit = offsetMatch[3].toLowerCase()
    if (!Number.isSafeInteger(amount) || amount < 0 || amount > MAX_DATE_OFFSET_AMOUNT) {
      return null
    }

    const nowDate = new Date(resolveNowMs(options))
    const baseYear = nowDate.getFullYear()
    const baseMonth = nowDate.getMonth()
    const baseDay = nowDate.getDate()
    let targetDate: Date

    if (unit === 'd') {
      targetDate = createLocalCalendarDate(baseYear, baseMonth, baseDay + sign * amount)
    } else if (unit === 'w') {
      targetDate = createLocalCalendarDate(baseYear, baseMonth, baseDay + sign * amount * 7)
    } else {
      const monthDelta = unit === 'y' ? sign * amount * 12 : sign * amount
      const totalMonthIndex = baseMonth + monthDelta
      const targetYear = baseYear + Math.floor(totalMonthIndex / 12)
      if (targetYear < 1 || targetYear > 9999) {
        return null
      }
      const normalizedMonth = ((totalMonthIndex % 12) + 12) % 12
      const maxDayInMonth = createLocalCalendarDate(targetYear, normalizedMonth + 1, 0).getDate()
      const clampedDay = Math.min(baseDay, maxDayInMonth)
      targetDate = createLocalCalendarDate(targetYear, normalizedMonth, clampedDay)
    }

    if (
      !Number.isFinite(targetDate.getTime()) ||
      targetDate.getFullYear() < 1 ||
      targetDate.getFullYear() > 9999
    ) {
      return null
    }

    const targetText = formatLocalDate(targetDate)
    const todayText = formatLocalDate(nowDate)
    const weekdayText = CHINESE_WEEKDAYS[targetDate.getDay()]
    return {
      kind: 'copy',
      id: `instant-date:${signChar}${amount}${unit}`,
      mark: 'DAT',
      title: `${targetText}（${weekdayText}）`,
      meta: `${todayText} 偏移 ${signChar}${amount}${unit} · 点击复制日期`,
      copyValue: targetText,
      submitOnEnter: false
    }
  }

  return null
}

function evaluateCryptoUtility(
  trimmed: string,
  options?: InstantSearchOptions
): NewtabInstantSearchItem | null {
  if (UUID_COMMAND_PATTERN.test(trimmed)) {
    const uuid = generateUuidV4(options)
    if (!uuid) {
      return null
    }
    return {
      kind: 'copy',
      id: 'instant-uuid',
      mark: 'UID',
      title: uuid,
      meta: 'UUID v4 · 点击复制',
      copyValue: uuid,
      submitOnEnter: false
    }
  }

  const passwordMatch = PASSWORD_COMMAND_PATTERN.exec(trimmed)
  if (passwordMatch) {
    const requestedLength = passwordMatch[1] ? Number(passwordMatch[1]) : DEFAULT_PASSWORD_LENGTH
    const password = generateStrongPassword(requestedLength, options)
    if (!password) {
      return null
    }
    return {
      kind: 'copy',
      id: `instant-pwd:${password.length}`,
      mark: 'PWD',
      title: password,
      meta: `${password.length} 位强密码（含大小写/数字/符号） · 点击复制`,
      copyValue: password,
      submitOnEnter: false
    }
  }

  return null
}

function evaluateCodecAndTextUtility(trimmed: string): NewtabInstantSearchItem | null {
  const codecMatch = CODEC_COMMAND_PATTERN.exec(trimmed)
  if (codecMatch) {
    const mode = codecMatch[1].toLowerCase()
    const payload = codecMatch[2]

    if (mode === 'b64') {
      const encoded = encodeBase64Utf8(payload)
      return {
        kind: 'copy',
        id: `instant-b64:${encoded}`,
        mark: 'B64',
        title: encoded,
        meta: 'Base64 编码（UTF-8） · 点击复制',
        copyValue: encoded,
        submitOnEnter: false
      }
    }

    if (mode === 'b64d') {
      const decoded = decodeBase64Utf8(payload)
      if (decoded === null) {
        return null
      }
      return {
        kind: 'copy',
        id: `instant-b64d:${payload.trim()}`,
        mark: 'B64',
        title: decoded,
        meta: 'Base64 解码（UTF-8） · 点击复制',
        copyValue: decoded,
        submitOnEnter: false
      }
    }

    if (mode === 'url') {
      const encoded = encodeURIComponent(payload)
      return {
        kind: 'copy',
        id: `instant-url:${encoded}`,
        mark: 'URL',
        title: encoded,
        meta: 'URL 编码 · 点击复制',
        copyValue: encoded,
        submitOnEnter: false
      }
    }

    if (mode === 'urld') {
      try {
        const decoded = decodeURIComponent(payload)
        return {
          kind: 'copy',
          id: `instant-urld:${payload}`,
          mark: 'URL',
          title: decoded,
          meta: 'URL 解码 · 点击复制',
          copyValue: decoded,
          submitOnEnter: false
        }
      } catch {
        return null
      }
    }
  }

  const textLenMatch = TEXT_LEN_COMMAND_PATTERN.exec(trimmed)
  if (textLenMatch) {
    const payload = textLenMatch[1]
    const charCount = Array.from(payload).length
    const byteCount = new TextEncoder().encode(payload).length
    const trimmedPayload = payload.trim()
    const wordCount = trimmedPayload ? trimmedPayload.split(/\s+/).length : 0
    return {
      kind: 'copy',
      id: `instant-len:${charCount}:${byteCount}:${wordCount}`,
      mark: 'LEN',
      title: `${charCount} 字符 · ${byteCount} 字节 · ${wordCount} 词`,
      meta: `文本统计 · 点击复制字符数 ${charCount}`,
      copyValue: String(charCount),
      submitOnEnter: false
    }
  }

  return null
}

function buildBangHelpItem(bang: NewtabSearchBang): NewtabInstantSearchItem {
  return {
    kind: 'bang-help',
    id: `bang-help:${bang.key}`,
    mark: bang.key.toUpperCase().slice(0, 3),
    title: `!${bang.key} · ${bang.label}`,
    meta: `${bang.domain} · 输入关键词直达搜索`,
    prefix: `!${bang.key} `,
    bangKey: bang.key
  }
}

function mergeSearchBangs(extraBangs: readonly NewtabSearchBang[]): NewtabSearchBang[] {
  const merged: NewtabSearchBang[] = []
  const seenKeys = new Set<string>()
  for (const bang of extraBangs) {
    const key = bang.key.toLowerCase()
    if (!key || seenKeys.has(key)) {
      continue
    }
    seenKeys.add(key)
    merged.push(bang)
  }
  for (const bang of NEWTAB_SEARCH_BANGS) {
    const key = bang.key.toLowerCase()
    if (!seenKeys.has(key)) {
      seenKeys.add(key)
      merged.push(bang)
    }
  }
  return merged
}

export function resolveNewtabInstantSearch(
  rawQuery: string,
  extraBangs: readonly NewtabSearchBang[] = [],
  options?: InstantSearchOptions
): NewtabInstantSearchItem[] {
  if (typeof rawQuery !== 'string') {
    return []
  }

  const trimmed = rawQuery.trim()
  if (!trimmed) {
    return []
  }

  try {
    if (trimmed.startsWith('!')) {
      const allBangs = extraBangs.length > 0
        ? mergeSearchBangs(extraBangs)
        : NEWTAB_SEARCH_BANGS
      const bangLookup = extraBangs.length > 0
        ? new Map(allBangs.map((bang) => [bang.key.toLowerCase(), bang]))
        : BANG_BY_KEY

      const bangQueryMatch = BANG_QUERY_PATTERN.exec(trimmed)
      if (bangQueryMatch) {
        const key = bangQueryMatch[1].toLowerCase()
        const query = bangQueryMatch[2].trim()
        const bang = bangLookup.get(key)
        if (!bang || !query) {
          return []
        }

        const url = bang.buildUrl(query)
        return [
          {
            kind: 'bang',
            id: `bang:${bang.key}:${query}`,
            mark: bang.key.toUpperCase().slice(0, 3),
            title: url ? `在 ${bang.label} 搜索 “${query}”` : `请在设置中更新 !${bang.key} 的搜索模板`,
            meta: url ? `!${bang.key} · ${bang.domain}` : '用 {q} 指定关键词位置。',
            url,
            bangKey: bang.key,
            query
          }
        ]
      }

      const bangPrefixMatch = BANG_PREFIX_PATTERN.exec(trimmed)
      if (!bangPrefixMatch) {
        return []
      }

      const partialKey = bangPrefixMatch[1].toLowerCase()
      if (!partialKey) {
        return allBangs.slice(0, MAX_BANG_HELP_ITEMS).map(buildBangHelpItem)
      }

      const prefixMatches = allBangs.filter((bang) =>
        bang.key.toLowerCase().startsWith(partialKey)
      )
      const secondaryMatches = allBangs.filter(
        (bang) =>
          !bang.key.toLowerCase().startsWith(partialKey) &&
          (bang.label.toLowerCase().includes(partialKey) ||
            bang.domain.toLowerCase().includes(partialKey))
      )

      return [...prefixMatches, ...secondaryMatches]
        .slice(0, MAX_BANG_HELP_ITEMS)
        .map(buildBangHelpItem)
    }

    const items: NewtabInstantSearchItem[] = []

    const timestampItem = evaluateUnixTimestampUtility(trimmed, options)
    if (timestampItem) {
      items.push(timestampItem)
    }

    const dateItem = evaluateDateUtility(trimmed, options)
    if (dateItem) {
      items.push(dateItem)
    }

    const cryptoItem = evaluateCryptoUtility(trimmed, options)
    if (cryptoItem) {
      items.push(cryptoItem)
    }

    const codecOrTextItem = evaluateCodecAndTextUtility(trimmed)
    if (codecOrTextItem) {
      items.push(codecOrTextItem)
    }

    const colorResult = convertColorLiteral(trimmed)
    if (colorResult) {
      const startedWithHex = trimmed.startsWith('#')
      const primaryValue = startedWithHex ? colorResult.rgb : colorResult.hex
      const secondarySummary = startedWithHex
        ? `${colorResult.hex} · ${colorResult.hsl}`
        : `${colorResult.rgb} · ${colorResult.hsl}`

      items.push({
        kind: 'copy',
        id: `instant-color:${colorResult.hex}`,
        mark: 'CLR',
        title: primaryValue,
        meta: `${secondarySummary} · 点击复制`,
        copyValue: primaryValue,
        swatchColor: colorResult.swatchColor,
        submitOnEnter: true
      })
    }

    const unitResult = convertOfflineUnit(trimmed)
    if (unitResult) {
      items.push({
        kind: 'copy',
        id: `instant-unit:${unitResult.fromLabel}->${unitResult.toLabel}`,
        mark: '↔',
        title: unitResult.toLabel,
        meta: `${unitResult.fromLabel} = ${unitResult.toLabel} · 点击复制`,
        copyValue: unitResult.copyValue,
        submitOnEnter: true
      })
    }

    const baseResult = convertNumberBase(trimmed)
    if (baseResult) {
      items.push({
        kind: 'copy',
        id: `instant-base:${baseResult.mark}:${baseResult.copyValue}`,
        mark: baseResult.mark,
        title: baseResult.title,
        meta: baseResult.meta,
        copyValue: baseResult.copyValue,
        submitOnEnter: false
      })
    }

    const mathResult = evaluateSafeMathExpression(trimmed)
    if (mathResult) {
      items.push({
        kind: 'copy',
        id: `instant-math:${mathResult.expression}`,
        mark: '=',
        title: mathResult.formatted,
        meta: `${mathResult.expression} · 点击复制`,
        copyValue: mathResult.formatted,
        submitOnEnter: true
      })
    }

    return items
  } catch {
    return []
  }
}

export const evaluateInstantSearch = resolveNewtabInstantSearch
