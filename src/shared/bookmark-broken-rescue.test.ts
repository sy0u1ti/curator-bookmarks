import { IDBFactory } from 'fake-indexeddb'
import assert from 'node:assert/strict'
import test from 'node:test'
import {
  applyBookmarkWaybackReplacement,
  extractBookmarkBrokenDetail,
  markBookmarkRecoveredInAvailabilityStorage,
  queryBookmarkWaybackArchive
} from './bookmark-broken-rescue.js'
import { loadBookmarkTagIndex } from './bookmark-tags.js'
import { STORAGE_KEYS } from './constants.js'
import { readAvailabilityEvidence } from './bookmark-availability-read.js'
import { buildBookmarkSearchStatusSetsFromRaw } from './search-status-sets.js'
import { resetBookmarkTagRepositoryForTest } from './repositories/tag-repository.js'

const historyKey = STORAGE_KEYS.detectionHistory, pendingKey = STORAGE_KEYS.pendingAvailabilityResults
const testedUrl = 'https://qa.example/guide?q=1#old'
const failedRow = { id: 'b', url: testedUrl, status: 'failed' }
const historyRun = (runId: string, completedAt: number, row = failedRow) => ({ runId, completedAt, scope: { key: 'folder:' + runId },
  results: [row], newResults: [row], recoveredResults: [], summary: { failedCount: 1, recoveredCount: 0 } })

async function evidenceStore(runs: unknown[], pending: unknown, observe = true) {
  const previous = globalThis.chrome
  const stored: Record<string, any> = structuredClone({ [historyKey]: { runs }, [pendingKey]: pending })
  const writes: string[][] = [], listeners = new Set<(changes: unknown, area: string) => void>()
  let afterCopy: (() => void) | undefined, rejectWrite = false
  const change = (patch: Record<string, unknown>) => {
    const changes = Object.fromEntries(Object.entries(patch).map(([key, value]) => [key, { oldValue: stored[key], newValue: value }]))
    Object.assign(stored, structuredClone(patch))
    for (const listener of listeners) listener(structuredClone(changes), 'local')
  }
  Object.defineProperty(globalThis, 'chrome', { configurable: true, value: { runtime: {}, storage: {
    onChanged: observe ? { addListener: listener => listeners.add(listener), removeListener: listener => listeners.delete(listener), hasListener: listener => listeners.has(listener) } : undefined,
    local: { get: (_keys, done) => { const copy = structuredClone(stored), next = afterCopy; afterCopy = undefined; next?.(); done(copy) },
      set: (patch, done) => { if (rejectWrite) { rejectWrite = false; throw new Error('fixture refused set') }; writes.push(Object.keys(patch).sort()); change(patch); done() } }
  } } })
  const capture = async () => {
    const raw = await readAvailabilityEvidence()
    const detail = extractBookmarkBrokenDetail({ bookmarkId: 'b', url: testedUrl, detectionHistory: raw[historyKey], pendingAvailabilityResults: raw[pendingKey] })
    assert.ok(detail)
    return detail
  }
  return { stored, writes, change, capture, onceRead: (next: () => void) => { afterCopy = next },
    failNextWrite: () => { rejectWrite = true }, disconnect: () => listeners.clear(),
    apply: (detail: NonNullable<ReturnType<typeof extractBookmarkBrokenDetail>>) => markBookmarkRecoveredInAvailabilityStorage({ bookmarkId: 'b', url: testedUrl, title: 'Guide', brokenDetail: structuredClone(detail) }),
    close: () => Object.defineProperty(globalThis, 'chrome', { configurable: true, writable: true, value: previous }) }
}

type ReasonFields = Record<string, unknown>

async function assertReasonWrite(label: string, result: ReasonFields, projection: ReasonFields | null, pending: ReasonFields[],
  historyCredit: boolean, pendingCredit: boolean, numbered = true, scoped = true) {
  const observation = { ...failedRow, checkedAt: 10, ...(numbered ? { checkId: 'one' } : {}) }
  const historyRow = { ...observation, ...result }, sibling = { ...failedRow, id: 'sibling' }
  const source = { ...historyRun('A', 20), results: [historyRow, sibling], newResults: projection ? [sibling, { ...observation, ...projection }] : [sibling] }
  const other = historyRun('B', 40, sibling), runs = [other, source]
  const queued = pending.map(fields => ({ ...observation, ...(scoped ? { runId: 'A' } : {}), ...fields }))
  const envelope = { keep: 'untouched', results: [...queued, sibling] }
  const db = await evidenceStore(runs, envelope)
  try {
    const detail = await db.capture()
    await db.apply(detail); await db.apply(detail)
    const keys = [...(historyCredit ? [historyKey] : []), ...(pendingCredit ? [pendingKey] : [])].sort()
    assert.deepEqual(db.writes, keys.length ? [keys] : [], label)
    assert.deepEqual(db.stored[pendingKey], pendingCredit ? { ...envelope, results: envelope.results.slice(1) } : envelope, label)
    const restored = { ...source, results: [sibling], newResults: [sibling], recoveredResults: [historyRow],
      summary: { totalAbnormal: 1, newCount: 1, persistentCount: 0, failedCount: 1, recoveredCount: 1, reviewCount: 0 } }
    assert.deepEqual(db.stored[historyKey], { runs: historyCredit ? [other, restored] : runs }, label)
  } finally { db.close() }
}

test('opposing HTTP claims in text and structured codes never credit the historical batch', async () => {
  const text404 = { reason: 'HTTP 404' }, code410 = { statusCode: 410 }
  await assertReasonWrite('text against code', text404, text404, [code410], false, true)
  await assertReasonWrite('code against text', code410, code410, [text404], false, true)
  for (const claims of [[text404, code410], [code410, text404], [text404, {}, code410], [code410, {}, text404], [{}, text404, code410], [text404, code410, {}]]) {
    await assertReasonWrite('no row order or sparse intermediate can erase a conflict', {}, {}, claims, false, false)
  }
  for (const bad of [{ reason: 'HTTP 404', statusCode: 410 }, { statusCode: 404, httpStatus: '410' },
    { reason: 'HTTP 404', error: 'HTTP 410' }, { error: 'request timed out', message: 'unrelated failure' }]) {
    await assertReasonWrite('conflict inside results', bad, null, [{}], false, true)
    await assertReasonWrite('conflict inside newResults', {}, bad, [{}], false, true)
    await assertReasonWrite('conflict inside the only pending row', {}, null, [bad], false, true)
  }
})

