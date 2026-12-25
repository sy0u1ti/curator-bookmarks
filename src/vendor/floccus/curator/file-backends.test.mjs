/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createChromeStorage, loadEngineModules, withGlobals } from './test-support.mjs'

const engine = await loadEngineModules(`
  export { default as WebDav } from '../src/lib/adapters/WebDav'
  export { default as S3 } from '../src/lib/adapters/S3'
  export { default as Git } from '../src/lib/adapters/Git'
  export { default as GoogleDrive } from '../src/lib/adapters/GoogleDrive'
  export { default as Dropbox } from '../src/lib/adapters/Dropbox'
  export { default as Crypto } from '../src/lib/Crypto'
  export { Bookmark, Folder, ItemLocation } from '../src/lib/Tree'
`)
const { Bookmark, Crypto, ItemLocation } = engine

const xbel = body => `<?xml version="1.0" encoding="UTF-8"?>\n<xbel version="1.0">\n<!--- highestId :20: for Floccus bookmark sync browser extension -->\n${body}\n</xbel>`
const FILE = xbel(`<bookmark href="https://outside.test/" id="1"><title>Outside</title></bookmark>
<folder id="2"><title>工作</title>
  <bookmark href="https://sibling.test/" id="3"><title>Sibling</title></bookmark>
  <folder id="4"><title>文档</title><bookmark href="https://inside.test/" id="5"><title>Inside</title></bookmark></folder>
</folder>`)

async function encrypt(text, passphrase = 'secret') {
  const salt = Crypto.bufferToHexstr(Crypto.getRandomBytes(64))
  return JSON.stringify({ ciphertext: await Crypto.encryptAES(passphrase, text, salt), salt })
}
async function decrypt(text, passphrase = 'secret') {
  const { ciphertext, salt } = JSON.parse(text)
  return Crypto.decryptAES(passphrase, ciphertext, salt)
}

/** One in-memory object store that speaks enough WebDAV and S3, optionally behind a compressing proxy */
async function withFileServer(files, run, { weakEtags = false } = {}) {
  const requests = []
  let revision = 1
  const etags = new Map(Object.keys(files).map(key => [key, `"${revision}"`]))
  const fetch = async (address, init = {}) => {
    const { pathname } = new URL(address)
    const key = decodeURIComponent(pathname)
    const method = init.method || 'GET'
    const headers = new Headers(init.headers)
    requests.push({ method, key, headers })
    const reply = (status, body = null, extra = {}) => new Response(body, { status, headers: extra })
    if (method === 'PUT') {
      const expected = headers.get('if-match')
      if (expected && expected !== etags.get(key)) return reply(412)
      if (headers.get('if-none-match') === '*' && key in files) return reply(412)
      files[key] = String(init.body)
      etags.set(key, `"${++revision}"`)
      return reply(201, null, { etag: etags.get(key) })
    }
    if (method === 'DELETE') {
      delete files[key]
      return reply(204)
    }
    if (method === 'MOVE') {
      files[decodeURIComponent(new URL(headers.get('destination')).pathname)] = files[key]
      delete files[key]
      return reply(201)
    }
    if (!(key in files)) return reply(404)
    if (method === 'PROPFIND') {
      const size = new TextEncoder().encode(files[key]).length
      return reply(207, `<d:multistatus xmlns:d="DAV:"><d:getcontentlength>${size}</d:getcontentlength></d:multistatus>`)
    }
    return reply(200, method === 'HEAD' ? null : files[key], {
      etag: (weakEtags ? 'W/' : '') + etags.get(key),
      'content-length': String(new TextEncoder().encode(files[key]).length),
      'content-type': files[key].startsWith('{') ? 'application/json' : 'application/xml',
    })
  }
  const chrome = { permissions: { contains: async () => true }, storage: createChromeStorage() }
  return withGlobals({ fetch, chrome }, () => run({ files, requests }))
}

