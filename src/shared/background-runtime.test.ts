import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { BackgroundRuntimeError, createBackgroundReadyCheck } from './background-runtime.js'

test('concurrent readers share a check against the installed worker', async () => {
  let requests = 0
  const ready = createBackgroundReadyCheck('new-build', async () => {
    requests++
    return { ok: true, result: { buildId: 'new-build' } }
  })
  await Promise.all([ready(), ready(), ready()])
  await ready()
  assert.equal(requests, 1)
})

test('a different background build rejects before the caller can mutate data', async () => {
  const ready = createBackgroundReadyCheck('new-build', async () => ({ ok: true, result: { buildId: 'old-build' } }))
  let mutations = 0
  await assert.rejects(async () => { await ready(); mutations++ }, (error: unknown) => {
    assert.ok(error instanceof BackgroundRuntimeError)
    assert.equal(error.code, 'background-outdated')
    return true
  })
  assert.equal(mutations, 0)
})

test('a missing legacy response and a closed port can both recover on an explicit retry', async () => {
  for (const fail of [async () => undefined, async () => { throw new Error('The message port closed') }]) {
    let requests = 0
    const ready = createBackgroundReadyCheck('build', () => ++requests === 1
      ? fail()
      : Promise.resolve({ ok: true, result: { buildId: 'build' } }))
    await assert.rejects(ready, (error: unknown) => error instanceof BackgroundRuntimeError && error.code === 'background-unavailable')
    await ready()
    assert.equal(requests, 2)
  }
})

test('a hung worker has a bounded wait and does not poison a later check', async () => {
  let requests = 0
  const ready = createBackgroundReadyCheck('build', () => ++requests === 1
    ? new Promise(() => {})
    : Promise.resolve({ ok: true, result: { buildId: 'build' } }), 10)
  await assert.rejects(ready, BackgroundRuntimeError)
  await ready()
})

test('outdated or unavailable background checks never reload the extension page', async () => {
  const descriptors = ['window', 'document', 'sessionStorage'].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const)
  let reloads = 0
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: { location: { reload: () => { reloads++ } } }
  })
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: { documentElement: { dataset: { curatorSurface: 'popup' } } }
  })
  try {
    const outdated = createBackgroundReadyCheck('new-build', async () => ({ ok: true, result: { buildId: 'old-build' } }))
    const unavailable = createBackgroundReadyCheck('new-build', async () => { throw new Error('The message port closed') })

    for (let attempt = 0; attempt < 3; attempt++) {
      await assert.rejects(outdated, (error: unknown) => error instanceof BackgroundRuntimeError && error.code === 'background-outdated')
      await assert.rejects(unavailable, (error: unknown) => error instanceof BackgroundRuntimeError && error.code === 'background-unavailable')
    }
    assert.equal(reloads, 0)

    for (const file of [
      'src/shared/background-runtime.ts',
      'src/shared/messages.ts',
      'src/shared/sync/sync-messages.ts'
    ]) {
      const source = readFileSync(file, 'utf8')
      assert.doesNotMatch(source, /\blocation\.reload\s*\(/, `${file} must never auto-reload extension pages`)
    }
  } finally {
    for (const [key, descriptor] of descriptors) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
    }
  }
})
