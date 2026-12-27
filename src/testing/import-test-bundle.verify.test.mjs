import assert from 'node:assert/strict'
import test from 'node:test'
import { importTestBundle } from './import-test-bundle.mjs'

test('bundled test failures keep the message and location without dumping the module', async () => {
  const bundle = await importTestBundle(
    'export function fail() { throw new Error("expected failure") }',
    'example.test.mjs'
  )
  assert.throws(bundle.fail, (error) => {
    assert.equal(error.message, 'expected failure')
    assert.ok(!error.stack.includes('data:text/javascript;base64,'))
    assert.match(error.stack, /example\.test\.mjs\.bundle\.js:1:\d+/)
    return true
  })
})