test('the same explicit HTTP status in any supported representation permits only independently authorized writes', async () => {
  const equivalents = [{ reason: 'HTTP 404' }, { error: ' http\t404 ' }, { message: 'Http  404' },
    { statusCode: 404 }, { statusCode: '404' }, { httpStatus: 404 }, { httpStatus: ' 404 ' }]
  for (const numbered of [true, false]) for (const first of equivalents) for (const second of equivalents) {
    await assertReasonWrite(JSON.stringify([numbered, first, second]), { reason: 'HTTP 404' }, { statusCode: 404 }, [first, second], true, false, numbered)
  }
  await assertReasonWrite('same field, different raw types', { statusCode: 404 }, { statusCode: '404' }, [{ httpStatus: '404' }], true, true)
  await assertReasonWrite('all aliases agree within a row', { reason: 'HTTP 404', error: 'http 404', statusCode: 404, httpStatus: '404' }, null, [{ statusCode: 404 }], true, true)
  for (const code of [100, 200, 599]) await assertReasonWrite('valid range', { reason: 'HTTP ' + code }, {}, [{ statusCode: code, httpStatus: String(code) }], true, true)
})

test('invalid structured codes are not missing evidence, and opaque text is never mined for a code', async () => {
  for (const value of [true, false, null, '', '00404', '0x194', '4.04e2', '404.0', '404 trailing', '+404', '４０４', 99, 600, 404.5, {}]) {
    await assertReasonWrite('invalid status: ' + JSON.stringify(value), { statusCode: value, httpStatus: 404 }, null, [{ reason: 'HTTP 404' }], false, true)
  }
  await assertReasonWrite('two different opaque causes', { reason: 'looks like a timeout' }, {}, [{ error: 'connection reset' }], false, true)
  await assertReasonWrite('mentioned digits are not a claim of HTTP 404', { reason: 'retry 404 then timed out' }, null, [{ message: 'HTTP 503' }], true, true)
  await assertReasonWrite('explicit 404 really conflicts with 503', { reason: 'HTTP 404' }, null, [{ message: 'HTTP 503' }], false, true)
  await assertReasonWrite('additional free text does not change a structured code', { reason: 'retry 404 then timed out', statusCode: 410 }, {},
    [{ message: 'retry 404 then timed out', httpStatus: '410' }], true, true)
  await assertReasonWrite('a missing reason supplies no constraint', {}, {}, [{ message: 'HTTP 404' }], true, true)
})

test('an HTTP literal contributes only a status code even beside an ordinary reason', async () => {
  const ordinary = { reason: 'upstream unavailable' }, coded = { ...ordinary, httpStatus: '503' }
  for (const representation of [{ statusCode: 503 }, { httpStatus: '503' }, { error: 'HTTP 503' }, { message: 'HTTP 503' }]) {
    const label = JSON.stringify(representation)
    await assertReasonWrite('both declarations: ' + label, coded, coded, [{ ...ordinary, ...representation }], true, true)
    await assertReasonWrite('only the code on pending: ' + label, coded, coded, [representation], true, true)
    await assertReasonWrite('only plain text on history, confirmed source: ' + label, ordinary, ordinary, [representation], true, true)
    await assertReasonWrite('compatibility is not a source: ' + label, ordinary, ordinary, [representation], false, true, true, false)
    await assertReasonWrite('code on history and plain text on pending: ' + label, representation, representation, [ordinary], true, true)
  }
  await assertReasonWrite('two distinct ordinary causes still conflict', coded, coded, [{ reason: 'connection reset', message: 'HTTP 503' }], false, true)
  await assertReasonWrite('two distinct codes still conflict', coded, coded, [{ ...ordinary, error: 'HTTP 504' }], false, true)
})

test('ambiguous pending rows preserve independent code and plain-text claims in either order', async () => {
  const source = { reason: 'upstream unavailable', httpStatus: '503' }
  for (const numbered of [true, false]) {
    for (const [first, second, credit] of [
      [{ statusCode: 503 }, { error: 'HTTP 503' }, true],
      [{ ...source }, { reason: 'upstream unavailable', message: 'HTTP 503' }, true],
      [{ ...source }, { reason: 'connection reset', message: 'HTTP 503' }, false],
      [{ ...source }, { reason: 'upstream unavailable', error: 'HTTP 504' }, false]
    ] as const) for (const order of [[first, second], [second, first]]) {
      await assertReasonWrite(JSON.stringify(order), source, source, order, credit, false, numbered)
    }
  }
})

test('history-only recovery checks all supplied reason aliases even without a new-result row', async () => {
  for (const [fields, allowed] of [[{ reason: 'HTTP 404', httpStatus: '404' }, true], [{ reason: 'HTTP 404', httpStatus: '410' }, false],
    [{ statusCode: 404, httpStatus: '404x' }, false], [{ reason: 'HTTP 600' }, false], [{ reason: 'HTTP 404', message: 'HTTP 410' }, false]] as const) {
    const entry = { ...failedRow, ...fields }, run = { ...historyRun('A', 20, entry), newResults: [] }, db = await evidenceStore([run], [])
    try {
      const detail = await db.capture(); assert.equal(detail.source, 'history')
      await db.apply(detail); await db.apply(detail)
      assert.deepEqual(db.writes, allowed ? [[historyKey]] : [])
      if (allowed) assert.deepEqual(db.stored[historyKey].runs[0].recoveredResults, [entry])
      else assert.deepEqual(db.stored[historyKey], { runs: [run] })
      assert.deepEqual(db.stored[pendingKey], [])
    } finally { db.close() }
  }
})

test('semantic HTTP equivalence cannot redeem a receipt after its raw representation changes', async () => {
  const observation = { ...failedRow, checkId: 'one', checkedAt: 10, reason: 'upstream unavailable' }
  const original = { ...observation, statusCode: 503 }
  const source = historyRun('A', 20, original), pending = { ...original, runId: 'A' }
  for (const next of [{ ...observation, statusCode: '503' }, { ...observation, error: 'HTTP 503' }]) for (const changed of ['results', 'newResults', 'pending']) {
    const db = await evidenceStore([source], [pending])
    try {
      const detail = await db.capture(); assert.ok(detail.historyRun && detail.pendingReceipt)
      const history = changed === 'pending' ? source : { ...source, [changed]: [next] }
      const queue = changed === 'pending' ? [{ ...next, runId: 'A' }] : [pending]
      db.change({ [historyKey]: { runs: [history] }, [pendingKey]: queue })
      await db.apply(detail); await db.apply(detail)
      assert.deepEqual(db.writes, [[changed === 'pending' ? historyKey : pendingKey]], changed)
      if (changed === 'pending') {
        assert.deepEqual(db.stored[pendingKey], queue); assert.deepEqual(db.stored[historyKey].runs[0].recoveredResults, [original])
      } else { assert.deepEqual(db.stored[historyKey], { runs: [history] }); assert.deepEqual(db.stored[pendingKey], []) }
    } finally { db.close() }
  }
})

