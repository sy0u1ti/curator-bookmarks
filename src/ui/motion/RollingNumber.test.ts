import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  computeRollingSlots,
  parseRollingNumberParts,
  parseRollingNumericValue,
  type RollingDigitSlot
} from './RollingNumber.js'

function initialSlots(core: string): RollingDigitSlot[] {
  const chars = Array.from(core)
  return chars.map((char, index) => ({
    fromRight: chars.length - 1 - index,
    char,
    prevChar: '',
    direction: null,
    gen: 0,
    delayIndex: 0
  }))
}

describe('RollingNumber slot computation', () => {
  it('splits formatted token, char, and count strings into prefix, core, and suffix', () => {
    assert.deepEqual(parseRollingNumberParts('约 6.2k tokens'), {
      prefix: '约 ',
      core: '6.2k',
      suffix: ' tokens'
    })
    assert.deepEqual(parseRollingNumberParts('12,345 字'), {
      prefix: '',
      core: '12,345',
      suffix: ' 字'
    })
    assert.deepEqual(parseRollingNumberParts('3 篇'), {
      prefix: '',
      core: '3',
      suffix: ' 篇'
    })
    assert.deepEqual(parseRollingNumberParts('—'), {
      prefix: '',
      core: '—',
      suffix: ''
    })
    assert.deepEqual(parseRollingNumberParts('99+'), {
      prefix: '',
      core: '99+',
      suffix: ''
    })
  })

  it('parses formatted numeric magnitudes accurately across k/M/万 units', () => {
    assert.equal(parseRollingNumericValue('约 6.2k tokens'), 6200)
    assert.equal(parseRollingNumericValue('约 850 tokens'), 850)
    assert.equal(parseRollingNumericValue('12,345 字'), 12345)
    assert.equal(parseRollingNumericValue('1.5M tokens'), 1_500_000)
    assert.equal(parseRollingNumericValue('2.5万 字'), 25_000)
    assert.equal(parseRollingNumericValue('—'), null)
  })

  it('rolls only changed right-aligned digits and preserves unchanged commas and higher places', () => {
    const start = initialSlots('12,345')
    const next = computeRollingSlots(start, '12,345', '12,456', 'up', 1)

    // Unchanged leading characters keep gen=0 and direction=null
    assert.equal(next[0].char, '1')
    assert.equal(next[0].gen, 0)
    assert.equal(next[0].direction, null)
    assert.equal(next[1].char, '2')
    assert.equal(next[1].gen, 0)
    assert.equal(next[2].char, ',')
    assert.equal(next[2].gen, 0)

    // Changed digits roll right-to-left with increasing stagger indices
    assert.deepEqual(
      next.slice(3).map((slot) => ({
        char: slot.char,
        prevChar: slot.prevChar,
        direction: slot.direction,
        gen: slot.gen,
        delayIndex: slot.delayIndex
      })),
      [
        { char: '4', prevChar: '3', direction: 'up', gen: 1, delayIndex: 2 },
        { char: '5', prevChar: '4', direction: 'up', gen: 1, delayIndex: 1 },
        { char: '6', prevChar: '5', direction: 'up', gen: 1, delayIndex: 0 }
      ]
    )
  })

  it('handles digit growth and suffix preservation cleanly (e.g. 6.2k -> 18.5k)', () => {
    const start = initialSlots('6.2k')
    const next = computeRollingSlots(start, '6.2k', '18.5k', 'up', 1)

    // 'k' and '.' remain still; '2'->'5', '6'->'8', ''->'1' roll in cascade
    assert.equal(next[4].char, 'k')
    assert.equal(next[4].gen, 0)
    assert.equal(next[3].char, '5')
    assert.equal(next[3].prevChar, '2')
    assert.equal(next[3].delayIndex, 0)
    assert.equal(next[2].char, '.')
    assert.equal(next[2].gen, 0)
    assert.equal(next[1].char, '8')
    assert.equal(next[1].prevChar, '6')
    assert.equal(next[1].delayIndex, 1)
    assert.equal(next[0].char, '1')
    assert.equal(next[0].prevChar, '')
    assert.equal(next[0].delayIndex, 2)
  })

  it('handles shrinking digit counts cleanly when rolling downward (e.g. 100 -> 99)', () => {
    const start = initialSlots('100')
    const next = computeRollingSlots(start, '100', '99', 'down', 1)

    assert.equal(next.length, 2)
    assert.equal(next[0].char, '9')
    assert.equal(next[0].prevChar, '0')
    assert.equal(next[0].direction, 'down')
    assert.equal(next[1].char, '9')
    assert.equal(next[1].prevChar, '0')
    assert.equal(next[1].direction, 'down')
  })
})
