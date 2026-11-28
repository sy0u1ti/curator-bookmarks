import assert from 'node:assert/strict'
import { test } from 'node:test'
import { writeClipboardText } from './clipboard.js'
import {
  MAX_QR_UTF8_BYTES,
  buildQrSvgMarkup,
  buildQrSvgPathData,
  encodeQrMatrix,
  isShareableQrUrl,
  type QrEccLevel
} from './qr-code.js'

test('an expired QR copy cannot run the clipboard fallback or acknowledge a late native write', async context => {
  const previousNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  const previousDocument = Object.getOwnPropertyDescriptor(globalThis, 'document')
  context.after(() => {
    if (previousNavigator) Object.defineProperty(globalThis, 'navigator', previousNavigator)
    else Reflect.deleteProperty(globalThis, 'navigator')
    if (previousDocument) Object.defineProperty(globalThis, 'document', previousDocument)
    else Reflect.deleteProperty(globalThis, 'document')
  })
  let finish: (success: boolean) => void
  const nativeWrites: string[] = []
  let fallbackReads = 0
  Object.defineProperty(globalThis, 'document', { configurable: true, get() { fallbackReads++; return undefined } })
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { clipboard: {
    writeText: (value: string) => new Promise<void>((resolve, reject) => {
      nativeWrites.push(value)
      finish = success => success ? resolve() : reject(new Error('denied'))
    })
  } } })
  const address = 'https://example.test/完整路径?章节=二'
  for (const success of [false, true]) {
    const opening = new AbortController()
    const pending = writeClipboardText(address, opening.signal)
    opening.abort()
    finish(success)
    await assert.rejects(pending, { name: 'AbortError' })
    await assert.rejects(writeClipboardText(address, opening.signal), { name: 'AbortError' })
  }
  assert.deepEqual(nativeWrites, [address, address])
  assert.equal(fallbackReads, 0)
})

const EXPECTED_ALIGNMENT_CENTERS: Readonly<Record<number, readonly number[]>> = {
  1: [],
  2: [6, 18],
  3: [6, 22],
  4: [6, 26],
  5: [6, 30],
  6: [6, 34],
  7: [6, 22, 38],
  8: [6, 24, 42],
  9: [6, 26, 46],
  10: [6, 28, 50],
  11: [6, 30, 54],
  12: [6, 32, 58],
  13: [6, 34, 62],
  14: [6, 26, 46, 66],
  15: [6, 26, 48, 70],
  16: [6, 26, 50, 74]
}

interface ReferenceBlockSpec {
  totalCodewords: number
  ecCodewordsPerBlock: number
  totalBlocks: number
}

