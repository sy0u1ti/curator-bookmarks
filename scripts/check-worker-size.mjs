import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { gzipSync } from 'node:zlib'
import { build } from 'esbuild'

const directory = path.resolve(process.argv[2] ?? 'dist')
const manifest = JSON.parse(await readFile(path.join(directory, 'manifest.json'), 'utf8'))
const entry = path.join(directory, manifest.background.service_worker)
const { metafile } = await build({
  entryPoints: [entry], platform: 'browser', format: 'esm', bundle: true,
  write: false, metafile: true, treeShaking: false, logLevel: 'silent',
})

const root = Object.values(metafile.outputs)[0].entryPoint
const staticFiles = new Set([root])
const violations = []
for (const file of staticFiles) {
  const name = path.basename(file)
  if (/^(?:shared-search-(?!utils-)|PopupApp-|vendor-react-)/.test(name)) {
    violations.push('UI code reached the worker in ' + name)
  }
  for (const dependency of metafile.inputs[file].imports) {
    if (dependency.kind === 'import-statement' && !dependency.external) staticFiles.add(dependency.path)
    else violations.push(name + ' contains ' + dependency.kind + ' for ' + dependency.path)
  }
}

const files = await Promise.all([...staticFiles].map(async file => {
  const source = await readFile(file)
  return { name: path.basename(file), bytes: source.length, gzip: gzipSync(source).length }
}))
files.sort((left, right) => right.bytes - left.bytes)
const total = files.reduce((sum, file) => sum + file.bytes, 0)
const compressed = files.reduce((sum, file) => sum + file.gzip, 0)
console.table(files.slice(0, 8))
console.log('Worker including static imports, %d files, %d bytes, %d bytes gzipped individually', files.length, total, compressed)
if (total > 1_350_000) violations.push('Worker and its static imports exceed 1,350 kB')
if (files[0].bytes > 500_000) violations.push('A worker module exceeds 500 kB')
assert.equal(violations.length, 0, violations.join('\n'))
