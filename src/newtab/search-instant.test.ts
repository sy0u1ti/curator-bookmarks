import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import {
  NEWTAB_SEARCH_BANGS,
  convertColorLiteral,
  convertNumberBase,
  convertOfflineUnit,
  decodeBase64Utf8,
  encodeBase64Utf8,
  evaluateInstantSearch,
  evaluateSafeMathExpression,
  generateStrongPassword,
  generateUuidV4,
  resolveNewtabInstantSearch
} from './search-instant.js'

describe('NEWTAB_SEARCH_BANGS', () => {
  test('includes all required search shortcuts with encoded URLs', () => {
    const requiredKeys = [
      'g',
      'bing',
      'ddg',
      'gh',
      'mdn',
      'npm',
      'pypi',
      'so',
      'b',
      'zh',
      'yt',
      'wiki',
      'dict',
      'x'
    ]
    const bangMap = new Map(NEWTAB_SEARCH_BANGS.map((bang) => [bang.key, bang]))

    for (const requiredKey of requiredKeys) {
      const entry = bangMap.get(requiredKey)
      assert.ok(entry, `Missing bang: ${requiredKey}`)
      assert.ok(entry.label.length > 0)
      assert.ok(entry.domain.length > 0)
      const builtUrl = entry.buildUrl('hello world')
      assert.ok(builtUrl.startsWith('https://'))
      assert.ok(builtUrl.includes('hello%20world'))
    }
  })
})

describe('evaluateSafeMathExpression', () => {
  test('evaluates arithmetic, precedence, parentheses, and floating-point cleanup', () => {
    const precedence = evaluateSafeMathExpression('2 + 3 * 4')
    assert.deepEqual(precedence, { expression: '2 + 3 * 4', formatted: '14', numericValue: 14 })

    const grouped = evaluateSafeMathExpression('(2 + 3) * 4')
    assert.deepEqual(grouped, { expression: '(2 + 3) * 4', formatted: '20', numericValue: 20 })

    const cleanFloat = evaluateSafeMathExpression('0.1 + 0.2')
    assert.deepEqual(cleanFloat, { expression: '0.1 + 0.2', formatted: '0.3', numericValue: 0.3 })

    const tinyDecimal = evaluateSafeMathExpression('1 / 10000000')
    assert.deepEqual(tinyDecimal, {
      expression: '1 / 10000000',
      formatted: '0.0000001',
      numericValue: 1e-7
    })
  })

  test('supports right-associative powers, unary signs, modulo, percent, and fullwidth operators', () => {
    assert.equal(evaluateSafeMathExpression('2 ^ 3 ^ 2')?.formatted, '512')
    assert.equal(evaluateSafeMathExpression('-2 ^ 2')?.formatted, '-4')
    assert.equal(evaluateSafeMathExpression('(-2) ^ 2')?.formatted, '4')
    assert.equal(evaluateSafeMathExpression('2 ^ -3')?.formatted, '0.125')
    assert.equal(evaluateSafeMathExpression('10 % 3')?.formatted, '1')
    assert.equal(evaluateSafeMathExpression('10 % (3 + 1)')?.formatted, '2')
    assert.equal(evaluateSafeMathExpression('10 % -3')?.formatted, '1')
    assert.equal(evaluateSafeMathExpression('200 * 15%')?.formatted, '30')
    assert.equal(evaluateSafeMathExpression('50% + 0.5')?.formatted, '1')
    assert.equal(evaluateSafeMathExpression('50% - 0.1')?.formatted, '0.4')
    assert.equal(evaluateSafeMathExpression('50%')?.formatted, '0.5')
    assert.equal(evaluateSafeMathExpression('（12 + 8） × 3 ÷ 5')?.formatted, '12')
  })

  test('supports constants and math functions', () => {
    assert.equal(evaluateSafeMathExpression('sqrt(81)')?.formatted, '9')
    assert.equal(evaluateSafeMathExpression('abs(-15)')?.formatted, '15')
    assert.equal(evaluateSafeMathExpression('round(3.6)')?.formatted, '4')
    assert.equal(evaluateSafeMathExpression('floor(3.9)')?.formatted, '3')
    assert.equal(evaluateSafeMathExpression('ceil(3.1)')?.formatted, '4')
    assert.equal(evaluateSafeMathExpression('sin(0)')?.formatted, '0')
    assert.equal(evaluateSafeMathExpression('cos(0)')?.formatted, '1')
    assert.equal(evaluateSafeMathExpression('tan(0)')?.formatted, '0')
    assert.equal(evaluateSafeMathExpression('log(1000)')?.formatted, '3')
    assert.equal(evaluateSafeMathExpression('ln(e)')?.formatted, '1')
    assert.equal(evaluateSafeMathExpression('pow(2, 10)')?.formatted, '1024')
    assert.equal(evaluateSafeMathExpression('min(9, 2, 5)')?.formatted, '2')
    assert.equal(evaluateSafeMathExpression('max(9, 2, 5)')?.formatted, '9')
    assert.equal(evaluateSafeMathExpression('sin(pi / 2)')?.formatted, '1')
    assert.equal(evaluateSafeMathExpression('log2(1024)')?.formatted, '10')
    assert.equal(evaluateSafeMathExpression('cbrt(27)')?.formatted, '3')
    assert.equal(evaluateSafeMathExpression('2 ** 10')?.formatted, '1024')
    assert.equal(evaluateSafeMathExpression('2 ** 3 ** 2')?.formatted, '512')
    assert.equal(evaluateSafeMathExpression('2(3 + 4)')?.formatted, '14')
    assert.equal(evaluateSafeMathExpression('(2 + 3)(4 + 5)')?.formatted, '45')
    assert.equal(evaluateSafeMathExpression('3sqrt(16)')?.formatted, '12')
    assert.equal(evaluateSafeMathExpression('2pi')?.formatted, '6.28318530718')
    assert.equal(evaluateSafeMathExpression('5!')?.formatted, '120')
    assert.equal(evaluateSafeMathExpression('0!')?.formatted, '1')
    assert.equal(evaluateSafeMathExpression('1_000_000 / 250_000')?.formatted, '4')
    assert.equal(evaluateSafeMathExpression('(-5)!'), null)
    assert.equal(evaluateSafeMathExpression('171!'), null)
  })

  test('rejects bare numbers, bare constants, invalid syntax, division by zero, and arbitrary text', () => {
    const rejectedInputs = [
      '',
      '   ',
      '2026',
      '42',
      '3.14',
      '-42',
      'pi',
      'e',
      '10 / 0',
      '10 % 0',
      'sqrt(-1)',
      '10 ^ 1000',
      '2 + * 3',
      '(2 + 3',
      'unknown(4)',
      'pow(2)',
      'min()',
      'https://example.com/1+2',
      'process.exit(1)',
      'hello + world',
      '('.repeat(80) + '1 + 1' + ')'.repeat(80)
    ]

    for (const sample of rejectedInputs) {
      assert.equal(evaluateSafeMathExpression(sample), null, `Expected null for: ${sample}`)
    }
  })
})

