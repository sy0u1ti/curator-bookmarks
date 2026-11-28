import test from 'node:test'
import assert from 'node:assert/strict'
import {
  normalizeCustomSearchBangRecords,
  normalizeCustomBangUrlTemplate,
  CUSTOM_BANGS_STORAGE_KEY,
  bumpCustomBangSessionEpoch,
  commitCustomSearchBangDelete,
  commitCustomSearchBangUpsert,
  loadCustomSearchBangsDetailed,
  observeCustomBangsStorageChange,
  parseBangQueryInput,
  parseStoredCustomSearchBangs,
  removeCustomSearchBangRecord,
  subscribeCustomSearchBangCommits,
  toNewtabSearchBangs,
  upsertCustomSearchBangRecord,
  type CustomSearchBangRecord
} from './custom-bangs.js'
import { resolveNewtabInstantSearch } from './search-instant.js'
import {
  CustomBangRuntimeStore,
  evaluateCustomBangIntentOutcome,
  resolveManagedBangSubmission,
  type PendingCustomBangIntent
} from './custom-bangs-runtime.js'
import { normalizeNewTabBackup } from '../shared/backup-newtab.js'

const origin = 'https://wiki.example'
const words = '发布 notes & 修复 + %2F/#?'
const record = (urlTemplate: string, key = 'wiki') => ({ key, label: '团队文档', urlTemplate })

test('implicit search words occupy exactly one outer q without changing other fields or the fragment', () => {
  const cases = [
    ['/search', '/search?q={q}'],
    ['/search#results', '/search?q={q}#results'],
    ['/search?lang=zh#results', '/search?lang=zh&q={q}#results'],
    ['/search?#results', '/search?q={q}#results'],
    ['/search?lang=zh&#results', '/search?lang=zh&q={q}#results'],
    ['/search#results?q=local&x=1', '/search?q={q}#results?q=local&x=1'],
    ['/search?q=', '/search?q={q}'],
    ['/search?q&lang=zh#tail', '/search?q={q}&lang=zh#tail'],
    ['/search?flag&x=%2f+%20&&%71=&x=~#r%2Fs', '/search?flag&x=%2f+%20&&%71={q}&x=~#r%2Fs'],
    ['/search??q=&q=&Q=keep#', '/search??q=&q={q}&Q=keep#'],
    ['/search?to=https%3A%2F%2Fexample.org%2F%3Fq%3Dfixed&keep=?', '/search?to=https%3A%2F%2Fexample.org%2F%3Fq%3Dfixed&keep=?&q={q}'],
    ['/search?literal=%7Bq%7D&%2571=fixed#%23', '/search?literal=%7Bq%7D&%2571=fixed&q={q}#%23']
  ]
  for (const [raw, expected] of cases) {
    const saved = upsertCustomSearchBangRecord([], record(origin + raw))
    assert.ok(saved.ok, raw)
    assert.equal(saved.record.urlTemplate, origin + expected, raw)
    assert.deepEqual(normalizeNewTabBackup({ customBangs: [record(origin + raw)] }).customBangs, saved.records, raw)
    const [item] = resolveNewtabInstantSearch('!wiki ' + words, toNewtabSearchBangs(saved.records))
    assert.ok(item?.kind === 'bang', raw)
    const target = new URL(item.url), before = new URL(origin + raw)
    assert.deepEqual(target.searchParams.getAll('q'), [words], raw)
    assert.equal(target.hash, before.hash, raw)
    assert.deepEqual([...target.searchParams].filter(([key]) => key !== 'q'), [...before.searchParams].filter(([key]) => key !== 'q'), raw)
    assert.equal(item.url, origin + expected.replace('{q}', encodeURIComponent(words)), raw)
  }
})

test('ambiguous drafts cannot replace the previous rule or quietly select a query value', () => {
  const old = [record(origin + '/find/{q}#old')]
  for (const raw of ['?q=preset', '?%71=%20', '?q=+', '?q=&q=', '?q=preset&%71=', '?%71&q#results']) {
    const before = structuredClone(old), saved = upsertCustomSearchBangRecord(old, record(origin + '/search' + raw))
    assert.ok('error' in saved, raw)
    assert.equal(saved.field, 'url', raw); assert.match(saved.error, /\{q\}/, raw)
    assert.equal(normalizeCustomBangUrlTemplate(origin + '/search' + raw), '', raw)
    assert.deepEqual(old, before, raw)
  }
  const explicit = record(origin + '/search?q=preset&q={q}#results')
  const repaired = upsertCustomSearchBangRecord(old, explicit)
  assert.ok(repaired.ok && repaired.overwritten)
  assert.deepEqual(repaired.records, [explicit])
})

test('raw query slots follow outer form semantics across escaped names, flags, duplicate fields, and empty delimiters', () => {
  const pieces = ['', 'flag', 'lang=a+b', 'tag=%2f', 'Q=upper', '?q=inner', '%2571=', 'q', 'q=', '%71=', 'q=preset', '%71=%20']
  for (const left of pieces) for (const right of pieces) for (const hash of ['', '#view?q=other']) {
    const input = origin + '/search?' + left + '&' + right + hash
    const original = new URL(input), existing = original.searchParams.getAll('q')
    const template = normalizeCustomBangUrlTemplate(input)
    if (existing.length > 1 || existing.some(value => value !== '')) { assert.equal(template, '', input); continue }
    const arrived = new URL(toNewtabSearchBangs([record(template)])[0].buildUrl(words))
    assert.deepEqual(arrived.searchParams.getAll('q'), [words], input); assert.equal(arrived.hash, original.hash, input)
    assert.deepEqual([...arrived.searchParams].filter(([key]) => key !== 'q'), [...original.searchParams].filter(([key]) => key !== 'q'), input)
  }
})

test('backup templates retain their existing scheme, control-character and final-length checks', () => {
  const exact = origin + '/' + 'x'.repeat(2048 - origin.length - '/?q={q}'.length)
  const backup = normalizeNewTabBackup({ customBangs: [record(exact, 'atlimit'), record(exact + 'x', 'toolong'),
    record('javascript:noop', 'scheme'), record(origin + '/unsafe path?q={q}', 'space')] })
  assert.deepEqual(backup.customBangs, [record(exact + '?q={q}', 'atlimit')])
})

test('bang query parsing keeps U+2028, U+2029, LF, CRLF, and Tab intact while trimming only outer whitespace', () => {
  const valid = toNewtabSearchBangs([record(origin + '/search?q={q}#anchor')])
  const ambiguous = toNewtabSearchBangs([record(origin + '/search?q=preset#anchor')])
  for (const separator of ['\u2028', '\u2029', '\n', '\r\n', '\t']) {
    const inner = '发布 notes' + separator + '& 修复'
    const rawInput = '  !wiki ' + inner + '  '
    assert.deepEqual(parseBangQueryInput(rawInput), { key: 'wiki', query: inner })
    const [hit] = resolveNewtabInstantSearch(rawInput, valid)
    assert.equal(hit?.kind, 'bang', JSON.stringify(separator))
    if (hit?.kind === 'bang') {
      const arrived = new URL(hit.url)
      assert.equal(arrived.hostname, 'wiki.example')
      assert.equal(arrived.hash, '#anchor')
      assert.deepEqual(arrived.searchParams.getAll('q'), [inner])
    }
    const [blocked] = resolveNewtabInstantSearch(rawInput, ambiguous)
    assert.equal(blocked?.kind, 'bang', JSON.stringify(separator))
    if (blocked?.kind === 'bang') {
      assert.equal(blocked.url, '')
      assert.match(blocked.title + blocked.meta, /\{q\}/)
    }
  }
  assert.equal(parseBangQueryInput('!wiki   '), null)
  assert.equal(parseBangQueryInput('!bad_key query'), null)
  assert.equal(parseBangQueryInput('!tooLongKey123 query'), null)
  assert.equal(parseBangQueryInput('plain search text'), null)
})

