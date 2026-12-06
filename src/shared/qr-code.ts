export { isShareableQrUrl } from './qr-url.js'

export type QrEccLevel = 'L' | 'M'

export type QrMatrixResult =
  | {
      ok: true
      version: number
      eccLevel: QrEccLevel
      size: number
      modules: Uint8Array
      mask: number
    }
  | {
      ok: false
      error: string
    }

export interface QrSvgMarkupOptions {
  quietZone?: number
  darkColor?: string
  lightColor?: string
}

export type QrSvgMarkupResult =
  | {
      ok: true
      svg: string
      size: number
      viewBoxSize: number
    }
  | {
      ok: false
      error: string
    }

interface QrBlockSpec {
  totalCodewords: number
  ecCodewordsPerBlock: number
  group1Blocks: number
  group1DataCodewords: number
  group2Blocks: number
  group2DataCodewords: number
}

const MIN_QR_VERSION = 1
const MAX_QR_VERSION = 16
const BYTE_MODE_INDICATOR = 0b0100
const PAD_CODEWORD_FIRST = 0xec
const PAD_CODEWORD_SECOND = 0x11
const FORMAT_BCH_POLY = 0x537
const FORMAT_MASK_PATTERN = 0x5412
const VERSION_BCH_POLY = 0x1f25
const GF_PRIMITIVE_POLY = 0x11d

const ECC_FORMAT_BITS: Record<QrEccLevel, number> = {
  L: 0b01,
  M: 0b00
}