test('an unscoped pending observation cannot claim either of two runs that checked the same URL', async () => {
  const old = { ...failedRow, checkedAt: 10, reason: 'pending-10' }, other = { ...old, id: 'c' }
  const runs = [historyRun('A', 20), historyRun('B', 40)]
  for (const order of [runs, [...runs].reverse()]) {
    const db = await evidenceStore(order, { keep: 1, results: [old, other] })
    try {
      const detail = await db.capture()
      assert.equal(detail.reason, 'pending-10')
      await db.apply(detail)
      assert.deepEqual(db.stored[historyKey], { runs: order })
      assert.deepEqual(db.stored[pendingKey], { keep: 1, results: [other] })
      assert.deepEqual(db.writes, [[pendingKey]])
    } finally { db.close() }
  }
})

test('one similar-looking batch is not a history credential, and no observed detail writes nothing', async () => {
  const legacy = { ...failedRow, checkedAt: 10, reason: 'HTTP 404' }, single = historyRun('A', 20, legacy)
  const db = await evidenceStore([single], [legacy])
  try {
    await markBookmarkRecoveredInAvailabilityStorage({ bookmarkId: 'b', title: 'Guide', url: testedUrl })
    assert.deepEqual(db.writes, [])
    const detail = await db.capture()
    assert.equal(detail.historyRun, null)
    await db.apply(detail)
    assert.deepEqual(db.writes, [[pendingKey]])
    assert.deepEqual(db.stored[historyKey], { runs: [single] })
  } finally { db.close() }
})

test('a cloned recovery receipt cannot consume a new check before the first write or on replay', async () => {
  const seen = { ...failedRow, runId: 'A', checkedAt: 10, reason: 'first' }
  const next = { ...failedRow, checkedAt: 900, reason: 'another check' }
  for (const replaceBeforeWrite of [false, true]) {
    const db = await evidenceStore([historyRun('A', 20)], [seen])
    try {
      const detail = await db.capture()
      if (replaceBeforeWrite) db.change({ [pendingKey]: [next] })
      await db.apply(detail)
      assert.deepEqual(db.writes, [replaceBeforeWrite ? [historyKey] : [historyKey, pendingKey].sort()])
      if (!replaceBeforeWrite) db.change({ [pendingKey]: [next] })
      await db.apply(detail)
      assert.deepEqual(db.stored[pendingKey], [next])
      assert.equal(db.writes.length, 1)
    } finally { db.close() }
  }
})

test('legacy copies never authorize an indistinguishable new pending row across a read or observation gap', async () => {
  const timed = { ...failedRow, updatedAt: 80, reason: 'timeout' }
  for (const gap of ['no channel', 'no channel, identical replacement', 'during read', 'after read', 'disconnected', 'bare row']) {
    const row = gap === 'bare row' ? failedRow : timed
    const db = await evidenceStore([], { results: [row] }, !gap.startsWith('no channel'))
    const replace = () => { db.change({ [pendingKey]: { results: [] } }); db.change({ [pendingKey]: { results: [structuredClone(row)] } }) }
    try {
      if (gap === 'during read') db.onceRead(replace)
      const detail = await db.capture()
      if (gap === 'after read' || gap.includes('identical')) replace()
      if (gap === 'disconnected') { db.disconnect(); replace() }
      await db.apply(detail)
      assert.deepEqual(db.writes, [], gap)
      assert.deepEqual(db.stored[pendingKey], { results: [row] }, gap)
    } finally { db.close() }
  }
  const db = await evidenceStore([], [timed])
  try {
    const detail = await db.capture()
    db.failNextWrite()
    await assert.rejects(db.apply(detail), /refused set/)
    assert.deepEqual(db.stored[pendingKey], [timed])
    await db.apply(detail)
    db.change({ [pendingKey]: [structuredClone(timed)] })
    await db.apply(detail)
    assert.deepEqual(db.writes, [[pendingKey]])
    assert.deepEqual(db.stored[pendingKey], [timed])
  } finally { db.close() }
})

test('pending consumption is positional and rechecks source, raw fields, and uniqueness', async () => {
  const seen = { ...failedRow, runId: 'A', checkId: 'check-1', checkedAt: 5, updatedAt: 8, reason: 'timeout', errorCode: 'E1', streak: 2 }
  const other = { ...seen, checkId: 'check-2' }
  for (const change of ['none', 'reordered', 'source removed', 'different check', 'time fields swapped', 'reason removed', 'raw code changed', 'duplicate later', 'duplicate initially', 'source conflict']) {
    const envelope = { keep: 'payload', scopeKey: 'folder:A', results: [seen, other] }
    const db = await evidenceStore([], change === 'duplicate initially' ? { ...envelope, results: [seen, seen] } : change === 'source conflict' ? { ...envelope, runId: 'B' } : envelope, false)
    try {
      const detail = await db.capture()
      if (change === 'source removed' || change === 'reason removed') {
        const modified: Record<string, unknown> = { ...seen }; delete modified[change === 'source removed' ? 'runId' : 'reason']
        db.change({ [pendingKey]: { ...envelope, results: [other, modified] } })
      } else if (change === 'reordered') db.change({ [pendingKey]: { ...envelope, results: [other, seen] } })
      else if (change === 'time fields swapped') db.change({ [pendingKey]: { ...envelope, results: [{ ...seen, checkedAt: 8, updatedAt: 5 }] } })
      else if (change === 'different check') db.change({ [pendingKey]: { ...envelope, results: [other] } })
      else if (change === 'raw code changed') db.change({ [pendingKey]: { ...envelope, results: [{ ...seen, errorCode: 'E2' }] } })
      else if (change === 'duplicate later') db.change({ [pendingKey]: { ...envelope, results: [seen, seen] } })
      const before = structuredClone(db.stored[pendingKey])
      await db.apply(detail)
      const exact = change === 'none' || change === 'reordered'
      assert.deepEqual(db.writes, exact ? [[pendingKey]] : [], change)
      assert.deepEqual(db.stored[pendingKey], exact ? { ...envelope, results: [other] } : before, change)
    } finally { db.close() }
  }
})