const DAV_PATH = '/dav/bookmarks.xbel'
const S3_PATH = '/bucket/bookmarks.xbel'
const webdav = settings => new engine.WebDav({
  ...engine.WebDav.getDefaultValues(), url: 'https://dav.test/dav/', ...settings,
})
const s3 = settings => new engine.S3({
  ...engine.S3.getDefaultValues(), url: 'https://s3.test/', bucket: 'bucket', region: 'us-east-1', pathStyle: true,
  username: 'key', password: 'secret-key', ...settings,
})
const hashing = adapter => {
  adapter.setHashSettings({ preserveOrder: false, hashFn: 'sha256', syncTags: false })
  return adapter
}
async function edit(adapter, change = async () => {}) {
  try {
    await hashing(adapter).onSyncStart()
    await change(adapter)
  } catch (error) {
    await adapter.onSyncFail()
    throw error
  }
  await adapter.onSyncComplete()
}
const addBookmark = title => async adapter => {
  const root = await adapter.getBookmarksTree()
  await adapter.createBookmark(new Bookmark({ parentId: root.id, title, url: `https://${title}.test/`, location: ItemLocation.SERVER }))
}

for (const [name, create, path] of [['WebDAV', webdav, DAV_PATH], ['S3', s3, S3_PATH]]) {
  test(`${name}: a plaintext file is migrated once, then refused as a downgrade (E062)`, () =>
    withFileServer({ [path]: FILE }, async ({ files }) => {
      const migrating = create({ passphrase: 'secret' })
      await edit(migrating)
      assert.match(await decrypt(files[path]), /https:\/\/inside\.test\//, 'the unchanged file must still be rewritten encrypted')
      const e2eeFile = migrating.getConfirmedEncryptedFile()
      assert.ok(e2eeFile)

      const encrypted = files[path]
      await edit(create({ passphrase: 'secret', e2eeFile }))
      assert.equal(files[path], encrypted, 'an unchanged encrypted file must not be rewritten')

      files[path] = FILE
      await assert.rejects(edit(create({ passphrase: 'secret', e2eeFile })), { code: 62 })
      assert.equal(files[path], FILE)
      await edit(create({ passphrase: '', e2eeFile }))
      files[path] = await encrypt(FILE, 'other')
      await assert.rejects(edit(create({ passphrase: 'secret', e2eeFile })), { code: 30 })
    }))

  test(`${name}: syncing one folder of the file leaves the rest untouched and creates a missing path`, () =>
    withFileServer({ [path]: FILE }, async ({ files }) => {
      const adapter = create({ bookmark_file_folder: '/工作/文档' })
      await edit(adapter, async current => {
        const tree = await current.getBookmarksTree()
        assert.deepEqual(tree.children.map(item => item.title), ['Inside'])
        await addBookmark('added')(current)
      })
      const whole = create()
      await hashing(whole).onSyncStart()
      const tree = await whole.getBookmarksTree()
      await whole.onSyncComplete()
      const work = tree.children.find(item => item.title === '工作')
      assert.deepEqual(tree.children.map(item => item.title), ['Outside', '工作'])
      assert.deepEqual(work.children.map(item => item.title), ['Sibling', '文档'])
      assert.deepEqual(work.children[1].children.map(item => item.title), ['Inside', 'added'])
      assert.equal(work.children[1].id, 4, 'the folder must keep its id')

      await edit(create({ bookmark_file_folder: '/工作/新建' }))
      assert.match(files[path], /<title>新建<\/title>/)
      const written = files[path]
      await edit(create({ bookmark_file_folder: '/工作/新建' }))
      assert.equal(files[path], written)
      for (const folder of ['', '/']) {
        const all = create({ bookmark_file_folder: folder })
        await hashing(all).onSyncStart()
        assert.equal((await all.getBookmarksTree()).children.length, 2)
        await all.onSyncComplete()
      }
    }))
}

const outsideFile = highest => `<?xml version="1.0" encoding="UTF-8"?>\n<xbel version="1.0">\n${highest}
<folder id="1"><title>Other</title><bookmark href="https://original.test/" id="2"><title>Original</title></bookmark></folder>\n</xbel>`
const highestId = value => `<!--- highestId :${value}: for Floccus bookmark sync browser extension -->`
const collect = (item, visit) => { visit(item); for (const child of item.children || []) collect(child, visit) }

for (const [name, create, path] of [['WebDAV', webdav, DAV_PATH], ['S3', s3, S3_PATH]]) {
  for (const [kind, comment] of [['a missing', ''], ['a zero', highestId(0)], ['an outdated', highestId(1)]]) {
    test(`${name}: ${kind} highestId never makes a new folder collide with one outside the synced folder`, () =>
      withFileServer({ [path]: outsideFile(comment) }, async ({ files }) => {
        await edit(create({ bookmark_file_folder: '/Personal' }), addBookmark('added'))
        const whole = create()
        await hashing(whole).onSyncStart()
        const tree = await whole.getBookmarksTree()
        await whole.onSyncComplete()
        assert.deepEqual(tree.children.map(item => [item.title, item.children.map(child => child.title)]), [
          ['Other', ['Original']], ['Personal', ['added']],
        ])
        const ids = []
        collect(tree, item => ids.push(String(item.id)))
        assert.equal(new Set(ids).size, ids.length, `duplicate ids: ${ids}`)
        assert.ok(Number(files[path].match(/highestId :(\d+):/)[1]) >= 4)

        files[path] = outsideFile(comment)
        await edit(create(), addBookmark('whole'))
        const written = [...files[path].matchAll(/ id="(-?\d+)"/g)].map(match => match[1])
        assert.equal(new Set(written).size, written.length, 'syncing the whole file must not reuse an id either')
      }))
  }

  test(`${name}: a file that already repeats an id only changes in the synced folder`, () =>
    withFileServer({ [path]: xbel(`<folder id="1"><title>Other</title><bookmark href="https://original.test/" id="2"><title>Original</title></bookmark></folder>
<folder id="1"><title>Personal</title><folder id="3"><title>Inner</title></folder></folder>`) }, async ({ files }) => {
      await edit(create({ bookmark_file_folder: '/Personal' }), addBookmark('added'))
      assert.equal(files[path].split('https://original.test/').length, 2)
      assert.equal(files[path].split('https://added.test/').length, 2)
      assert.match(files[path], /<title>Other<\/title>\s*<bookmark href="https:\/\/original/)
    }))
}

const MAX_ID = Number.MAX_SAFE_INTEGER
const fileWithOriginal = (id, highest) => outsideFile(highest === undefined ? '' : highestId(highest)).replace(' id="2"', ` id="${id}"`)
const addBookmarkTo = parentId => adapter => adapter.createBookmark(
  new Bookmark({ parentId, title: 'x', url: 'https://x.test/', location: ItemLocation.SERVER })
)
const childTitles = adapter => {
  const titles = []
  collect(adapter.bookmarksCache, item => titles.push(item.title))
  return titles.slice(1)
}
const newFolder = (parentId, titles) => new engine.Folder({
  id: 'new', parentId, title: 'Imported', location: ItemLocation.SERVER,
  children: titles.map((title, id) => new Bookmark({ id, parentId: 'new', title, url: `https://${title}.test/`, location: ItemLocation.SERVER })),
})

for (const [name, create, path] of [['WebDAV', webdav, DAV_PATH], ['S3', s3, S3_PATH]]) {
  const refuses = async (file, settings, change, files) => {
    files[path] = file
    const adapter = create(settings)
    await assert.rejects(edit(adapter, change), { code: 47, message: /highest possible id/ })
    assert.equal(files[path], file, 'the file must stay byte for byte as it was')
    assert.deepEqual(Object.keys(files), [path], 'the lock must be released')
    return adapter
  }

  test(`${name}: nothing is written once the file has used up the ids`, () => withFileServer({ [path]: FILE }, async ({ files }) => {
    for (const [id, highest] of [
      [MAX_ID], [MAX_ID, 0], [MAX_ID, 7], [2, MAX_ID], [2, '9007199254740992'], [2, '9'.repeat(400)],
      ['9007199254740993'], ['99999999999999999999', 7],
    ]) {
      const file = fileWithOriginal(id, highest)
      const whole = await refuses(file, {}, addBookmark('added'), files)
      assert.deepEqual(childTitles(whole), ['Other', 'Original'])
      await refuses(file, { bookmark_file_folder: '/Personal' }, addBookmark('added'), files)
      const inside = await refuses(file, { bookmark_file_folder: '/Other' }, async adapter => {
        await adapter.createFolder(newFolder(adapter.bookmarksCache.id, []))
      }, files)
      assert.deepEqual(childTitles(inside), ['Original'])

      const renamed = create()
      await edit(renamed, async adapter => {
        const [other] = (await adapter.getBookmarksTree()).children
        await adapter.updateFolder(new engine.Folder({ id: other.id, parentId: other.parentId, title: 'Renamed', location: ItemLocation.SERVER }))
      })
      assert.match(files[path], /<title>Renamed<\/title>/, 'changes that need no new id still work')
    }
  }))

  test(`${name}: the last id is handed out exactly once`, () => withFileServer({ [path]: FILE }, async ({ files }) => {
    const file = fileWithOriginal(MAX_ID - 1)
    files[path] = file
    await edit(create(), addBookmark('last'))
    assert.match(files[path], new RegExp(`href="https://last\\.test/" id="${MAX_ID}"`))
    assert.match(files[path], new RegExp(`highestId :${MAX_ID}:`))
    await refuses(files[path], {}, addBookmark('more'), files)

    const twice = await refuses(file, {}, async adapter => {
      await addBookmark('first')(adapter)
      await addBookmark('second')(adapter)
    }, files)
    assert.deepEqual(childTitles(twice), ['Other', 'Original', 'first'])

    const nested = create({ bookmark_file_folder: '/A/B' })
    const tree = nested.bookmarksCache
    files[path] = file
    await assert.rejects(edit(nested), { code: 47 })
    assert.equal(files[path], file)
    assert.equal(nested.bookmarksCache, tree, 'a path that cannot be created completely must not be started')
    assert.equal(nested.fileTree, null)

    const imported = await refuses(file, {}, adapter =>
      adapter.bulkImportFolder(adapter.bookmarksCache.id, newFolder(0, ['one', 'two'])), files)
    assert.deepEqual(childTitles(imported), ['Other', 'Original'])
    files[path] = file
    await edit(create({ bookmark_file_folder: '/Other' }), adapter =>
      adapter.bulkImportFolder(adapter.bookmarksCache.id, newFolder(1, ['one'])))
    assert.match(files[path], new RegExp(`href="https://one\\.test/" id="${MAX_ID}"`))
  }))
}

test('ids stay unique when creations and imports overlap or fail', () =>
  withFileServer({ [DAV_PATH]: FILE }, () => edit(webdav(), async adapter => {
    const { id: root } = adapter.bookmarksCache
    const [first, second] = await Promise.all([1, 2].map(() => adapter.createFolder(newFolder(root, []))))
    await assert.rejects(adapter.createFolder(newFolder('missing', [])), { code: 1 })
    await assert.rejects(addBookmarkTo('missing')(adapter), { code: 1 })
    await Promise.all([
      adapter.bulkImportFolder(first, newFolder(root, ['a', 'b', 'c'])),
      adapter.createFolder(newFolder(root, [])),
      adapter.bulkImportFolder(second, newFolder(root, ['d', 'e', 'f'])),
      addBookmark('g')(adapter),
    ])
    const ids = []
    collect(adapter.bookmarksCache, item => ids.push(Number(item.id)))
    assert.equal(new Set(ids).size, ids.length, `duplicate ids: ${ids}`)
    const allocated = ids.filter(id => id > 20).sort((a, b) => a - b)
    assert.deepEqual(allocated, allocated.map((_, index) => 21 + index), 'a refused creation must not use up an id')
    assert.equal(allocated.length, 10)
  })))

test('S3: weak ETags from a compressing proxy become strong for conditional writes', async () => {
  const { toStrongEtag } = engine.S3
  assert.deepEqual(['W/"a"', '"a"', undefined, ''].map(toStrongEtag), ['"a"', '"a"', null, null])
  await withFileServer({ [S3_PATH]: FILE }, async ({ files, requests }) => {
    await edit(s3(), addBookmark('added'))
    const write = requests.find(request => request.method === 'PUT' && request.key === S3_PATH)
    assert.equal(write.headers.get('if-match'), '"1"')
    assert.match(files[S3_PATH], /https:\/\/added\.test\//)
  }, { weakEtags: true })
})

test('WebDAV, Google Drive and Dropbox restore an encrypted file that was parsed as JSON', async () => {
  const encrypted = await encrypt(FILE)
  await withFileServer({ [DAV_PATH]: encrypted }, async () => {
    const response = await webdav().downloadFileNative('https://dav.test' + DAV_PATH)
    assert.equal(typeof response.data, 'string')
    assert.equal(await decrypt(response.data), FILE)
    await edit(webdav({ passphrase: 'secret' }), async adapter => {
      assert.equal((await adapter.getBookmarksTree()).children.length, 2)
    })
    for (const Adapter of [engine.GoogleDrive, engine.Dropbox]) {
      const adapter = new Adapter({ ...Adapter.getDefaultValues() })
      const native = await adapter.requestNative('GET', 'https://dav.test' + DAV_PATH, null, null)
      assert.equal(await decrypt(await native.text()), FILE)
    }
  })
})

test('each file backend knows where its passphrase lives and offers the folder setting', () => {
  const data = { password: 'login-or-passphrase', passphrase: 'separate' }
  for (const [Adapter, expected] of [
    [engine.WebDav, 'separate'], [engine.S3, 'separate'],
    [engine.GoogleDrive, 'login-or-passphrase'], [engine.Dropbox, 'login-or-passphrase'],
  ]) {
    assert.equal(new Adapter({ ...Adapter.getDefaultValues() }).passphraseOf(data), expected)
  }
  for (const Adapter of [engine.WebDav, engine.S3, engine.Git, engine.GoogleDrive, engine.Dropbox]) {
    assert.equal(Adapter.getDefaultValues().bookmark_file_folder, '')
  }
})

test('OAuth failures are logged without the tokens the provider did return', async () => {
  for (const [Adapter, body] of [
    [engine.Dropbox, { access_token: 'live-access-token', error: 'no_refresh' }],
    [engine.GoogleDrive, { refresh_token: 'live-refresh-token' }],
  ]) {
    globalThis.__engineLogs = []
    const chrome = {
      permissions: { request: async () => true, contains: async () => true },
      storage: createChromeStorage(),
      identity: {
        getRedirectURL: () => 'https://extension.test/',
        launchWebAuthFlow: async ({ url }) => {
          const target = new URL(url)
          const reply = new URLSearchParams({ code: 'one-time-code', state: target.searchParams.get('state') || '' })
          return `https://extension.test/?${reply}#${reply}`
        },
      },
    }
    await withGlobals({ chrome, fetch: async () => Response.json(body) }, async () => {
      await assert.rejects(Adapter.authorize(), error => [32, 52].includes(error.code))
    })
    const logged = JSON.stringify(globalThis.__engineLogs)
    assert.match(logged, /response has/)
    assert.doesNotMatch(logged, /live-(?:access|refresh)-token/)
  }
})
