import assert from 'node:assert/strict'
import { test } from 'node:test'
import { build } from 'esbuild'
import { buildGitRuntime, buildSyncEngine } from './build.mjs'

const bundle = await build({
  stdin: {
    contents: "export { default as xbel } from '../src/lib/serializers/Xbel';" +
      "export { default as crypto } from '../src/lib/Crypto'",
    resolveDir: import.meta.dirname,
  },
  write: false, platform: 'browser', format: 'esm', bundle: true,
  plugins: [{
    name: 'isolated-logger',
    setup(builder) {
      builder.onResolve({ filter: /\/Logger$/ }, () => ({ path: 'logger', namespace: 'fixture' }))
      builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({ contents: 'export default { log() {} }' }))
    },
  }],
})
const { xbel, crypto } = await import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].text).toString('base64'))

test('XBEL preserves folder order, escaped attributes, Unicode, metadata ownership and empty tags', () => {
  const legacy = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE xbel PUBLIC "+//IDN python.org//DTD XML Bookmark Exchange Language 1.0//EN//XML" "http://pyxml.sourceforge.net/topics/dtds/xbel.dtd">
<xbel version="1.0">
<!--- highestId :9: for Floccus bookmark sync browser extension -->
<folder id="3">
  <title>资料 &amp; &lt;媒体&gt; &#x1F4DA;</title>
  <bookmark href="https://example.org/?a=1&amp;b=2" id="4">
    <title><![CDATA[<title>]]> &quot;A&quot; &apos;B&apos;</title>
    <info>
      <metadata owner="other"><tag>private</tag><bookmark href="https://ignored.invalid/"/></metadata>
      <metadata owner="https://floccus.org"><tag>香蕉</tag><tag> A &amp; B </tag><tag>香蕉</tag></metadata>
    </info>
  </bookmark>
  <folder id="7"/>
</folder>
<bookmark id="9" href="https://example.net/"/>
</xbel>`
  const { tree, persistIds } = xbel.deserializeFile(legacy)
  assert.equal(persistIds, false)
  assert.deepEqual(tree.children.map(item => item.id), [3, 9])
  const [folder, untitled] = tree.children
  assert.equal(folder.title, '资料 & <媒体> 📚')
  assert.equal(untitled.title, '')
  assert.deepEqual(untitled.tags, [])
  assert.deepEqual(folder.children.map(item => item.id), [4, 7])
  const [bookmark] = folder.children
  assert.equal(bookmark.parentId, 3)
  assert.equal(bookmark.url, 'https://example.org/?a=1&b=2')
  assert.deepEqual(bookmark.tags, ['A & B', '香蕉'])
  assert.equal(bookmark.title, `<title> "A" 'B'`)
  const serialized = xbel.serialize(tree)
  assert.match(serialized, /href="https:\/\/example.org\/\?a=1&amp;b=2"/)
  assert.match(serialized, /&lt;title&gt; &quot;A&quot; &apos;B&apos;/)
  assert.deepEqual(xbel.deserialize('<xbel>' + serialized + '</xbel>'), tree)
})

test('XBEL derives stable ids and persists them only when mixed with explicit ids', () => {
  const folder = '<folder><title>Inbox</title><bookmark href="https://example.org/"/><bookmark href="https://example.org/"/></folder>'
  const first = xbel.deserializeFile('<xbel>' + folder + '</xbel>')
  const mixed = xbel.deserializeFile('<xbel><folder id="7"/>' + folder + '</xbel>')
  assert.equal(first.persistIds, false)
  assert.equal(mixed.persistIds, true)
  assert.deepEqual(first.tree.children[0], mixed.tree.children[1])
  const [item] = first.tree.children
  assert.ok(item.id < 0)
  assert.equal(item.children[0].parentId, item.id)
  assert.notEqual(item.children[0].id, item.children[1].id)
  assert.equal(xbel.serialize(xbel.deserialize('<xbel/>')), '')
})

test('incomplete or malformed XBEL cannot become a valid empty sync tree', () => {
  for (const xml of ['', '<html/>', '<xbel>', '<xbel><folder/>', '<xbel><folder></xbel>',
    '<xbel><bookmark id="2"/></xbel>', '<xbel/><xbel/>', '<xbel/>oops', '<xbel><folder><bookmark href="https://example.org/"/>']) {
    assert.throws(() => xbel.deserializeFile(xml), { code: 47 }, xml)
  }
})

test('XBEL never expands entities a file declares itself', () => {
  const levels = Array.from({ length: 12 }, (_, index) => `<!ENTITY e${index + 1} "${`&e${index};`.repeat(10)}">`).join('')
  const body = '<xbel><bookmark id="1" href="https://example.org/?q=&e12;"><title>&e12;&amp;</title></bookmark></xbel>'
  for (const declaration of [`<!ENTITY e0 "x">${levels}`, '<!ENTITY e12 "x">', '<!ENTITY e12 SYSTEM "file:///etc/passwd">']) {
    assert.throws(() => xbel.deserializeFile(`<?xml version="1.0"?><!DOCTYPE xbel [${declaration}]>${body}`), { code: 47 }, declaration.slice(0, 40))
  }
  // Without the declaration the reference is plain text; the predefined entities still work
  const [bookmark] = xbel.deserializeFile(body).tree.children
  assert.equal(bookmark.title, '&e12;&')
  assert.equal(bookmark.url, 'https://example.org/?q=&e12;')
})

test('bookmark fingerprints match the previous engine across UTF-8 and block boundaries', async () => {
  for (const [value, expected] of [['abc', '32d153ff'], ['中文书签 📚', '1a932482'],
    ['https://example.com?a=1&b=2', '2cc47111'], ['0000000000000000', 'b1d27727']]) {
    assert.equal(await crypto.xxhash32(value), expected)
  }
})

test('the worker shares its parser and confines Git and Buffer to the Git module', async () => {
  const engine = await buildSyncEngine({ shared: true, metafile: true })
  const git = await buildGitRuntime({ metafile: true })
  const modules = result => Object.keys(result.metafile.inputs).join('\n')
  assert.doesNotMatch(modules(engine), /node_modules\/(?:buffer|isomorphic-git|htmlparser2|fast-xml-parser|ts-xxhash|random)\//)
  assert.doesNotMatch(modules(engine), /src\/lib\/adapters\/Fake/, 'test adapters must stay out of the worker')
  assert.match(Object.keys((await buildSyncEngine({ metafile: true })).metafile.inputs).join('\n'), /src\/lib\/adapters\/FakeFileSnapshot/)
  assert.match(modules(git), /node_modules\/isomorphic-git\/index/)
  assert.doesNotMatch(modules(git), /node_modules\/(?:to-buffer|get-intrinsic)\//)
  for (const { metafile } of [engine, git]) {
    for (const output of Object.values(metafile.outputs)) assert.deepEqual(output.imports, [])
  }
})