const REFERENCE_SPECS: Readonly<Record<QrEccLevel, Readonly<Record<number, ReferenceBlockSpec>>>> = {
  L: {
    1: { totalCodewords: 26, ecCodewordsPerBlock: 7, totalBlocks: 1 },
    2: { totalCodewords: 44, ecCodewordsPerBlock: 10, totalBlocks: 1 },
    3: { totalCodewords: 70, ecCodewordsPerBlock: 15, totalBlocks: 1 },
    4: { totalCodewords: 100, ecCodewordsPerBlock: 20, totalBlocks: 1 },
    5: { totalCodewords: 134, ecCodewordsPerBlock: 26, totalBlocks: 1 },
    6: { totalCodewords: 172, ecCodewordsPerBlock: 18, totalBlocks: 2 },
    7: { totalCodewords: 196, ecCodewordsPerBlock: 20, totalBlocks: 2 },
    8: { totalCodewords: 242, ecCodewordsPerBlock: 24, totalBlocks: 2 },
    9: { totalCodewords: 292, ecCodewordsPerBlock: 30, totalBlocks: 2 },
    10: { totalCodewords: 346, ecCodewordsPerBlock: 18, totalBlocks: 4 },
    11: { totalCodewords: 404, ecCodewordsPerBlock: 20, totalBlocks: 4 },
    12: { totalCodewords: 466, ecCodewordsPerBlock: 24, totalBlocks: 4 },
    13: { totalCodewords: 532, ecCodewordsPerBlock: 26, totalBlocks: 4 },
    14: { totalCodewords: 581, ecCodewordsPerBlock: 30, totalBlocks: 4 },
    15: { totalCodewords: 655, ecCodewordsPerBlock: 22, totalBlocks: 6 },
    16: { totalCodewords: 733, ecCodewordsPerBlock: 24, totalBlocks: 6 }
  },
  M: {
    1: { totalCodewords: 26, ecCodewordsPerBlock: 10, totalBlocks: 1 },
    2: { totalCodewords: 44, ecCodewordsPerBlock: 16, totalBlocks: 1 },
    3: { totalCodewords: 70, ecCodewordsPerBlock: 26, totalBlocks: 1 },
    4: { totalCodewords: 100, ecCodewordsPerBlock: 18, totalBlocks: 2 },
    5: { totalCodewords: 134, ecCodewordsPerBlock: 24, totalBlocks: 2 },
    6: { totalCodewords: 172, ecCodewordsPerBlock: 16, totalBlocks: 4 },
    7: { totalCodewords: 196, ecCodewordsPerBlock: 18, totalBlocks: 4 },
    8: { totalCodewords: 242, ecCodewordsPerBlock: 22, totalBlocks: 4 },
    9: { totalCodewords: 292, ecCodewordsPerBlock: 22, totalBlocks: 5 },
    10: { totalCodewords: 346, ecCodewordsPerBlock: 26, totalBlocks: 5 },
    11: { totalCodewords: 404, ecCodewordsPerBlock: 30, totalBlocks: 5 },
    12: { totalCodewords: 466, ecCodewordsPerBlock: 22, totalBlocks: 8 },
    13: { totalCodewords: 532, ecCodewordsPerBlock: 22, totalBlocks: 9 },
    14: { totalCodewords: 581, ecCodewordsPerBlock: 24, totalBlocks: 9 },
    15: { totalCodewords: 655, ecCodewordsPerBlock: 24, totalBlocks: 10 },
    16: { totalCodewords: 733, ecCodewordsPerBlock: 28, totalBlocks: 10 }
  }
}

const TEST_GF_EXP = new Uint8Array(512)
const TEST_GF_LOG = new Uint8Array(256)

;(function buildTestGfTables() {
  let value = 1
  for (let exponent = 0; exponent < 255; exponent += 1) {
    TEST_GF_EXP[exponent] = value
    TEST_GF_LOG[value] = exponent
    value <<= 1
    if ((value & 0x100) !== 0) {
      value ^= 0x11d
    }
  }
  for (let exponent = 255; exponent < 512; exponent += 1) {
    TEST_GF_EXP[exponent] = TEST_GF_EXP[exponent - 255]
  }
})()

function testGfMultiply(left: number, right: number): number {
  if (left === 0 || right === 0) {
    return 0
  }
  return TEST_GF_EXP[TEST_GF_LOG[left] + TEST_GF_LOG[right]]
}

function expectedFormatBits(eccLevel: QrEccLevel, mask: number): number {
  const eccBits = eccLevel === 'L' ? 0b01 : 0b00
  const data = (eccBits << 3) | mask
  let remainder = data
  for (let step = 0; step < 10; step += 1) {
    remainder = (remainder << 1) ^ ((remainder >>> 9) * 0x537)
  }
  return ((data << 10) | remainder) ^ 0x5412
}

function expectedVersionBits(version: number): number {
  let remainder = version
  for (let step = 0; step < 12; step += 1) {
    remainder = (remainder << 1) ^ ((remainder >>> 11) * 0x1f25)
  }
  return (version << 12) | remainder
}

function readModule(modules: Uint8Array, size: number, row: number, col: number): number {
  return modules[row * size + col]
}