test('loadCustomSearchBangsDetailed rejects missing storage API or invalid snapshot instead of returning an empty rule set', async () => {
  const previousChrome = globalThis.chrome
  try {
    Object.defineProperty(globalThis, 'chrome', { configurable: true, writable: true, value: undefined })
    const missingApi = await loadCustomSearchBangsDetailed()
    assert.equal(missingApi.ok, false)
    await assert.rejects(() => commitCustomSearchBangUpsert({ key: 'wiki', label: 'Wiki', urlTemplate: origin + '/search' }), /本地存储/)
    await assert.rejects(() => commitCustomSearchBangDelete('wiki'), /本地存储/)

    Object.defineProperty(globalThis, 'chrome', {
      configurable: true,
      writable: true,
      value: {
        runtime: {},
        storage: {
          local: {
            get: (_keys: unknown, cb: (items: unknown) => void) => cb(null)
          }
        }
      }
    })
    const nullSnap = await loadCustomSearchBangsDetailed()
    assert.equal(nullSnap.ok, false)

    Object.defineProperty(globalThis, 'chrome', {
      configurable: true,
      writable: true,
      value: {
        runtime: { lastError: { message: 'storage denied' } },
        storage: {
          local: {
            get: (_keys: unknown, cb: (items: unknown) => void) => cb({})
          }
        }
      }
    })
    const rejected = await loadCustomSearchBangsDetailed()
    assert.equal(rejected.ok, false)
    assert.match(rejected.error || '', /storage denied/)
  } finally {
    Object.defineProperty(globalThis, 'chrome', { configurable: true, writable: true, value: previousChrome })
  }
})

