import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'

const read = file => readFile(path.resolve(file), 'utf8')
const tokens = await read('src/styles/tokens.css')
const corners = await read('src/styles/corners.css')
const values = new Map([...tokens.matchAll(/(--ds-[\w-]+):\s*([^;]+);/g)].map(([, name, value]) => [name, value]))
const resolveToken = name => {
  const raw = values.get(name)
  assert.ok(raw, `Missing design token ${name}`)
  const alias = /^var\((--[\w-]+)\)$/.exec(raw)
  return alias ? resolveToken(alias[1]) : Number.parseFloat(raw)
}

test('radii and border-box insets form one progressive 4px scale', () => {
  assert.deepEqual(['xs', 'sm', 'md', 'lg', 'xl', '2xl'].map(size => resolveToken(`--ds-radius-${size}`)), [4, 8, 12, 16, 24, 32])
  for (const [outer, inset, inner] of [
    ['menu', 'control', 'control'],
    ['lg', 'panel', 'control'],
    ['card', 'panel', 'lg'],
    ['card', 'card', 'control'],
    ['dialog', 'card', 'lg'],
    ['dialog', 'dialog', 'control']
  ]) {
    assert.equal(resolveToken(`--ds-radius-${outer}`) - resolveToken(`--ds-inset-${inset}`), resolveToken(`--ds-radius-${inner}`),
      `${outer} - ${inset} must be ${inner}`)
  }
})