function buildFunctionMask(version: number, size: number): Uint8Array {
  const functionMask = new Uint8Array(size * size)
  const mark = (row: number, col: number) => {
    if (row >= 0 && row < size && col >= 0 && col < size) {
      functionMask[row * size + col] = 1
    }
  }

  for (let coord = 0; coord < size; coord += 1) {
    mark(6, coord)
    mark(coord, 6)
  }

  const finderCenters: ReadonlyArray<readonly [number, number]> = [
    [3, 3],
    [3, size - 4],
    [size - 4, 3]
  ]
  for (const [centerRow, centerCol] of finderCenters) {
    for (let deltaRow = -4; deltaRow <= 4; deltaRow += 1) {
      for (let deltaCol = -4; deltaCol <= 4; deltaCol += 1) {
        mark(centerRow + deltaRow, centerCol + deltaCol)
      }
    }
  }

  const centers = EXPECTED_ALIGNMENT_CENTERS[version]
  for (let rowIndex = 0; rowIndex < centers.length; rowIndex += 1) {
    for (let colIndex = 0; colIndex < centers.length; colIndex += 1) {
      const skipsFinder =
        (rowIndex === 0 && colIndex === 0) ||
        (rowIndex === 0 && colIndex === centers.length - 1) ||
        (rowIndex === centers.length - 1 && colIndex === 0)
      if (skipsFinder) {
        continue
      }
      for (let deltaRow = -2; deltaRow <= 2; deltaRow += 1) {
        for (let deltaCol = -2; deltaCol <= 2; deltaCol += 1) {
          mark(centers[rowIndex] + deltaRow, centers[colIndex] + deltaCol)
        }
      }
    }
  }

  for (let index = 0; index <= 8; index += 1) {
    mark(8, index)
    mark(index, 8)
  }
  for (let index = 0; index <= 7; index += 1) {
    mark(8, size - 1 - index)
    mark(size - 1 - index, 8)
  }

  if (version >= 7) {
    for (let span = 0; span < 6; span += 1) {
      for (let strip = 0; strip < 3; strip += 1) {
        mark(span, size - 11 + strip)
        mark(size - 11 + strip, span)
      }
    }
  }

  return functionMask
}

function shouldMaskBit(mask: number, row: number, col: number): boolean {
  switch (mask) {
    case 0:
      return (row + col) % 2 === 0
    case 1:
      return row % 2 === 0
    case 2:
      return col % 3 === 0
    case 3:
      return (row + col) % 3 === 0
    case 4:
      return (Math.floor(row / 2) + Math.floor(col / 3)) % 2 === 0
    case 5:
      return ((row * col) % 2) + ((row * col) % 3) === 0
    case 6:
      return (((row * col) % 2) + ((row * col) % 3)) % 2 === 0
    case 7:
      return (((row + col) % 2) + ((row * col) % 3)) % 2 === 0
    default:
      return false
  }
}