describe('convertOfflineUnit', () => {
  test('converts explicit unit expressions across all supported categories', () => {
    assert.deepEqual(convertOfflineUnit('100px to rem'), {
      fromLabel: '100 px',
      toLabel: '6.25 rem',
      copyValue: '6.25rem'
    })
    assert.deepEqual(convertOfflineUnit('2.5gb to mb'), {
      fromLabel: '2.5 GB',
      toLabel: '2560 MB',
      copyValue: '2560 MB'
    })
    assert.deepEqual(convertOfflineUnit('36.5c to f'), {
      fromLabel: '36.5 °C',
      toLabel: '97.7 °F',
      copyValue: '97.7 °F'
    })
    assert.deepEqual(convertOfflineUnit('72f in c'), {
      fromLabel: '72 °F',
      toLabel: '22.2222 °C',
      copyValue: '22.2222 °C'
    })
    assert.deepEqual(convertOfflineUnit('10km 转 mi'), {
      fromLabel: '10 km',
      toLabel: '6.2137 mi',
      copyValue: '6.2137 mi'
    })
    assert.deepEqual(convertOfflineUnit('5kg to lb'), {
      fromLabel: '5 kg',
      toLabel: '11.0231 lb',
      copyValue: '11.0231 lb'
    })
    assert.deepEqual(convertOfflineUnit('2h to min'), {
      fromLabel: '2 h',
      toLabel: '120 min',
      copyValue: '120 min'
    })
    assert.deepEqual(convertOfflineUnit('1in to px'), {
      fromLabel: '1 in',
      toLabel: '96 px',
      copyValue: '96px'
    })
    assert.deepEqual(convertOfflineUnit('-40°c to °f'), {
      fromLabel: '-40 °C',
      toLabel: '-40 °F',
      copyValue: '-40 °F'
    })
    assert.deepEqual(convertOfflineUnit('273.15k to c'), {
      fromLabel: '273.15 K',
      toLabel: '0 °C',
      copyValue: '0 °C'
    })
    assert.deepEqual(convertOfflineUnit('1500ms to sec'), {
      fromLabel: '1500 ms',
      toLabel: '1.5 s',
      copyValue: '1.5 s'
    })
    assert.deepEqual(convertOfflineUnit('100km/h to mph'), {
      fromLabel: '100 km/h',
      toLabel: '62.1371 mph',
      copyValue: '62.1371 mph'
    })
    assert.deepEqual(convertOfflineUnit('100m2 to ft2'), {
      fromLabel: '100 m²',
      toLabel: '1076.391 ft²',
      copyValue: '1076.391 ft²'
    })
    assert.deepEqual(convertOfflineUnit('1gal to l'), {
      fromLabel: '1 gal',
      toLabel: '3.7854 L',
      copyValue: '3.7854 L'
    })
    assert.deepEqual(convertOfflineUnit('5公斤 转 磅'), {
      fromLabel: '5 kg',
      toLabel: '11.0231 lb',
      copyValue: '11.0231 lb'
    })
  })

  test('supports single-unit shortcuts', () => {
    assert.equal(convertOfflineUnit('36.5c')?.toLabel, '97.7 °F')
    assert.equal(convertOfflineUnit('100px')?.toLabel, '6.25 rem')
    assert.equal(convertOfflineUnit('2.5gb')?.toLabel, '2560 MB')
    assert.equal(convertOfflineUnit('10km')?.toLabel, '6.2137 mi')
    assert.equal(convertOfflineUnit('5kg')?.toLabel, '11.0231 lb')
  })

  test('rejects mismatched categories, same units, and non-unit text', () => {
    const invalidInputs = [
      '10kg to km',
      '10km to km',
      '10s to sec',
      '100',
      'github',
      'hello world',
      'curator bookmarks',
      '100pxto rem',
      ''
    ]

    for (const sample of invalidInputs) {
      assert.equal(convertOfflineUnit(sample), null, `Expected null for: ${sample}`)
    }
  })
})

