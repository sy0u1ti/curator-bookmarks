import assert from 'node:assert/strict'
import test from 'node:test'
import {
  DEFAULT_CALCULATOR_BASE_FONT_SIZE_PX,
  MAX_CALCULATOR_BASE_FONT_SIZE_PX,
  MAX_CALCULATOR_EXPRESSION_LENGTH,
  MAX_CALCULATOR_HISTORY,
  MIN_CALCULATOR_BASE_FONT_SIZE_PX,
  NEWTAB_CALCULATOR_STORAGE_KEY,
  applyClearCalculatorHistory,
  applyRecordCalculatorHistory,
  applyRemoveCalculatorHistoryItem,
  applyUpdateCalculatorBaseFontSize,
  clearCalculatorHistory,
  createDefaultNewtabCalculatorState,
  evaluateCalculatorInput,
  loadNewtabCalculatorState,
  normalizeNewtabCalculatorState,
  recordCalculatorHistory,
  removeCalculatorHistoryItem,
  updateCalculatorBaseFontSize
} from './newtab-calculator.js'

function expectSuccess(rawInput: string, options?: { baseFontSizePx?: number; now?: Date }) {
  const outcome = evaluateCalculatorInput(rawInput, options)
  if (!outcome || !('result' in outcome)) {
    assert.fail(`Expected success for "${rawInput}", got ${JSON.stringify(outcome)}`)
  }
  return outcome
}

function expectError(rawInput: string, options?: { baseFontSizePx?: number; now?: Date }) {
  const outcome = evaluateCalculatorInput(rawInput, options)
  if (!outcome || !('error' in outcome)) {
    assert.fail(`Expected error for "${rawInput}", got ${JSON.stringify(outcome)}`)
  }
  return outcome
}

test('math parser evaluates precedence, parentheses, unary signs, and modulo accurately', () => {
  assert.equal(expectSuccess('2 + 3 * 4').result, '14')
  assert.equal(expectSuccess('(2 + 3) * 4').result, '20')
  assert.equal(expectSuccess('2 ^ 3 ^ 2').result, '512')
  assert.equal(expectSuccess('10 % 3').result, '1')
  assert.equal(expectSuccess('10 % (2 + 1)').result, '1')
  assert.equal(expectSuccess('-5 + 3').result, '-2')
  assert.equal(expectSuccess('--5').result, '5')
  assert.equal(expectSuccess('-(3 + 4)').result, '-7')
  assert.equal(expectSuccess('-2^2').result, '-4')
  assert.equal(expectSuccess('(-2)^2').result, '4')
  assert.equal(expectSuccess('2^-3').result, '0.125')
  assert.equal(expectSuccess('2 * -3').result, '-6')
  assert.equal(expectSuccess('6 × 7 ÷ 2').result, '21')
})

test('math parser supports implicit multiplication, thousands commas, percentages, and float cleanup', () => {
  assert.equal(expectSuccess('2(3+4)').result, '14')
  assert.equal(expectSuccess('(2+3)(4+5)').result, '45')
  assert.equal(expectSuccess('(2+3)4').result, '20')
  assert.equal(expectSuccess('2sqrt(9)').result, '6')
  assert.ok(Math.abs(Number(expectSuccess('3pi').result) - 3 * Math.PI) < 1e-9)
  assert.ok(Math.abs(Number(expectSuccess('2e').result) - 2 * Math.E) < 1e-9)
  assert.equal(expectSuccess('1e3').result, '1000')
  assert.equal(expectSuccess('2.5e-2').result, '0.025')

  const grouped = expectSuccess('1,250 * 4')
  assert.equal(grouped.result, '5000')
  assert.equal(grouped.items[0]?.value, '5,000')
  assert.equal(expectSuccess('1,250,000 / 1,000').result, '1250')
  assert.equal(expectSuccess('sqrt(1,600)').result, '40')
  assert.equal(expectSuccess('max(1,250)').result, '250')
  assert.equal(expectSuccess('max(1, 250)').result, '250')
  expectError('12,34')

  assert.equal(expectSuccess('200 * 15%').result, '30')
  assert.equal(expectSuccess('100 + 20%').result, '120')
  assert.equal(expectSuccess('100 - 15%').result, '85')
  assert.equal(expectSuccess('50%').result, '0.5')
  assert.equal(expectSuccess('50% + 25%').result, '0.75')
  assert.equal(expectSuccess('(100 + 20%) * 2').result, '240')

  assert.equal(expectSuccess('0.1 + 0.2').result, '0.3')
  assert.equal(expectSuccess('0.3 - 0.1').result, '0.2')
  assert.equal(expectSuccess('1.005 * 100').result, '100.5')
  assert.equal(expectSuccess('9007199254740991').result, '9007199254740991')
})