test('equivalent legacy pending displays do not choose a queue row in either order', async () => {
  const runs = [historyRun('A', 20), historyRun('B', 40)]
  const cases: Array<[string, Record<string, unknown>, Record<string, unknown>]> = [
    ['reason/error', { reason: 'HTTP 404' }, { error: 'HTTP 404' }],
    ['error/message', { error: 'HTTP 404' }, { message: 'HTTP 404' }],
    ['text/code', { message: 'HTTP 404' }, { statusCode: 404 }],
    ['code alias', { statusCode: 404 }, { httpStatus: '404' }],
    ['default streak', { reason: 'HTTP 404' }, { reason: 'HTTP 404', streak: 1 }],
    ['hidden metadata', { reason: 'HTTP 404' }, { reason: 'HTTP 404', internal: { attempt: 3 } }],
    ['field order', { reason: 'HTTP 404', streak: 1 }, { streak: 1, reason: 'HTTP 404' }]
  ]
  for (const [label, left, right] of cases) {
    const pair = [{ ...failedRow, checkedAt: 10, runId: 'A', ...left }, { ...failedRow, checkedAt: 10, runId: 'B', ...right }]
    for (const ordered of [pair, [...pair].reverse()]) {
      const pending = { keep: 'marker', results: ordered }, db = await evidenceStore(runs, pending)
      try {
        const detail = await db.capture()
        assert.deepEqual([detail.status, detail.reason, detail.detectedAt, detail.streak], ['failed', 'HTTP 404', 10, 1], label)
        await db.apply(detail); await db.apply(detail)
        assert.deepEqual(db.writes, [], label + ':' + ordered[0].runId)
        assert.equal(detail.pendingReceipt, null, label); assert.equal(detail.historyRun, null, label)
        assert.deepEqual(db.stored, { [historyKey]: { runs }, [pendingKey]: pending }, label)
      } finally { db.close() }
    }
  }
})

test('only affirmative evidence separates two pending checks, both when viewed and when consumed', async () => {
  const first = { ...failedRow, reason: 'first', checkedAt: 10 }
  const variants: Array<[string, Record<string, unknown>, Record<string, unknown>, boolean]> = [
    ['different check IDs', { ...first, checkId: '1' }, { ...first, checkId: '2' }, true],
    ['different measured check times', first, { ...first, checkedAt: 20 }, true],
    ['free text', first, { ...first, reason: 'second' }, false],
    ['only an update time', { ...failedRow, updatedAt: 10 }, { ...failedRow, updatedAt: 20 }, false],
    ['different clocks', first, { ...failedRow, updatedAt: 20 }, false],
    ['not a measured numeric time', first, { ...first, checkedAt: '20' }, false],
    ['missing ID', { ...first, checkId: '1' }, first, false],
    ['same ID, different timestamp', { ...first, checkId: '1' }, { ...first, checkId: '1', checkedAt: 20 }, false]
  ]
  for (const [label, left, right, distinct] of variants) for (const ordered of [[left, right], [right, left]]) {
    const db = await evidenceStore([], ordered)
    try {
      const detail = await db.capture()
      assert.equal(Boolean(detail.pendingReceipt), distinct, label)
      await db.apply(detail); await db.apply(detail)
      assert.deepEqual(db.writes, distinct ? [[pendingKey]] : [], label)
      assert.deepEqual(db.stored[pendingKey], distinct ? [ordered[1]] : ordered, label)
      assert.deepEqual(db.stored[historyKey], { runs: [] }, label)
    } finally { db.close() }
  }
  const alias = { ...failedRow, checkedAt: 10, error: 'HTTP 404' }
  for (const stable of [false, true]) {
    const key = stable ? { checkId: '1' } : {}, observed = { ...first, ...key, reason: 'HTTP 404' }
    for (const latest of [[observed, alias], [{ ...alias, ...key }], [{ ...observed, internal: 'new value' }]]) {
      const db = await evidenceStore([], [observed], !stable)
      try {
        const detail = await db.capture(); assert.ok(detail.pendingReceipt)
        db.change({ [pendingKey]: latest }); await db.apply(detail)
        assert.deepEqual(db.writes, []); assert.deepEqual(db.stored[pendingKey], latest)
      } finally { db.close() }
    }
  }
})

test('independently proven history survives indistinguishable legacy pending aliases', async () => {
  const runs = [historyRun('A', 20)], observed = { ...failedRow, runId: 'A', checkedAt: 10 }
  const pair = [{ ...observed, reason: 'HTTP 404' }, { ...observed, error: 'HTTP 404', streak: 1 }]
  for (const ordered of [pair, [...pair].reverse()]) {
    const db = await evidenceStore(runs, ordered)
    try {
      const detail = await db.capture(); assert.ok(detail.historyRun); assert.equal(detail.pendingReceipt, null)
      await db.apply(detail); await db.apply(detail)
      assert.deepEqual(db.writes, [[historyKey]])
      assert.deepEqual(db.stored[pendingKey], ordered); assert.deepEqual(db.stored[historyKey].runs[0].recoveredResults, [failedRow])
    } finally { db.close() }
  }
})

test('a historical receipt retires only the original unique failure; losing it does not consume the pending receipt', async () => {
  const failure = { ...failedRow, checkedAt: 17, reason: 'timeout' }, pending = { ...failure, checkId: 'A1', runId: 'A' }
  const original = historyRun('A', 20, failure), other = historyRun('B', 40, failedRow)
  for (const changed of [null, { ...original, completedAt: 90 }, { ...original, scope: { key: 'folder:X' } },
    { ...original, results: [{ ...failure, reason: 'different observation' }] }, { ...original, results: [failure, { ...failure }] },
    { ...original, recoveredResults: [failure] }, { ...original, newResults: [{ ...failure, status: 'review' }] }]) {
    const db = await evidenceStore([original], [pending])
    try {
      const detail = await db.capture()
      assert.ok(detail.historyRun)
      const runs = changed ? [other, changed] : [other]
      db.change({ [historyKey]: { runs } })
      await db.apply(detail)
      assert.deepEqual(db.writes, [[pendingKey]])
      assert.deepEqual(db.stored[historyKey], { runs })
      assert.deepEqual(db.stored[pendingKey], [])
    } finally { db.close() }
  }
})