describe('convertColorLiteral', () => {
  test('converts #rgb, #rrggbb, rgb(), and hsl() literals', () => {
    assert.deepEqual(convertColorLiteral('#f60'), {
      hex: '#ff6600',
      rgb: 'rgb(255, 102, 0)',
      hsl: 'hsl(24, 100%, 50%)',
      swatchColor: '#ff6600'
    })
    assert.deepEqual(convertColorLiteral('  #3B82F6  '), {
      hex: '#3b82f6',
      rgb: 'rgb(59, 130, 246)',
      hsl: 'hsl(217, 91%, 60%)',
      swatchColor: '#3b82f6'
    })
    assert.deepEqual(convertColorLiteral('rgb(0, 255, 128)'), {
      hex: '#00ff80',
      rgb: 'rgb(0, 255, 128)',
      hsl: 'hsl(150, 100%, 50%)',
      swatchColor: '#00ff80'
    })
    assert.deepEqual(convertColorLiteral('HSL(240, 100%, 50%)'), {
      hex: '#0000ff',
      rgb: 'rgb(0, 0, 255)',
      hsl: 'hsl(240, 100%, 50%)',
      swatchColor: '#0000ff'
    })
  })

  test('validates color channel bounds and syntax', () => {
    const invalidColors = [
      '#1234',
      '#1234567',
      '#gggggg',
      'rgb(256, 0, 0)',
      'rgb(-1, 0, 0)',
      'hsl(361, 50%, 50%)',
      'hsl(120, 101%, 50%)',
      'hsl(120, 50%, 101%)',
      'red',
      '3b82f6',
      ''
    ]

    for (const sample of invalidColors) {
      assert.equal(convertColorLiteral(sample), null, `Expected null for: ${sample}`)
    }
  })
})

