import { getLocalStorage, setLocalStorage, withLocalStorageTransaction } from '../shared/storage.js'
import {
  DEFAULT_CALCULATOR_BASE_FONT_SIZE_PX,
  MAX_CALCULATOR_BASE_FONT_SIZE_PX,
  MAX_CALCULATOR_EXPRESSION_LENGTH,
  MAX_CALCULATOR_HISTORY,
  MAX_CALCULATOR_RESULT_LENGTH,
  MIN_CALCULATOR_BASE_FONT_SIZE_PX,
  NEWTAB_CALCULATOR_STORAGE_KEY,
  cleanCalculatorText,
  createDefaultNewtabCalculatorState,
  isValidCalculatorCategory,
  normalizeCalculatorBaseFontSize,
  normalizeNewtabCalculatorState,
  type CalculatorCategory,
  type CalculatorHistoryEntry,
  type NewtabCalculatorState
} from '../shared/newtab-calculator-core.js'

export {
  DEFAULT_CALCULATOR_BASE_FONT_SIZE_PX,
  MAX_CALCULATOR_BASE_FONT_SIZE_PX,
  MAX_CALCULATOR_EXPRESSION_LENGTH,
  MAX_CALCULATOR_HISTORY,
  MAX_CALCULATOR_RESULT_LENGTH,
  MIN_CALCULATOR_BASE_FONT_SIZE_PX,
  NEWTAB_CALCULATOR_STORAGE_KEY,
  cleanCalculatorText,
  createDefaultNewtabCalculatorState,
  isValidCalculatorCategory,
  normalizeCalculatorBaseFontSize,
  normalizeNewtabCalculatorState,
  type CalculatorCategory,
  type CalculatorHistoryEntry,
  type NewtabCalculatorState
}

export interface CalculatorOutputItem {
  label: string
  value: string
}

export interface CalculatorSuccessResult {
  ok: true
  category: CalculatorCategory
  categoryLabel: string
  expression: string
  result: string
  hint?: string
  items: CalculatorOutputItem[]
  swatchHex?: string
}

export interface CalculatorErrorResult {
  ok: false
  category: CalculatorCategory
  categoryLabel: string
  expression: string
  error: string
}

export type CalculatorEvaluationResult = CalculatorSuccessResult | CalculatorErrorResult

export interface EvaluateCalculatorOptions {
  baseFontSizePx?: number
  now?: Date
}

export const CALCULATOR_QUICK_EXAMPLES: readonly { label: string; expression: string }[] = [
  { label: '16px to rem', expression: '16px to rem' },
  { label: '#3b82f6', expression: '#3b82f6' },
  { label: 'now', expression: 'now' },
  { label: '255 to hex', expression: '255 to hex' }
]

const CONTROL_CHAR_PATTERN = /[\u0000-\u001F\u007F-\u009F\u200B-\u200D\uFEFF]/g
const MAX_PARSER_DEPTH = 48
const MAX_BASE_DIGIT_LENGTH = 64
const MAX_SAFE_BIGINT = BigInt(Number.MAX_SAFE_INTEGER)
const HEX_SWATCH_PATTERN = /^#[0-9a-f]{6}$/

const CATEGORY_LABELS: Record<CalculatorCategory, string> = {
  math: '数学',
  unit: '换算',
  color: '色值',
  timestamp: '时间',
  base: '进制'
}

type UnitGroup = 'css' | 'length' | 'weight' | 'temperature' | 'storage' | 'time'

interface UnitDefinition {
  id: string
  group: UnitGroup
  display: string
  compact?: boolean
  factorToBase?: number
}

const UNIT_GROUP_LABELS: Record<UnitGroup, string> = {
  css: 'CSS',
  length: '长度',
  weight: '重量',
  temperature: '温度',
  storage: '存储',
  time: '时间'
}

const UNIT_DEFINITIONS: readonly { aliases: readonly string[]; def: UnitDefinition }[] = [
  { aliases: ['px'], def: { id: 'px', group: 'css', display: 'px', compact: true } },
  { aliases: ['rem'], def: { id: 'rem', group: 'css', display: 'rem', compact: true } },
  { aliases: ['em'], def: { id: 'em', group: 'css', display: 'em', compact: true } },
  { aliases: ['pt'], def: { id: 'pt', group: 'css', display: 'pt', compact: true } },
  { aliases: ['mm'], def: { id: 'mm', group: 'length', display: 'mm', factorToBase: 0.001 } },
  { aliases: ['cm'], def: { id: 'cm', group: 'length', display: 'cm', factorToBase: 0.01 } },
  { aliases: ['m'], def: { id: 'm', group: 'length', display: 'm', factorToBase: 1 } },
  { aliases: ['km'], def: { id: 'km', group: 'length', display: 'km', factorToBase: 1000 } },
  { aliases: ['in', 'inch', 'inches'], def: { id: 'in', group: 'length', display: 'in', factorToBase: 0.0254 } },
  { aliases: ['ft', 'foot', 'feet'], def: { id: 'ft', group: 'length', display: 'ft', factorToBase: 0.3048 } },
  { aliases: ['yd', 'yard', 'yards'], def: { id: 'yd', group: 'length', display: 'yd', factorToBase: 0.9144 } },
  { aliases: ['mi', 'mile', 'miles'], def: { id: 'mi', group: 'length', display: 'mi', factorToBase: 1609.344 } },
  { aliases: ['mg'], def: { id: 'mg', group: 'weight', display: 'mg', factorToBase: 0.001 } },
  { aliases: ['g'], def: { id: 'g', group: 'weight', display: 'g', factorToBase: 1 } },
  { aliases: ['kg'], def: { id: 'kg', group: 'weight', display: 'kg', factorToBase: 1000 } },
  { aliases: ['oz', 'ounce', 'ounces'], def: { id: 'oz', group: 'weight', display: 'oz', factorToBase: 28.349523125 } },
  { aliases: ['lb', 'lbs', 'pound', 'pounds'], def: { id: 'lb', group: 'weight', display: 'lb', factorToBase: 453.59237 } },
  { aliases: ['c', '°c', '℃', 'celsius'], def: { id: 'c', group: 'temperature', display: '°C' } },
  { aliases: ['f', '°f', '℉', 'fahrenheit'], def: { id: 'f', group: 'temperature', display: '°F' } },
  { aliases: ['k', '°k', 'kelvin'], def: { id: 'k', group: 'temperature', display: 'K' } },
  { aliases: ['b', 'byte', 'bytes'], def: { id: 'b', group: 'storage', display: 'B', factorToBase: 1 } },
  { aliases: ['kb'], def: { id: 'kb', group: 'storage', display: 'KB', factorToBase: 1024 } },
  { aliases: ['mb'], def: { id: 'mb', group: 'storage', display: 'MB', factorToBase: 1024 ** 2 } },
  { aliases: ['gb'], def: { id: 'gb', group: 'storage', display: 'GB', factorToBase: 1024 ** 3 } },
  { aliases: ['tb'], def: { id: 'tb', group: 'storage', display: 'TB', factorToBase: 1024 ** 4 } },
  { aliases: ['ms'], def: { id: 'ms', group: 'time', display: 'ms', factorToBase: 0.001 } },
  { aliases: ['s', 'sec', 'secs', 'second', 'seconds'], def: { id: 's', group: 'time', display: 's', factorToBase: 1 } },
  { aliases: ['min', 'mins', 'minute', 'minutes'], def: { id: 'min', group: 'time', display: 'min', factorToBase: 60 } },
  { aliases: ['h', 'hr', 'hrs', 'hour', 'hours'], def: { id: 'h', group: 'time', display: 'h', factorToBase: 3600 } },
  { aliases: ['d', 'day', 'days'], def: { id: 'd', group: 'time', display: 'd', factorToBase: 86400 } },
  { aliases: ['w', 'wk', 'week', 'weeks'], def: { id: 'w', group: 'time', display: 'w', factorToBase: 604800 } }
]