test('every surface shares native arcs, including when corner-shape is unsupported', async () => {
  assert.equal(values.get('--ds-corner-shape'), 'round')
  assert.match(corners, /corner-shape: var\(--ds-corner-shape, round\)/)
  assert.match(corners, /:where\(html\[data-curator-surface\]\) :where\(\*\)/)
  assert.doesNotMatch(corners, /clip-path:|mask-image:|overflow:\s*hidden|superellipse\(|@supports/)
  for (const surface of ['popup', 'sidepanel', 'newtab', 'options', 'archive']) {
    assert.match(await read(`src/${surface}/${surface}.html`), new RegExp(`<html\\b[^>]*data-curator-surface="${surface}"`))
  }
  assert.ok((await read('src/styles/globals.css')).includes('@import "./corners.css"'))
})

test('nested controls subtract the painted border from their inset', async () => {
  const tailwind = await read('src/styles/tailwind.css')
  for (const [utility, inset] of [['menu', 'control'], ['panel', 'panel'], ['card', 'card'], ['dialog', 'dialog']]) {
    assert.match(tailwind, new RegExp(`@utility ds-inset-${utility}\\s*\\{\\s*padding: calc\\(var\\(--ds-inset-${inset}\\) - var\\(--ds-stroke-width\\)\\);`))
  }
  const menu = await read('src/ui/base/menu.css')
  assert.match(menu, /padding: calc\(var\(--ds-inset-control\) - var\(--ds-stroke-width\)\)/)
  assert.match(await read('src/ui/base/InlineMenuItems.tsx'), /SUBMENU_INSET_PX = 4/)
})

test('corners require no JS library, startup scanner or per-icon clipping', async () => {
  const manifest = JSON.parse(await read('package.json'))
  assert.equal(manifest.dependencies['@lisse/core'], undefined)
  for (const file of [
    'src/popup/main.tsx', 'src/newtab/main.tsx',
    'src/newtab/components/BookmarkIconShell.tsx', 'src/newtab/newtab-bookmark-preboot.ts'
  ]) {
    assert.doesNotMatch(await read(file), /squircle-engine|applySquircleClipBeforePaint|initSquircleEngine|\.style\.clipPath\s*=/,
      `${file} must let native CSS paint the first frame`)
  }
})

test('first-paint shells share the live radii and discard obsolete clipped snapshots', async () => {
  const popup = await read('src/popup/popup.html')
  assert.match(popup, /border-radius: var\(--popup-radius-surface, 12px\)/)
  assert.match(popup, /corner-shape: var\(--ds-corner-shape, round\)/)
  const preboot = await read('src/newtab/newtab-bookmark-preboot.ts')
  assert.match(preboot, /NEWTAB_BOOKMARK_PREBOOT_VERSION = 8/)
  assert.match(preboot, /border-radius: var\(--ds-radius-lg, 16px\)/)
  assert.match(preboot, /border-radius: var\(--ds-radius-xs, 4px\)/)
  assert.doesNotMatch(preboot, /clipPaths|superellipse\(/)
  assert.match(preboot, /corner-shape: var\(--ds-corner-shape, round\)/)
})

test('Popup sibling surfaces and their placeholders share one radius role', async () => {
  const css = await read('src/popup/popup.css')
  assert.match(css, /--popup-radius-surface: var\(--ds-radius-md\);/)
  assert.match(css, /\.popup-surface\s*\{\s*border-radius: var\(--popup-radius-surface\);\s*\}/)
  const sources = new Map(await Promise.all(
    ['PopupChromeHost', 'PopupSmartClassifier', 'PopupContent', 'PopupActivityHost']
      .map(async name => [name, await read(`src/popup/components/${name}.tsx`)])
  ))
  for (const [file, constant] of [
    ['PopupChromeHost', 'searchShellClass'],
    ['PopupSmartClassifier', 'pageCardClass'],
    ['PopupContent', 'paneClass']
  ]) {
    const declaration = sources.get(file).match(new RegExp(`const ${constant} =\\s*(?:\\[\\s*)?'([^']+)'`))?.[1]
    assert.ok(declaration?.split(' ').includes('popup-surface'), `${file}.${constant} must use the sibling surface role`)
    assert.doesNotMatch(declaration, /\brounded(?:-|\b)/, `${file}.${constant} must not add a competing radius`)
  }
  assert.match(sources.get('PopupSmartClassifier'), /cx\(pageCardClass, pageSkeletonLayerClass\)/)
  assert.match(sources.get('PopupActivityHost'), /popup-activity-slot popup-surface/)
  assert.match(sources.get('PopupContent'), /<aside className=\{paneClass\} aria-label="文件夹树加载占位"/)
  assert.equal(resolveToken('--ds-radius-md'), 12)
})

test('production component classes use design radii rather than a second Tailwind scale', async () => {
  const tailwind = await read('src/styles/tailwind.css')
  const definedDsRadii = new Set(
    [...tailwind.matchAll(/--radius-ds-([\w-]+):/g)].map(([, token]) => token)
  )
  async function walk(directory) {
    const entries = await readdir(directory, { withFileTypes: true })
    const files = []
    for (const entry of entries) {
      if (entry.name === 'vendor') continue
      const fullPath = path.join(directory, entry.name)
      if (entry.isDirectory()) {
        files.push(...await walk(fullPath))
      } else {
        files.push(fullPath)
      }
    }
    return files
  }
  for (const file of await walk('src')) {
    if (!/\.(ts|tsx)$/.test(file) || /\.(test|spec|fixture)\./.test(file)) continue
    const source = await readFile(file, 'utf8')
    assert.doesNotMatch(source, /\brounded-(?:sm|md|lg|xl|2xl)(?![-\w])|\brounded-\[\d+px\]/,
      `${file} bypasses the shared radius scale`)
    for (const [, token] of source.matchAll(/\brounded-ds-([\w-]+)/g)) {
      assert.ok(definedDsRadii.has(token), `${file} references undefined radius token rounded-ds-${token}`)
    }
  }
})

test('production source files avoid unregistered *-ds-bg-* Tailwind color utilities', async () => {
  const tailwind = await read('src/styles/tailwind.css')
  assert.match(tailwind, /--color-ds-page:\s*var\(--ds-bg-page\);/)
  assert.match(tailwind, /--color-ds-app:\s*var\(--ds-bg-app\);/)
  assert.doesNotMatch(tailwind, /--color-ds-bg-/)

  async function walk(directory) {
    const entries = await readdir(directory, { withFileTypes: true })
    const files = []
    for (const entry of entries) {
      const fullPath = path.join(directory, entry.name)
      if (entry.isDirectory()) {
        if (entry.name === 'vendor') continue
        files.push(...await walk(fullPath))
      } else {
        files.push(fullPath)
      }
    }
    return files
  }

  for (const file of await walk('src')) {
    if (!/\.(ts|tsx|js|jsx|mjs|css|html)$/.test(file)) continue
    if (/\.(test|spec|fixture)\./.test(file) || /(?:-scenarios|-browser)[^/\\]*\.mjs$/.test(file)) continue
    const source = await readFile(file, 'utf8')
    assert.doesNotMatch(
      source,
      /(?<![-\w])(?:bg|text|border)-ds-bg-[\w-]+/,
      `${file} uses unregistered *-ds-bg-* Tailwind utility; use *-ds-page or *-ds-app`
    )
  }
})