const ALIGNMENT_CENTERS: Readonly<Record<number, readonly number[]>> = {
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

const VERSION_BLOCK_SPECS: Readonly<Record<QrEccLevel, Readonly<Record<number, QrBlockSpec>>>> = {
  L: {
    1: { totalCodewords: 26, ecCodewordsPerBlock: 7, group1Blocks: 1, group1DataCodewords: 19, group2Blocks: 0, group2DataCodewords: 0 },
    2: { totalCodewords: 44, ecCodewordsPerBlock: 10, group1Blocks: 1, group1DataCodewords: 34, group2Blocks: 0, group2DataCodewords: 0 },
    3: { totalCodewords: 70, ecCodewordsPerBlock: 15, group1Blocks: 1, group1DataCodewords: 55, group2Blocks: 0, group2DataCodewords: 0 },
    4: { totalCodewords: 100, ecCodewordsPerBlock: 20, group1Blocks: 1, group1DataCodewords: 80, group2Blocks: 0, group2DataCodewords: 0 },
    5: { totalCodewords: 134, ecCodewordsPerBlock: 26, group1Blocks: 1, group1DataCodewords: 108, group2Blocks: 0, group2DataCodewords: 0 },
    6: { totalCodewords: 172, ecCodewordsPerBlock: 18, group1Blocks: 2, group1DataCodewords: 68, group2Blocks: 0, group2DataCodewords: 0 },
    7: { totalCodewords: 196, ecCodewordsPerBlock: 20, group1Blocks: 2, group1DataCodewords: 78, group2Blocks: 0, group2DataCodewords: 0 },
    8: { totalCodewords: 242, ecCodewordsPerBlock: 24, group1Blocks: 2, group1DataCodewords: 97, group2Blocks: 0, group2DataCodewords: 0 },
    9: { totalCodewords: 292, ecCodewordsPerBlock: 30, group1Blocks: 2, group1DataCodewords: 116, group2Blocks: 0, group2DataCodewords: 0 },
    10: { totalCodewords: 346, ecCodewordsPerBlock: 18, group1Blocks: 2, group1DataCodewords: 68, group2Blocks: 2, group2DataCodewords: 69 },
    11: { totalCodewords: 404, ecCodewordsPerBlock: 20, group1Blocks: 4, group1DataCodewords: 81, group2Blocks: 0, group2DataCodewords: 0 },
    12: { totalCodewords: 466, ecCodewordsPerBlock: 24, group1Blocks: 2, group1DataCodewords: 92, group2Blocks: 2, group2DataCodewords: 93 },
    13: { totalCodewords: 532, ecCodewordsPerBlock: 26, group1Blocks: 4, group1DataCodewords: 107, group2Blocks: 0, group2DataCodewords: 0 },
    14: { totalCodewords: 581, ecCodewordsPerBlock: 30, group1Blocks: 3, group1DataCodewords: 115, group2Blocks: 1, group2DataCodewords: 116 },
    15: { totalCodewords: 655, ecCodewordsPerBlock: 22, group1Blocks: 5, group1DataCodewords: 87, group2Blocks: 1, group2DataCodewords: 88 },
    16: { totalCodewords: 733, ecCodewordsPerBlock: 24, group1Blocks: 5, group1DataCodewords: 98, group2Blocks: 1, group2DataCodewords: 99 }
  },
  M: {
    1: { totalCodewords: 26, ecCodewordsPerBlock: 10, group1Blocks: 1, group1DataCodewords: 16, group2Blocks: 0, group2DataCodewords: 0 },
    2: { totalCodewords: 44, ecCodewordsPerBlock: 16, group1Blocks: 1, group1DataCodewords: 28, group2Blocks: 0, group2DataCodewords: 0 },
    3: { totalCodewords: 70, ecCodewordsPerBlock: 26, group1Blocks: 1, group1DataCodewords: 44, group2Blocks: 0, group2DataCodewords: 0 },
    4: { totalCodewords: 100, ecCodewordsPerBlock: 18, group1Blocks: 2, group1DataCodewords: 32, group2Blocks: 0, group2DataCodewords: 0 },
    5: { totalCodewords: 134, ecCodewordsPerBlock: 24, group1Blocks: 2, group1DataCodewords: 43, group2Blocks: 0, group2DataCodewords: 0 },
    6: { totalCodewords: 172, ecCodewordsPerBlock: 16, group1Blocks: 4, group1DataCodewords: 27, group2Blocks: 0, group2DataCodewords: 0 },
    7: { totalCodewords: 196, ecCodewordsPerBlock: 18, group1Blocks: 4, group1DataCodewords: 31, group2Blocks: 0, group2DataCodewords: 0 },
    8: { totalCodewords: 242, ecCodewordsPerBlock: 22, group1Blocks: 2, group1DataCodewords: 38, group2Blocks: 2, group2DataCodewords: 39 },
    9: { totalCodewords: 292, ecCodewordsPerBlock: 22, group1Blocks: 3, group1DataCodewords: 36, group2Blocks: 2, group2DataCodewords: 37 },
    10: { totalCodewords: 346, ecCodewordsPerBlock: 26, group1Blocks: 4, group1DataCodewords: 43, group2Blocks: 1, group2DataCodewords: 44 },
    11: { totalCodewords: 404, ecCodewordsPerBlock: 30, group1Blocks: 1, group1DataCodewords: 50, group2Blocks: 4, group2DataCodewords: 51 },
    12: { totalCodewords: 466, ecCodewordsPerBlock: 22, group1Blocks: 6, group1DataCodewords: 36, group2Blocks: 2, group2DataCodewords: 37 },
    13: { totalCodewords: 532, ecCodewordsPerBlock: 22, group1Blocks: 8, group1DataCodewords: 37, group2Blocks: 1, group2DataCodewords: 38 },
    14: { totalCodewords: 581, ecCodewordsPerBlock: 24, group1Blocks: 4, group1DataCodewords: 40, group2Blocks: 5, group2DataCodewords: 41 },
    15: { totalCodewords: 655, ecCodewordsPerBlock: 24, group1Blocks: 5, group1DataCodewords: 41, group2Blocks: 5, group2DataCodewords: 42 },
    16: { totalCodewords: 733, ecCodewordsPerBlock: 28, group1Blocks: 7, group1DataCodewords: 45, group2Blocks: 3, group2DataCodewords: 46 }
  }
}

const GF_EXP = new Uint8Array(512)
const GF_LOG = new Uint8Array(256)

;(function initializeGaloisTables() {
  let current = 1
  for (let exponent = 0; exponent < 255; exponent += 1) {
    GF_EXP[exponent] = current
    GF_LOG[current] = exponent
    current <<= 1
    if ((current & 0x100) !== 0) {
      current ^= GF_PRIMITIVE_POLY
    }
  }
  for (let exponent = 255; exponent < 512; exponent += 1) {
    GF_EXP[exponent] = GF_EXP[exponent - 255]
  }
})()

const GENERATOR_CACHE = new Map<number, Uint8Array>()

function getDataCodewordCapacity(spec: QrBlockSpec): number {
  return spec.group1Blocks * spec.group1DataCodewords + spec.group2Blocks * spec.group2DataCodewords
}

function getCharacterCountBitWidth(version: number): number {
  return version <= 9 ? 8 : 16
}

function getMaxByteCapacity(version: number, eccLevel: QrEccLevel): number {
  const spec = VERSION_BLOCK_SPECS[eccLevel][version]
  const totalDataBits = getDataCodewordCapacity(spec) * 8
  const headerBits = 4 + getCharacterCountBitWidth(version)
  return Math.floor((totalDataBits - headerBits) / 8)
}

export const MAX_QR_UTF8_BYTES = getMaxByteCapacity(MAX_QR_VERSION, 'L')

function selectVersionAndEcc(byteLength: number): { version: number; eccLevel: QrEccLevel } | null {
  const levels: readonly QrEccLevel[] = ['M', 'L']
  for (const eccLevel of levels) {
    for (let version = MIN_QR_VERSION; version <= MAX_QR_VERSION; version += 1) {
      if (byteLength <= getMaxByteCapacity(version, eccLevel)) {
        return { version, eccLevel }
      }
    }
  }
  return null
}

function gfMultiply(left: number, right: number): number {
  if (left === 0 || right === 0) {
    return 0
  }
  return GF_EXP[GF_LOG[left] + GF_LOG[right]]
}

function getGeneratorPolynomial(ecCount: number): Uint8Array {
  const cached = GENERATOR_CACHE.get(ecCount)
  if (cached) {
    return cached
  }
  let polynomial = new Uint8Array([1])
  for (let degree = 0; degree < ecCount; degree += 1) {
    const nextPolynomial = new Uint8Array(polynomial.length + 1)
    const root = GF_EXP[degree]
    for (let index = 0; index < polynomial.length; index += 1) {
      const coeff = polynomial[index]
      nextPolynomial[index] ^= coeff
      nextPolynomial[index + 1] ^= gfMultiply(coeff, root)
    }
    polynomial = nextPolynomial
  }
  GENERATOR_CACHE.set(ecCount, polynomial)
  return polynomial
}

function computeReedSolomonRemainder(dataBlock: Uint8Array, ecCount: number): Uint8Array {
  const generator = getGeneratorPolynomial(ecCount)
  const remainder = new Uint8Array(ecCount)
  for (let byteIndex = 0; byteIndex < dataBlock.length; byteIndex += 1) {
    const factor = dataBlock[byteIndex] ^ remainder[0]
    remainder.copyWithin(0, 1)
    remainder[ecCount - 1] = 0
    if (factor !== 0) {
      for (let termIndex = 0; termIndex < ecCount; termIndex += 1) {
        remainder[termIndex] ^= gfMultiply(generator[termIndex + 1], factor)
      }
    }
  }
  return remainder
}

function buildDataCodewords(payloadBytes: Uint8Array, version: number, spec: QrBlockSpec): Uint8Array {
  const totalDataCodewords = getDataCodewordCapacity(spec)
  const totalDataBits = totalDataCodewords * 8
  const bitBuffer: number[] = []

  const appendBits = (value: number, bitCount: number) => {
    for (let shift = bitCount - 1; shift >= 0; shift -= 1) {
      bitBuffer.push((value >>> shift) & 1)
    }
  }

  appendBits(BYTE_MODE_INDICATOR, 4)
  appendBits(payloadBytes.length, getCharacterCountBitWidth(version))
  for (let byteIndex = 0; byteIndex < payloadBytes.length; byteIndex += 1) {
    appendBits(payloadBytes[byteIndex], 8)
  }

  const terminatorBits = Math.min(4, totalDataBits - bitBuffer.length)
  for (let padIndex = 0; padIndex < terminatorBits; padIndex += 1) {
    bitBuffer.push(0)
  }
  while (bitBuffer.length % 8 !== 0) {
    bitBuffer.push(0)
  }

  const dataCodewords = new Uint8Array(totalDataCodewords)
  const filledCodewords = bitBuffer.length / 8
  for (let byteIndex = 0; byteIndex < filledCodewords; byteIndex += 1) {
    let byteValue = 0
    const bitOffset = byteIndex * 8
    for (let bitIndex = 0; bitIndex < 8; bitIndex += 1) {
      byteValue = (byteValue << 1) | bitBuffer[bitOffset + bitIndex]
    }
    dataCodewords[byteIndex] = byteValue
  }

  for (let padIndex = filledCodewords; padIndex < totalDataCodewords; padIndex += 1) {
    dataCodewords[padIndex] = (padIndex - filledCodewords) % 2 === 0
      ? PAD_CODEWORD_FIRST
      : PAD_CODEWORD_SECOND
  }

  return dataCodewords
}

function buildInterleavedCodewords(dataCodewords: Uint8Array, spec: QrBlockSpec): Uint8Array {
  const dataBlocks: Uint8Array[] = []
  const ecBlocks: Uint8Array[] = []
  let cursor = 0

  for (let blockIndex = 0; blockIndex < spec.group1Blocks; blockIndex += 1) {
    const block = dataCodewords.subarray(cursor, cursor + spec.group1DataCodewords)
    dataBlocks.push(block)
    ecBlocks.push(computeReedSolomonRemainder(block, spec.ecCodewordsPerBlock))
    cursor += spec.group1DataCodewords
  }

  for (let blockIndex = 0; blockIndex < spec.group2Blocks; blockIndex += 1) {
    const block = dataCodewords.subarray(cursor, cursor + spec.group2DataCodewords)
    dataBlocks.push(block)
    ecBlocks.push(computeReedSolomonRemainder(block, spec.ecCodewordsPerBlock))
    cursor += spec.group2DataCodewords
  }

  const interleaved = new Uint8Array(spec.totalCodewords)
  let outputIndex = 0
  const maxBlockDataLength = Math.max(spec.group1DataCodewords, spec.group2DataCodewords)

  for (let codewordIndex = 0; codewordIndex < maxBlockDataLength; codewordIndex += 1) {
    for (let blockIndex = 0; blockIndex < dataBlocks.length; blockIndex += 1) {
      const block = dataBlocks[blockIndex]
      if (codewordIndex < block.length) {
        interleaved[outputIndex] = block[codewordIndex]
        outputIndex += 1
      }
    }
  }

  for (let ecIndex = 0; ecIndex < spec.ecCodewordsPerBlock; ecIndex += 1) {
    for (let blockIndex = 0; blockIndex < ecBlocks.length; blockIndex += 1) {
      interleaved[outputIndex] = ecBlocks[blockIndex][ecIndex]
      outputIndex += 1
    }
  }

  return interleaved
}

function computeFormatBits(eccLevel: QrEccLevel, maskPattern: number): number {
  const data = (ECC_FORMAT_BITS[eccLevel] << 3) | (maskPattern & 0b111)
  let remainder = data
  for (let step = 0; step < 10; step += 1) {
    remainder = (remainder << 1) ^ ((remainder >>> 9) * FORMAT_BCH_POLY)
  }
  return ((data << 10) | remainder) ^ FORMAT_MASK_PATTERN
}

function computeVersionBits(version: number): number {
  let remainder = version
  for (let step = 0; step < 12; step += 1) {
    remainder = (remainder << 1) ^ ((remainder >>> 11) * VERSION_BCH_POLY)
  }
  return (version << 12) | remainder
}

function setFunctionModule(
  modules: Uint8Array,
  isFunction: Uint8Array,
  size: number,
  row: number,
  col: number,
  dark: boolean
): void {
  const offset = row * size + col
  modules[offset] = dark ? 1 : 0
  isFunction[offset] = 1
}

function drawFinderPattern(
  modules: Uint8Array,
  isFunction: Uint8Array,
  size: number,
  centerRow: number,
  centerCol: number
): void {
  for (let deltaRow = -4; deltaRow <= 4; deltaRow += 1) {
    const row = centerRow + deltaRow
    if (row < 0 || row >= size) {
      continue
    }
    for (let deltaCol = -4; deltaCol <= 4; deltaCol += 1) {
      const col = centerCol + deltaCol
      if (col < 0 || col >= size) {
        continue
      }
      const distance = Math.max(Math.abs(deltaRow), Math.abs(deltaCol))
      setFunctionModule(modules, isFunction, size, row, col, distance !== 2 && distance !== 4)
    }
  }
}

function drawAlignmentPattern(
  modules: Uint8Array,
  isFunction: Uint8Array,
  size: number,
  centerRow: number,
  centerCol: number
): void {
  for (let deltaRow = -2; deltaRow <= 2; deltaRow += 1) {
    for (let deltaCol = -2; deltaCol <= 2; deltaCol += 1) {
      const distance = Math.max(Math.abs(deltaRow), Math.abs(deltaCol))
      setFunctionModule(
        modules,
        isFunction,
        size,
        centerRow + deltaRow,
        centerCol + deltaCol,
        distance !== 1
      )
    }
  }
}

function drawFormatInformation(
  modules: Uint8Array,
  isFunction: Uint8Array,
  size: number,
  eccLevel: QrEccLevel,
  maskPattern: number
): void {
  const bits = computeFormatBits(eccLevel, maskPattern)
  const readBit = (bitIndex: number) => ((bits >>> bitIndex) & 1) !== 0

  for (let bitIndex = 0; bitIndex <= 5; bitIndex += 1) {
    setFunctionModule(modules, isFunction, size, bitIndex, 8, readBit(bitIndex))
  }
  setFunctionModule(modules, isFunction, size, 7, 8, readBit(6))
  setFunctionModule(modules, isFunction, size, 8, 8, readBit(7))
  setFunctionModule(modules, isFunction, size, 8, 7, readBit(8))
  for (let bitIndex = 9; bitIndex <= 14; bitIndex += 1) {
    setFunctionModule(modules, isFunction, size, 8, 14 - bitIndex, readBit(bitIndex))
  }

  for (let bitIndex = 0; bitIndex <= 7; bitIndex += 1) {
    setFunctionModule(modules, isFunction, size, 8, size - 1 - bitIndex, readBit(bitIndex))
  }
  for (let bitIndex = 8; bitIndex <= 14; bitIndex += 1) {
    setFunctionModule(modules, isFunction, size, size - 15 + bitIndex, 8, readBit(bitIndex))
  }
  setFunctionModule(modules, isFunction, size, size - 8, 8, true)
}

function drawVersionInformation(
  modules: Uint8Array,
  isFunction: Uint8Array,
  size: number,
  version: number
): void {
  if (version < 7) {
    return
  }
  const bits = computeVersionBits(version)
  for (let bitIndex = 0; bitIndex < 18; bitIndex += 1) {
    const dark = ((bits >>> bitIndex) & 1) !== 0
    const stripOffset = size - 11 + (bitIndex % 3)
    const spanIndex = Math.floor(bitIndex / 3)
    setFunctionModule(modules, isFunction, size, spanIndex, stripOffset, dark)
    setFunctionModule(modules, isFunction, size, stripOffset, spanIndex, dark)
  }
}

function drawFunctionPatterns(
  modules: Uint8Array,
  isFunction: Uint8Array,
  size: number,
  version: number,
  eccLevel: QrEccLevel
): void {
  for (let coord = 0; coord < size; coord += 1) {
    const dark = coord % 2 === 0
    setFunctionModule(modules, isFunction, size, 6, coord, dark)
    setFunctionModule(modules, isFunction, size, coord, 6, dark)
  }

  drawFinderPattern(modules, isFunction, size, 3, 3)
  drawFinderPattern(modules, isFunction, size, 3, size - 4)
  drawFinderPattern(modules, isFunction, size, size - 4, 3)

  const centers = ALIGNMENT_CENTERS[version]
  for (let rowIndex = 0; rowIndex < centers.length; rowIndex += 1) {
    for (let colIndex = 0; colIndex < centers.length; colIndex += 1) {
      const isTopLeft = rowIndex === 0 && colIndex === 0
      const isTopRight = rowIndex === 0 && colIndex === centers.length - 1
      const isBottomLeft = rowIndex === centers.length - 1 && colIndex === 0
      if (isTopLeft || isTopRight || isBottomLeft) {
        continue
      }
      drawAlignmentPattern(modules, isFunction, size, centers[rowIndex], centers[colIndex])
    }
  }

  drawFormatInformation(modules, isFunction, size, eccLevel, 0)
  drawVersionInformation(modules, isFunction, size, version)
}

function placeDataCodewords(
  modules: Uint8Array,
  isFunction: Uint8Array,
  size: number,
  codewords: Uint8Array
): void {
  const totalBits = codewords.length * 8
  let bitIndex = 0
  let upward = true

  for (let rightCol = size - 1; rightCol >= 1; rightCol -= 2) {
    if (rightCol === 6) {
      rightCol = 5
    }
    for (let verticalStep = 0; verticalStep < size; verticalStep += 1) {
      const row: number = upward ? size - 1 - verticalStep : verticalStep
      for (let colDelta = 0; colDelta < 2; colDelta += 1) {
        const col = rightCol - colDelta
        const offset = row * size + col
        if (isFunction[offset] !== 0) {
          continue
        }
        let bit = 0
        if (bitIndex < totalBits) {
          bit = (codewords[bitIndex >>> 3] >>> (7 - (bitIndex & 7))) & 1
        }
        modules[offset] = bit
        bitIndex += 1
      }
    }
    upward = !upward
  }
}

function shouldInvertForMask(maskPattern: number, row: number, col: number): boolean {
  switch (maskPattern) {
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

function applyMaskPattern(
  sourceModules: Uint8Array,
  isFunction: Uint8Array,
  size: number,
  maskPattern: number
): Uint8Array {
  const masked = sourceModules.slice()
  for (let row = 0; row < size; row += 1) {
    const rowOffset = row * size
    for (let col = 0; col < size; col += 1) {
      const offset = rowOffset + col
      if (isFunction[offset] === 0 && shouldInvertForMask(maskPattern, row, col)) {
        masked[offset] ^= 1
      }
    }
  }
  return masked
}

function computeLineRunPenalty(modules: Uint8Array, size: number, horizontal: boolean): number {
  let penalty = 0
  for (let outer = 0; outer < size; outer += 1) {
    let prevColor = -1
    let runLength = 0
    for (let inner = 0; inner < size; inner += 1) {
      const offset = horizontal ? outer * size + inner : inner * size + outer
      const color = modules[offset]
      if (color === prevColor) {
        runLength += 1
      } else {
        if (runLength >= 5) {
          penalty += runLength - 2
        }
        prevColor = color
        runLength = 1
      }
    }
    if (runLength >= 5) {
      penalty += runLength - 2
    }
  }
  return penalty
}

function matchesFinderLikePattern(
  modules: Uint8Array,
  size: number,
  fixedCoord: number,
  startCoord: number,
  horizontal: boolean
): number {
  const read = (delta: number): number => {
    const offset = horizontal
      ? fixedCoord * size + (startCoord + delta)
      : (startCoord + delta) * size + fixedCoord
    return modules[offset]
  }

  let matches = 0
  const matchesLeadingDark =
    read(0) === 1 &&
    read(1) === 0 &&
    read(2) === 1 &&
    read(3) === 1 &&
    read(4) === 1 &&
    read(5) === 0 &&
    read(6) === 1 &&
    read(7) === 0 &&
    read(8) === 0 &&
    read(9) === 0 &&
    read(10) === 0
  if (matchesLeadingDark) {
    matches += 1
  }

  const matchesTrailingDark =
    read(0) === 0 &&
    read(1) === 0 &&
    read(2) === 0 &&
    read(3) === 0 &&
    read(4) === 1 &&
    read(5) === 0 &&
    read(6) === 1 &&
    read(7) === 1 &&
    read(8) === 1 &&
    read(9) === 0 &&
    read(10) === 1
  if (matchesTrailingDark) {
    matches += 1
  }

  return matches
}

function computePenaltyScore(modules: Uint8Array, size: number): number {
  let penalty = computeLineRunPenalty(modules, size, true) + computeLineRunPenalty(modules, size, false)

  for (let row = 0; row < size - 1; row += 1) {
    const rowOffset = row * size
    const nextRowOffset = rowOffset + size
    for (let col = 0; col < size - 1; col += 1) {
      const color = modules[rowOffset + col]
      if (
        color === modules[rowOffset + col + 1] &&
        color === modules[nextRowOffset + col] &&
        color === modules[nextRowOffset + col + 1]
      ) {
        penalty += 3
      }
    }
  }

  const maxFinderStart = size - 11
  for (let fixedCoord = 0; fixedCoord < size; fixedCoord += 1) {
    for (let startCoord = 0; startCoord <= maxFinderStart; startCoord += 1) {
      penalty += matchesFinderLikePattern(modules, size, fixedCoord, startCoord, true) * 40
      penalty += matchesFinderLikePattern(modules, size, fixedCoord, startCoord, false) * 40
    }
  }

  let darkCount = 0
  const totalModules = size * size
  for (let offset = 0; offset < totalModules; offset += 1) {
    darkCount += modules[offset]
  }
  const balanceSteps = Math.floor(Math.abs(darkCount * 20 - totalModules * 10) / totalModules)
  penalty += balanceSteps * 10

  return penalty
}

export function encodeQrMatrix(text: string): QrMatrixResult {
  if (!text) {
    return { ok: false, error: '二维码内容不能为空' }
  }

  const payloadBytes = new TextEncoder().encode(text)
  if (payloadBytes.length === 0) {
    return { ok: false, error: '二维码内容不能为空' }
  }

  const selected = selectVersionAndEcc(payloadBytes.length)
  if (!selected) {
    return {
      ok: false,
      error: `链接过长（${payloadBytes.length} 字节），超出二维码最大容量（${MAX_QR_UTF8_BYTES} 字节）`
    }
  }

  const { version, eccLevel } = selected
  const spec = VERSION_BLOCK_SPECS[eccLevel][version]
  const size = version * 4 + 17
  const dataCodewords = buildDataCodewords(payloadBytes, version, spec)
  const interleavedCodewords = buildInterleavedCodewords(dataCodewords, spec)

  const baseModules = new Uint8Array(size * size)
  const isFunction = new Uint8Array(size * size)
  drawFunctionPatterns(baseModules, isFunction, size, version, eccLevel)
  placeDataCodewords(baseModules, isFunction, size, interleavedCodewords)

  let bestMask = 0
  let bestPenalty = Number.POSITIVE_INFINITY
  let bestModules: Uint8Array = baseModules

  for (let maskPattern = 0; maskPattern < 8; maskPattern += 1) {
    const candidate = applyMaskPattern(baseModules, isFunction, size, maskPattern)
    drawFormatInformation(candidate, isFunction, size, eccLevel, maskPattern)
    const penalty = computePenaltyScore(candidate, size)
    if (penalty < bestPenalty) {
      bestPenalty = penalty
      bestMask = maskPattern
      bestModules = candidate
    }
  }

  return {
    ok: true,
    version,
    eccLevel,
    size,
    modules: bestModules,
    mask: bestMask
  }
}

export function buildQrSvgPathData(size: number, modules: Uint8Array, quietZone = 4): string {
  const safeQuietZone = Math.max(0, Math.floor(quietZone))
  const segments: string[] = []

  for (let row = 0; row < size; row += 1) {
    const rowOffset = row * size
    let col = 0
    while (col < size) {
      if (modules[rowOffset + col] === 0) {
        col += 1
        continue
      }
      const runStart = col
      while (col < size && modules[rowOffset + col] !== 0) {
        col += 1
      }
      const runLength = col - runStart
      segments.push(`M${runStart + safeQuietZone} ${row + safeQuietZone}h${runLength}v1h-${runLength}z`)
    }
  }

  return segments.join('')
}

function escapeXmlAttribute(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
}

export function buildQrSvgMarkup(
  text: string,
  options: QrSvgMarkupOptions = {}
): QrSvgMarkupResult {
  const encoded = encodeQrMatrix(text)
  if (encoded.ok === false) {
    return { ok: false, error: encoded.error }
  }

  const quietZone = Math.max(0, Math.floor(options.quietZone ?? 4))
  const darkColor = escapeXmlAttribute(options.darkColor ?? '#111111')
  const lightColor = escapeXmlAttribute(options.lightColor ?? '#ffffff')
  const viewBoxSize = encoded.size + quietZone * 2
  const pathData = buildQrSvgPathData(encoded.size, encoded.modules, quietZone)
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${viewBoxSize} ${viewBoxSize}" shape-rendering="crispEdges" role="img" aria-label="QR Code">` +
    `<rect width="${viewBoxSize}" height="${viewBoxSize}" fill="${lightColor}"/>` +
    `<path d="${pathData}" fill="${darkColor}"/>` +
    `</svg>`

  return {
    ok: true,
    svg,
    size: encoded.size,
    viewBoxSize
  }
}