const UNIT_MAP = new Map<string, UnitDefinition>()
for (const entry of UNIT_DEFINITIONS) {
  for (const alias of entry.aliases) {
    UNIT_MAP.set(alias, entry.def)
  }
}

type BaseTarget = 'dec' | 'hex' | 'bin' | 'oct'

const BASE_TARGET_MAP = new Map<string, BaseTarget>([
  ['dec', 'dec'],
  ['decimal', 'dec'],
  ['十进制', 'dec'],
  ['hex', 'hex'],
  ['hexadecimal', 'hex'],
  ['十六进制', 'hex'],
  ['bin', 'bin'],
  ['binary', 'bin'],
  ['二进制', 'bin'],
  ['oct', 'oct'],
  ['octal', 'oct'],
  ['八进制', 'oct']
])

const SINGLE_ARG_FUNCTIONS = new Set([
  'sqrt',
  'abs',
  'floor',
  'ceil',
  'ln',
  'sin',
  'cos',
  'tan'
])

const MULTI_ARG_FUNCTIONS = new Set([
  'round',
  'pow',
  'log',
  'min',
  'max'
])

const MATH_CONSTANTS = new Map<string, number>([
  ['pi', Math.PI],
  ['e', Math.E]
])

class MathEvalError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'MathEvalError'
  }
}

type MathToken =
  | { type: 'number'; value: number }
  | { type: 'ident'; name: string }
  | { type: 'operator'; op: '+' | '-' | '*' | '/' | '%' | '^' }
  | { type: 'lparen' }
  | { type: 'rparen' }
  | { type: 'comma' }
  | { type: 'eof' }

interface EvalNode {
  value: number
  isPercent: boolean
}

function nextMonotonicTimestamp(previous: number, now = Date.now()): number {
  return Math.max(Math.round(now), Math.round(previous) + 1)
}

function normalizeNumericResult(value: number): number {
  if (!Number.isFinite(value)) {
    return value
  }
  if (Object.is(value, -0) || value === 0) {
    return 0
  }
  if (Number.isSafeInteger(value)) {
    return value
  }
  const precision = Math.abs(value) >= 1e12 ? 15 : 12
  const cleaned = Number(value.toPrecision(precision))
  return Object.is(cleaned, -0) ? 0 : cleaned
}

export function formatCalculatorNumber(rawValue: number): string {
  const value = normalizeNumericResult(rawValue)
  if (!Number.isFinite(value)) {
    return String(value)
  }
  if (value === 0) {
    return '0'
  }
  if (Number.isSafeInteger(value)) {
    return String(value)
  }
  const absValue = Math.abs(value)
  if (absValue >= 1e16 || absValue < 1e-9) {
    return value.toExponential().replace(/\.?0+e/, 'e')
  }
  const rawString = String(value)
  if (!rawString.includes('e') && !rawString.includes('E')) {
    return rawString
  }
  const fixed = value.toFixed(12).replace(/\.?0+$/, '')
  return fixed === '-0' ? '0' : fixed
}

function formatNumberWithThousands(formatted: string): string {
  if (formatted.includes('e') || formatted.includes('E')) {
    return formatted
  }
  const parts = formatted.split('.')
  const integerPart = parts[0] ?? ''
  const fractionPart = parts[1]
  const grouped = integerPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  return fractionPart !== undefined ? `${grouped}.${fractionPart}` : grouped
}

function isAsciiLetter(char: string): boolean {
  return (char >= 'a' && char <= 'z') || (char >= 'A' && char <= 'Z')
}

function isAsciiDigit(char: string): boolean {
  return char >= '0' && char <= '9'
}