test('math parser supports built-in functions and constants', () => {
  assert.equal(expectSuccess('sqrt(81)').result, '9')
  assert.equal(expectSuccess('abs(-42.5)').result, '42.5')
  assert.equal(expectSuccess('round(3.6)').result, '4')
  assert.equal(expectSuccess('round(3.14159, 2)').result, '3.14')
  assert.equal(expectSuccess('floor(3.9)').result, '3')
  assert.equal(expectSuccess('ceil(3.1)').result, '4')
  assert.equal(expectSuccess('pow(2, 10)').result, '1024')
  assert.equal(expectSuccess('log(1000)').result, '3')
  assert.equal(expectSuccess('log(8, 2)').result, '3')
  assert.equal(expectSuccess('ln(e)').result, '1')
  assert.equal(expectSuccess('sin(0)').result, '0')
  assert.equal(expectSuccess('cos(0)').result, '1')
  assert.equal(expectSuccess('tan(0)').result, '0')
  assert.equal(expectSuccess('min(9, 2, 5)').result, '2')
  assert.equal(expectSuccess('max(9, 2, 5)').result, '9')
  assert.ok(Math.abs(Number(expectSuccess('sin(pi / 2)').result) - 1) < 1e-12)
})

test('math parser rejects division by zero, NaN, Infinity, overlong input, and deep nesting', () => {
  assert.equal(evaluateCalculatorInput('   \u200B  '), null)
  expectError('1 / 0')
  expectError('10 % 0')
  expectError('sqrt(-1)')
  expectError('log(0)')
  expectError('ln(-5)')
  expectError('pow(10, 400)')
  expectError('pow(-2, 0.5)')
  expectError('1e309')
  expectError('unknownFn(2)')

  const overlongExpression = '1+'.repeat(125) + '1'
  assert.ok(overlongExpression.length > MAX_CALCULATOR_EXPRESSION_LENGTH)
  expectError(overlongExpression)

  const deeplyNested = '('.repeat(60) + '1' + ')'.repeat(60)
  expectError(deeplyNested)

  const deepUnary = '-'.repeat(60) + '1'
  expectError(deepUnary)
})

test('unit conversions handle CSS, length, weight, temperature, storage, and time categories', () => {
  const defaultCss = expectSuccess('16px to rem')
  assert.equal(defaultCss.category, 'unit')
  assert.equal(defaultCss.result, '1rem')

  const customBaseCss = expectSuccess('20px to rem', { baseFontSizePx: 10 })
  assert.equal(customBaseCss.result, '2rem')
  assert.ok(customBaseCss.hint?.includes('10px'))

  assert.equal(expectSuccess('1.5rem -> px', { baseFontSizePx: 20 }).result, '30px')
  assert.equal(expectSuccess('2em to px', { baseFontSizePx: 14 }).result, '28px')
  assert.equal(expectSuccess('12pt = px').result, '16px')
  assert.equal(expectSuccess('(16 + 8)px 转 rem').result, '1.5rem')

  assert.equal(expectSuccess('1 km to m').result, '1000 m')
  assert.equal(expectSuccess('100 cm in m').result, '1 m')
  assert.equal(expectSuccess('10 mm -> cm').result, '1 cm')
  assert.equal(expectSuccess('1 in to cm').result, '2.54 cm')
  assert.equal(expectSuccess('12 in in cm').result, '30.48 cm')
  assert.equal(expectSuccess('1 yd to ft').result, '3 ft')
  assert.equal(expectSuccess('1 mi to km').result, '1.609344 km')

  assert.equal(expectSuccess('1 kg to g').result, '1000 g')
  assert.equal(expectSuccess('1000 mg to g').result, '1 g')
  assert.equal(expectSuccess('1 lb to oz').result, '16 oz')
  assert.equal(expectSuccess('1 lb to g').result, '453.59237 g')

  assert.equal(expectSuccess('0c to f').result, '32 °F')
  assert.equal(expectSuccess('100°C to °F').result, '212 °F')
  assert.equal(expectSuccess('-40c in f').result, '-40 °F')
  assert.equal(expectSuccess('0c to k').result, '273.15 K')
  assert.equal(expectSuccess('212 fahrenheit to celsius').result, '100 °C')
  assert.equal(expectSuccess('300k 转 c').result, '26.85 °C')

  const storageGb = expectSuccess('1 gb to mb')
  assert.equal(storageGb.result, '1024 MB')
  assert.ok(storageGb.hint?.includes('1024'))
  assert.equal(expectSuccess('1 tb to gb').result, '1024 GB')
  assert.equal(expectSuccess('1,024 kb -> mb').result, '1 MB')
  assert.equal(expectSuccess('1 kb to b').result, '1024 B')

  assert.equal(expectSuccess('1.5 h to min').result, '90 min')
  assert.equal(expectSuccess('1 d to h').result, '24 h')
  assert.equal(expectSuccess('1 w to d').result, '7 d')
  assert.equal(expectSuccess('2500 ms -> s').result, '2.5 s')

  const mismatch = expectError('10px to kg')
  assert.equal(mismatch.category, 'unit')
})

