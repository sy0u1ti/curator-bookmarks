/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as originalParallel from 'async-parallel'
import * as originalBase64 from 'js-base64'
import OriginalQueue from 'p-queue'
import { loadEngineModules } from './test-support.mjs'

const shims = await loadEngineModules(`
  export * as parallel from 'async-parallel'
  export * as base64 from 'js-base64'
  export { default as Queue } from 'p-queue'
`)

test('the base64 shim matches js-base64, including invalid and URL-safe input', () => {
  const bytes = Uint8Array.from({ length: 10_000 }, (_, index) => (index * 31) % 256)
  for (const length of [0, 1, 2, 3, 4095, 4096, 4097, 10_000]) {
    const part = bytes.subarray(0, length)
    const encoded = originalBase64.fromUint8Array(part)
    assert.equal(shims.base64.fromUint8Array(part), encoded)
    assert.deepEqual(shims.base64.toUint8Array(encoded), part)
    assert.deepEqual(shims.base64.toUint8Array(originalBase64.fromUint8Array(part, true)), part)
  }
  for (const text of ['', 'bob:s3cret', '用户:密码📚']) {
    assert.equal(shims.base64.Base64.encode(text), originalBase64.Base64.encode(text))
  }
  for (const text of ['<?xml version="1.0"?>', 'QUJD\nREVG', '====', '{"a":1}', 'A']) {
    const outcome = decode => { try { return [...decode(text)] } catch { return 'threw' } }
    assert.deepEqual(outcome(shims.base64.toUint8Array), outcome(originalBase64.toUint8Array), text)
  }
})

test('the bundled parallel library matches async-parallel in order, concurrency and failures', async () => {
  const run = async (library, method, concurrency, failing) => {
    let active = 0, maximum = 0
    const started = []
    const outcome = await library[method]([5, 1, 4, 2, 3, 0], async (value, index) => {
      started.push(value)
      maximum = Math.max(maximum, ++active)
      for (let tick = 0; tick < value; tick++) await new Promise(resolve => setImmediate(resolve))
      active--
      if (failing.includes(value)) throw new Error('failed ' + value)
      return method === 'map' ? [value, index] : undefined
    }, concurrency).then(value => ({ value }), error => ({ errors: error.list.map(item => item.message).sort() }))
    return { ...outcome, started, maximum }
  }
  for (const method of ['each', 'map']) {
    for (const concurrency of [undefined, 1, 2, 5]) {
      for (const failing of [[], [1], [1, 4, 5]]) {
        assert.deepEqual(
          await run(shims.parallel, method, concurrency, failing),
          await run(originalParallel, method, concurrency, failing),
          `${method} ${concurrency} ${failing}`
        )
      }
    }
    assert.deepEqual(await shims.parallel[method]([], () => assert.fail()), await originalParallel[method]([], () => assert.fail()))
  }
})

test('the bundled parallel library matches async-parallel when an item fails at once', async () => {
  const run = async (library, method, items, concurrency, action) => {
    const calls = []
    const outcome = await library[method](items, (...args) => {
      calls.push(structuredClone(args))
      return action(args[0])
    }, concurrency).then(value => ({ value }), error => ({ list: error.list, message: error.message }))
    return { ...outcome, calls }
  }
  const failing = (values, thrown) => value => { if (values.includes(value)) throw thrown; return value }
  const range = [0, 1, 2, 3, 4, 5, 6]
  for (const method of ['each', 'map']) {
    for (const concurrency of [undefined, 1, 2, 5]) {
      for (const [values, thrown] of [[[], null], [[0], false], [[0], 0], [[0, 1], undefined], [[3], 'text'], [range, null]]) {
        const sync = failing(values, thrown)
        for (const action of [sync, async value => sync(value)]) {
          assert.deepEqual(
            await run(shims.parallel, method, range, concurrency, action),
            await run(originalParallel, method, range, concurrency, action),
            `${method} ${concurrency} ${values}`
          )
        }
      }
    }
  }
})

test('the queue shim matches p-queue in order, concurrency, failures and clearing', async () => {
  const run = async Queue => {
    const queue = new Queue({ concurrency: 2 })
    const log = []
    let active = 0
    const task = value => queue.add(async () => {
      log.push(`start ${value} ${++active}`)
      for (let tick = 0; tick < value; tick++) await new Promise(resolve => setImmediate(resolve))
      active--
      if (value === 2) throw new Error('failed')
      return value
    }).then(result => log.push(`done ${result}`), error => log.push(error.message))
    await Promise.all([3, 2, 1, 4].map(task))
    assert.equal(await queue.add(() => 'sync'), 'sync')
    await assert.rejects(queue.add(() => { throw new Error('sync failure') }), /sync failure/)
    const running = [task(3), task(3)]
    let dropped = 'pending'
    void queue.add(() => 'dropped').then(() => { dropped = 'settled' })
    queue.clear()
    await Promise.all(running)
    await task(1)
    return { log, dropped }
  }
  assert.deepEqual(await run(shims.Queue), await run(OriginalQueue))
})