test('top-level malformed custom bang values are rejected as corrupted data in both load and onChanged while valid deletions clear overrides', async () => {
  const previousChrome = globalThis.chrome
  const store = new CustomBangRuntimeStore()
  store.startSession()
  const ambiguousWiki = record(origin + '/search?q=preset#anchor')
  const load0 = store.beginLoad()
  store.commitLoad(load0, { ok: true, records: [ambiguousWiki] })

  const malformedValues: unknown[] = [null, { rows: [] }, 'not-an-array', 42, true]
  try {
    for (const bad of malformedValues) {
      const parsed = parseStoredCustomSearchBangs(bad)
      assert.equal(parsed.ok, false, JSON.stringify(bad))
      assert.equal(parsed.corrupted, true, JSON.stringify(bad))

      Object.defineProperty(globalThis, 'chrome', {
        configurable: true,
        writable: true,
        value: {
          runtime: {},
          storage: {
            local: {
              get: (_keys: unknown, cb: (items: Record<string, unknown>) => void) => cb({ [CUSTOM_BANGS_STORAGE_KEY]: bad })
            }
          }
        }
      })
      const loaded = await loadCustomSearchBangsDetailed()
      assert.equal(loaded.ok, false, JSON.stringify(bad))
      assert.equal(loaded.corrupted, true, JSON.stringify(bad))

      const req = store.beginLoad()
      assert.equal(store.commitLoad(req, loaded), true)
      const wikiBlocked = resolveManagedBangSubmission({
        rawQuery: '!wiki test',
        privacyMode: false,
        snapshot: store.getSnapshot(),
        resolveInstant: resolveNewtabInstantSearch
      })
      assert.equal(wikiBlocked.kind, 'blocked')
      if (wikiBlocked.kind === 'blocked') assert.equal(wikiBlocked.reason, 'error')
      assert.equal(store.getSnapshot().records[0]?.key, 'wiki')

      const ghBlocked = resolveManagedBangSubmission({
        rawQuery: '!gh test',
        privacyMode: false,
        snapshot: store.getSnapshot(),
        resolveInstant: resolveNewtabInstantSearch
      })
      assert.equal(ghBlocked.kind, 'blocked')
      if (ghBlocked.kind === 'blocked') assert.equal(ghBlocked.reason, 'error')

      const priorRead = store.beginLoad()
      const changeOutcome = store.acceptStorageChange(bad)
      assert.equal(changeOutcome.changed, true)
      assert.equal(store.commitLoad(priorRead, { ok: true, records: [] }), false)
      const stillBlocked = resolveManagedBangSubmission({
        rawQuery: '!wiki test',
        privacyMode: false,
        snapshot: store.getSnapshot(),
        resolveInstant: resolveNewtabInstantSearch
      })
      assert.equal(stillBlocked.kind, 'blocked')
      if (stillBlocked.kind === 'blocked') assert.equal(stillBlocked.reason, 'error')
      assert.equal(store.getSnapshot().records[0]?.key, 'wiki')
    }

    Object.defineProperty(globalThis, 'chrome', {
      configurable: true,
      writable: true,
      value: {
        runtime: {},
        storage: {
          local: {
            get: (_keys: unknown, cb: (items: Record<string, unknown>) => void) => cb({})
          }
        }
      }
    })
    const missingKey = await loadCustomSearchBangsDetailed()
    assert.deepEqual(missingKey, { ok: true, records: [] })
    const clearReq = store.beginLoad()
    assert.equal(store.commitLoad(clearReq, missingKey), true)
    const restoredBuiltin = resolveManagedBangSubmission({
      rawQuery: '!wiki test',
      privacyMode: false,
      snapshot: store.getSnapshot(),
      resolveInstant: resolveNewtabInstantSearch
    })
    assert.equal(restoredBuiltin.kind, 'navigate')
    if (restoredBuiltin.kind === 'navigate') assert.match(restoredBuiltin.url, /^https:\/\/zh\.wikipedia\.org\//)
  } finally {
    Object.defineProperty(globalThis, 'chrome', { configurable: true, writable: true, value: previousChrome })
  }
})

test('same-page save and delete update runtime immediately before onChanged arrives, serialize concurrent edits, and revalidate out-of-order external notices', async () => {
  const previousChrome = globalThis.chrome
  const backing: Record<string, unknown> = {}
  const heldEvents: Array<() => void> = []
  let setCount = 0
  let getCount = 0
  let failNextSet = false
  let failNextGetCount = 0
  let emitEchoBeforeSetCallback = false
  let currentLastError: { message: string } | undefined = undefined
  const runtime = new CustomBangRuntimeStore()
  const epoch = bumpCustomBangSessionEpoch()
  runtime.startSession(epoch)
  const initReq = runtime.beginLoad()
  runtime.commitLoad(initReq, { ok: true, records: [] })

  const deliverEvent = (newValue: unknown) => {
    const obs = observeCustomBangsStorageChange(newValue)
    return runtime.acceptStorageChange(newValue, obs)
  }
  const unsub = subscribeCustomSearchBangCommits((notice) => {
    runtime.acceptLocalCommit(notice)
  })

  Object.defineProperty(globalThis, 'chrome', {
    configurable: true,
    writable: true,
    value: {
      runtime: {
        get lastError() {
          return currentLastError
        }
      },
      storage: {
        local: {
          get: (_keys: unknown, cb: (items: Record<string, unknown>) => void) => {
            getCount += 1
            if (failNextGetCount > 0) {
              failNextGetCount -= 1
              currentLastError = { message: 'get refused' }
              try { cb({}) } finally { currentLastError = undefined }
              return
            }
            const out: Record<string, unknown> = {}
            if (Object.prototype.hasOwnProperty.call(backing, CUSTOM_BANGS_STORAGE_KEY)) {
              out[CUSTOM_BANGS_STORAGE_KEY] = structuredClone(backing[CUSTOM_BANGS_STORAGE_KEY])
            }
            cb(out)
          },
          set: (values: Record<string, unknown>, cb: () => void) => {
            setCount += 1
            if (failNextSet) {
              failNextSet = false
              currentLastError = { message: 'disk full' }
              try { cb() } finally { currentLastError = undefined }
              return
            }
            backing[CUSTOM_BANGS_STORAGE_KEY] = structuredClone(values[CUSTOM_BANGS_STORAGE_KEY])
            const snapshot = structuredClone(values[CUSTOM_BANGS_STORAGE_KEY])
            if (emitEchoBeforeSetCallback) {
              emitEchoBeforeSetCallback = false
              deliverEvent(snapshot)
            } else {
              heldEvents.push(() => deliverEvent(snapshot))
            }
            cb()
          }
        }
      }
    }
  })

  try {
    const saved = await commitCustomSearchBangUpsert({ key: 'wiki', label: '团队文档', urlTemplate: origin + '/search?q=#docs' })
    assert.equal(saved.ok, true)
    if (!saved.ok) return
    assert.equal(saved.record.urlTemplate, origin + '/search?q={q}#docs')
    const immediateHit = resolveManagedBangSubmission({
      rawQuery: '!wiki 种 子 & 资料',
      privacyMode: false,
      snapshot: runtime.getSnapshot(),
      resolveInstant: resolveNewtabInstantSearch
    })
    assert.equal(immediateHit.kind, 'navigate')
    if (immediateHit.kind === 'navigate') {
      const parsed = new URL(immediateHit.url)
      assert.equal(parsed.hostname, 'wiki.example')
      assert.equal(parsed.hash, '#docs')
      assert.deepEqual(parsed.searchParams.getAll('q'), ['种 子 & 资料'])
    }
    const echo = heldEvents.shift()!()
    assert.deepEqual(echo, { changed: false, needsRevalidation: false })
    assert.equal(setCount, 1)

    // Early same-value echo BEFORE set callback resolves -> verified inside transaction, immediate submit works
    emitEchoBeforeSetCallback = true
    const earlyEchoSave = await commitCustomSearchBangUpsert({ key: 'wiki', label: '早回声', urlTemplate: origin + '/early?q=#h' })
    assert.equal(earlyEchoSave.ok, true)
    assert.equal(runtime.getSnapshot().needsRevalidation, false)
    assert.equal(runtime.getSnapshot().status, 'ready')
    const afterEarlyEcho = resolveManagedBangSubmission({
      rawQuery: '!wiki hello',
      privacyMode: false,
      snapshot: runtime.getSnapshot(),
      resolveInstant: resolveNewtabInstantSearch
    })
    assert.equal(afterEarlyEcho.kind, 'navigate')
    if (afterEarlyEcho.kind === 'navigate') assert.equal(afterEarlyEcho.url, origin + '/early?q=hello#h')

    // Two older FIFO notifications arriving after revalidation still cannot revive Wikipedia
    const oldNotice1 = deliverEvent([])
    assert.equal(oldNotice1.needsRevalidation, true)
    const rev1 = runtime.beginLoad()
    runtime.commitLoad(rev1, await loadCustomSearchBangsDetailed())
    assert.equal(runtime.getSnapshot().needsRevalidation, false)
    const oldNotice2 = deliverEvent([])
    assert.equal(oldNotice2.needsRevalidation, true)
    assert.equal(
      resolveManagedBangSubmission({
        rawQuery: '!wiki hello',
        privacyMode: false,
        snapshot: runtime.getSnapshot(),
        resolveInstant: resolveNewtabInstantSearch
      }).kind,
      'blocked'
    )
    const rev2 = runtime.beginLoad()
    runtime.commitLoad(rev2, await loadCustomSearchBangsDetailed())
    const stillTeamAfterOldNotices = resolveManagedBangSubmission({
      rawQuery: '!wiki hello',
      privacyMode: false,
      snapshot: runtime.getSnapshot(),
      resolveInstant: resolveNewtabInstantSearch
    })
    assert.equal(stillTeamAfterOldNotices.kind, 'navigate')
    if (stillTeamAfterOldNotices.kind === 'navigate') assert.equal(stillTeamAfterOldNotices.url, origin + '/early?q=hello#h')

    // Sticky conflict: after different external notice, 1/2/3 consecutive get failures keep blocking old team URL & Wikipedia
    const ambiguous = record(origin + '/search?q=fixed')
    backing[CUSTOM_BANGS_STORAGE_KEY] = [ambiguous]
    deliverEvent([ambiguous])
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      failNextGetCount = 1
      const failReq = runtime.beginLoad()
      runtime.commitLoad(failReq, await loadCustomSearchBangsDetailed())
      assert.equal(runtime.getSnapshot().needsRevalidation, true, `attempt ${attempt}`)
      const blockedDecision = resolveManagedBangSubmission({
        rawQuery: '!wiki hello',
        privacyMode: false,
        snapshot: runtime.getSnapshot(),
        resolveInstant: resolveNewtabInstantSearch
      })
      assert.equal(blockedDecision.kind, 'blocked', `attempt ${attempt}`)
      if (blockedDecision.kind === 'blocked') assert.equal(blockedDecision.reason, 'error', `attempt ${attempt}`)
    }
    deliverEvent(runtime.getSnapshot().records)
    assert.equal(runtime.getSnapshot().needsRevalidation, true)
    const recoverReq = runtime.beginLoad()
    runtime.commitLoad(recoverReq, await loadCustomSearchBangsDetailed())
    assert.equal(runtime.getSnapshot().needsRevalidation, false)
    const resolvedAmbiguous = resolveManagedBangSubmission({
      rawQuery: '!wiki hello',
      privacyMode: false,
      snapshot: runtime.getSnapshot(),
      resolveInstant: resolveNewtabInstantSearch
    })
    assert.equal(resolvedAmbiguous.kind, 'blocked')
    if (resolvedAmbiguous.kind === 'blocked') assert.equal(resolvedAmbiguous.reason, 'ambiguous')

    // Sticky conflict variant from previously empty table: consecutive get failures cannot flip back to ready/Wikipedia
    backing[CUSTOM_BANGS_STORAGE_KEY] = []
    const resetEmptyReq = runtime.beginLoad()
    runtime.commitLoad(resetEmptyReq, await loadCustomSearchBangsDetailed())
    backing[CUSTOM_BANGS_STORAGE_KEY] = [ambiguous]
    deliverEvent([ambiguous])
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      failNextGetCount = 1
      const failReq = runtime.beginLoad()
      runtime.commitLoad(failReq, await loadCustomSearchBangsDetailed())
      assert.equal(runtime.getSnapshot().needsRevalidation, true)
      assert.equal(
        resolveManagedBangSubmission({
          rawQuery: '!wiki hello',
          privacyMode: false,
          snapshot: runtime.getSnapshot(),
          resolveInstant: resolveNewtabInstantSearch
        }).kind,
        'blocked'
      )
    }

    // Malformed storage blocks upsert/delete without issuing any set
    const setsBeforeMalformed = setCount
    backing[CUSTOM_BANGS_STORAGE_KEY] = null
    await assert.rejects(() => commitCustomSearchBangUpsert({ key: 'docs', label: 'Docs', urlTemplate: origin + '/docs' }), /格式异常/)
    await assert.rejects(() => commitCustomSearchBangDelete('wiki'), /格式异常/)
    assert.equal(setCount, setsBeforeMalformed)

    backing[CUSTOM_BANGS_STORAGE_KEY] = [record(origin + '/search?q={q}#docs')]
    const resetTeamReq = runtime.beginLoad()
    runtime.commitLoad(resetTeamReq, await loadCustomSearchBangsDetailed())
    heldEvents.length = 0

    const [u1, u2] = await Promise.all([
      commitCustomSearchBangUpsert({ key: 'docs', label: 'Docs', urlTemplate: origin + '/docs' }),
      commitCustomSearchBangUpsert({ key: 'jira', label: 'Jira', urlTemplate: origin + '/jira' })
    ])
    assert.equal(u1.ok, true)
    assert.equal(u2.ok, true)
    assert.deepEqual(runtime.getSnapshot().records.map((r) => r.key).sort(), ['docs', 'jira', 'wiki'])
    heldEvents.length = 0

    await commitCustomSearchBangDelete('wiki')
    const afterDelete = resolveManagedBangSubmission({
      rawQuery: '!wiki 种 子',
      privacyMode: false,
      snapshot: runtime.getSnapshot(),
      resolveInstant: resolveNewtabInstantSearch
    })
    assert.equal(afterDelete.kind, 'navigate')
    if (afterDelete.kind === 'navigate') assert.match(afterDelete.url, /^https:\/\/zh\.wikipedia\.org\//)
    heldEvents.length = 0

    // Post-write verification read failure after set succeeds keeps navigation blocked without re-sending set
    const setsBeforePostFail = setCount
    emitEchoBeforeSetCallback = true
    const origGet = chrome.storage.local.get
    let postFailArmed = true
    let seenBaselineGet = false
    chrome.storage.local.get = ((keys: unknown, cb: (items: Record<string, unknown>) => void) => {
      if (postFailArmed && seenBaselineGet) {
        postFailArmed = false
        currentLastError = { message: 'post-read denied' }
        try { cb({}) } finally { currentLastError = undefined }
        return
      }
      if (postFailArmed) seenBaselineGet = true
      return origGet(keys as never, cb as never)
    }) as typeof chrome.storage.local.get
    const unverifiedRes = await commitCustomSearchBangUpsert({ key: 'wiki', label: 'PostFail', urlTemplate: origin + '/pf?q={q}' })
    chrome.storage.local.get = origGet
    assert.equal(unverifiedRes.ok, true)
    if (unverifiedRes.ok) assert.match(unverifiedRes.verificationError || '', /已保存.*待核对/)
    assert.equal(setCount, setsBeforePostFail + 1)
    assert.equal(runtime.getSnapshot().needsRevalidation, true)
    assert.equal(
      resolveManagedBangSubmission({
        rawQuery: '!wiki hello',
        privacyMode: false,
        snapshot: runtime.getSnapshot(),
        resolveInstant: resolveNewtabInstantSearch
      }).kind,
      'blocked'
    )
    const verifyAfterPostFail = runtime.beginLoad()
    runtime.commitLoad(verifyAfterPostFail, await loadCustomSearchBangsDetailed())
    assert.equal(runtime.getSnapshot().needsRevalidation, false)
    assert.equal(runtime.getSnapshot().records.find((r) => r.key === 'wiki')?.label, 'PostFail')
    assert.ok(getCount > 0)
    await commitCustomSearchBangDelete('wiki')
    failNextSet = true
    await assert.rejects(() => commitCustomSearchBangUpsert({ key: 'wiki', label: 'Fail', urlTemplate: origin + '/fail' }), /disk full/)
    assert.equal(runtime.getSnapshot().records.some((r) => r.key === 'wiki'), false)

    await commitCustomSearchBangUpsert({ key: 'wiki', label: 'Team A', urlTemplate: origin + '/a?q={q}' })
    const staleOutcome = deliverEvent([])
    assert.equal(staleOutcome.needsRevalidation, true)
    const blockedDuringReval = resolveManagedBangSubmission({
      rawQuery: '!wiki hello',
      privacyMode: false,
      snapshot: runtime.getSnapshot(),
      resolveInstant: resolveNewtabInstantSearch
    })
    assert.equal(blockedDuringReval.kind, 'blocked')
    const revalReq = runtime.beginLoad()
    runtime.commitLoad(revalReq, await loadCustomSearchBangsDetailed())
    const convergedA = resolveManagedBangSubmission({
      rawQuery: '!wiki hello',
      privacyMode: false,
      snapshot: runtime.getSnapshot(),
      resolveInstant: resolveNewtabInstantSearch
    })
    assert.equal(convergedA.kind, 'navigate')
    if (convergedA.kind === 'navigate') assert.equal(convergedA.url, origin + '/a?q=hello')

    await commitCustomSearchBangUpsert({ key: 'wiki', label: 'Team A2', urlTemplate: origin + '/a2?q={q}' })
    const teamB = record(origin + '/b?q={q}')
    backing[CUSTOM_BANGS_STORAGE_KEY] = [teamB]
    const newerOutcome = deliverEvent([teamB])
    assert.equal(newerOutcome.needsRevalidation, true)
    const revalReq2 = runtime.beginLoad()
    runtime.commitLoad(revalReq2, await loadCustomSearchBangsDetailed())
    const convergedB = resolveManagedBangSubmission({
      rawQuery: '!wiki hello',
      privacyMode: false,
      snapshot: runtime.getSnapshot(),
      resolveInstant: resolveNewtabInstantSearch
    })
    assert.equal(convergedB.kind, 'navigate')
    if (convergedB.kind === 'navigate') assert.equal(convergedB.url, origin + '/b?q=hello')
  } finally {
    unsub()
    Object.defineProperty(globalThis, 'chrome', { configurable: true, writable: true, value: previousChrome })
  }
})