function assertQrStructuralInvariants(
  result: Extract<ReturnType<typeof encodeQrMatrix>, { ok: true }>
): void {
  const { version, eccLevel, size, modules, mask } = result
  assert.equal(size, version * 4 + 17)
  assert.equal(modules.length, size * size)
  assert.ok(mask >= 0 && mask <= 7)

  for (let offset = 0; offset < modules.length; offset += 1) {
    assert.ok(modules[offset] === 0 || modules[offset] === 1)
  }

  const finderOrigins: ReadonlyArray<readonly [number, number]> = [
    [0, 0],
    [0, size - 7],
    [size - 7, 0]
  ]
  for (const [originRow, originCol] of finderOrigins) {
    for (let localRow = 0; localRow < 7; localRow += 1) {
      for (let localCol = 0; localCol < 7; localCol += 1) {
        const distance = Math.max(Math.abs(localRow - 3), Math.abs(localCol - 3))
        const expected = distance === 2 ? 0 : 1
        assert.equal(
          readModule(modules, size, originRow + localRow, originCol + localCol),
          expected,
          `Finder mismatch at v${version} (${originRow + localRow}, ${originCol + localCol})`
        )
      }
    }
  }

  for (let index = 0; index < 8; index += 1) {
    assert.equal(readModule(modules, size, 7, index), 0)
    assert.equal(readModule(modules, size, index, 7), 0)
    assert.equal(readModule(modules, size, 7, size - 1 - index), 0)
    assert.equal(readModule(modules, size, index, size - 8), 0)
    assert.equal(readModule(modules, size, size - 8, index), 0)
    assert.equal(readModule(modules, size, size - 1 - index, 7), 0)
  }

  for (let coord = 8; coord <= size - 9; coord += 1) {
    const expected = coord % 2 === 0 ? 1 : 0
    assert.equal(readModule(modules, size, 6, coord), expected)
    assert.equal(readModule(modules, size, coord, 6), expected)
  }

  assert.equal(readModule(modules, size, 4 * version + 9, 8), 1)

  const centers = EXPECTED_ALIGNMENT_CENTERS[version]
  for (let rowIndex = 0; rowIndex < centers.length; rowIndex += 1) {
    for (let colIndex = 0; colIndex < centers.length; colIndex += 1) {
      const skipsFinder =
        (rowIndex === 0 && colIndex === 0) ||
        (rowIndex === 0 && colIndex === centers.length - 1) ||
        (rowIndex === centers.length - 1 && colIndex === 0)
      if (skipsFinder) {
        continue
      }
      const centerRow = centers[rowIndex]
      const centerCol = centers[colIndex]
      for (let deltaRow = -2; deltaRow <= 2; deltaRow += 1) {
        for (let deltaCol = -2; deltaCol <= 2; deltaCol += 1) {
          const distance = Math.max(Math.abs(deltaRow), Math.abs(deltaCol))
          const expected = distance === 1 ? 0 : 1
          assert.equal(
            readModule(modules, size, centerRow + deltaRow, centerCol + deltaCol),
            expected
          )
        }
      }
    }
  }

  const formatBits = expectedFormatBits(eccLevel, mask)
  let firstCopyFormat = 0
  for (let bitIndex = 0; bitIndex <= 5; bitIndex += 1) {
    firstCopyFormat |= readModule(modules, size, bitIndex, 8) << bitIndex
  }
  firstCopyFormat |= readModule(modules, size, 7, 8) << 6
  firstCopyFormat |= readModule(modules, size, 8, 8) << 7
  firstCopyFormat |= readModule(modules, size, 8, 7) << 8
  for (let bitIndex = 9; bitIndex <= 14; bitIndex += 1) {
    firstCopyFormat |= readModule(modules, size, 8, 14 - bitIndex) << bitIndex
  }
  assert.equal(firstCopyFormat, formatBits)

  let secondCopyFormat = 0
  for (let bitIndex = 0; bitIndex <= 7; bitIndex += 1) {
    secondCopyFormat |= readModule(modules, size, 8, size - 1 - bitIndex) << bitIndex
  }
  for (let bitIndex = 8; bitIndex <= 14; bitIndex += 1) {
    secondCopyFormat |= readModule(modules, size, size - 15 + bitIndex, 8) << bitIndex
  }
  assert.equal(secondCopyFormat, formatBits)

  if (version >= 7) {
    const versionBits = expectedVersionBits(version)
    let topRightVersion = 0
    let bottomLeftVersion = 0
    for (let bitIndex = 0; bitIndex < 18; bitIndex += 1) {
      const stripOffset = size - 11 + (bitIndex % 3)
      const spanIndex = Math.floor(bitIndex / 3)
      topRightVersion |= readModule(modules, size, spanIndex, stripOffset) << bitIndex
      bottomLeftVersion |= readModule(modules, size, stripOffset, spanIndex) << bitIndex
    }
    assert.equal(topRightVersion, versionBits)
    assert.equal(bottomLeftVersion, versionBits)
    if (version === 7) {
      assert.equal(versionBits, 0x07c94)
    }
  }
}

