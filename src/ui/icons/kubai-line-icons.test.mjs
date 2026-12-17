import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'
import { build } from 'esbuild'
import { lineIconMarkup } from 'kubai-icons/runtime'

const { outputFiles } = await build({
  entryPoints: ['src/ui/icons/icon-map.ts'],
  bundle: true,
  platform: 'node',
  format: 'esm',
  write: false
})

const { iconMap } = await import(
  `data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString('base64')}`
)

test('every icon in iconMap is a Kubai Line icon with built-in motion fx', () => {
  const entries = Object.entries(iconMap)
  assert.ok(entries.length >= 72, `Expected at least 72 icons, got ${entries.length}`)

  for (const [name, data] of entries) {
    assert.equal(data.style, 'line', `${name} must use Kubai line style`)
    assert.equal(data.viewBox, '0 0 24 24', `${name} must use 24x24 line viewBox`)
    assert.ok(data.line && typeof data.line === 'object', `${name} must include line geometry data`)
    assert.ok(data.line.fx, `${name} must define built-in hover/interaction motion fx`)
    const fxList = Array.isArray(data.line.fx) ? data.line.fx : [data.line.fx]
    assert.ok(fxList.length > 0, `${name} must have at least one motion effect`)

    for (const strokeWidth of [1.5, 1.8, 2, 2.5]) {
      const markup = lineIconMarkup(data, { strokeWidth, variant: 'outline' })
      assert.match(markup, /<g data-l="all">/, `${name} at strokeWidth=${strokeWidth} must render Kubai Line layer group`)
      assert.match(markup, /<path\b/, `${name} at strokeWidth=${strokeWidth} must render SVG paths`)
      if (name === 'Check') {
        assert.match(markup, /pathLength="1"/, 'Check must preserve normalized pathLength="1" for CSS draw transitions')
      }
    }
  }
})

test('Icon.tsx binds hover, click, keyboard focus/activation, search focus, and reduced-motion guards', async () => {
  const iconSource = await readFile(path.resolve('src/ui/icons/Icon.tsx'), 'utf8')
  const pkg = JSON.parse(await readFile(path.resolve('package.json'), 'utf8'))

  assert.equal(pkg.dependencies['lucide-react'], undefined, 'lucide-react must be removed from dependencies')
  assert.ok(pkg.dependencies['kubai-icons-react'], 'kubai-icons-react must be in dependencies')
  assert.ok(pkg.dependencies['kubai-icons'], 'kubai-icons must be in dependencies')

  assert.match(iconSource, /variant\s*=\s*'outline'/)
  assert.match(iconSource, /trigger\s*=\s*'auto'/)
  assert.match(iconSource, /addEventListener\('pointerenter'/)
  assert.match(iconSource, /addEventListener\('pointerleave'/)
  assert.match(iconSource, /addEventListener\('click'/)
  assert.match(iconSource, /addEventListener\('focusin'/)
  assert.match(iconSource, /addEventListener\('keydown'/)
  assert.match(iconSource, /prefersReducedMotion\(\)/)
})