test('in-lock handoff prevents a delayed outer lock promise from overwriting a newer lock holder', async () => {
  const previousChrome = globalThis.chrome
  const previousNavigator = globalThis.navigator
  const backing: Record<string, unknown> = { [CUSTOM_BANGS_STORAGE_KEY]: [] }
  let releaseOuterPromiseA: (() => void) | null = null
  let lockTail: Promise<void> = Promise.resolve()
  let requestNumber = 0

  const runtime = new CustomBangRuntimeStore()
  const epoch = bumpCustomBangSessionEpoch()
  runtime.startSession(epoch)
  const init = runtime.beginLoad()
  runtime.commitLoad(init, { ok: true, records: [] })

  const deliverEvent = (newValue: unknown) => {
    const obs = observeCustomBangsStorageChange(newValue)
    return runtime.acceptStorageChange(newValue, obs)
  }
  const unsub = subscribeCustomSearchBangCommits((notice) => {
    runtime.acceptLocalCommit(notice)
  })

  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      locks: {
        request: (_name: string, _opts: unknown, callback: () => Promise<unknown>) => {
          const index = ++requestNumber
          let resolveHolder!: () => void
          const previous = lockTail
          lockTail = new Promise<void>((resolve) => { resolveHolder = resolve })
          return previous.then(async () => {
            let result: unknown
            try {
              result = await callback()
            } finally {
              resolveHolder()
            }
            if (index === 1) {
              await new Promise<void>((resolve) => { releaseOuterPromiseA = resolve })
            }
            return result
          })
        }
      }
    }
  })
  Object.defineProperty(globalThis, 'chrome', {
    configurable: true,
    writable: true,
    value: {
      runtime: {},
      storage: {
        local: {
          get: (_keys: unknown, cb: (items: Record<string, unknown>) => void) => {
            cb({ [CUSTOM_BANGS_STORAGE_KEY]: structuredClone(backing[CUSTOM_BANGS_STORAGE_KEY]) })
          },
          set: (values: Record<string, unknown>, cb: () => void) => {
            backing[CUSTOM_BANGS_STORAGE_KEY] = structuredClone(values[CUSTOM_BANGS_STORAGE_KEY])
            cb()
          }
        }
      }
    }
  })

  try {
    const promiseA = commitCustomSearchBangUpsert({ key: 'wiki', label: 'Team A', urlTemplate: origin + '/a?q={q}' })
    // Wait until A has released the real storage lock while its outer lock promise is still paused
    while (!releaseOuterPromiseA) { await new Promise((r) => setTimeout(r, 0)) }
    // B acquires the same lock (simulated external writer) and writes an ambiguous !wiki
    const ambiguous = record(origin + '/search?q=fixed')
    await (globalThis.navigator.locks as unknown as { request: (n: string, o: unknown, cb: () => Promise<void>) => Promise<void> })
      .request('curator:local-storage-transaction', { mode: 'exclusive' }, async () => {
        backing[CUSTOM_BANGS_STORAGE_KEY] = [ambiguous]
        const outcome = deliverEvent([ambiguous])
        assert.equal(outcome.needsRevalidation, true)
      })
    const revalReq = runtime.beginLoad()
    runtime.commitLoad(revalReq, await loadCustomSearchBangsDetailed())
    assert.equal(
      resolveManagedBangSubmission({
        rawQuery: '!wiki check',
        privacyMode: false,
        snapshot: runtime.getSnapshot(),
        resolveInstant: resolveNewtabInstantSearch
      }).kind,
      'blocked'
    )
    // Now let A's outer promise resolve -> runtime MUST remain on B (blocked), never revert to Team A
    releaseOuterPromiseA!()
    await promiseA
    assert.deepEqual(runtime.getSnapshot().records, [ambiguous])
    const afterA = resolveManagedBangSubmission({
      rawQuery: '!wiki check',
      privacyMode: false,
      snapshot: runtime.getSnapshot(),
      resolveInstant: resolveNewtabInstantSearch
    })
    assert.equal(afterA.kind, 'blocked')
    if (afterA.kind === 'blocked') assert.equal(afterA.reason, 'ambiguous')
  } finally {
    unsub()
    Object.defineProperty(globalThis, 'chrome', { configurable: true, writable: true, value: previousChrome })
    Object.defineProperty(globalThis, 'navigator', { configurable: true, writable: true, value: previousNavigator })
  }
})