test('a historical result or new-result projection from another source cannot be credited to its enclosing run', async () => {
  const pending = { ...failedRow, checkId: 'check-1', runId: 'A' }, other = historyRun('B', 40, { ...failedRow, id: 'c' })
  const valid = historyRun('A', 20)
  for (const collection of ['results', 'newResults']) for (const when of ['open', 'write']) {
    for (const conflict of [{ runId: 'B' }, { scopeKey: 'folder:B' }, { runCompletedAt: 40 },
      { scopeKey: 'folder:A', scope: { key: 'folder:B' } }, { scope: { type: 'folder', mode: 'all' } },
      { completedAt: 20, runCompletedAt: 40 }, { completedAt: 0 }, { runCompletedAt: true }, { runId: 17 }, { scope: { key: [1] } }]) {
      const damaged = { ...valid, [collection]: [{ ...failedRow, ...conflict }] }
      const db = await evidenceStore([other, when === 'open' ? damaged : valid], [pending])
      try {
        const detail = await db.capture()
        if (when === 'write') db.change({ [historyKey]: { runs: [other, damaged] } })
        await db.apply(detail)
        assert.deepEqual(db.writes, [[pendingKey]], JSON.stringify([collection, when, conflict]))
        assert.deepEqual(db.stored[historyKey], { runs: [other, damaged] })
        assert.deepEqual(db.stored[pendingKey], [])
        await db.apply(detail); assert.equal(db.writes.length, 1)
      } finally { db.close() }
    }
  }
})

test('a history receipt binds the exact new-result projection or its absence, not its array position', async () => {
  const first = { ...failedRow, checkId: 'check-1', reason: 'first', checkedAt: 10 }, later = { ...first, checkId: 'check-2', reason: 'later', checkedAt: 900 }
  const sibling = { ...failedRow, id: 'c' }, unrelated = historyRun('B', 40, sibling), pending = { ...first, runId: 'A' }
  const base = { runId: 'A', completedAt: 20, scope: { key: 'folder:A' }, results: [failedRow, sibling], recoveredResults: [], summary: { keep: 'author', newCount: 2 } }
  const cases = [
    ['replaced', [first], [later], false], ['unchanged', [first, sibling], [first, sibling], true], ['reordered', [first, sibling], [sibling, first], true],
    ['absent', [], [sibling], true], ['missing collection', undefined, undefined, true],
    ['appeared', [], [first], false], ['disappeared', [first], [], false],
    ['became duplicate', [first], [first, first], false], ['original duplicate', [first, first], [first], false],
    ['pending disagrees with projection', [later], [later], false], ['malformed collection', 'unreadable', 'unreadable', false],
    ['collection damaged later', [], null, false], ['bad sibling', [first, null], [first], false]
  ] as const
  for (const [label, opened, current, credit] of cases) {
    const at = (items: unknown) => items === undefined ? base : { ...base, newResults: items }
    const before = at(opened), atWrite = at(current)
    const db = await evidenceStore([before, unrelated], [pending])
    try {
      const detail = await db.capture()
      db.change({ [historyKey]: { runs: [unrelated, atWrite] } })
      await db.apply(detail)
      assert.deepEqual(db.writes, [credit ? [historyKey, pendingKey].sort() : [pendingKey]], label)
      const [untouched, result] = db.stored[historyKey].runs
      assert.deepEqual(untouched, unrelated, label)
      if (!credit) assert.deepEqual(result, atWrite, label)
      else {
        assert.deepEqual(result.results, [sibling], label); assert.deepEqual(result.recoveredResults, [failedRow], label)
        assert.deepEqual(result.newResults, current === undefined ? undefined : [sibling], label)
        assert.equal(Object.hasOwn(result, 'newResults'), current !== undefined, label)
        assert.equal(result.summary.keep, 'author', label); assert.equal(result.summary.newCount, current === undefined ? 0 : 1, label)
        assert.equal(result.summary.totalAbnormal, 1, label); assert.equal(result.summary.recoveredCount, 1, label)
      }
      await db.apply(detail); assert.equal(db.writes.length, 1, label)
    } finally { db.close() }
  }
})

test('duplicate pending rows do not cancel independent history evidence, or choose a run by row order', async () => {
  const check = { ...failedRow, checkId: 'check-1' }, fromA = { ...check, runId: 'A' }, fromB = { ...check, runId: 'B' }
  const runA = historyRun('A', 20, check), runB = historyRun('B', 40, check)
  for (const [peers, credit] of [[[fromA, { ...fromA }], true], [[fromA, fromB], false], [[fromA, check], false],
    [[{ ...fromA, reason: 'timeout' }, { ...fromA, reason: 'HTTP 410' }], true],
    [[fromA, { ...fromA, reason: 'first' }, { ...fromA, reason: 'different' }], false],
    [[{ ...failedRow, checkedAt: 10, runId: 'A' }, { ...failedRow, checkedAt: 10, runId: 'B' }], false]] as const) {
    for (const ordered of [peers, [...peers].reverse()]) {
      const queue = { keep: 'envelope', results: ordered }
      const db = await evidenceStore([runA, runB], queue)
      try {
        const detail = await db.capture(); await db.apply(detail)
        assert.deepEqual(db.writes, credit ? [[historyKey]] : [], JSON.stringify(ordered))
        assert.deepEqual(db.stored[pendingKey], queue)
        assert.deepEqual(db.stored[historyKey].runs[1], runB)
        if (credit) assert.deepEqual(db.stored[historyKey].runs[0].recoveredResults, [check])
        else assert.deepEqual(db.stored[historyKey].runs[0], runA)
        await db.apply(detail); assert.equal(db.writes.length, credit ? 1 : 0)
      } finally { db.close() }
    }
  }
})

test('distinct checked observations keep their own run even when another pending row has the same bookmark and URL', async () => {
  const first = { ...failedRow, checkId: 'first', reason: 'first result' }, second = { ...failedRow, checkId: 'second', reason: 'second result' }
  const runs = [historyRun('A', 10, first), historyRun('B', 20, second)]
  const choices = [{ ...first, runId: 'A' }, { ...second, runId: 'B' }]
  for (const order of [choices, [...choices].reverse()]) {
    const db = await evidenceStore(runs, order)
    try {
      const detail = await db.capture()
      assert.equal(detail.reason, order[0].reason)
      await db.apply(detail)
      assert.deepEqual(db.writes, [[historyKey, pendingKey].sort()])
      assert.deepEqual(db.stored[pendingKey], [order[1]])
      for (const [index, run] of runs.entries()) {
        if (run.runId === order[0].runId) assert.deepEqual(db.stored[historyKey].runs[index].recoveredResults, run.results)
        else assert.deepEqual(db.stored[historyKey].runs[index], run)
      }
    } finally { db.close() }
  }
})