function decodeAndVerifyQrMatrix(
  result: Extract<ReturnType<typeof encodeQrMatrix>, { ok: true }>
): string {
  const { version, eccLevel, size, modules, mask } = result
  const spec = REFERENCE_SPECS[eccLevel][version]
  const functionMask = buildFunctionMask(version, size)
  const rawBits: number[] = []
  let upward = true

  for (let rightCol = size - 1; rightCol >= 1; rightCol -= 2) {
    if (rightCol === 6) {
      rightCol = 5
    }
    for (let step = 0; step < size; step += 1) {
      const row = upward ? size - 1 - step : step
      for (let colDelta = 0; colDelta < 2; colDelta += 1) {
        const col = rightCol - colDelta
        const offset = row * size + col
        if (functionMask[offset] !== 0) {
          continue
        }
        const bit = modules[offset] ^ (shouldMaskBit(mask, row, col) ? 1 : 0)
        rawBits.push(bit)
      }
    }
    upward = !upward
  }

  assert.equal(Math.floor(rawBits.length / 8), spec.totalCodewords)
  const codewords = new Uint8Array(spec.totalCodewords)
  for (let byteIndex = 0; byteIndex < spec.totalCodewords; byteIndex += 1) {
    let value = 0
    for (let bitIndex = 0; bitIndex < 8; bitIndex += 1) {
      value = (value << 1) | rawBits[byteIndex * 8 + bitIndex]
    }
    codewords[byteIndex] = value
  }

  const totalDataCodewords = spec.totalCodewords - spec.totalBlocks * spec.ecCodewordsPerBlock
  const shortBlockDataLength = Math.floor(totalDataCodewords / spec.totalBlocks)
  const longBlockCount = totalDataCodewords % spec.totalBlocks
  const shortBlockCount = spec.totalBlocks - longBlockCount

  const dataBlocks: number[][] = Array.from({ length: spec.totalBlocks }, () => [])
  const ecBlocks: number[][] = Array.from({ length: spec.totalBlocks }, () => [])
  let cursor = 0

  for (let codewordIndex = 0; codewordIndex < shortBlockDataLength; codewordIndex += 1) {
    for (let blockIndex = 0; blockIndex < spec.totalBlocks; blockIndex += 1) {
      dataBlocks[blockIndex].push(codewords[cursor])
      cursor += 1
    }
  }
  for (let blockIndex = shortBlockCount; blockIndex < spec.totalBlocks; blockIndex += 1) {
    dataBlocks[blockIndex].push(codewords[cursor])
    cursor += 1
  }
  for (let ecIndex = 0; ecIndex < spec.ecCodewordsPerBlock; ecIndex += 1) {
    for (let blockIndex = 0; blockIndex < spec.totalBlocks; blockIndex += 1) {
      ecBlocks[blockIndex].push(codewords[cursor])
      cursor += 1
    }
  }
  assert.equal(cursor, spec.totalCodewords)

  for (let blockIndex = 0; blockIndex < spec.totalBlocks; blockIndex += 1) {
    const fullBlock = [...dataBlocks[blockIndex], ...ecBlocks[blockIndex]]
    for (let rootIndex = 0; rootIndex < spec.ecCodewordsPerBlock; rootIndex += 1) {
      const root = TEST_GF_EXP[rootIndex]
      let syndrome = 0
      for (let coeffIndex = 0; coeffIndex < fullBlock.length; coeffIndex += 1) {
        syndrome = testGfMultiply(syndrome, root) ^ fullBlock[coeffIndex]
      }
      assert.equal(
        syndrome,
        0,
        `Non-zero RS syndrome for v${version}-${eccLevel} block ${blockIndex} root ${rootIndex}`
      )
    }
  }

  const streamBytes = new Uint8Array(dataBlocks.flat())
  let bitCursor = 0
  const readBits = (count: number): number => {
    let value = 0
    for (let step = 0; step < count; step += 1) {
      const byteValue = streamBytes[bitCursor >>> 3]
      const bit = (byteValue >>> (7 - (bitCursor & 7))) & 1
      value = (value << 1) | bit
      bitCursor += 1
    }
    return value
  }

  const mode = readBits(4)
  assert.equal(mode, 0b0100)
  const charCountWidth = version <= 9 ? 8 : 16
  const byteLength = readBits(charCountWidth)
  const payload = new Uint8Array(byteLength)
  for (let byteIndex = 0; byteIndex < byteLength; byteIndex += 1) {
    payload[byteIndex] = readBits(8)
  }

  const remainingBits = streamBytes.length * 8 - bitCursor
  const terminatorCount = Math.min(4, remainingBits)
  assert.equal(readBits(terminatorCount), 0)
  while (bitCursor % 8 !== 0) {
    assert.equal(readBits(1), 0)
  }
  let padToggle = 0
  while (bitCursor < streamBytes.length * 8) {
    const expectedPad = padToggle % 2 === 0 ? 0xec : 0x11
    assert.equal(readBits(8), expectedPad)
    padToggle += 1
  }

  return new TextDecoder().decode(payload)
}