test('post-read intent check distinguishes superseded target from unrelated sibling edits without re-sending set', async () => {
  const previousChrome = globalThis.chrome
  let backing: CustomSearchBangRecord[] = []
  let setCount = 0
  let mutateBeforeSetCallback: (() => void) | null = null
  const runtime = new CustomBangRuntimeStore()
  const epoch = bumpCustomBangSessionEpoch()
  runtime.startSession(epoch)
  runtime.commitLoad(runtime.beginLoad(), { ok: true, records: [] })
  const deliverEvent = (newValue: unknown) => {
    const obs = observeCustomBangsStorageChange(newValue)
    return runtime.acceptStorageChange(newValue, obs)
  }
  const unsub = subscribeCustomSearchBangCommits((notice) => {
    runtime.acceptLocalCommit(notice)
  })

  Object.defineProperty(globalThis, 'chrome', {
    configurable: true,
    writable: true,
    value: {
      runtime: {},
      storage: {
        local: {
          get: (_keys: unknown, cb: (items: Record<string, unknown>) => void) => {
            cb({ [CUSTOM_BANGS_STORAGE_KEY]: structuredClone(backing) })
          },
          set: (values: Record<string, unknown>, cb: () => void) => {
            setCount += 1
            backing = structuredClone(values[CUSTOM_BANGS_STORAGE_KEY] as CustomSearchBangRecord[])
            const hook = mutateBeforeSetCallback
            mutateBeforeSetCallback = null
            hook?.()
            cb()
          }
        }
      }
    }
  })

  try {
    // Case 1: External writer clears table before set callback -> post-read sees [], runtime adopts [], upsert reports intentSuperseded
    mutateBeforeSetCallback = () => {
      backing = []
      deliverEvent([])
    }
    const clearedRes = await commitCustomSearchBangUpsert({ key: 'wiki', label: 'Team', urlTemplate: origin + '/t?q={q}' })
    assert.equal(clearedRes.ok, true)
    if (clearedRes.ok) {
      assert.equal(clearedRes.intentSuperseded, true)
      assert.match(clearedRes.verificationError || '', /未按本次设置生效/)
    }
    assert.equal(setCount, 1)
    assert.deepEqual(runtime.getSnapshot().records, [])
    assert.equal(runtime.getSnapshot().needsRevalidation, false)

    // Case 2: External writer changes same key label/template -> intentSuperseded, runtime adopts winner
    const winner = { key: 'wiki', label: 'OtherLabel', urlTemplate: origin + '/other?q={q}' }
    mutateBeforeSetCallback = () => {
      backing = [winner]
      deliverEvent([winner])
    }
    const overwrittenRes = await commitCustomSearchBangUpsert({ key: 'wiki', label: 'Team', urlTemplate: origin + '/t?q={q}' })
    assert.equal(overwrittenRes.ok, true)
    if (overwrittenRes.ok) assert.equal(overwrittenRes.intentSuperseded, true)
    assert.deepEqual(runtime.getSnapshot().records, [winner])

    // Case 3: External writer adds unrelated sibling -> intent STILL satisfied, sibling preserved
    const foreign = { key: 'foreign', label: 'Foreign', urlTemplate: origin + '/f?q={q}' }
    mutateBeforeSetCallback = () => {
      backing = [...backing, foreign]
      deliverEvent(backing)
    }
    const siblingRes = await commitCustomSearchBangUpsert({ key: 'wiki', label: 'Mine', urlTemplate: origin + '/m?q={q}' })
    assert.equal(siblingRes.ok, true)
    if (siblingRes.ok) {
      assert.equal(siblingRes.intentSuperseded, undefined)
      assert.equal(siblingRes.verificationError, undefined)
    }
    assert.deepEqual(runtime.getSnapshot().records.map((r) => r.key).sort(), ['foreign', 'wiki'])

    // Case 4: Delete superseded because external writer re-added !wiki -> reports intentSuperseded, runtime keeps !wiki
    const revived = { key: 'wiki', label: 'Revived', urlTemplate: origin + '/rev?q={q}' }
    mutateBeforeSetCallback = () => {
      backing = [foreign, revived]
      deliverEvent(backing)
    }
    const delSuperseded = await commitCustomSearchBangDelete('wiki')
    assert.equal(delSuperseded.intentSuperseded, true)
    assert.match(delSuperseded.verificationError || '', /未按本次设置生效/)
    assert.deepEqual(runtime.getSnapshot().records.map((r) => r.key).sort(), ['foreign', 'wiki'])
  } finally {
    unsub()
    Object.defineProperty(globalThis, 'chrome', { configurable: true, writable: true, value: previousChrome })
  }
})