describe('resolveNewtabInstantSearch', () => {
  test('returns bang-help suggestions for bang prefixes', () => {
    const allSuggestions = resolveNewtabInstantSearch('!')
    assert.equal(allSuggestions.length, 6)
    assert.equal(allSuggestions[0].kind, 'bang-help')
    if (allSuggestions[0].kind === 'bang-help') {
      assert.equal(allSuggestions[0].prefix, '!g ')
      assert.equal(allSuggestions[0].bangKey, 'g')
    }

    const filteredSuggestions = resolveNewtabInstantSearch('!g')
    assert.ok(filteredSuggestions.length >= 2)
    assert.ok(filteredSuggestions.every((item) => item.kind === 'bang-help'))
    const keys = filteredSuggestions.map((item) => (item.kind === 'bang-help' ? item.bangKey : ''))
    assert.equal(keys[0], 'g')
    assert.equal(keys[1], 'gh')
  })

  test('resolves known bangs into direct search items', () => {
    const items = resolveNewtabInstantSearch('!GH react 19')
    assert.equal(items.length, 1)
    const firstItem = items[0]
    assert.equal(firstItem.kind, 'bang')
    if (firstItem.kind === 'bang') {
      assert.equal(firstItem.bangKey, 'gh')
      assert.equal(firstItem.mark, 'GH')
      assert.equal(firstItem.title, '在 GitHub 搜索 “react 19”')
      assert.equal(firstItem.meta, '!gh · github.com')
      assert.equal(firstItem.url, 'https://github.com/search?q=react%2019')
      assert.equal(firstItem.query, 'react 19')
    }

    assert.deepEqual(resolveNewtabInstantSearch('!unknown query'), [])
  })

  test('resolves color, unit, and math queries into copy items and ignores plain searches', () => {
    const colorItems = resolveNewtabInstantSearch('#3b82f6')
    assert.equal(colorItems.length, 1)
    assert.equal(colorItems[0].kind, 'copy')
    if (colorItems[0].kind === 'copy') {
      assert.equal(colorItems[0].swatchColor, '#3b82f6')
      assert.equal(colorItems[0].copyValue, 'rgb(59, 130, 246)')
    }

    const rgbItems = resolveNewtabInstantSearch('rgb(59, 130, 246)')
    assert.equal(rgbItems.length, 1)
    if (rgbItems[0].kind === 'copy') {
      assert.equal(rgbItems[0].copyValue, '#3b82f6')
      assert.equal(rgbItems[0].swatchColor, '#3b82f6')
    }

    const unitItems = resolveNewtabInstantSearch('100px to rem')
    assert.equal(unitItems.length, 1)
    if (unitItems[0].kind === 'copy') {
      assert.equal(unitItems[0].copyValue, '6.25rem')
      assert.equal(unitItems[0].title, '6.25 rem')
    }

    const mathItems = resolveNewtabInstantSearch('200 * 15%')
    assert.equal(mathItems.length, 1)
    if (mathItems[0].kind === 'copy') {
      assert.equal(mathItems[0].copyValue, '30')
      assert.equal(mathItems[0].title, '30')
    }

    assert.deepEqual(resolveNewtabInstantSearch('curator bookmarks'), [])
    assert.deepEqual(resolveNewtabInstantSearch('2026'), [])
    assert.deepEqual(resolveNewtabInstantSearch('   '), [])
  })

  test('converts current time, epoch seconds/milliseconds, and date strings without breaking math', () => {
    const fixedDate = new Date(2026, 4, 15, 9, 8, 7, 456)
    const fixedNow = fixedDate.getTime()
    const fixedSeconds = Math.floor(fixedNow / 1000)

    for (const alias of ['ts', 'now', '时间戳']) {
      const nowItems = resolveNewtabInstantSearch(alias, [], { now: fixedNow })
      assert.equal(nowItems.length, 1, `Expected 1 item for ${alias}`)
      assert.equal(nowItems[0].kind, 'copy')
      if (nowItems[0].kind === 'copy') {
        assert.equal(nowItems[0].title, String(fixedSeconds))
        assert.equal(nowItems[0].copyValue, String(fixedSeconds))
        assert.ok(nowItems[0].meta.includes(`${fixedNow} ms`))
        assert.ok(nowItems[0].meta.includes('2026-05-15 09:08:07'))
      }
    }

    const fromPrefixedSeconds = resolveNewtabInstantSearch(`ts ${fixedSeconds}`)
    assert.equal(fromPrefixedSeconds.length, 1)
    if (fromPrefixedSeconds[0].kind === 'copy') {
      assert.equal(fromPrefixedSeconds[0].title, '2026-05-15 09:08:07')
      assert.equal(fromPrefixedSeconds[0].copyValue, '2026-05-15 09:08:07')
      assert.ok(fromPrefixedSeconds[0].meta.includes(new Date(fixedSeconds * 1000).toISOString()))
    }

    const fromBareSeconds = resolveNewtabInstantSearch(String(fixedSeconds))
    assert.equal(fromBareSeconds.length, 1)
    if (fromBareSeconds[0].kind === 'copy') {
      assert.equal(fromBareSeconds[0].copyValue, '2026-05-15 09:08:07')
    }

    const fromBareMillis = resolveNewtabInstantSearch(String(fixedNow))
    assert.equal(fromBareMillis.length, 1)
    if (fromBareMillis[0].kind === 'copy') {
      assert.equal(fromBareMillis[0].copyValue, '2026-05-15 09:08:07')
      assert.ok(fromBareMillis[0].meta.includes(fixedDate.toISOString()))
    }

    const epochZero = resolveNewtabInstantSearch('ts 0')
    assert.equal(epochZero.length, 1)
    if (epochZero[0].kind === 'copy') {
      assert.ok(epochZero[0].meta.includes('1970-01-01T00:00:00.000Z'))
    }

    const mathWithTenDigit = resolveNewtabInstantSearch('1234567890 + 1')
    assert.equal(mathWithTenDigit.length, 1)
    if (mathWithTenDigit[0].kind === 'copy') {
      assert.equal(mathWithTenDigit[0].mark, '=')
      assert.equal(mathWithTenDigit[0].copyValue, '1234567891')
    }

    const expectedMidnightSeconds = Math.floor(new Date(2026, 4, 1, 0, 0, 0, 0).getTime() / 1000)
    const fromDateOnly = resolveNewtabInstantSearch('ts 2026-05-01')
    assert.equal(fromDateOnly.length, 1)
    if (fromDateOnly[0].kind === 'copy') {
      assert.equal(fromDateOnly[0].copyValue, String(expectedMidnightSeconds))
      assert.ok(fromDateOnly[0].meta.includes(`${expectedMidnightSeconds * 1000} ms`))
    }

    const expectedDateTimeSeconds = Math.floor(new Date(2026, 4, 1, 14, 35, 20, 0).getTime() / 1000)
    const fromDateTime = resolveNewtabInstantSearch('ts 2026-05-01 14:35:20')
    assert.equal(fromDateTime.length, 1)
    if (fromDateTime[0].kind === 'copy') {
      assert.equal(fromDateTime[0].copyValue, String(expectedDateTimeSeconds))
    }

    const expectedHourMinSeconds = Math.floor(new Date(2026, 4, 1, 14, 35, 0, 0).getTime() / 1000)
    const fromHourMin = resolveNewtabInstantSearch('ts 2026-05-01 14:35')
    assert.equal(fromHourMin.length, 1)
    if (fromHourMin[0].kind === 'copy') {
      assert.equal(fromHourMin[0].copyValue, String(expectedHourMinSeconds))
    }

    assert.deepEqual(resolveNewtabInstantSearch('ts 2026-02-30'), [])
    assert.deepEqual(resolveNewtabInstantSearch('ts 2026-13-01'), [])
    assert.deepEqual(resolveNewtabInstantSearch('ts 2026-01-01 25:00'), [])
    assert.deepEqual(resolveNewtabInstantSearch('ts not-a-date'), [])
  })

  test('calculates date countdowns, ranges, and calendar offsets deterministically', () => {
    const baseNow = new Date(2026, 0, 31, 12, 0, 0, 0).getTime()

    const futureDays = resolveNewtabInstantSearch('days 2026-02-10', [], { now: baseNow })
    assert.equal(futureDays.length, 1)
    if (futureDays[0].kind === 'copy') {
      assert.equal(futureDays[0].title, '距离 2026-02-10 还有 10 天')
      assert.equal(futureDays[0].copyValue, '10')
    }

    const pastDays = resolveNewtabInstantSearch('days 2026-01-21', [], { now: baseNow })
    assert.equal(pastDays.length, 1)
    if (pastDays[0].kind === 'copy') {
      assert.ok(pastDays[0].title.includes('已过去 10 天'))
      assert.equal(pastDays[0].copyValue, '10')
    }

    const todayDays = resolveNewtabInstantSearch('days 2026-01-31', [], { now: baseNow })
    assert.equal(todayDays.length, 1)
    if (todayDays[0].kind === 'copy') {
      assert.ok(todayDays[0].title.includes('就是今天'))
      assert.equal(todayDays[0].copyValue, '0')
    }

    for (const rangeQuery of [
      'days 2026-01-01 to 2026-12-31',
      'days 2026-01-01 ~ 2026-12-31',
      'days 2026-01-01 - 2026-12-31'
    ]) {
      const rangeItems = resolveNewtabInstantSearch(rangeQuery, [], { now: baseNow })
      assert.equal(rangeItems.length, 1, `Expected range hit for: ${rangeQuery}`)
      if (rangeItems[0].kind === 'copy') {
        assert.equal(rangeItems[0].copyValue, '364')
        assert.equal(rangeItems[0].title, '364 天')
      }
    }

    const leapRange = resolveNewtabInstantSearch('days 2024-01-01 to 2024-12-31')
    assert.equal(leapRange.length, 1)
    if (leapRange[0].kind === 'copy') {
      assert.equal(leapRange[0].copyValue, '365')
    }

    const plusDays = resolveNewtabInstantSearch('date +30d', [], { now: baseNow })
    assert.equal(plusDays.length, 1)
    if (plusDays[0].kind === 'copy') {
      assert.equal(plusDays[0].copyValue, '2026-03-02')
      assert.equal(plusDays[0].title, '2026-03-02（周一）')
    }

    const minusDays = resolveNewtabInstantSearch('date -14d', [], { now: baseNow })
    assert.equal(minusDays.length, 1)
    if (minusDays[0].kind === 'copy') {
      assert.equal(minusDays[0].copyValue, '2026-01-17')
      assert.equal(minusDays[0].title, '2026-01-17（周六）')
    }

    const plusWeeks = resolveNewtabInstantSearch('date +2w', [], { now: baseNow })
    assert.equal(plusWeeks.length, 1)
    if (plusWeeks[0].kind === 'copy') {
      assert.equal(plusWeeks[0].copyValue, '2026-02-14')
      assert.equal(plusWeeks[0].title, '2026-02-14（周六）')
    }

    const plusOneMonthClamped = resolveNewtabInstantSearch('date +1m', [], { now: baseNow })
    assert.equal(plusOneMonthClamped.length, 1)
    if (plusOneMonthClamped[0].kind === 'copy') {
      assert.equal(plusOneMonthClamped[0].copyValue, '2026-02-28')
      assert.equal(plusOneMonthClamped[0].title, '2026-02-28（周六）')
    }

    const plusThreeMonths = resolveNewtabInstantSearch('date +3m', [], { now: baseNow })
    assert.equal(plusThreeMonths.length, 1)
    if (plusThreeMonths[0].kind === 'copy') {
      assert.equal(plusThreeMonths[0].copyValue, '2026-04-30')
      assert.equal(plusThreeMonths[0].title, '2026-04-30（周四）')
    }

    const minusTwoThousandYears = resolveNewtabInstantSearch('date -2000y', [], { now: baseNow })
    assert.equal(minusTwoThousandYears.length, 1)
    if (minusTwoThousandYears[0].kind === 'copy') {
      assert.equal(minusTwoThousandYears[0].copyValue, '0026-01-31')
      assert.notEqual(minusTwoThousandYears[0].copyValue, '1926-01-31')
      assert.equal(minusTwoThousandYears[0].submitOnEnter, false)
    }

    assert.deepEqual(resolveNewtabInstantSearch('date -2026y', [], { now: baseNow }), [])
    assert.deepEqual(resolveNewtabInstantSearch('date -3000y', [], { now: baseNow }), [])
    assert.deepEqual(resolveNewtabInstantSearch('date +8000y', [], { now: baseNow }), [])

    assert.deepEqual(resolveNewtabInstantSearch('days 2026-02-29'), [])
    assert.deepEqual(resolveNewtabInstantSearch('days gone'), [])
    assert.deepEqual(resolveNewtabInstantSearch('date format'), [])
  })

  test('generates RFC 4122 UUID v4 and strong passwords with clamped lengths', () => {
    const fixedUuid = '123e4567-e89b-42d3-a456-426614174000'
    for (const alias of ['uuid', 'guid']) {
      const uuidItems = resolveNewtabInstantSearch(alias, [], {
        generateUuid: () => fixedUuid
      })
      assert.equal(uuidItems.length, 1)
      if (uuidItems[0].kind === 'copy') {
        assert.equal(uuidItems[0].copyValue, fixedUuid)
        assert.equal(uuidItems[0].title, fixedUuid)
      }
    }

    const deterministicBytesUuid = generateUuidV4({
      getRandomBytes: (length) => new Uint8Array(length).fill(0xff)
    })
    assert.equal(deterministicBytesUuid, 'ffffffff-ffff-4fff-bfff-ffffffffffff')

    const runtimeUuid = generateUuidV4()
    assert.ok(runtimeUuid)
    assert.match(
      runtimeUuid,
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
    )

    let seedCounter = 1
    const deterministicBytes = (length: number) => {
      const bytes = new Uint8Array(length)
      for (let index = 0; index < length; index += 1) {
        bytes[index] = (seedCounter * 37 + index * 13) & 0xff
        seedCounter += 1
      }
      return bytes
    }

    const defaultPwd = resolveNewtabInstantSearch('pwd', [], { getRandomBytes: deterministicBytes })
    assert.equal(defaultPwd.length, 1)
    if (defaultPwd[0].kind === 'copy') {
      assert.equal(defaultPwd[0].copyValue.length, 16)
      assert.match(defaultPwd[0].copyValue, /[A-Z]/)
      assert.match(defaultPwd[0].copyValue, /[a-z]/)
      assert.match(defaultPwd[0].copyValue, /[0-9]/)
      assert.match(defaultPwd[0].copyValue, /[!@#$%^&*\-_=+]/)
    }

    const minClamped = resolveNewtabInstantSearch('pass 3', [], { getRandomBytes: deterministicBytes })
    assert.equal(minClamped.length, 1)
    if (minClamped[0].kind === 'copy') {
      assert.equal(minClamped[0].copyValue.length, 8)
    }

    const maxClamped = resolveNewtabInstantSearch('pwd 128', [], { getRandomBytes: deterministicBytes })
    assert.equal(maxClamped.length, 1)
    if (maxClamped[0].kind === 'copy') {
      assert.equal(maxClamped[0].copyValue.length, 64)
    }

    for (let iteration = 0; iteration < 10; iteration += 1) {
      const livePassword = generateStrongPassword(20)
      assert.ok(livePassword)
      assert.equal(livePassword.length, 20)
      assert.match(livePassword, /[A-Z]/)
      assert.match(livePassword, /[a-z]/)
      assert.match(livePassword, /[0-9]/)
      assert.match(livePassword, /[!@#$%^&*\-_=+]/)
    }

    assert.deepEqual(resolveNewtabInstantSearch('pass reset'), [])
  })

  test('handles UTF-8 Base64, URL codec, and text statistics cleanly', () => {
    const sampleUtf8 = '你好 Curator 🚀'
    const encodedUtf8 = encodeBase64Utf8(sampleUtf8)
    assert.equal(decodeBase64Utf8(encodedUtf8), sampleUtf8)

    const b64EncodeItems = evaluateInstantSearch(`b64 ${sampleUtf8}`)
    assert.equal(b64EncodeItems.length, 1)
    if (b64EncodeItems[0].kind === 'copy') {
      assert.equal(b64EncodeItems[0].copyValue, encodedUtf8)
    }

    const b64DecodeItems = resolveNewtabInstantSearch(`b64d ${encodedUtf8}`)
    assert.equal(b64DecodeItems.length, 1)
    if (b64DecodeItems[0].kind === 'copy') {
      assert.equal(b64DecodeItems[0].copyValue, sampleUtf8)
    }

    assert.deepEqual(resolveNewtabInstantSearch('b64d not-base64!'), [])
    assert.deepEqual(resolveNewtabInstantSearch('b64d abc'), [])
    assert.deepEqual(resolveNewtabInstantSearch('b64d ===='), [])
    assert.deepEqual(resolveNewtabInstantSearch('b64d //8='), [])

    // Base64url (RFC 4648 §5, e.g. JWT payloads without "=" padding)
    assert.equal(decodeBase64Utf8('eyJzdWIiOiIxMjM0In0'), '{"sub":"1234"}')
    assert.equal(decodeBase64Utf8('aGVsbG8td29ybGQ'), 'hello-world')
    const jwtItems = resolveNewtabInstantSearch('b64d eyJzdWIiOiIxMjM0In0')
    assert.equal(jwtItems.length, 1)
    if (jwtItems[0].kind === 'copy') {
      assert.equal(jwtItems[0].copyValue, '{"sub":"1234"}')
    }

    // Radix / number base conversion
    assert.equal(convertNumberBase('255 to hex')?.copyValue, '0xff')
    assert.equal(convertNumberBase('255 转 二进制')?.copyValue, '0b11111111')
    assert.equal(convertNumberBase('0xff to dec')?.copyValue, '255')
    assert.equal(convertNumberBase('0o755')?.copyValue, '493')
    assert.equal(convertNumberBase('255 to dec'), null)
    const hexItems = resolveNewtabInstantSearch('0xff')
    assert.equal(hexItems.length, 1)
    if (hexItems[0].kind === 'copy') {
      assert.equal(hexItems[0].copyValue, '255')
      assert.equal(hexItems[0].submitOnEnter, false)
    }

    const urlEncodedItems = resolveNewtabInstantSearch('url hello world&q=中文')
    assert.equal(urlEncodedItems.length, 1)
    if (urlEncodedItems[0].kind === 'copy') {
      assert.equal(urlEncodedItems[0].copyValue, 'hello%20world%26q%3D%E4%B8%AD%E6%96%87')
    }

    const urlDecodedItems = resolveNewtabInstantSearch('urld hello%20world%26q%3D%E4%B8%AD%E6%96%87')
    assert.equal(urlDecodedItems.length, 1)
    if (urlDecodedItems[0].kind === 'copy') {
      assert.equal(urlDecodedItems[0].copyValue, 'hello world&q=中文')
    }

    assert.deepEqual(resolveNewtabInstantSearch('urld %E0%A4%A'), [])
    assert.deepEqual(resolveNewtabInstantSearch('urld %ZZ'), [])

    const asciiLenItems = resolveNewtabInstantSearch('len hello world')
    assert.equal(asciiLenItems.length, 1)
    if (asciiLenItems[0].kind === 'copy') {
      assert.equal(asciiLenItems[0].title, '11 字符 · 11 字节 · 2 词')
      assert.equal(asciiLenItems[0].copyValue, '11')
    }

    const unicodeLenItems = resolveNewtabInstantSearch('len 你好🚀 hi')
    assert.equal(unicodeLenItems.length, 1)
    if (unicodeLenItems[0].kind === 'copy') {
      assert.equal(unicodeLenItems[0].title, '6 字符 · 13 字节 · 2 词')
      assert.equal(unicodeLenItems[0].copyValue, '6')
    }
  })

  test('sets submitOnEnter only for unambiguous math, unit, and color copy items', () => {
    const fixedNow = new Date(2026, 0, 31, 12, 0, 0).getTime()
    const deterministicOptions = {
      now: fixedNow,
      generateUuid: () => '123e4567-e89b-42d3-a456-426614174000',
      getRandomBytes: (length: number) => Uint8Array.from({ length }, (_item, index) => (index * 17) & 0xff)
    }

    const enterSubmitQueries = [
      '200 * 15%',
      '10km to mi',
      '100px to rem',
      '#3b82f6',
      'rgb(59, 130, 246)',
      'hsl(217, 91%, 60%)'
    ]
    for (const query of enterSubmitQueries) {
      const items = resolveNewtabInstantSearch(query, [], deterministicOptions)
      assert.equal(items.length, 1, `Expected single copy item for ${query}`)
      assert.equal(items[0].kind, 'copy')
      if (items[0].kind === 'copy') {
        assert.equal(items[0].submitOnEnter, true, `Expected submitOnEnter=true for ${query}`)
      }
    }

    const nonEnterSubmitQueries = [
      'ts',
      'now',
      '时间戳',
      '1700000000',
      '1700000000000',
      'ts 1700000000',
      'ts 2026-05-01',
      'days 2026-02-10',
      'days 2026-01-01 to 2026-01-31',
      'date +30d',
      'uuid',
      'guid',
      'pwd',
      'pass',
      'b64 hello',
      'b64d aGVsbG8=',
      'url hello world',
      'urld hello%20world',
      'len hello world'
    ]
    for (const query of nonEnterSubmitQueries) {
      const items = resolveNewtabInstantSearch(query, [], deterministicOptions)
      assert.equal(items.length, 1, `Expected single copy item for ${query}`)
      assert.equal(items[0].kind, 'copy')
      if (items[0].kind === 'copy') {
        assert.equal(items[0].submitOnEnter, false, `Expected submitOnEnter=false for ${query}`)
      }
    }
  })
})