test('color conversions normalize HEX, RGB, and HSL with validated swatchHex', () => {
  const fromHex = expectSuccess('#3b82f6')
  assert.equal(fromHex.category, 'color')
  assert.equal(fromHex.swatchHex, '#3b82f6')
  assert.equal(fromHex.result, 'rgb(59, 130, 246)')
  assert.deepEqual(fromHex.items, [
    { label: 'HEX', value: '#3b82f6' },
    { label: 'RGB', value: 'rgb(59, 130, 246)' },
    { label: 'HSL', value: 'hsl(217, 91%, 60%)' }
  ])

  const fromShortHex = expectSuccess('#fff')
  assert.equal(fromShortHex.swatchHex, '#ffffff')
  assert.equal(fromShortHex.items[0]?.value, '#ffffff')
  assert.equal(fromShortHex.items[1]?.value, 'rgb(255, 255, 255)')
  assert.equal(fromShortHex.items[2]?.value, 'hsl(0, 0%, 100%)')

  const fromRgb = expectSuccess('rgb(59, 130, 246)')
  assert.equal(fromRgb.result, '#3b82f6')
  assert.equal(fromRgb.swatchHex, '#3b82f6')
  assert.equal(fromRgb.items[2]?.value, 'hsl(217, 91%, 60%)')

  const fromHslRed = expectSuccess('hsl(0, 100%, 50%)')
  assert.equal(fromHslRed.result, '#ff0000')
  assert.equal(fromHslRed.swatchHex, '#ff0000')
  assert.equal(fromHslRed.items[1]?.value, 'rgb(255, 0, 0)')

  const fromHslBlue = expectSuccess('hsl(217, 91%, 60%)')
  assert.equal(fromHslBlue.category, 'color')
  assert.match(fromHslBlue.swatchHex ?? '', /^#[0-9a-f]{6}$/)

  assert.equal(expectError('#12345').category, 'color')
  assert.equal(expectError('#gggggg').category, 'color')
  assert.equal(expectError('rgb(256, 0, 0)').category, 'color')
  assert.equal(expectError('hsl(120, 120%, 50%)').category, 'color')
})

test('base conversions handle hex/bin/oct/dec and enforce safe integer bounds', () => {
  const fromHexLiteral = expectSuccess('0xff')
  assert.equal(fromHexLiteral.category, 'base')
  assert.equal(fromHexLiteral.result, '255')
  assert.deepEqual(fromHexLiteral.items, [
    { label: 'DEC', value: '255' },
    { label: 'HEX', value: '0xFF' },
    { label: 'BIN', value: '0b11111111' },
    { label: 'OCT', value: '0o377' }
  ])

  assert.equal(expectSuccess('0b101010').result, '42')
  assert.equal(expectSuccess('0o755').result, '493')
  assert.equal(expectSuccess('255 to hex').result, '0xFF')
  assert.equal(expectSuccess('255 to bin').result, '0b11111111')
  assert.equal(expectSuccess('255 to oct').result, '0o377')
  assert.equal(expectSuccess('0xff to dec').result, '255')
  assert.equal(expectSuccess('2^8 - 1 to hex').result, '0xFF')
  assert.equal(expectSuccess('9007199254740991 to hex').result, '0x1FFFFFFFFFFFFF')

  assert.equal(expectError('9007199254740992 to hex').category, 'base')
  assert.equal(expectError('0x20000000000000').category, 'base')
  assert.equal(expectError('12.5 to hex').category, 'base')
  assert.equal(expectError('0xGG').category, 'base')
  assert.equal(expectError('0b102').category, 'base')
  assert.equal(expectError('0o89').category, 'base')
})

test('timestamp conversions support now, unix sec/ms, date strings, and reject invalid calendar dates', () => {
  const fixedNow = new Date('2026-11-24T10:30:00.000Z')
  const expectedSec = String(Math.floor(fixedNow.getTime() / 1000))
  const expectedMs = String(fixedNow.getTime())

  const nowEn = expectSuccess('now', { now: fixedNow })
  assert.equal(nowEn.category, 'timestamp')
  assert.equal(nowEn.result, expectedSec)
  assert.equal(nowEn.items.find((item) => item.label === 'Unix 毫秒')?.value, expectedMs)
  assert.equal(nowEn.items.find((item) => item.label === 'ISO UTC')?.value, '2026-11-24T10:30:00.000Z')

  const nowZh = expectSuccess('现在', { now: fixedNow })
  assert.equal(nowZh.result, expectedSec)

  const fromUnixSec = expectSuccess('1732400000', { now: fixedNow })
  assert.equal(fromUnixSec.category, 'timestamp')
  assert.equal(fromUnixSec.items.find((item) => item.label === 'ISO UTC')?.value, '2024-11-23T22:13:20.000Z')
  assert.equal(fromUnixSec.items.find((item) => item.label === 'Unix 毫秒')?.value, '1732400000000')
  assert.ok(fromUnixSec.items.find((item) => item.label === '相对时间')?.value.endsWith('前'))

  const fromUnixMs = expectSuccess('1732400000000', { now: fixedNow })
  assert.equal(fromUnixMs.items.find((item) => item.label === 'Unix 秒')?.value, '1732400000')

  const fromDateOnly = expectSuccess('2026-11-24', { now: fixedNow })
  const expectedLocalMidnight = new Date(2026, 10, 24, 0, 0, 0, 0)
  assert.equal(fromDateOnly.result, String(Math.floor(expectedLocalMidnight.getTime() / 1000)))

  const fromDateTime = expectSuccess('2026-11-24 18:30:00', { now: fixedNow })
  const expectedLocalDateTime = new Date(2026, 10, 24, 18, 30, 0, 0)
  assert.equal(fromDateTime.result, String(Math.floor(expectedLocalDateTime.getTime() / 1000)))
  assert.equal(
    fromDateTime.items.find((item) => item.label === 'Unix 毫秒')?.value,
    String(expectedLocalDateTime.getTime())
  )

  const fromLeapYear = expectSuccess('2024-02-29', { now: fixedNow })
  assert.equal(fromLeapYear.category, 'timestamp')

  assert.equal(expectError('2026-02-30', { now: fixedNow }).category, 'timestamp')
  assert.equal(expectError('2026-02-29', { now: fixedNow }).category, 'timestamp')
  assert.equal(expectError('2026-04-31', { now: fixedNow }).category, 'timestamp')
  assert.equal(expectError('2026-13-01', { now: fixedNow }).category, 'timestamp')
  assert.equal(expectError('2026-11-24 25:00:00', { now: fixedNow }).category, 'timestamp')
})

test('state normalization sanitizes control chars, clamps baseFontSizePx, deduplicates, and caps history', () => {
  assert.equal(normalizeNewtabCalculatorState(null).baseFontSizePx, DEFAULT_CALCULATOR_BASE_FONT_SIZE_PX)
  assert.equal(normalizeNewtabCalculatorState({ baseFontSizePx: 2 }).baseFontSizePx, MIN_CALCULATOR_BASE_FONT_SIZE_PX)
  assert.equal(normalizeNewtabCalculatorState({ baseFontSizePx: 99 }).baseFontSizePx, MAX_CALCULATOR_BASE_FONT_SIZE_PX)
  assert.equal(normalizeNewtabCalculatorState({ baseFontSizePx: Number.NaN }).baseFontSizePx, DEFAULT_CALCULATOR_BASE_FONT_SIZE_PX)

  const rawHistory = []
  for (let index = 0; index < MAX_CALCULATOR_HISTORY + 6; index += 1) {
    rawHistory.push({
      id: `entry-${index}`,
      expression: `1 + ${index}\u0000\u200B`,
      result: String(index + 1),
      category: index === 0 ? 'invalid-category' : 'math',
      createdAt: 1000 + index
    })
  }
  rawHistory.unshift(
    { id: 'dup-1', expression: '1 + 1', result: '2', category: 'math', createdAt: 9999 },
    { id: 'dup-2', expression: '1 + 1', result: '2', category: 'math', createdAt: 9998 },
    { id: 'empty-expr', expression: '   ', result: '5', category: 'math', createdAt: 9997 }
  )

  const normalized = normalizeNewtabCalculatorState({
    version: 1,
    updatedAt: 5000,
    baseFontSizePx: 14,
    history: rawHistory
  })

  assert.equal(normalized.baseFontSizePx, 14)
  assert.equal(normalized.history.length, MAX_CALCULATOR_HISTORY)
  assert.equal(normalized.history[0]?.id, 'dup-1')
  assert.equal(normalized.history.some((entry) => entry.id === 'dup-2'), false)
  assert.equal(normalized.history.some((entry) => entry.id === 'empty-expr'), false)
  assert.equal(normalized.history[1]?.expression, '1 + 0')
  assert.equal(normalized.history[1]?.category, 'math')
})

test('pure state reducers and storage transaction helpers keep monotonic timestamps and history bounds', async () => {
  let state = createDefaultNewtabCalculatorState(100)
  for (let index = 0; index < MAX_CALCULATOR_HISTORY + 3; index += 1) {
    state = applyRecordCalculatorHistory(
      state,
      { expression: `${index} * 2`, result: String(index * 2), category: 'math' },
      100
    )
  }
  assert.equal(state.history.length, MAX_CALCULATOR_HISTORY)
  assert.ok(state.updatedAt >= 100 + MAX_CALCULATOR_HISTORY + 3)

  const removed = applyRemoveCalculatorHistoryItem(state, state.history[0].id, 200)
  assert.equal(removed.history.length, MAX_CALCULATOR_HISTORY - 1)
  assert.ok(removed.updatedAt > state.updatedAt)

  const resized = applyUpdateCalculatorBaseFontSize(removed, 20, 200)
  assert.equal(resized.baseFontSizePx, 20)
  assert.ok(resized.updatedAt > removed.updatedAt)

  const cleared = applyClearCalculatorHistory(resized, 200)
  assert.equal(cleared.history.length, 0)
  assert.ok(cleared.updatedAt > resized.updatedAt)

  const backingStore: Record<string, unknown> = {}
  const previousChrome = (globalThis as { chrome?: unknown }).chrome
  ;(globalThis as { chrome?: unknown }).chrome = {
    runtime: { lastError: undefined },
    storage: {
      local: {
        get(keys: string[] | string | null, callback: (items: Record<string, unknown>) => void) {
          const keyList = Array.isArray(keys) ? keys : typeof keys === 'string' ? [keys] : Object.keys(backingStore)
          const snapshot: Record<string, unknown> = {}
          for (const key of keyList) {
            if (key in backingStore) {
              snapshot[key] = backingStore[key]
            }
          }
          callback(snapshot)
        },
        set(payload: Record<string, unknown>, callback: () => void) {
          Object.assign(backingStore, payload)
          callback()
        },
        remove(keys: string[] | string, callback: () => void) {
          const keyList = Array.isArray(keys) ? keys : [keys]
          for (const key of keyList) {
            delete backingStore[key]
          }
          callback()
        }
      }
    }
  }

  try {
    const initial = await loadNewtabCalculatorState()
    assert.equal(initial.history.length, 0)
    assert.equal(initial.baseFontSizePx, 16)

    const afterRecord = await recordCalculatorHistory(
      { expression: '16px to rem', result: '1rem', category: 'unit' },
      5000
    )
    assert.equal(afterRecord.history.length, 1)
    assert.equal(afterRecord.history[0]?.result, '1rem')
    assert.ok(NEWTAB_CALCULATOR_STORAGE_KEY in backingStore)

    const afterFontSize = await updateCalculatorBaseFontSize(12, 5000)
    assert.equal(afterFontSize.baseFontSizePx, 12)
    assert.ok(afterFontSize.updatedAt > afterRecord.updatedAt)

    const afterRemove = await removeCalculatorHistoryItem(afterRecord.history[0].id, 5000)
    assert.equal(afterRemove.history.length, 0)

    await recordCalculatorHistory(
      { expression: '#3b82f6', result: 'rgb(59, 130, 246)', category: 'color' },
      6000
    )
    const afterClear = await clearCalculatorHistory(6000)
    assert.equal(afterClear.history.length, 0)
  } finally {
    if (previousChrome === undefined) {
      delete (globalThis as { chrome?: unknown }).chrome
    } else {
      ;(globalThis as { chrome?: unknown }).chrome = previousChrome
    }
  }
})