test('dirty baseline during initial get triggers bounded reread to preserve concurrent sibling, aborts after 3 interrupts with zero sets', async () => {
  const previousChrome = globalThis.chrome
  const keep = { key: 'keep', label: 'Keep', urlTemplate: origin + '/keep?q={q}' }
  const foreign = { key: 'foreign', label: 'Foreign', urlTemplate: origin + '/foreign?q={q}' }
  let backing: CustomSearchBangRecord[] = [keep]
  let getCount = 0
  let setCount = 0
  let interruptRemaining = 1

  Object.defineProperty(globalThis, 'chrome', {
    configurable: true,
    writable: true,
    value: {
      runtime: {},
      storage: {
        local: {
          get: (_keys: unknown, cb: (items: Record<string, unknown>) => void) => {
            getCount += 1
            const snapshot = structuredClone(backing)
            if (interruptRemaining > 0) {
              interruptRemaining -= 1
              backing = [keep, foreign]
              observeCustomBangsStorageChange(backing)
            }
            cb({ [CUSTOM_BANGS_STORAGE_KEY]: snapshot })
          },
          set: (values: Record<string, unknown>, cb: () => void) => {
            setCount += 1
            backing = structuredClone(values[CUSTOM_BANGS_STORAGE_KEY] as CustomSearchBangRecord[])
            cb()
          }
        }
      }
    }
  })

  try {
    // One dirty baseline -> rereads once and writes [keep, foreign, wiki] in a single set
    const res = await commitCustomSearchBangUpsert({ key: 'wiki', label: 'Wiki', urlTemplate: origin + '/w?q={q}' })
    assert.equal(res.ok, true)
    assert.equal(getCount, 2)
    assert.equal(setCount, 1)
    assert.deepEqual(backing.map((r) => r.key).sort(), ['foreign', 'keep', 'wiki'])

    // Three consecutive interruptions -> aborts with zero additional sets
    interruptRemaining = 3
    const setsBefore = setCount
    const getsBefore = getCount
    await assert.rejects(
      () => commitCustomSearchBangDelete('wiki'),
      /并发更新/
    )
    assert.equal(getCount, getsBefore + 3)
    assert.equal(setCount, setsBefore)
  } finally {
    Object.defineProperty(globalThis, 'chrome', { configurable: true, writable: true, value: previousChrome })
  }
})

test('queued write captures originEpoch at enqueue time so session stop/start cancels unissued queued writes', async () => {
  const previousChrome = globalThis.chrome
  let backing: CustomSearchBangRecord[] = []
  let releaseFirstGet: (() => void) | null = null
  let setCount = 0
  const notices: Array<{ kind: string; originEpoch: number }> = []
  const runtime = new CustomBangRuntimeStore()
  const epoch5 = bumpCustomBangSessionEpoch()
  runtime.startSession(epoch5)
  runtime.commitLoad(runtime.beginLoad(), { ok: true, records: [] })
  const unsub = subscribeCustomSearchBangCommits((notice) => {
    notices.push({ kind: notice.kind, originEpoch: notice.originEpoch })
    runtime.acceptLocalCommit(notice)
  })

  Object.defineProperty(globalThis, 'chrome', {
    configurable: true,
    writable: true,
    value: {
      runtime: {},
      storage: {
        local: {
          get: (_keys: unknown, cb: (items: Record<string, unknown>) => void) => {
            const snapshot = structuredClone(backing)
            if (!releaseFirstGet) {
              releaseFirstGet = () => cb({ [CUSTOM_BANGS_STORAGE_KEY]: snapshot })
              return
            }
            cb({ [CUSTOM_BANGS_STORAGE_KEY]: snapshot })
          },
          set: (values: Record<string, unknown>, cb: () => void) => {
            setCount += 1
            backing = structuredClone(values[CUSTOM_BANGS_STORAGE_KEY] as CustomSearchBangRecord[])
            cb()
          }
        }
      }
    }
  })

  try {
    const firstWrite = commitCustomSearchBangUpsert({ key: 'first', label: 'First', urlTemplate: origin + '/1?q={q}' })
    while (!releaseFirstGet) { await new Promise((r) => setTimeout(r, 0)) }
    // Enqueue second write while still in session 5
    const secondWrite = commitCustomSearchBangUpsert({ key: 'second', label: 'Second', urlTemplate: origin + '/2?q={q}' })
    // Stop session 5 and start session 6 before either write issues set
    runtime.stopSession()
    const epoch6 = bumpCustomBangSessionEpoch()
    runtime.startSession(epoch6)
    releaseFirstGet!()
    await assert.rejects(firstWrite, /会话已切换/)
    await assert.rejects(secondWrite, /会话已切换/)
    assert.equal(setCount, 0)
    assert.deepEqual(notices, [])
    assert.equal(runtime.getSnapshot().trusted, false)
  } finally {
    unsub()
    Object.defineProperty(globalThis, 'chrome', { configurable: true, writable: true, value: previousChrome })
  }
})