test('a history-only recovery does not write either key when its new-result projection changes', async () => {
  const original = { ...historyRun('A', 20), newResults: [{ ...failedRow, checkId: 'first' }] }
  const db = await evidenceStore([original], [])
  try {
    const detail = await db.capture()
    assert.ok(detail.historyRun); assert.equal(detail.pendingReceipt, null)
    const later = { runs: [{ ...original, newResults: [{ ...failedRow, checkId: 'later' }] }] }
    db.change({ [historyKey]: later, [pendingKey]: [failedRow] })
    await db.apply(detail); await db.apply(detail)
    assert.deepEqual(db.writes, [])
    assert.deepEqual(db.stored, { [historyKey]: later, [pendingKey]: [failedRow] })
  } finally { db.close() }
})

test('search and peek decide on the same bookmark ID and full checked URL, never a missing URL', () => {
  const current = 'https://qa.example/Path?q=1#new', old = 'https://qa.example/Path?q=1#old'
  const bookmarks = ['changed', 'broken', 'recovered', 'other-id', 'legacy', 'pending', 'unknown-url'].map(id => ({ id, url: id === 'unknown-url' ? '' : current }))
  const row = (id: string, url?: string) => ({ id, url, status: 'failed' })
  const detectionHistory = { runs: [{ runId: 'old-run', completedAt: 1, results: [row('other-id', current)] },
    { runId: 'current-run', completedAt: 2, results: [row('changed', old), row('broken', current), row('recovered', current), row('legacy'), row('pending', current), row('unknown-url', current)],
      recoveredResults: [row('broken', old), row('broken'), row('recovered', current), row('pending', current)] }] }
  const pendingAvailabilityResults = { results: [row('pending', current), row('changed', old), row('legacy')] }
  const shown = [...buildBookmarkSearchStatusSetsFromRaw({ bookmarks, detectionHistory, pendingAvailabilityResults }).brokenIds].sort()
  assert.deepEqual(shown, ['broken', 'pending'])
  const details = bookmarks.filter(bookmark => extractBookmarkBrokenDetail({ bookmarkId: bookmark.id, url: bookmark.url, detectionHistory, pendingAvailabilityResults }))
  assert.deepEqual(details.map(bookmark => bookmark.id).sort(), shown)
})

test('a recovery opened on A only edits its original URL and run after B becomes latest', async () => {
  const previous = globalThis.chrome, url = 'https://qa.example/a#old', newer = 'https://qa.example/a#new'
  const old = { id: 'b', url, status: 'failed', streak: 2 }, changed = { ...old, url: newer }, other = { ...old, id: 'c' }
  const pastRecovery = { ...old, url: url + '-previous' }, laterPending = { ...old, runId: 'B', scopeKey: 'folder:B' }
  const runA = { runId: 'A', completedAt: 10, scope: { key: 'folder:A' }, results: [old, changed], newResults: [old, changed], recoveredResults: [pastRecovery] }
  const runB = { runId: 'B', completedAt: 20, scope: { key: 'folder:B' }, results: [other], newResults: [], recoveredResults: [], summary: { failedCount: 1 } }
  const brokenDetail = extractBookmarkBrokenDetail({ bookmarkId: 'b', url, detectionHistory: { runs: [runA] } })
  assert.ok(brokenDetail)
  const historyKey = STORAGE_KEYS.detectionHistory, pendingKey = STORAGE_KEYS.pendingAvailabilityResults
  const store = { [historyKey]: { version: 2, runs: [runB, runA] }, [pendingKey]: { keep: 1, results: [changed, old, other, laterPending, { id: 'b', status: 'failed' }] } }
  let writes = 0
  Object.defineProperty(globalThis, 'chrome', { configurable: true, value: { runtime: {}, storage: { local: {
    get: (_keys, callback) => callback(structuredClone(store)),
    set: (patch, callback) => { writes++; Object.assign(store, structuredClone(patch)); callback() }
  } } } })
  try {
    const input = { bookmarkId: 'b', title: 'B link', url, brokenDetail }
    await markBookmarkRecoveredInAvailabilityStorage(input)
    assert.deepEqual(store[historyKey].runs[0], runB)
    const updated = store[historyKey].runs[1]
    assert.deepEqual(updated.results, [changed]); assert.deepEqual(updated.newResults, [changed])
    assert.deepEqual(updated.recoveredResults.map(row => [row.id, row.url]), [['b', url], ['b', pastRecovery.url]])
    assert.deepEqual(store[pendingKey], { keep: 1, results: [changed, old, other, laterPending, { id: 'b', status: 'failed' }] })
    await markBookmarkRecoveredInAvailabilityStorage(input)
    assert.equal(writes, 1)
  } finally { Object.defineProperty(globalThis, 'chrome', { configurable: true, writable: true, value: previous }) }
})

test('pending evidence only credits an identifiable run that actually checked this URL', async () => {
  const url = 'https://qa.example/p?a=1#x', status = 'failed'
  const dead = { id: 'b', url, status, checkId: 'first-check' }, different = { ...dead, url: url + 'y' }
  const source = { runId: 'shared', completedAt: 1, scope: { key: 'folder:A' }, results: [dead], newResults: [{ id: 'b', url }], recoveredResults: [] }
  const unrelated = { ...source, runId: 'B', scope: { key: 'folder:B' }, completedAt: 3, results: [{ ...dead, id: 'c' }] }
  const cases = [
    { label: 'explicit older run', runs: [source, unrelated], hint: { runId: 'shared' }, credit: true },
    { label: 'scope and actual run completion', runs: [source, unrelated], hint: { scopeKey: 'folder:A', completedAt: 1 }, credit: true },
    { label: 'scope and pending check time are not a run', runs: [source, unrelated], hint: { scopeKey: 'folder:A', checkedAt: 1 }, credit: false },
    { label: 'only pending, no pointer to older run', runs: [source, unrelated], hint: {}, credit: false },
    { label: 'wrong URL in specified run', runs: [{ ...source, results: [different] }, unrelated], hint: { runId: 'shared' }, credit: false },
    { label: 'ambiguous run ID', runs: [source, { ...unrelated, runId: 'shared' }], hint: { runId: 'shared' }, credit: false },
    { label: 'scope disambiguates', runs: [source, { ...unrelated, runId: 'shared' }], hint: { runId: 'shared', scopeKey: 'folder:A' }, credit: true },
    { label: 'wrong scope', runs: [source, unrelated], hint: { runId: 'shared', scopeKey: 'folder:B' }, credit: false },
    { label: 'same run but an independently different failure', runs: [{ ...source, results: [{ ...dead, reason: 'first error' }] }, unrelated], hint: { runId: 'shared', reason: 'different error' }, credit: false },
    { label: 'missing URL in history', runs: [{ ...source, results: [{ id: 'b', url: '', status }] }, unrelated], hint: { runId: 'shared' }, credit: false }
  ]
  const previous = globalThis.chrome, historyKey = STORAGE_KEYS.detectionHistory, pendingKey = STORAGE_KEYS.pendingAvailabilityResults
  try {
    for (const item of cases) {
      const pending = [{ ...dead, ...item.hint }, different]
      const store: Record<string, any> = { [historyKey]: structuredClone(item.runs), [pendingKey]: structuredClone(pending) }
      const patches: Record<string, unknown>[] = []
      Object.defineProperty(globalThis, 'chrome', { configurable: true, value: { runtime: {}, storage: { local: {
        get: (_keys, done) => done(structuredClone(store)), set: (patch, done) => { patches.push(patch); Object.assign(store, patch); done() }
      } } } })
      const brokenDetail = extractBookmarkBrokenDetail({ bookmarkId: 'b', url, detectionHistory: item.runs, pendingAvailabilityResults: pending })
      assert.equal(brokenDetail?.source, 'pending', item.label)
      assert.equal(Boolean(brokenDetail.historyRun), item.credit, item.label)
      await markBookmarkRecoveredInAvailabilityStorage({ bookmarkId: 'b', url, title: 'B', brokenDetail })
      assert.deepEqual(store[pendingKey], [different], item.label)
      assert.equal(patches.length, 1, item.label)
      assert.equal(historyKey in patches[0], item.credit, item.label)
      assert.deepEqual(store[historyKey][1], item.runs[1], item.label)
      if (item.credit) {
        assert.deepEqual(store[historyKey][0].newResults, [], item.label)
        assert.deepEqual(store[historyKey][0].recoveredResults, [dead], item.label)
      } else assert.deepEqual(store[historyKey], item.runs, item.label)
    }
  } finally { Object.defineProperty(globalThis, 'chrome', { configurable: true, writable: true, value: previous }) }
})

