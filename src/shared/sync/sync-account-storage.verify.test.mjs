/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */
import assert from 'node:assert/strict'
import { createCipheriv, createHash } from 'node:crypto'
import { test } from 'node:test'
import { createChromeStorage, loadEngineModules, withGlobals } from '../../vendor/floccus/curator/test-support.mjs'

const { BrowserAccountStorage } = await loadEngineModules(
  "export { default as BrowserAccountStorage } from '../src/lib/browser/BrowserAccountStorage'"
)
const ENTRY = 'curatorSync:accounts'
const KEY = 'synthetic-account-key'
const sample = { type: 'webdav', username: 'sample-user', password: 'sample-password', passphrase: 'sample-passphrase' }

const withStorage = run => {
  const stored = {}
  return withGlobals({ chrome: { storage: createChromeStorage(stored) } }, () =>
    run(new BrowserAccountStorage('sample'), () => JSON.parse(stored[ENTRY]).sample, data => { stored[ENTRY] = JSON.stringify({ sample: data }) }))
}

test('an account key encrypts both secrets before anything is stored', () => withStorage(async (storage, raw) => {
  const data = structuredClone(sample)
  await storage.setAccountData(data, KEY)
  assert.deepEqual(data, sample, 'the caller keeps its own values')
  assert.doesNotMatch(JSON.stringify(raw()), /sample-pass/)
  assert.equal(raw().username, sample.username)
  assert.deepEqual(await storage.getAccountData(KEY), sample)
  await assert.rejects(storage.getAccountData('another-key'))
}))

test('an account key works without a file passphrase', () => withStorage(async (storage, raw) => {
  const { passphrase: _passphrase, ...data } = sample
  await storage.setAccountData(data, KEY)
  assert.equal('passphrase' in raw(), false)
  assert.deepEqual(await storage.getAccountData(KEY), data)
}))

test('a password from the first encryption format is still read, and saved in the current one', () => withStorage(async (storage, raw, seed) => {
  const iv = Buffer.from([58, 14, 9, 204, 174, 93, 77, 98, 12, 248, 11, 160, 143, 24, 119, 20])
  const cipher = createCipheriv('aes-256-cbc', createHash('sha256').update(KEY).digest(), iv)
  const password = Buffer.concat([cipher.update(sample.password), cipher.final()]).toString('hex')
  seed({ type: 'webdav', username: sample.username, password, iv: [1, 2, 3] })
  const data = await storage.getAccountData(KEY)
  assert.deepEqual(data, { type: 'webdav', username: sample.username, password: sample.password })
  await storage.setAccountData({ ...data, iv: [1, 2, 3] }, KEY)
  assert.equal('iv' in raw(), false)
  assert.doesNotMatch(raw().password, /sample-password/)
  assert.deepEqual(await storage.getAccountData(KEY), data)
}))

test('without a key a profile is stored as given', () => withStorage(async (storage, raw) => {
  for (const key of [null, undefined, '']) {
    await storage.setAccountData(sample, key)
    assert.deepEqual(raw(), sample)
    assert.deepEqual(await storage.getAccountData(key), sample)
  }
}))