test('isShareableQrUrl accepts only http/https URLs with hostnames', () => {
  assert.equal(isShareableQrUrl('https://example.com/a?b=1'), true)
  assert.equal(isShareableQrUrl('http://localhost:3000/docs#section'), true)
  assert.equal(isShareableQrUrl('  https://sub.example.org/path  '), true)
  assert.equal(isShareableQrUrl('javascript:alert(1)'), false)
  assert.equal(isShareableQrUrl('chrome://extensions'), false)
  assert.equal(isShareableQrUrl('file:///C:/notes/index.html'), false)
  assert.equal(isShareableQrUrl('data:text/plain;base64,SGVsbG8='), false)
  assert.equal(isShareableQrUrl(''), false)
  assert.equal(isShareableQrUrl('   '), false)
  assert.equal(isShareableQrUrl('not-a-valid-url'), false)
})

test('encodeQrMatrix handles Version 1 through Version 16, UTF-8 Chinese URLs, ECC fallback, and limits', () => {
  const cases: ReadonlyArray<{ label: string; text: string; expectedVersion: number; expectedEcc: QrEccLevel }> = [
    { label: 'v1 short url', text: 'https://a.co', expectedVersion: 1, expectedEcc: 'M' },
    { label: 'v2 typical url', text: 'https://example.com/page', expectedVersion: 2, expectedEcc: 'M' },
    { label: 'v3 url', text: 'https://example.com/articles/qr-code-guide', expectedVersion: 3, expectedEcc: 'M' },
    { label: 'v4 url', text: `https://example.com/${'a'.repeat(40)}`, expectedVersion: 4, expectedEcc: 'M' },
    { label: 'v5 url', text: `https://example.com/${'b'.repeat(60)}`, expectedVersion: 5, expectedEcc: 'M' },
    { label: 'v6 url', text: `https://example.com/${'c'.repeat(85)}`, expectedVersion: 6, expectedEcc: 'M' },
    { label: 'v7 version info', text: `https://example.com/${'d'.repeat(100)}`, expectedVersion: 7, expectedEcc: 'M' },
    { label: 'v8 two groups', text: `https://example.com/${'e'.repeat(130)}`, expectedVersion: 8, expectedEcc: 'M' },
    { label: 'v9 max 8-bit count', text: `https://example.com/${'f'.repeat(160)}`, expectedVersion: 9, expectedEcc: 'M' },
    { label: 'v10 16-bit count', text: `https://example.com/${'g'.repeat(190)}`, expectedVersion: 10, expectedEcc: 'M' },
    { label: 'v11 url', text: `https://example.com/${'h'.repeat(230)}`, expectedVersion: 11, expectedEcc: 'M' },
    { label: 'v12 url', text: `https://example.com/${'k'.repeat(265)}`, expectedVersion: 12, expectedEcc: 'M' },
    { label: 'v13 url', text: `https://example.com/${'m'.repeat(305)}`, expectedVersion: 13, expectedEcc: 'M' },
    { label: 'v14 four align centers', text: `https://example.com/${'n'.repeat(340)}`, expectedVersion: 14, expectedEcc: 'M' },
    { label: 'v15 url', text: `https://example.com/${'p'.repeat(390)}`, expectedVersion: 15, expectedEcc: 'M' },
    { label: 'v16 max M', text: `https://example.com/${'q'.repeat(430)}`, expectedVersion: 16, expectedEcc: 'M' },
    { label: 'v14 L fallback', text: `https://example.com/${'r'.repeat(435)}`, expectedVersion: 14, expectedEcc: 'L' },
    { label: 'v15 L fallback', text: `https://example.com/${'s'.repeat(490)}`, expectedVersion: 15, expectedEcc: 'L' },
    { label: 'v16 max L capacity', text: `https://example.com/${'t'.repeat(MAX_QR_UTF8_BYTES - 20)}`, expectedVersion: 16, expectedEcc: 'L' },
    { label: 'utf8 chinese url', text: 'https://example.com/书签/手机扫码?标题=离线二维码&标签=实用工具', expectedVersion: 5, expectedEcc: 'M' }
  ]

  for (const testCase of cases) {
    const encoded = encodeQrMatrix(testCase.text)
    assert.equal(encoded.ok, true, `Expected ok for ${testCase.label}`)
    if (!encoded.ok) {
      continue
    }
    assert.equal(encoded.version, testCase.expectedVersion, `Version mismatch for ${testCase.label}`)
    assert.equal(encoded.eccLevel, testCase.expectedEcc, `ECC mismatch for ${testCase.label}`)
    assertQrStructuralInvariants(encoded)
    const decoded = decodeAndVerifyQrMatrix(encoded)
    assert.equal(decoded, testCase.text, `Round-trip payload mismatch for ${testCase.label}`)
  }

  const emptyResult = encodeQrMatrix('')
  assert.equal(emptyResult.ok, false)
  if (!emptyResult.ok) {
    assert.ok(emptyResult.error.length > 0)
  }

  const overLimitPayload = `https://example.com/${'z'.repeat(MAX_QR_UTF8_BYTES)}`
  const overLimitResult = encodeQrMatrix(overLimitPayload)
  assert.equal(overLimitResult.ok, false)
  if (!overLimitResult.ok) {
    assert.ok(overLimitResult.error.length > 0)
  }
})