test('extractBookmarkBrokenDetail prefers pending failure and respects recoveredResults and URL changes', () => {
  const history = {
    version: 2,
    runs: [
      {
        runId: 'older',
        completedAt: 1000,
        results: [{ id: 'bm-1', url: 'https://old.example/a', status: 'failed', streak: 1 }],
        recoveredResults: []
      },
      {
        runId: 'latest',
        completedAt: 2000,
        results: [
          { id: 'bm-1', url: 'https://dead.example/a', status: 'failed', reason: 'HTTP 404', streak: 3 },
          { id: 'bm-2', url: 'https://dead.example/b', status: 'broken', streak: 2 },
          { id: 'bm-3', url: 'https://recovered.example/c', status: 'failed', streak: 1 }
        ],
        recoveredResults: [{ id: 'bm-3', url: 'https://recovered.example/c', status: 'failed', streak: 1 }]
      }
    ]
  }
  const pending = {
    results: [{ id: 'bm-1', url: 'https://dead.example/a', status: 'failed', statusCode: 410, streak: 4 }]
  }

  const fromPending = extractBookmarkBrokenDetail({
    bookmarkId: 'bm-1',
    url: 'https://dead.example/a',
    detectionHistory: history,
    pendingAvailabilityResults: pending
  })
  assert.equal(fromPending?.source, 'pending')
  assert.equal(fromPending?.reason, 'HTTP 410')
  assert.equal(fromPending?.streak, 4)

  const fromHistory = extractBookmarkBrokenDetail({
    bookmarkId: 'bm-2',
    url: 'https://dead.example/b',
    detectionHistory: history
  })
  assert.equal(fromHistory?.source, 'history')
  assert.equal(fromHistory?.reason, '连续 2 次检测不可达')

  const recovered = extractBookmarkBrokenDetail({
    bookmarkId: 'bm-3',
    url: 'https://recovered.example/c',
    detectionHistory: history
  })
  assert.equal(recovered, null)

  const staleAfterUrlEdit = extractBookmarkBrokenDetail({
    bookmarkId: 'bm-2',
    url: 'https://web.archive.org/web/20240101000000/https://dead.example/b',
    detectionHistory: history
  })
  assert.equal(staleAfterUrlEdit, null)
})

test('queryBookmarkWaybackArchive blocks sensitive/local URLs before requesting permission or network', async () => {
  let permCalled = 0
  let fetchCalled = 0
  const localResult = await queryBookmarkWaybackArchive('http://127.0.0.1:8080/admin', {
    requestPermission: async () => {
      permCalled += 1
      return { ok: true }
    },
    fetchImpl: (async () => {
      fetchCalled += 1
      throw new Error('should not fetch')
    }) as typeof fetch
  })
  assert.equal(localResult.ok, false)
  assert.equal('ineligible' in localResult ? localResult.ineligible : false, true)
  assert.equal(permCalled, 0)
  assert.equal(fetchCalled, 0)

  const deniedResult = await queryBookmarkWaybackArchive('https://dead.example/article', {
    requestPermission: async () => {
      permCalled += 1
      return { ok: false, error: '未授予 archive.org 访问权限，可直接打开时光机日历查看。' }
    },
    fetchImpl: (async () => {
      fetchCalled += 1
      throw new Error('should not fetch')
    }) as typeof fetch
  })
  assert.equal(deniedResult.ok, false)
  assert.equal('permissionDenied' in deniedResult ? deniedResult.permissionDenied : false, true)
  assert.equal(deniedResult.calendarUrl, 'https://web.archive.org/web/*/https://dead.example/article')
  assert.equal(permCalled, 1)
  assert.equal(fetchCalled, 0)

  const foundResult = await queryBookmarkWaybackArchive('https://dead.example/article', {
    requestPermission: async () => ({ ok: true }),
    fetchImpl: (async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        archived_snapshots: {
          closest: {
            available: true,
            status: '200',
            timestamp: '20240510120000',
            url: 'http://web.archive.org/web/20240510120000/https://dead.example/article'
          }
        }
      })
    })) as unknown as typeof fetch
  })
  assert.equal(foundResult.ok, true)
  assert.equal('snapshot' in foundResult && foundResult.snapshot.formattedDate, '2024-05-10')
})