function tokenizeMathExpression(rawExpression: string): MathToken[] {
  const normalized = rawExpression
    .replace(/×/g, '*')
    .replace(/÷/g, '/')
    .replace(/−/g, '-')
    .replace(/π/g, 'pi')

  const tokens: MathToken[] = []
  const parenStack: ('group' | 'single-arg-fn' | 'multi-arg-fn')[] = []
  let cursor = 0

  while (cursor < normalized.length) {
    const currentChar = normalized[cursor]
    if (currentChar === ' ' || currentChar === '\t') {
      cursor += 1
      continue
    }

    if (
      currentChar === '+' ||
      currentChar === '-' ||
      currentChar === '*' ||
      currentChar === '/' ||
      currentChar === '%' ||
      currentChar === '^'
    ) {
      tokens.push({ type: 'operator', op: currentChar })
      cursor += 1
      continue
    }

    if (currentChar === '(') {
      const previousToken = tokens[tokens.length - 1]
      if (previousToken && previousToken.type === 'ident') {
        const lowered = previousToken.name.toLowerCase()
        if (MULTI_ARG_FUNCTIONS.has(lowered)) {
          parenStack.push('multi-arg-fn')
        } else if (SINGLE_ARG_FUNCTIONS.has(lowered)) {
          parenStack.push('single-arg-fn')
        } else {
          parenStack.push('group')
        }
      } else {
        parenStack.push('group')
      }
      tokens.push({ type: 'lparen' })
      cursor += 1
      continue
    }

    if (currentChar === ')') {
      parenStack.pop()
      tokens.push({ type: 'rparen' })
      cursor += 1
      continue
    }

    if (currentChar === ',') {
      tokens.push({ type: 'comma' })
      cursor += 1
      continue
    }

    if (isAsciiDigit(currentChar) || currentChar === '.') {
      const activeScope = parenStack[parenStack.length - 1]
      const remaining = normalized.slice(cursor)
      let matchedRaw = ''

      if (activeScope !== 'multi-arg-fn' && isAsciiDigit(currentChar)) {
        const groupedMatch = /^\d{1,3}(?:,\d{3})+(?:\.\d+)?(?:[eE][+-]?\d+)?(?![\d.,])/.exec(remaining)
        if (groupedMatch) {
          matchedRaw = groupedMatch[0]
        }
      }

      if (!matchedRaw) {
        const plainMatch = /^(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?/.exec(remaining)
        if (!plainMatch) {
          throw new MathEvalError('数字格式无效')
        }
        matchedRaw = plainMatch[0]
        const nextAfter = normalized[cursor + matchedRaw.length]
        if (nextAfter === '.') {
          throw new MathEvalError('数字中包含多余的小数点')
        }
      }

      const parsedValue = Number(matchedRaw.replace(/,/g, ''))
      if (!Number.isFinite(parsedValue)) {
        throw new MathEvalError('数值超出计算范围')
      }
      tokens.push({ type: 'number', value: parsedValue })
      cursor += matchedRaw.length
      continue
    }

    if (isAsciiLetter(currentChar)) {
      let endCursor = cursor + 1
      while (endCursor < normalized.length && isAsciiLetter(normalized[endCursor])) {
        endCursor += 1
      }
      tokens.push({ type: 'ident', name: normalized.slice(cursor, endCursor) })
      cursor = endCursor
      continue
    }

    throw new MathEvalError(`无法识别的字符：${currentChar}`)
  }

  tokens.push({ type: 'eof' })
  return tokens
}

function isValueStarterToken(token: MathToken | undefined): boolean {
  if (!token) {
    return false
  }
  return token.type === 'number' || token.type === 'ident' || token.type === 'lparen'
}

class RecursiveMathParser {
  private readonly tokens: MathToken[]
  private position = 0
  private depth = 0

  constructor(tokens: MathToken[]) {
    this.tokens = tokens
  }

  parse(): number {
    const rootNode = this.parseAdditive()
    if (this.currentToken().type !== 'eof') {
      throw new MathEvalError('表达式存在无法解析的内容')
    }
    if (Number.isNaN(rootNode.value)) {
      throw new MathEvalError('计算结果无效（NaN）')
    }
    if (!Number.isFinite(rootNode.value)) {
      throw new MathEvalError('计算结果超出数值范围')
    }
    return rootNode.value
  }

  private currentToken(): MathToken {
    return this.tokens[this.position] ?? { type: 'eof' }
  }

  private peekToken(offset = 1): MathToken {
    return this.tokens[this.position + offset] ?? { type: 'eof' }
  }

  private previousToken(): MathToken | undefined {
    return this.position > 0 ? this.tokens[this.position - 1] : undefined
  }

  private consumeToken(): MathToken {
    const token = this.currentToken()
    if (this.position < this.tokens.length - 1) {
      this.position += 1
    }
    return token
  }

  private enterDepth(): void {
    this.depth += 1
    if (this.depth > MAX_PARSER_DEPTH) {
      throw new MathEvalError('表达式嵌套层数过多')
    }
  }

  private leaveDepth(): void {
    this.depth = Math.max(0, this.depth - 1)
  }

  private assertFinite(value: number): number {
    if (Number.isNaN(value)) {
      throw new MathEvalError('计算结果无效（NaN）')
    }
    if (!Number.isFinite(value)) {
      throw new MathEvalError('计算结果超出数值范围')
    }
    return value
  }

  private parseAdditive(): EvalNode {
    let left = this.parseMultiplicative()

    while (true) {
      const token = this.currentToken()
      if (token.type !== 'operator' || (token.op !== '+' && token.op !== '-')) {
        break
      }
      this.consumeToken()
      const right = this.parseMultiplicative()
      const delta = right.isPercent && !left.isPercent ? left.value * right.value : right.value
      const nextValue = token.op === '+' ? left.value + delta : left.value - delta
      left = { value: this.assertFinite(nextValue), isPercent: false }
    }

    return left
  }

  private parseMultiplicative(): EvalNode {
    let left = this.parseUnary()

    while (true) {
      const token = this.currentToken()
      if (token.type === 'operator' && (token.op === '*' || token.op === '/' || token.op === '%')) {
        this.consumeToken()
        const right = this.parseUnary()
        if (token.op === '*') {
          left = { value: this.assertFinite(left.value * right.value), isPercent: false }
        } else if (token.op === '/') {
          if (right.value === 0) {
            throw new MathEvalError('除数不能为 0')
          }
          left = { value: this.assertFinite(left.value / right.value), isPercent: false }
        } else {
          if (right.value === 0) {
            throw new MathEvalError('取模除数不能为 0')
          }
          left = { value: this.assertFinite(left.value % right.value), isPercent: false }
        }
        continue
      }

      const prev = this.previousToken()
      const allowImplicitMultiply =
        token.type === 'lparen' ||
        token.type === 'ident' ||
        (token.type === 'number' && prev?.type === 'rparen')

      if (allowImplicitMultiply) {
        const right = this.parsePower()
        left = { value: this.assertFinite(left.value * right.value), isPercent: false }
        continue
      }

      break
    }

    return left
  }

  private parseUnary(): EvalNode {
    const token = this.currentToken()
    if (token.type === 'operator' && (token.op === '+' || token.op === '-')) {
      this.enterDepth()
      this.consumeToken()
      const operand = this.parseUnary()
      this.leaveDepth()
      return {
        value: token.op === '-' ? -operand.value : operand.value,
        isPercent: operand.isPercent
      }
    }
    return this.parsePower()
  }

  private parsePower(): EvalNode {
    const base = this.parsePostfix()
    const token = this.currentToken()
    if (token.type === 'operator' && token.op === '^') {
      this.enterDepth()
      this.consumeToken()
      const exponent = this.parseUnary()
      this.leaveDepth()
      const powered = Math.pow(base.value, exponent.value)
      return { value: this.assertFinite(powered), isPercent: false }
    }
    return base
  }

  private parsePostfix(): EvalNode {
    const atom = this.parsePrimary()
    const token = this.currentToken()
    if (token.type === 'operator' && token.op === '%' && !isValueStarterToken(this.peekToken(1))) {
      this.consumeToken()
      return { value: this.assertFinite(atom.value / 100), isPercent: true }
    }
    return atom
  }

  private parsePrimary(): EvalNode {
    const token = this.currentToken()

    if (token.type === 'number') {
      this.consumeToken()
      return { value: token.value, isPercent: false }
    }

    if (token.type === 'lparen') {
      this.enterDepth()
      this.consumeToken()
      const inner = this.parseAdditive()
      if (this.currentToken().type !== 'rparen') {
        throw new MathEvalError('缺少闭合括号 )')
      }
      this.consumeToken()
      this.leaveDepth()
      return { value: inner.value, isPercent: false }
    }

    if (token.type === 'ident') {
      this.consumeToken()
      const lowered = token.name.toLowerCase()
      const isKnownFunction = SINGLE_ARG_FUNCTIONS.has(lowered) || MULTI_ARG_FUNCTIONS.has(lowered)

      if (isKnownFunction && this.currentToken().type === 'lparen') {
        this.enterDepth()
        this.consumeToken()
        const args: number[] = []
        if (this.currentToken().type !== 'rparen') {
          args.push(this.parseAdditive().value)
          while (this.currentToken().type === 'comma') {
            this.consumeToken()
            args.push(this.parseAdditive().value)
          }
        }
        if (this.currentToken().type !== 'rparen') {
          throw new MathEvalError(`函数 ${lowered} 缺少闭合括号 )`)
        }
        this.consumeToken()
        this.leaveDepth()
        const evaluated = evaluateMathFunction(lowered, args)
        return { value: this.assertFinite(evaluated), isPercent: false }
      }

      const constantValue = MATH_CONSTANTS.get(lowered)
      if (constantValue !== undefined) {
        return { value: constantValue, isPercent: false }
      }

      if (this.currentToken().type === 'lparen') {
        throw new MathEvalError(`不支持的函数：${token.name}`)
      }
      if (isKnownFunction) {
        throw new MathEvalError(`函数 ${lowered} 需要使用括号传参`)
      }
      throw new MathEvalError(`无法识别的符号：${token.name}`)
    }

    throw new MathEvalError('表达式不完整或语法无效')
  }
}

function assertArity(functionName: string, args: number[], minArgs: number, maxArgs: number): void {
  if (args.length < minArgs || args.length > maxArgs) {
    if (minArgs === maxArgs) {
      throw new MathEvalError(`函数 ${functionName} 需要 ${minArgs} 个参数`)
    }
    throw new MathEvalError(`函数 ${functionName} 需要 ${minArgs}–${maxArgs} 个参数`)
  }
}

function evaluateMathFunction(functionName: string, args: number[]): number {
  switch (functionName) {
    case 'sqrt': {
      assertArity('sqrt', args, 1, 1)
      if (args[0] < 0) {
        throw new MathEvalError('负数不能开平方')
      }
      return Math.sqrt(args[0])
    }
    case 'abs': {
      assertArity('abs', args, 1, 1)
      return Math.abs(args[0])
    }
    case 'floor': {
      assertArity('floor', args, 1, 1)
      return Math.floor(args[0])
    }
    case 'ceil': {
      assertArity('ceil', args, 1, 1)
      return Math.ceil(args[0])
    }
    case 'round': {
      assertArity('round', args, 1, 2)
      if (args.length === 1) {
        return Math.round(args[0])
      }
      const decimals = args[1]
      if (!Number.isInteger(decimals) || decimals < 0 || decimals > 12) {
        throw new MathEvalError('round 小数位数需为 0–12 的整数')
      }
      const factor = Math.pow(10, decimals)
      return Math.round(args[0] * factor) / factor
    }
    case 'pow': {
      assertArity('pow', args, 2, 2)
      return Math.pow(args[0], args[1])
    }
    case 'log': {
      assertArity('log', args, 1, 2)
      if (args[0] <= 0) {
        throw new MathEvalError('对数参数必须大于 0')
      }
      if (args.length === 1) {
        return Math.log10(args[0])
      }
      if (args[1] <= 0 || args[1] === 1) {
        throw new MathEvalError('对数底数必须大于 0 且不等于 1')
      }
      return Math.log(args[0]) / Math.log(args[1])
    }
    case 'ln': {
      assertArity('ln', args, 1, 1)
      if (args[0] <= 0) {
        throw new MathEvalError('自然对数参数必须大于 0')
      }
      return Math.log(args[0])
    }
    case 'sin': {
      assertArity('sin', args, 1, 1)
      return Math.sin(args[0])
    }
    case 'cos': {
      assertArity('cos', args, 1, 1)
      return Math.cos(args[0])
    }
    case 'tan': {
      assertArity('tan', args, 1, 1)
      return Math.tan(args[0])
    }
    case 'min': {
      assertArity('min', args, 1, 32)
      return Math.min(...args)
    }
    case 'max': {
      assertArity('max', args, 1, 32)
      return Math.max(...args)
    }
    default:
      throw new MathEvalError(`不支持的函数：${functionName}`)
  }
}

function evaluateRawMathValue(expression: string): number {
  const tokens = tokenizeMathExpression(expression)
  const parser = new RecursiveMathParser(tokens)
  return normalizeNumericResult(parser.parse())
}

function rgbToHex(red: number, green: number, blue: number): string {
  const redHex = red.toString(16).padStart(2, '0')
  const greenHex = green.toString(16).padStart(2, '0')
  const blueHex = blue.toString(16).padStart(2, '0')
  return `#${redHex}${greenHex}${blueHex}`.toLowerCase()
}

function rgbToHsl(red: number, green: number, blue: number): { hue: number; saturation: number; lightness: number } {
  const redRatio = red / 255
  const greenRatio = green / 255
  const blueRatio = blue / 255
  const maxChannel = Math.max(redRatio, greenRatio, blueRatio)
  const minChannel = Math.min(redRatio, greenRatio, blueRatio)
  const delta = maxChannel - minChannel
  const lightnessRatio = (maxChannel + minChannel) / 2

  let hueDegrees = 0
  let saturationRatio = 0

  if (delta !== 0) {
    saturationRatio = delta / (1 - Math.abs(2 * lightnessRatio - 1))
    if (maxChannel === redRatio) {
      hueDegrees = 60 * (((greenRatio - blueRatio) / delta) % 6)
    } else if (maxChannel === greenRatio) {
      hueDegrees = 60 * ((blueRatio - redRatio) / delta + 2)
    } else {
      hueDegrees = 60 * ((redRatio - greenRatio) / delta + 4)
    }
  }

  if (hueDegrees < 0) {
    hueDegrees += 360
  }

  return {
    hue: Math.round(hueDegrees) % 360,
    saturation: Math.round(saturationRatio * 100),
    lightness: Math.round(lightnessRatio * 100)
  }
}

function hslToRgb(hue: number, saturation: number, lightness: number): { red: number; green: number; blue: number } {
  const normalizedHue = ((hue % 360) + 360) % 360
  const satRatio = saturation / 100
  const lightRatio = lightness / 100
  const chroma = (1 - Math.abs(2 * lightRatio - 1)) * satRatio
  const secondComponent = chroma * (1 - Math.abs(((normalizedHue / 60) % 2) - 1))
  const matchOffset = lightRatio - chroma / 2

  let redPrime = 0
  let greenPrime = 0
  let bluePrime = 0

  if (normalizedHue < 60) {
    redPrime = chroma
    greenPrime = secondComponent
  } else if (normalizedHue < 120) {
    redPrime = secondComponent
    greenPrime = chroma
  } else if (normalizedHue < 180) {
    greenPrime = chroma
    bluePrime = secondComponent
  } else if (normalizedHue < 240) {
    greenPrime = secondComponent
    bluePrime = chroma
  } else if (normalizedHue < 300) {
    redPrime = secondComponent
    bluePrime = chroma
  } else {
    redPrime = chroma
    bluePrime = secondComponent
  }

  const clampChannel = (channel: number) => Math.max(0, Math.min(255, Math.round(channel)))
  return {
    red: clampChannel((redPrime + matchOffset) * 255),
    green: clampChannel((greenPrime + matchOffset) * 255),
    blue: clampChannel((bluePrime + matchOffset) * 255)
  }
}

function buildColorResult(
  expression: string,
  red: number,
  green: number,
  blue: number,
  sourceFormat: 'hex' | 'rgb' | 'hsl'
): CalculatorSuccessResult {
  const hexText = rgbToHex(red, green, blue)
  const rgbText = `rgb(${red}, ${green}, ${blue})`
  const hsl = rgbToHsl(red, green, blue)
  const hslText = `hsl(${hsl.hue}, ${hsl.saturation}%, ${hsl.lightness}%)`
  const swatchHex = HEX_SWATCH_PATTERN.test(hexText) ? hexText : undefined

  return {
    ok: true,
    category: 'color',
    categoryLabel: CATEGORY_LABELS.color,
    expression,
    result: sourceFormat === 'hex' ? rgbText : hexText,
    hint: hexText.toUpperCase(),
    swatchHex,
    items: [
      { label: 'HEX', value: hexText },
      { label: 'RGB', value: rgbText },
      { label: 'HSL', value: hslText }
    ]
  }
}

function tryEvaluateColor(expression: string): CalculatorEvaluationResult | null {
  if (expression.startsWith('#')) {
    const hexMatch = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(expression)
    if (!hexMatch) {
      return {
        ok: false,
        category: 'color',
        categoryLabel: CATEGORY_LABELS.color,
        expression,
        error: '无效的 HEX 色值，请输入 #RGB 或 #RRGGBB'
      }
    }
    const rawDigits = hexMatch[1]
    const fullHex =
      rawDigits.length === 3
        ? `${rawDigits[0]}${rawDigits[0]}${rawDigits[1]}${rawDigits[1]}${rawDigits[2]}${rawDigits[2]}`
        : rawDigits
    const red = Number.parseInt(fullHex.slice(0, 2), 16)
    const green = Number.parseInt(fullHex.slice(2, 4), 16)
    const blue = Number.parseInt(fullHex.slice(4, 6), 16)
    return buildColorResult(expression, red, green, blue, 'hex')
  }

  if (/^rgb\s*\(/i.test(expression)) {
    const rgbMatch =
      /^rgb\s*\(\s*([+-]?\d+(?:\.\d+)?)\s*(?:,|\s)\s*([+-]?\d+(?:\.\d+)?)\s*(?:,|\s)\s*([+-]?\d+(?:\.\d+)?)\s*\)$/i.exec(
        expression
      )
    if (!rgbMatch) {
      return {
        ok: false,
        category: 'color',
        categoryLabel: CATEGORY_LABELS.color,
        expression,
        error: 'RGB 格式示例：rgb(59, 130, 246)'
      }
    }
    const redRaw = Number(rgbMatch[1])
    const greenRaw = Number(rgbMatch[2])
    const blueRaw = Number(rgbMatch[3])
    if (
      !Number.isFinite(redRaw) ||
      !Number.isFinite(greenRaw) ||
      !Number.isFinite(blueRaw) ||
      redRaw < 0 ||
      redRaw > 255 ||
      greenRaw < 0 ||
      greenRaw > 255 ||
      blueRaw < 0 ||
      blueRaw > 255
    ) {
      return {
        ok: false,
        category: 'color',
        categoryLabel: CATEGORY_LABELS.color,
        expression,
        error: 'RGB 通道值需在 0–255 之间'
      }
    }
    return buildColorResult(
      expression,
      Math.round(redRaw),
      Math.round(greenRaw),
      Math.round(blueRaw),
      'rgb'
    )
  }

  if (/^hsl\s*\(/i.test(expression)) {
    const hslMatch =
      /^hsl\s*\(\s*([+-]?\d+(?:\.\d+)?)(?:deg)?\s*(?:,|\s)\s*([+-]?\d+(?:\.\d+)?)%\s*(?:,|\s)\s*([+-]?\d+(?:\.\d+)?)%\s*\)$/i.exec(
        expression
      )
    if (!hslMatch) {
      return {
        ok: false,
        category: 'color',
        categoryLabel: CATEGORY_LABELS.color,
        expression,
        error: 'HSL 格式示例：hsl(217, 91%, 60%)'
      }
    }
    const hueRaw = Number(hslMatch[1])
    const satRaw = Number(hslMatch[2])
    const lightRaw = Number(hslMatch[3])
    if (
      !Number.isFinite(hueRaw) ||
      !Number.isFinite(satRaw) ||
      !Number.isFinite(lightRaw) ||
      satRaw < 0 ||
      satRaw > 100 ||
      lightRaw < 0 ||
      lightRaw > 100
    ) {
      return {
        ok: false,
        category: 'color',
        categoryLabel: CATEGORY_LABELS.color,
        expression,
        error: 'HSL 饱和度与亮度需在 0%–100% 之间'
      }
    }
    const rgb = hslToRgb(hueRaw, satRaw, lightRaw)
    return buildColorResult(expression, rgb.red, rgb.green, rgb.blue, 'hsl')
  }

  return null
}

function formatLocalDateTime(date: Date): string {
  const year = String(date.getFullYear()).padStart(4, '0')
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  const hours = String(date.getHours()).padStart(2, '0')
  const minutes = String(date.getMinutes()).padStart(2, '0')
  const seconds = String(date.getSeconds()).padStart(2, '0')
  return `${year}-${month}-${day} ${hours}:${minutes}:${seconds}`
}

function formatRelativeTime(targetMs: number, referenceMs: number): string {
  const diffSeconds = Math.round((targetMs - referenceMs) / 1000)
  const absSeconds = Math.abs(diffSeconds)
  if (absSeconds < 5) {
    return '刚刚'
  }
  const suffix = diffSeconds >= 0 ? '后' : '前'
  if (absSeconds < 60) {
    return `${absSeconds} 秒${suffix}`
  }
  if (absSeconds < 3600) {
    return `${Math.floor(absSeconds / 60)} 分钟${suffix}`
  }
  if (absSeconds < 86400) {
    return `${Math.floor(absSeconds / 3600)} 小时${suffix}`
  }
  if (absSeconds < 86400 * 30) {
    return `${Math.floor(absSeconds / 86400)} 天${suffix}`
  }
  if (absSeconds < 86400 * 365) {
    return `${Math.floor(absSeconds / (86400 * 30))} 个月${suffix}`
  }
  return `${Math.floor(absSeconds / (86400 * 365))} 年${suffix}`
}

function tryEvaluateTimestamp(expression: string, nowDate: Date): CalculatorEvaluationResult | null {
  const lowered = expression.toLowerCase()
  if (lowered === 'now' || expression === '现在' || expression === '当前时间') {
    const epochMs = nowDate.getTime()
    const epochSec = Math.floor(epochMs / 1000)
    const localText = formatLocalDateTime(nowDate)
    const isoText = nowDate.toISOString()
    return {
      ok: true,
      category: 'timestamp',
      categoryLabel: CATEGORY_LABELS.timestamp,
      expression,
      result: String(epochSec),
      hint: localText,
      items: [
        { label: 'Unix 秒', value: String(epochSec) },
        { label: 'Unix 毫秒', value: String(epochMs) },
        { label: '本地时间', value: localText },
        { label: 'ISO UTC', value: isoText }
      ]
    }
  }

  if (/^\d{10}$/.test(expression) || /^\d{13}$/.test(expression)) {
    const isMillis = expression.length === 13
    const rawNumber = Number(expression)
    const epochMs = isMillis ? rawNumber : rawNumber * 1000
    const epochSec = isMillis ? Math.floor(rawNumber / 1000) : rawNumber
    const parsedDate = new Date(epochMs)
    if (Number.isNaN(parsedDate.getTime())) {
      return {
        ok: false,
        category: 'timestamp',
        categoryLabel: CATEGORY_LABELS.timestamp,
        expression,
        error: '时间戳超出有效日期范围'
      }
    }
    const localText = formatLocalDateTime(parsedDate)
    const isoText = parsedDate.toISOString()
    const relativeText = formatRelativeTime(epochMs, nowDate.getTime())
    return {
      ok: true,
      category: 'timestamp',
      categoryLabel: CATEGORY_LABELS.timestamp,
      expression,
      result: localText,
      hint: `${isMillis ? '13 位毫秒' : '10 位秒'} · ${relativeText}`,
      items: [
        { label: '本地时间', value: localText },
        { label: 'ISO UTC', value: isoText },
        { label: '相对时间', value: relativeText },
        { label: isMillis ? 'Unix 秒' : 'Unix 毫秒', value: isMillis ? String(epochSec) : String(epochMs) }
      ]
    }
  }

  const datePattern =
    /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(Z|[+-]\d{2}:?\d{2})?)?$/i
  const dateMatch = datePattern.exec(expression)
  if (!dateMatch) {
    return null
  }

  const year = Number(dateMatch[1])
  const month = Number(dateMatch[2])
  const day = Number(dateMatch[3])
  const hour = dateMatch[4] !== undefined ? Number(dateMatch[4]) : 0
  const minute = dateMatch[5] !== undefined ? Number(dateMatch[5]) : 0
  const second = dateMatch[6] !== undefined ? Number(dateMatch[6]) : 0
  const millisecond = dateMatch[7] !== undefined ? Number(dateMatch[7].padEnd(3, '0')) : 0
  const zoneSpec = dateMatch[8]

  if (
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
    return {
      ok: false,
      category: 'timestamp',
      categoryLabel: CATEGORY_LABELS.timestamp,
      expression,
      error: '日期或时间字段超出合法范围'
    }
  }

  const calendarProbe = new Date(Date.UTC(year, month - 1, day))
  if (
    calendarProbe.getUTCFullYear() !== year ||
    calendarProbe.getUTCMonth() + 1 !== month ||
    calendarProbe.getUTCDate() !== day
  ) {
    return {
      ok: false,
      category: 'timestamp',
      categoryLabel: CATEGORY_LABELS.timestamp,
      expression,
      error: '无效的日历日期，请检查月日是否存在'
    }
  }

  let targetDate: Date
  if (zoneSpec) {
    if (zoneSpec.toUpperCase() === 'Z') {
      targetDate = new Date(Date.UTC(year, month - 1, day, hour, minute, second, millisecond))
    } else {
      const sign = zoneSpec[0] === '-' ? -1 : 1
      const compactZone = zoneSpec.slice(1).replace(':', '')
      const offsetHours = Number(compactZone.slice(0, 2))
      const offsetMinutes = Number(compactZone.slice(2, 4))
      if (offsetHours > 23 || offsetMinutes > 59) {
        return {
          ok: false,
          category: 'timestamp',
          categoryLabel: CATEGORY_LABELS.timestamp,
          expression,
          error: '时区偏移格式无效'
        }
      }
      const utcMs =
        Date.UTC(year, month - 1, day, hour, minute, second, millisecond) -
        sign * (offsetHours * 60 + offsetMinutes) * 60 * 1000
      targetDate = new Date(utcMs)
    }
  } else {
    targetDate = new Date(year, month - 1, day, hour, minute, second, millisecond)
    if (
      targetDate.getFullYear() !== year ||
      targetDate.getMonth() + 1 !== month ||
      targetDate.getDate() !== day
    ) {
      return {
        ok: false,
        category: 'timestamp',
        categoryLabel: CATEGORY_LABELS.timestamp,
        expression,
        error: '无效的本地日期'
      }
    }
  }

  const epochMs = targetDate.getTime()
  if (Number.isNaN(epochMs)) {
    return {
      ok: false,
      category: 'timestamp',
      categoryLabel: CATEGORY_LABELS.timestamp,
      expression,
      error: '日期超出有效范围'
    }
  }

  const epochSec = Math.floor(epochMs / 1000)
  const localText = formatLocalDateTime(targetDate)
  const isoText = targetDate.toISOString()
  const relativeText = formatRelativeTime(epochMs, nowDate.getTime())

  return {
    ok: true,
    category: 'timestamp',
    categoryLabel: CATEGORY_LABELS.timestamp,
    expression,
    result: String(epochSec),
    hint: relativeText,
    items: [
      { label: 'Unix 秒', value: String(epochSec) },
      { label: 'Unix 毫秒', value: String(epochMs) },
      { label: '本地时间', value: localText },
      { label: 'ISO UTC', value: isoText }
    ]
  }
}

function parseSafePrefixedOrDecimalInteger(
  rawToken: string
): { ok: true; value: number } | { ok: false; error: string } {
  const trimmed = rawToken.trim()
  const signMatch = /^([+-]?)(.*)$/.exec(trimmed)
  const signChar = signMatch?.[1] ?? ''
  const unsignedBody = (signMatch?.[2] ?? '').trim()
  const isNegative = signChar === '-'

  let bigValue: bigint | null = null

  if (/^0x/i.test(unsignedBody)) {
    const digits = unsignedBody.slice(2).replace(/_/g, '')
    if (!digits || !/^[0-9a-f]+$/i.test(digits)) {
      return { ok: false, error: '无效的十六进制整数' }
    }
    if (digits.length > MAX_BASE_DIGIT_LENGTH) {
      return { ok: false, error: '整数位数超出安全范围' }
    }
    bigValue = BigInt(`0x${digits}`)
  } else if (/^0b/i.test(unsignedBody)) {
    const digits = unsignedBody.slice(2).replace(/_/g, '')
    if (!digits || !/^[01]+$/.test(digits)) {
      return { ok: false, error: '无效的二进制整数' }
    }
    if (digits.length > MAX_BASE_DIGIT_LENGTH) {
      return { ok: false, error: '整数位数超出安全范围' }
    }
    bigValue = BigInt(`0b${digits}`)
  } else if (/^0o/i.test(unsignedBody)) {
    const digits = unsignedBody.slice(2).replace(/_/g, '')
    if (!digits || !/^[0-7]+$/.test(digits)) {
      return { ok: false, error: '无效的八进制整数' }
    }
    if (digits.length > MAX_BASE_DIGIT_LENGTH) {
      return { ok: false, error: '整数位数超出安全范围' }
    }
    bigValue = BigInt(`0o${digits}`)
  } else if (/^\d{1,3}(?:,\d{3})+$/.test(unsignedBody) || /^\d+$/.test(unsignedBody)) {
    const digits = unsignedBody.replace(/,/g, '')
    if (digits.length > MAX_BASE_DIGIT_LENGTH) {
      return { ok: false, error: '整数位数超出安全范围' }
    }
    bigValue = BigInt(digits)
  } else {
    return { ok: false, error: '进制转换仅支持安全范围内的整数' }
  }

  const signedBig = isNegative ? -bigValue : bigValue
  if (signedBig < -MAX_SAFE_BIGINT || signedBig > MAX_SAFE_BIGINT) {
    return { ok: false, error: '超出 JavaScript 安全整数范围（±2^53 - 1）' }
  }

  const numericValue = Number(signedBig)
  if (!Number.isSafeInteger(numericValue)) {
    return { ok: false, error: '超出 JavaScript 安全整数范围（±2^53 - 1）' }
  }
  return { ok: true, value: Object.is(numericValue, -0) ? 0 : numericValue }
}

function buildBaseResult(
  expression: string,
  numericValue: number,
  targetBase: BaseTarget
): CalculatorSuccessResult {
  const signPrefix = numericValue < 0 ? '-' : ''
  const absValue = Math.abs(numericValue)
  const decText = String(numericValue)
  const hexText = `${signPrefix}0x${absValue.toString(16).toUpperCase()}`
  const binText = `${signPrefix}0b${absValue.toString(2)}`
  const octText = `${signPrefix}0o${absValue.toString(8)}`

  const primaryByTarget: Record<BaseTarget, string> = {
    dec: decText,
    hex: hexText,
    bin: binText,
    oct: octText
  }

  return {
    ok: true,
    category: 'base',
    categoryLabel: CATEGORY_LABELS.base,
    expression,
    result: primaryByTarget[targetBase],
    hint: `十进制 ${decText}`,
    items: [
      { label: 'DEC', value: decText },
      { label: 'HEX', value: hexText },
      { label: 'BIN', value: binText },
      { label: 'OCT', value: octText }
    ]
  }
}

function splitConversionExpression(expression: string): { left: string; right: string } | null {
  const explicitMatch = /^(.+?)\s*(?:->|=|转|\bto\b)\s*(.+)$/i.exec(expression)
  if (explicitMatch) {
    return { left: explicitMatch[1].trim(), right: explicitMatch[2].trim() }
  }

  const inMatches = [...expression.matchAll(/\s+in(?=\s+)/gi)]
  if (inMatches.length > 0) {
    const lastMatch = inMatches[inMatches.length - 1]
    if (lastMatch.index !== undefined) {
      const left = expression.slice(0, lastMatch.index).trim()
      const right = expression.slice(lastMatch.index + lastMatch[0].length).trim()
      if (left && right) {
        return { left, right }
      }
    }
  }

  return null
}

function tryEvaluateBase(expression: string): CalculatorEvaluationResult | null {
  if (/^[+-]?0[xbo][0-9a-z_]+$/i.test(expression)) {
    const parsed = parseSafePrefixedOrDecimalInteger(expression)
    if ('error' in parsed) {
      return {
        ok: false,
        category: 'base',
        categoryLabel: CATEGORY_LABELS.base,
        expression,
        error: parsed.error
      }
    }
    return buildBaseResult(expression, parsed.value, 'dec')
  }

  const split = splitConversionExpression(expression)
  if (!split) {
    return null
  }
  const targetBase = BASE_TARGET_MAP.get(split.right.toLowerCase())
  if (!targetBase) {
    return null
  }

  const directParsed = parseSafePrefixedOrDecimalInteger(split.left)
  if (!('error' in directParsed)) {
    return buildBaseResult(expression, directParsed.value, targetBase)
  }

  if (/^[+-]?(?:0[xbo][0-9a-z_]+|\d[\d,]*)$/i.test(split.left)) {
    return {
      ok: false,
      category: 'base',
      categoryLabel: CATEGORY_LABELS.base,
      expression,
      error: directParsed.error
    }
  }

  try {
    const evaluated = evaluateRawMathValue(split.left)
    if (!Number.isSafeInteger(evaluated)) {
      return {
        ok: false,
        category: 'base',
        categoryLabel: CATEGORY_LABELS.base,
        expression,
        error: '进制转换仅支持安全范围内的整数'
      }
    }
    return buildBaseResult(expression, evaluated, targetBase)
  } catch {
    return {
      ok: false,
      category: 'base',
      categoryLabel: CATEGORY_LABELS.base,
      expression,
      error: directParsed.error
    }
  }
}

function convertTemperature(value: number, fromId: string, toId: string): number {
  let celsius = value
  if (fromId === 'f') {
    celsius = ((value - 32) * 5) / 9
  } else if (fromId === 'k') {
    celsius = value - 273.15
  }

  if (toId === 'c') {
    return celsius
  }
  if (toId === 'f') {
    return (celsius * 9) / 5 + 32
  }
  return celsius + 273.15
}

function convertCssUnit(
  value: number,
  fromId: string,
  toId: string,
  baseFontSizePx: number
): number {
  let pixels = value
  if (fromId === 'rem' || fromId === 'em') {
    pixels = value * baseFontSizePx
  } else if (fromId === 'pt') {
    pixels = (value * 4) / 3
  }

  if (toId === 'px') {
    return pixels
  }
  if (toId === 'rem' || toId === 'em') {
    return pixels / baseFontSizePx
  }
  return (pixels * 3) / 4
}

function formatUnitValue(numericValue: number, unit: UnitDefinition): string {
  const formattedNumber = formatCalculatorNumber(numericValue)
  return unit.compact ? `${formattedNumber}${unit.display}` : `${formattedNumber} ${unit.display}`
}

function tryEvaluateUnit(expression: string, baseFontSizePx: number): CalculatorEvaluationResult | null {
  const split = splitConversionExpression(expression)
  if (!split) {
    return null
  }

  const targetUnit = UNIT_MAP.get(split.right.toLowerCase())
  if (!targetUnit) {
    return null
  }

  const leftMatch = /^(.*?)\s*([°]?[a-z]+|[℃℉])$/i.exec(split.left)
  if (!leftMatch || !leftMatch[1].trim()) {
    return null
  }

  const valueExpression = leftMatch[1].trim()
  const sourceUnitToken = leftMatch[2].toLowerCase()
  const sourceUnit = UNIT_MAP.get(sourceUnitToken)
  if (!sourceUnit) {
    return null
  }

  let inputNumber: number
  try {
    inputNumber = evaluateRawMathValue(valueExpression)
  } catch (error) {
    const errorMessage = error instanceof MathEvalError ? error.message : '换算数值表达式无效'
    return {
      ok: false,
      category: 'unit',
      categoryLabel: CATEGORY_LABELS.unit,
      expression,
      error: errorMessage
    }
  }

  if (sourceUnit.group !== targetUnit.group) {
    return {
      ok: false,
      category: 'unit',
      categoryLabel: CATEGORY_LABELS.unit,
      expression,
      error: `不支持将${UNIT_GROUP_LABELS[sourceUnit.group]}单位换算为${UNIT_GROUP_LABELS[targetUnit.group]}单位`
    }
  }

  let convertedValue: number
  if (sourceUnit.group === 'css') {
    convertedValue = convertCssUnit(inputNumber, sourceUnit.id, targetUnit.id, baseFontSizePx)
  } else if (sourceUnit.group === 'temperature') {
    convertedValue = convertTemperature(inputNumber, sourceUnit.id, targetUnit.id)
  } else {
    const sourceFactor = sourceUnit.factorToBase ?? 1
    const targetFactor = targetUnit.factorToBase ?? 1
    convertedValue = (inputNumber * sourceFactor) / targetFactor
  }

  const cleanedConverted = normalizeNumericResult(convertedValue)
  if (!Number.isFinite(cleanedConverted)) {
    return {
      ok: false,
      category: 'unit',
      categoryLabel: CATEGORY_LABELS.unit,
      expression,
      error: '换算结果超出数值范围'
    }
  }

  const formattedNumber = formatCalculatorNumber(cleanedConverted)
  const formattedResult = formatUnitValue(cleanedConverted, targetUnit)
  const items: CalculatorOutputItem[] = [
    { label: '纯数值', value: formattedNumber }
  ]

  let hint = `${formatUnitValue(inputNumber, sourceUnit)} = ${formattedResult}`
  if (sourceUnit.group === 'css') {
    if (sourceUnit.id === 'rem' || sourceUnit.id === 'em' || targetUnit.id === 'rem' || targetUnit.id === 'em') {
      hint = `按 1rem = ${baseFontSizePx}px 换算`
    } else {
      hint = '按 CSS 96 DPI (1pt = 4/3 px) 换算'
    }
    if (targetUnit.id !== 'px') {
      const pxValue = convertCssUnit(inputNumber, sourceUnit.id, 'px', baseFontSizePx)
      items.push({ label: 'PX', value: `${formatCalculatorNumber(pxValue)}px` })
    }
    if (targetUnit.id !== 'rem') {
      const remValue = convertCssUnit(inputNumber, sourceUnit.id, 'rem', baseFontSizePx)
      items.push({ label: 'REM', value: `${formatCalculatorNumber(remValue)}rem` })
    }
  } else if (sourceUnit.group === 'storage') {
    hint = '二进制 1024 进制换算'
  } else if (sourceUnit.group === 'temperature') {
    const allTempIds = ['c', 'f', 'k']
    for (const tempId of allTempIds) {
      if (tempId !== targetUnit.id) {
        const tempUnit = UNIT_MAP.get(tempId)
        if (tempUnit) {
          const otherValue = convertTemperature(inputNumber, sourceUnit.id, tempId)
          items.push({ label: tempUnit.display, value: formatUnitValue(otherValue, tempUnit) })
        }
      }
    }
  }

  return {
    ok: true,
    category: 'unit',
    categoryLabel: CATEGORY_LABELS.unit,
    expression,
    result: formattedResult,
    hint,
    items
  }
}

export function evaluateCalculatorInput(
  rawInput: string,
  options: EvaluateCalculatorOptions = {}
): CalculatorEvaluationResult | null {
  const cleaned = String(rawInput ?? '')
    .replace(CONTROL_CHAR_PATTERN, ' ')
    .replace(/\s+/g, ' ')
    .trim()

  if (!cleaned) {
    return null
  }

  if (cleaned.length > MAX_CALCULATOR_EXPRESSION_LENGTH) {
    return {
      ok: false,
      category: 'math',
      categoryLabel: CATEGORY_LABELS.math,
      expression: cleaned.slice(0, MAX_CALCULATOR_EXPRESSION_LENGTH),
      error: `表达式过长，最多支持 ${MAX_CALCULATOR_EXPRESSION_LENGTH} 个字符`
    }
  }

  const baseFontSizePx = normalizeCalculatorBaseFontSize(
    options.baseFontSizePx ?? DEFAULT_CALCULATOR_BASE_FONT_SIZE_PX
  )
  const nowDate =
    options.now instanceof Date && !Number.isNaN(options.now.getTime()) ? options.now : new Date()

  const colorResult = tryEvaluateColor(cleaned)
  if (colorResult) {
    return colorResult
  }

  const timestampResult = tryEvaluateTimestamp(cleaned, nowDate)
  if (timestampResult) {
    return timestampResult
  }

  const baseResult = tryEvaluateBase(cleaned)
  if (baseResult) {
    return baseResult
  }

  const unitResult = tryEvaluateUnit(cleaned, baseFontSizePx)
  if (unitResult) {
    return unitResult
  }

  try {
    const mathValue = evaluateRawMathValue(cleaned)
    const formatted = formatCalculatorNumber(mathValue)
    const items: CalculatorOutputItem[] = []
    if (Math.abs(mathValue) >= 1000 && !formatted.includes('e')) {
      items.push({ label: '千分位', value: formatNumberWithThousands(formatted) })
    }
    return {
      ok: true,
      category: 'math',
      categoryLabel: CATEGORY_LABELS.math,
      expression: cleaned,
      result: formatted,
      items
    }
  } catch (error) {
    const errorMessage = error instanceof MathEvalError ? error.message : '无法解析当前表达式'
    return {
      ok: false,
      category: 'math',
      categoryLabel: CATEGORY_LABELS.math,
      expression: cleaned,
      error: errorMessage
    }
  }
}

export function applyRecordCalculatorHistory(
  state: NewtabCalculatorState,
  input: { expression: string; result: string; category: CalculatorCategory },
  now = Date.now()
): NewtabCalculatorState {
  const expression = cleanCalculatorText(input.expression, MAX_CALCULATOR_EXPRESSION_LENGTH)
  const result = cleanCalculatorText(input.result, MAX_CALCULATOR_RESULT_LENGTH)
  if (!expression || !result || !isValidCalculatorCategory(input.category)) {
    return state
  }

  const timestamp = nextMonotonicTimestamp(state.updatedAt, now)
  const existingIds = new Set(state.history.map((entry) => entry.id))
  let suffix = 1
  let candidateId = `calc-${timestamp}`
  while (existingIds.has(candidateId)) {
    suffix += 1
    candidateId = `calc-${timestamp}-${suffix}`
  }

  const nextEntry: CalculatorHistoryEntry = {
    id: candidateId,
    expression,
    result,
    category: input.category,
    createdAt: Math.round(now)
  }

  const targetSignature = `${nextEntry.category}\u0000${nextEntry.expression.toLowerCase()}\u0000${nextEntry.result}`
  const deduplicated = state.history.filter(
    (entry) => `${entry.category}\u0000${entry.expression.toLowerCase()}\u0000${entry.result}` !== targetSignature
  )

  return {
    ...state,
    updatedAt: timestamp,
    history: [nextEntry, ...deduplicated].slice(0, MAX_CALCULATOR_HISTORY)
  }
}

export function applyRemoveCalculatorHistoryItem(
  state: NewtabCalculatorState,
  entryId: string,
  now = Date.now()
): NewtabCalculatorState {
  const nextHistory = state.history.filter((entry) => entry.id !== entryId)
  if (nextHistory.length === state.history.length) {
    return state
  }
  return {
    ...state,
    updatedAt: nextMonotonicTimestamp(state.updatedAt, now),
    history: nextHistory
  }
}

export function applyClearCalculatorHistory(
  state: NewtabCalculatorState,
  now = Date.now()
): NewtabCalculatorState {
  if (state.history.length === 0) {
    return state
  }
  return {
    ...state,
    updatedAt: nextMonotonicTimestamp(state.updatedAt, now),
    history: []
  }
}

export function applyUpdateCalculatorBaseFontSize(
  state: NewtabCalculatorState,
  baseFontSizePx: number,
  now = Date.now()
): NewtabCalculatorState {
  const normalizedSize = normalizeCalculatorBaseFontSize(baseFontSizePx)
  if (normalizedSize === state.baseFontSizePx) {
    return state
  }
  return {
    ...state,
    updatedAt: nextMonotonicTimestamp(state.updatedAt, now),
    baseFontSizePx: normalizedSize
  }
}

export async function loadNewtabCalculatorState(): Promise<NewtabCalculatorState> {
  const stored = await getLocalStorage([NEWTAB_CALCULATOR_STORAGE_KEY])
  return normalizeNewtabCalculatorState(stored[NEWTAB_CALCULATOR_STORAGE_KEY])
}

export async function mutateNewtabCalculatorState<TResult = NewtabCalculatorState>(
  updater: (
    current: NewtabCalculatorState
  ) => { nextState: NewtabCalculatorState; result: TResult; changed?: boolean }
): Promise<{ state: NewtabCalculatorState; result: TResult }> {
  return withLocalStorageTransaction(async (transaction) => {
    const stored = await getLocalStorage([NEWTAB_CALCULATOR_STORAGE_KEY])
    const current = normalizeNewtabCalculatorState(stored[NEWTAB_CALCULATOR_STORAGE_KEY])
    const outcome = updater(current)
    const normalized = normalizeNewtabCalculatorState(outcome.nextState)
    if (outcome.changed !== false) {
      await setLocalStorage({ [NEWTAB_CALCULATOR_STORAGE_KEY]: normalized }, { transaction })
    }
    return { state: normalized, result: outcome.result }
  })
}

export async function recordCalculatorHistory(
  input: { expression: string; result: string; category: CalculatorCategory },
  now = Date.now()
): Promise<NewtabCalculatorState> {
  const outcome = await mutateNewtabCalculatorState((current) => {
    const nextState = applyRecordCalculatorHistory(current, input, now)
    return { nextState, result: nextState, changed: nextState !== current }
  })
  return outcome.state
}

export async function removeCalculatorHistoryItem(
  entryId: string,
  now = Date.now()
): Promise<NewtabCalculatorState> {
  const outcome = await mutateNewtabCalculatorState((current) => {
    const nextState = applyRemoveCalculatorHistoryItem(current, entryId, now)
    return { nextState, result: nextState, changed: nextState !== current }
  })
  return outcome.state
}

export async function clearCalculatorHistory(now = Date.now()): Promise<NewtabCalculatorState> {
  const outcome = await mutateNewtabCalculatorState((current) => {
    const nextState = applyClearCalculatorHistory(current, now)
    return { nextState, result: nextState, changed: nextState !== current }
  })
  return outcome.state
}

export async function updateCalculatorBaseFontSize(
  baseFontSizePx: number,
  now = Date.now()
): Promise<NewtabCalculatorState> {
  const outcome = await mutateNewtabCalculatorState((current) => {
    const nextState = applyUpdateCalculatorBaseFontSize(current, baseFontSizePx, now)
    return { nextState, result: nextState, changed: nextState !== current }
  })
  return outcome.state
}