test('buildQrSvgPathData and buildQrSvgMarkup generate crisp quiet-zone SVG with escaped attributes', () => {
  const encoded = encodeQrMatrix('https://a.co')
  assert.equal(encoded.ok, true)
  if (!encoded.ok) {
    return
  }

  const pathData = buildQrSvgPathData(encoded.size, encoded.modules, 4)
  assert.ok(pathData.length > 0)
  const reconstructed = new Uint8Array(encoded.size * encoded.size)
  const commandPattern = /M(\d+) (\d+)h(\d+)v1h-\3z/g
  let matchedCommands = 0
  for (const match of pathData.matchAll(commandPattern)) {
    matchedCommands += 1
    const startCol = Number(match[1]) - 4
    const row = Number(match[2]) - 4
    const runLength = Number(match[3])
    assert.ok(row >= 0 && row < encoded.size)
    assert.ok(startCol >= 0 && startCol + runLength <= encoded.size)
    for (let col = startCol; col < startCol + runLength; col += 1) {
      reconstructed[row * encoded.size + col] = 1
    }
  }
  assert.ok(matchedCommands > 0)
  assert.deepEqual(reconstructed, encoded.modules)

  const markup = buildQrSvgMarkup('https://a.co', {
    quietZone: 4,
    darkColor: '#000" onclick="alert(1)',
    lightColor: '#fff<script>'
  })
  assert.equal(markup.ok, true)
  if (!markup.ok) {
    return
  }
  assert.equal(markup.size, 21)
  assert.equal(markup.viewBoxSize, 29)
  assert.match(markup.svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 29 29" shape-rendering="crispEdges"/)
  assert.ok(markup.svg.includes('fill="#000&quot; onclick=&quot;alert(1)"'))
  assert.ok(markup.svg.includes('fill="#fff&lt;script&gt;"'))
  assert.equal(markup.svg.includes('<script>'), false)

  const failedMarkup = buildQrSvgMarkup('')
  assert.equal(failedMarkup.ok, false)
})