test('applyBookmarkWaybackReplacement updates URL, preserves clips + adds note, writes back recoveredResults, and rolls back on failure', async () => {
  const previousChrome = (globalThis as { chrome?: unknown }).chrome
  const previousIndexedDb = (globalThis as { indexedDB?: unknown }).indexedDB
  ;(globalThis as { indexedDB?: unknown }).indexedDB = new IDBFactory()
  const store: Record<string, unknown> = {
    [STORAGE_KEYS.bookmarkTagIndex]: {
      version: 1,
      updatedAt: 1000,
      records: {
        'bm-dead': {
          bookmarkId: 'bm-dead',
          url: 'https://dead.example/post',
          normalizedUrl: 'https://dead.example/post',
          title: 'Dead Post',
          path: '书签栏',
          tags: ['reading'],
          manualTags: ['reading'],
          notes: '> Preserved quote\nhttps://dead.example/post#:~:text=Preserved',
          aliases: [],
          updatedAt: 1000
        }
      }
    },
    [STORAGE_KEYS.detectionHistory]: {
      version: 2,
      runs: [
        {
          runId: 'run-1',
          completedAt: 5000,
          scope: { key: 'all' },
          results: [{ id: 'bm-dead', title: 'Dead Post', url: 'https://dead.example/post', path: '书签栏', status: 'failed', streak: 2, checkId: 'qa-check-1' }],
          newResults: [{ id: 'bm-dead', title: 'Dead Post', url: 'https://dead.example/post', path: '书签栏', status: 'failed', streak: 2 }],
          recoveredResults: [],
          summary: { totalAbnormal: 1, newCount: 1, persistentCount: 0, recoveredCount: 0, reviewCount: 0, failedCount: 1 }
        }
      ]
    },
    [STORAGE_KEYS.pendingAvailabilityResults]: [
      { id: 'bm-dead', url: 'https://dead.example/post', status: 'failed', streak: 2, checkId: 'qa-check-1' }
    ]
  }
  let currentUrl = 'https://dead.example/post'
  let failNextUpdate = false

  ;(globalThis as { chrome?: unknown }).chrome = {
    runtime: {
      lastError: null,
      sendMessage: (_msg: unknown, cb?: (res: unknown) => void) => cb?.({ ok: true })
    },
    storage: {
      local: {
        get: (keys: string | string[] | null, cb: (items: Record<string, unknown>) => void) => {
          if (!keys) return cb({ ...store })
          const list = Array.isArray(keys) ? keys : [keys]
          const out: Record<string, unknown> = {}
          for (const key of list) {
            if (key in store) out[key] = store[key]
          }
          cb(out)
        },
        set: (patch: Record<string, unknown>, cb?: () => void) => {
          Object.assign(store, patch)
          cb?.()
        },
        remove: (keys: string | string[], cb?: () => void) => {
          for (const key of Array.isArray(keys) ? keys : [keys]) delete store[key]
          cb?.()
        }
      }
    },
    bookmarks: {
      getTree: (cb: (tree: unknown[]) => void) =>
        cb([{ id: '0', title: '', children: [{ id: '1', title: '书签栏', children: [{ id: 'bm-dead', title: 'Dead Post', url: currentUrl }] }] }]),
      get: (id: string, cb: (nodes: unknown[]) => void) =>
        cb(id === 'bm-dead' ? [{ id: 'bm-dead', title: 'Dead Post', url: currentUrl }] : []),
      update: (id: string, changes: { url?: string }, cb: (node?: unknown) => void) => {
        if (failNextUpdate) {
          ;((globalThis as { chrome: { runtime: { lastError: { message: string } | null } } }).chrome.runtime.lastError) = { message: 'Mock bookmark update failed' }
          cb(undefined)
          ;((globalThis as { chrome: { runtime: { lastError: { message: string } | null } } }).chrome.runtime.lastError) = null
          return
        }
        if (id === 'bm-dead' && changes.url) currentUrl = changes.url
        cb({ id, title: 'Dead Post', url: currentUrl })
      }
    }
  }
  resetBookmarkTagRepositoryForTest()

  try {
    // 1. Failure path rolls back notes and exposes error
    const brokenDetail = extractBookmarkBrokenDetail({ bookmarkId: 'bm-dead', url: currentUrl,
      detectionHistory: store[STORAGE_KEYS.detectionHistory], pendingAvailabilityResults: store[STORAGE_KEYS.pendingAvailabilityResults] })
    assert.ok(brokenDetail?.historyRun && brokenDetail.pendingReceipt)
    failNextUpdate = true
    const failed = await applyBookmarkWaybackReplacement({
      bookmarkId: 'bm-dead',
      brokenDetail,
      expectedCurrentUrl: 'https://dead.example/post',
      snapshotUrl: 'https://web.archive.org/web/20240510120000/https://dead.example/post',
      snapshotDate: '2024-05-10',
      title: 'Dead Post',
      folderPath: '书签栏',
      source: 'popup'
    })
    assert.equal(failed.ok, false)
    assert.match('error' in failed ? failed.error : '', /Mock bookmark update failed/)
    const rolledBackNotes = (await loadBookmarkTagIndex()).records['bm-dead']?.notes || ''
    assert.equal(rolledBackNotes, '> Preserved quote\nhttps://dead.example/post#:~:text=Preserved')

    // 2. Success path updates bookmark, preserves clip + appends recovery note, updates detectionHistory + pending
    failNextUpdate = false
    const applied = await applyBookmarkWaybackReplacement({
      bookmarkId: 'bm-dead',
      brokenDetail,
      expectedCurrentUrl: 'https://dead.example/post',
      snapshotUrl: 'https://web.archive.org/web/20240510120000/https://dead.example/post',
      snapshotDate: '2024-05-10',
      title: 'Dead Post',
      folderPath: '书签栏',
      source: 'popup'
    })
    assert.equal(applied.ok, true)
    assert.equal(currentUrl, 'https://web.archive.org/web/20240510120000/https://dead.example/post')
    const savedNotes = (await loadBookmarkTagIndex()).records['bm-dead']?.notes || ''
    assert.match(savedNotes, /> Preserved quote/)
    assert.match(savedNotes, /2024-05-10 存档恢复）：https:\/\/dead\.example\/post/)

    const nextHistory = store[STORAGE_KEYS.detectionHistory] as { runs: Array<{ results: unknown[]; recoveredResults: Array<{ id: string }>; summary: { totalAbnormal: number; recoveredCount: number; failedCount: number } }> }
    assert.equal(nextHistory.runs[0].results.length, 0)
    assert.equal(nextHistory.runs[0].recoveredResults[0]?.id, 'bm-dead')
    assert.equal(nextHistory.runs[0].summary.totalAbnormal, 0)
    assert.equal(nextHistory.runs[0].summary.recoveredCount, 1)
    assert.equal(nextHistory.runs[0].summary.failedCount, 0)
    assert.deepEqual(store[STORAGE_KEYS.pendingAvailabilityResults], [])
  } finally {
    ;(globalThis as { chrome?: unknown }).chrome = previousChrome
    ;(globalThis as { indexedDB?: unknown }).indexedDB = previousIndexedDb
    resetBookmarkTagRepositoryForTest()
  }
})