test('pending form intent distinguishes verifying, read-error, superseded, and settled success without misreporting sibling edits', () => {
  const wiki = { key: 'wiki', label: '团队 Wiki', urlTemplate: origin + '/search?q={q}' }
  const foreign = { key: 'foreign', label: 'Foreign', urlTemplate: origin + '/f?q={q}' }
  const upsertIntent: PendingCustomBangIntent = {
    kind: 'upsert',
    key: wiki.key,
    label: wiki.label,
    urlTemplate: wiki.urlTemplate,
    overwritten: false,
    mountToken: 1,
    actionToken: 1,
    sessionEpoch: 1,
    draftRevision: 0
  }
  const deleteIntent: PendingCustomBangIntent = {
    kind: 'delete',
    key: wiki.key,
    mountToken: 1,
    actionToken: 2,
    sessionEpoch: 1,
    draftRevision: 0
  }

  // 1. Revalidating while B added foreign -> verifying (neutral), keeps draft, not superseded
  const verifyingUpsert = evaluateCustomBangIntentOutcome({
    intent: upsertIntent,
    records: [wiki],
    loaded: true,
    revalidating: true,
    loadError: '',
    unverified: true
  })
  assert.equal(verifyingUpsert.kind, 'verifying')
  assert.equal(verifyingUpsert.tone, 'neutral')
  assert.equal(verifyingUpsert.clearDraft, false)
  assert.equal(verifyingUpsert.terminal, false)
  assert.match(verifyingUpsert.text, /正在核对 !wiki 是否生效/)

  // 2. Revalidation read fails twice -> read-error (retryable, keeps draft & intent, never misreports superseded)
  const readError = evaluateCustomBangIntentOutcome({
    intent: upsertIntent,
    records: [wiki],
    loaded: true,
    revalidating: false,
    loadError: 'storage denied',
    unverified: true
  })
  assert.equal(readError.kind, 'read-error')
  assert.equal(readError.clearDraft, false)
  assert.equal(readError.terminal, false)
  assert.match(readError.text, /暂时无法核对 !wiki；可重试读取/)

  // 3. Revalidation succeeds with [wiki, foreign] -> terminal success, clears draft
  const settledUpsert = evaluateCustomBangIntentOutcome({
    intent: upsertIntent,
    records: [wiki, foreign],
    loaded: true,
    revalidating: false,
    loadError: '',
    unverified: false
  })
  assert.equal(settledUpsert.kind, 'success')
  assert.equal(settledUpsert.tone, 'success')
  assert.equal(settledUpsert.clearDraft, true)
  assert.equal(settledUpsert.terminal, true)
  assert.match(settledUpsert.text, /已添加 !wiki/)

  // 4. Delete mirror: verifying while revalidating, then settled success with [foreign], never clears unrelated draft
  const verifyingDel = evaluateCustomBangIntentOutcome({
    intent: deleteIntent,
    records: [wiki],
    loaded: true,
    revalidating: true,
    loadError: '',
    unverified: true
  })
  assert.equal(verifyingDel.kind, 'verifying')
  assert.equal(verifyingDel.terminal, false)
  const settledDel = evaluateCustomBangIntentOutcome({
    intent: deleteIntent,
    records: [foreign],
    loaded: true,
    revalidating: false,
    loadError: '',
    unverified: false
  })
  assert.equal(settledDel.kind, 'success')
  assert.equal(settledDel.clearDraft, false)
  assert.equal(settledDel.terminal, true)
  assert.match(settledDel.text, /已删除 !wiki/)

  // 5. Verified mismatch (target removed, label/template changed, or deleted key re-added) -> terminal superseded, keeps draft
  for (const drifted of [[], [foreign], [{ ...wiki, label: 'Changed' }], [{ ...wiki, urlTemplate: origin + '/other?q={q}' }]]) {
    const driftedOut = evaluateCustomBangIntentOutcome({
      intent: upsertIntent,
      records: drifted,
      loaded: true,
      revalidating: false,
      loadError: '',
      unverified: false
    })
    assert.equal(driftedOut.kind, 'superseded')
    assert.equal(driftedOut.clearDraft, false)
    assert.equal(driftedOut.terminal, true)
    assert.match(driftedOut.text, /核对时该规则已变化/)
  }
  const revivedDel = evaluateCustomBangIntentOutcome({
    intent: deleteIntent,
    records: [wiki, foreign],
    loaded: true,
    revalidating: false,
    loadError: '',
    unverified: false
  })
  assert.equal(revivedDel.kind, 'superseded')
  assert.equal(revivedDel.terminal, true)

  // 6. Terminal intentSuperseded takes priority even when verificationError is also present or table later matches
  const forcedSuperseded = evaluateCustomBangIntentOutcome({
    intent: upsertIntent,
    records: [wiki],
    loaded: true,
    revalidating: false,
    loadError: '',
    unverified: false,
    intentSuperseded: true,
    verificationError: '写入已提交，但该规则随后已变化，未按本次设置生效。'
  })
  assert.equal(forcedSuperseded.kind, 'superseded')
  assert.equal(forcedSuperseded.terminal, true)
  assert.equal(forcedSuperseded.clearDraft, false)

  // 7. Non-terminal verificationError without fresher trusted snapshot stays verifying, not superseded
  const stillVerifying = evaluateCustomBangIntentOutcome({
    intent: upsertIntent,
    records: [wiki],
    loaded: true,
    revalidating: false,
    loadError: '',
    unverified: false,
    verificationError: '已保存，生效规则待核对，请稍后重试。'
  })
  assert.equal(stillVerifying.kind, 'verifying')
  assert.equal(stillVerifying.terminal, false)
})

test('CustomBangRuntimeStore ignores stale loads, out-of-order refreshes, and stopped sessions; errors keep last trusted rules', () => {
  const store = new CustomBangRuntimeStore()
  store.startSession()
  const firstLoad = store.beginLoad()

  // Before any trusted snapshot, both built-in wiki and custom-only keys are blocked (never fall back to Wikipedia or web search)
  const loadingWiki = resolveManagedBangSubmission({
    rawQuery: '!wiki release notes',
    privacyMode: false,
    snapshot: store.getSnapshot(),
    resolveInstant: resolveNewtabInstantSearch
  })
  assert.equal(loadingWiki.kind, 'blocked')
  if (loadingWiki.kind === 'blocked') assert.equal(loadingWiki.reason, 'loading')

  const loadingCustomOnly = resolveManagedBangSubmission({
    rawQuery: '!teamdocs release notes',
    privacyMode: false,
    snapshot: store.getSnapshot(),
    resolveInstant: resolveNewtabInstantSearch
  })
  assert.equal(loadingCustomOnly.kind, 'blocked')
  if (loadingCustomOnly.kind === 'blocked') assert.equal(loadingCustomOnly.reason, 'loading')

  // Initial read failure keeps custom bangs untrusted and blocks !wiki & custom-only keys
  assert.equal(store.commitLoad(firstLoad, { ok: false, records: [], error: 'read denied' }), true)
  const errorWiki = resolveManagedBangSubmission({
    rawQuery: '!wiki release notes',
    privacyMode: false,
    snapshot: store.getSnapshot(),
    resolveInstant: resolveNewtabInstantSearch
  })
  assert.equal(errorWiki.kind, 'blocked')
  if (errorWiki.kind === 'blocked') assert.equal(errorWiki.reason, 'error')

  // Stale empty read started before an onChanged save must never overwrite the saved team rule
  const staleEmptyRead = store.beginLoad()
  const teamWiki = record(origin + '/search?q={q}#anchor')
  const changeOutcome = store.acceptStorageChange([teamWiki])
  assert.deepEqual(changeOutcome, { changed: true, needsRevalidation: true })
  assert.equal(store.commitLoad(staleEmptyRead, { ok: true, records: [] }), false)
  assert.equal(store.commitLoad(staleEmptyRead, { ok: false, records: [], error: 'late error' }), false)
  assert.equal(
    resolveManagedBangSubmission({
      rawQuery: '!wiki ' + words,
      privacyMode: false,
      snapshot: store.getSnapshot(),
      resolveInstant: resolveNewtabInstantSearch
    }).kind,
    'blocked'
  )
  const revalTeam = store.beginLoad()
  assert.equal(store.commitLoad(revalTeam, { ok: true, records: [teamWiki] }), true)
  const routedTeam = resolveManagedBangSubmission({
    rawQuery: '!wiki ' + words,
    privacyMode: false,
    snapshot: store.getSnapshot(),
    resolveInstant: resolveNewtabInstantSearch
  })
  assert.equal(routedTeam.kind, 'navigate')
  if (routedTeam.kind === 'navigate') {
    assert.equal(routedTeam.url, origin + '/search?q=' + encodeURIComponent(words) + '#anchor')
  }

  // Out-of-order refreshes: newer refresh wins, older refresh cannot overwrite it
  const olderRefresh = store.beginLoad()
  const newerRefresh = store.beginLoad()
  const ambiguousWiki = record(origin + '/search?q=preset#anchor')
  assert.equal(store.commitLoad(newerRefresh, { ok: true, records: [ambiguousWiki] }), true)
  assert.equal(store.commitLoad(olderRefresh, { ok: true, records: [] }), false)

  // Subsequent refresh failure keeps the last trusted ambiguous override instead of falling back to Wikipedia
  const failedRefresh = store.beginLoad()
  assert.equal(store.commitLoad(failedRefresh, { ok: false, records: [], error: 'transient failure' }), true)
  assert.equal(store.getSnapshot().trusted, true)
  assert.equal(store.getSnapshot().needsRevalidation, false)
  const stillBlocked = resolveManagedBangSubmission({
    rawQuery: '!wiki release notes',
    privacyMode: false,
    snapshot: store.getSnapshot(),
    resolveInstant: resolveNewtabInstantSearch
  })
  assert.equal(stillBlocked.kind, 'blocked')
  if (stillBlocked.kind === 'blocked') assert.equal(stillBlocked.reason, 'ambiguous')

  // Explicit storage deletion (undefined) clears override so !wiki returns to built-in Wikipedia
  const staleNonEmpty = store.beginLoad()
  const delOutcome = store.acceptStorageChange(undefined)
  assert.deepEqual(delOutcome, { changed: true, needsRevalidation: true })
  assert.equal(store.commitLoad(staleNonEmpty, { ok: true, records: [teamWiki] }), false)
  const revalEmpty = store.beginLoad()
  assert.equal(store.commitLoad(revalEmpty, { ok: true, records: [] }), true)
  const builtinWiki = resolveManagedBangSubmission({
    rawQuery: '!wiki release notes',
    privacyMode: false,
    snapshot: store.getSnapshot(),
    resolveInstant: resolveNewtabInstantSearch
  })
  assert.equal(builtinWiki.kind, 'navigate')
  if (builtinWiki.kind === 'navigate') {
    assert.match(builtinWiki.url, /^https:\/\/zh\.wikipedia\.org\//)
  }

  // Stop/restart session drops previous session callbacks and resets trusted state
  const beforeStop = store.beginLoad()
  store.stopSession()
  store.startSession()
  assert.equal(store.getSnapshot().trusted, false)
  assert.equal(store.commitLoad(beforeStop, { ok: true, records: [teamWiki] }), false)

  // Privacy mode isolates custom bangs intentionally and uses built-ins even before custom load completes
  const privacyWiki = resolveManagedBangSubmission({
    rawQuery: '!wiki release notes',
    privacyMode: true,
    snapshot: store.getSnapshot(),
    resolveInstant: resolveNewtabInstantSearch
  })
  assert.equal(privacyWiki.kind, 'navigate')
  if (privacyWiki.kind === 'navigate') {
    assert.match(privacyWiki.url, /^https:\/\/zh\.wikipedia\.org\//)
  }

  // Module load failure blocks a bang instead of falling through to web search
  const readyEmpty = store.beginLoad()
  store.commitLoad(readyEmpty, { ok: true, records: [] })
  const moduleFail = resolveManagedBangSubmission({
    rawQuery: '!wiki release notes',
    privacyMode: false,
    snapshot: store.getSnapshot(),
    moduleLoadFailed: true
  })
  assert.equal(moduleFail.kind, 'blocked')
  if (moduleFail.kind === 'blocked') assert.equal(moduleFail.reason, 'module-error')

  // Unmatched key on a trusted snapshot falls through cleanly
  const unmatched = resolveManagedBangSubmission({
    rawQuery: '!notabuildin release notes',
    privacyMode: false,
    snapshot: store.getSnapshot(),
    resolveInstant: resolveNewtabInstantSearch
  })
  assert.equal(unmatched.kind, 'unmatched')
})

test('existing explicit templates, including legacy hash and duplicate-q placements, stay verbatim', () => {
  for (const placement of ['/find/{q}?q=fixed#z', '/search#/?term={q}', '/search?lang=zh#results&q={q}', '/search?q=&q={q}', '/{q}#second={q}']) {
    const original = record(origin + placement)
    const saved = upsertCustomSearchBangRecord([original], record(origin + '/other', 'other'))
    assert.ok(saved.ok)
    assert.deepEqual(removeCustomSearchBangRecord(saved.records, 'other'), [original])
    assert.deepEqual(normalizeNewTabBackup({ customBangs: [original] }).customBangs, [original])
    assert.equal(toNewtabSearchBangs([original])[0].buildUrl(words), original.urlTemplate.replaceAll('{q}', encodeURIComponent(words)))
  }
})

test('an imported ambiguous rule is preserved for repair without dispatching keywords to a guessed or built-in destination', () => {
  const original = record(origin + '/search?q=fixed#old')
  assert.deepEqual(normalizeCustomSearchBangRecords([original]), [original])
  assert.deepEqual(normalizeNewTabBackup({ customBangs: [original] }).customBangs, [original])
  const saved = upsertCustomSearchBangRecord([original], record(origin + '/other', 'other'))
  assert.ok(saved.ok); assert.deepEqual(removeCustomSearchBangRecord(saved.records, 'other'), [original])
  const [item] = resolveNewtabInstantSearch('!wiki ' + words, toNewtabSearchBangs(saved.records))
  assert.ok(item?.kind === 'bang'); assert.equal(item.url, ''); assert.match(item.title + item.meta, /\{q\}/)
  const corrected = record(origin + '/search?q={q}#old'), repaired = upsertCustomSearchBangRecord(saved.records, corrected)
  assert.ok(repaired.ok && repaired.overwritten); assert.deepEqual(repaired.records[0], corrected)
  assert.deepEqual(new URL(toNewtabSearchBangs(repaired.records)[0].buildUrl(words)).searchParams.getAll('q'), [words])
})

test('normalizeCustomSearchBangRecords validates URLs, deduplicates keys, and appends {q}', () => {
  const records = normalizeCustomSearchBangRecords([
    { key: '!Docs', label: '内部文档', urlTemplate: 'https://docs.example.com/search?text={q}' },
    { key: 'docs', label: '重复键', urlTemplate: 'https://dup.example.com/?q={q}' },
    { key: 'jira', label: 'Jira', urlTemplate: 'https://jira.example.com/browse' },
    { key: 'bad', label: 'XSS', urlTemplate: 'javascript:alert(1)' },
    { key: 'invalid key!', label: 'Bad Key', urlTemplate: 'https://example.com/?q={q}' }
  ])

  assert.equal(records.length, 2)
  assert.equal(records[0]?.key, 'docs')
  assert.equal(records[0]?.urlTemplate, 'https://docs.example.com/search?text={q}')
  assert.equal(records[1]?.key, 'jira')
  assert.equal(records[1]?.urlTemplate, 'https://jira.example.com/browse?q={q}')
})

test('resolveNewtabInstantSearch integrates custom bangs and overrides built-in keys cleanly', () => {
  const customBangs = toNewtabSearchBangs([
    { key: 'docs', label: '团队文档', urlTemplate: 'https://docs.example.com/search?q={q}' },
    { key: 'gh', label: '内网 Git', urlTemplate: 'https://git.internal.local/search?q={q}' }
  ])

  const customMatch = resolveNewtabInstantSearch('!docs release notes', customBangs)
  assert.equal(customMatch.length, 1)
  assert.equal(customMatch[0]?.kind, 'bang')
  if (customMatch[0]?.kind === 'bang') {
    assert.equal(customMatch[0].url, 'https://docs.example.com/search?q=release%20notes')
    assert.equal(customMatch[0].title, '在 团队文档 搜索 “release notes”')
  }

  const overrideMatch = resolveNewtabInstantSearch('!gh curator', customBangs)
  assert.equal(overrideMatch.length, 1)
  if (overrideMatch[0]?.kind === 'bang') {
    assert.equal(overrideMatch[0].url, 'https://git.internal.local/search?q=curator')
  }
})
