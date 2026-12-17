import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { readFile, readdir } from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'

const read = file => readFile(path.resolve(file), 'utf8')
const norm = file => file.split(path.sep).join('/')

async function walk(directory, { skipVendor = true } = {}) {
  const entries = await readdir(directory, { withFileTypes: true })
  const files = []
  for (const entry of entries) {
    if (skipVendor && entry.name === 'vendor') continue
    const full = path.join(directory, entry.name)
    if (entry.isDirectory()) {
      files.push(...await walk(full, { skipVendor }))
    } else {
      files.push(full)
    }
  }
  return files
}

function parseCssVars(block) {
  const vars = new Map()
  for (const [, name, value] of block.matchAll(/(--[\w-]+):\s*([^;]+);/g)) {
    if (!vars.has(name)) vars.set(name, value.trim())
  }
  return vars
}

function resolveVar(vars, fallback, name) {
  const raw = vars.get(name) ?? fallback.get(name)
  assert.ok(raw, `Missing CSS custom property ${name}`)
  const ref = /^var\((--[\w-]+)\)$/.exec(raw)
  return ref ? resolveVar(vars, fallback, ref[1]) : raw
}

function parseHexRgb(hex) {
  assert.match(hex, /^#[0-9a-fA-F]{6}$/, `Expected 6-digit hex color, got ${hex}`)
  return [
    Number.parseInt(hex.slice(1, 3), 16),
    Number.parseInt(hex.slice(3, 5), 16),
    Number.parseInt(hex.slice(5, 7), 16)
  ]
}

function relativeLuminance([r, g, b]) {
  const linear = channel => {
    const s = channel / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b)
}

function contrastRatio(hexA, hexB) {
  const l1 = relativeLuminance(parseHexRgb(hexA))
  const l2 = relativeLuminance(parseHexRgb(hexB))
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)
}

const tokensCss = await read('src/styles/tokens.css')
const darkSection = tokensCss.slice(tokensCss.indexOf(':root {'), tokensCss.indexOf('/* Warm Stone Light Mode'))
const lightSection = tokensCss.slice(tokensCss.indexOf(':root[data-theme="light"]'))
const darkVars = parseCssVars(darkSection)
const lightVars = parseCssVars(lightSection)

test('dark mode charcoal scale and neutral tokens stay strictly achromatic (R === G === B)', () => {
  const achromaticTokens = [
    '--charcoal-950', '--charcoal-900', '--charcoal-850', '--charcoal-800', '--charcoal-750',
    '--charcoal-700', '--charcoal-650', '--charcoal-600', '--charcoal-500', '--charcoal-400',
    '--charcoal-300', '--charcoal-200', '--charcoal-100', '--charcoal-50',
    '--ds-bg-page', '--ds-bg-app', '--ds-surface-1', '--ds-surface-2', '--ds-surface-3',
    '--ds-text-primary', '--ds-text-secondary', '--ds-text-muted', '--ds-text-disabled',
    '--ds-text-inverse', '--ds-accent', '--ds-accent-hover', '--ds-accent-text', '--ds-accent-contrast'
  ]
  for (const name of achromaticTokens) {
    const [r, g, b] = parseHexRgb(resolveVar(darkVars, darkVars, name))
    assert.equal(r, g, `${name} must have zero tint (R === G === B)`)
    assert.equal(g, b, `${name} must have zero tint (R === G === B)`)
  }
})

test('light mode maps warm Stone tokens and both themes satisfy WCAG AA (>= 4.5:1) text contrast', () => {
  const expectedStone = {
    '--stone-50': '#FBF6ED',
    '--stone-100': '#EFEBE2',
    '--stone-200': '#DAD6CD',
    '--stone-300': '#C1BDB5',
    '--stone-400': '#A5A199',
    '--stone-500': '#89867E',
    '--stone-600': '#6F6B63',
    '--stone-700': '#56524B',
    '--stone-800': '#3D3A33',
    '--stone-900': '#27241D'
  }
  for (const [token, hex] of Object.entries(expectedStone)) {
    assert.equal(resolveVar(darkVars, darkVars, token).toUpperCase(), hex)
  }
  assert.equal(resolveVar(lightVars, darkVars, '--ds-bg-page').toUpperCase(), '#DAD6CD')
  assert.equal(resolveVar(lightVars, darkVars, '--ds-bg-app').toUpperCase(), '#EFEBE2')
  assert.equal(resolveVar(lightVars, darkVars, '--ds-surface-1').toUpperCase(), '#FBF6ED')
  assert.equal(resolveVar(lightVars, darkVars, '--ds-accent').toUpperCase(), '#27241D')

  for (const [mode, vars] of [['dark', darkVars], ['light', lightVars]]) {
    for (const bg of ['--ds-bg-page', '--ds-bg-app', '--ds-surface-1', '--ds-surface-2']) {
      for (const fg of ['--ds-text-primary', '--ds-text-secondary', '--ds-text-muted']) {
        const ratio = contrastRatio(resolveVar(vars, darkVars, fg), resolveVar(vars, darkVars, bg))
        assert.ok(ratio >= 4.5, `${mode} ${fg} on ${bg} contrast ${ratio.toFixed(2)} must be >= 4.5`)
      }
    }
  }
})

test('zero-FOWT theme preboot injects /theme-preboot.js and restores theme synchronously', async () => {
  const viteConfig = await read('vite.config.ts')
  const preboot = await read('src/shared/theme-preboot.ts')
  assert.match(viteConfig, /THEME_PREBOOT_ROUTE\s*=\s*'\/theme-preboot\.js'/)
  assert.match(viteConfig, /themePrebootPlugin\(/)
  assert.match(preboot, /root\.dataset\.theme\s*=\s*resolved/)
  assert.match(preboot, /root\.style\.colorScheme\s*=\s*resolved/)
  assert.match(preboot, /root\.dataset\.curatorSurface\s*===\s*'newtab'\s*\?\s*'dark'/)
})

test('bundled Helix Mono and Maple Mono CJK WOFF2 fonts exist locally with no remote font URLs', async () => {
  const fontsCss = await read('src/styles/fonts.css')
  assert.match(fontsCss, /font-family:\s*"Helix Mono"/)
  assert.match(fontsCss, /font-family:\s*"Maple Mono CJK"/)
  assert.match(resolveVar(darkVars, darkVars, '--font-sans'), /^"Helix Mono",\s*"Maple Mono CJK"/)
  assert.match(resolveVar(darkVars, darkVars, '--font-mono'), /^"Helix Mono",\s*"Maple Mono CJK"/)

  const urls = [...fontsCss.matchAll(/url\("([^"]+\.woff2)"\)/g)].map(([, u]) => u)
  assert.ok(urls.length >= 10, 'Expected local WOFF2 font declarations in src/styles/fonts.css')
  for (const rel of urls) {
    const resolved = path.resolve('src/styles', rel)
    assert.ok(existsSync(resolved), `Missing bundled font asset: ${rel}`)
  }

  for (const file of await walk('src')) {
    if (!/\.(css|html|ts|tsx)$/.test(file) || /\.(test|spec|fixture)\./.test(file)) continue
    const source = await readFile(file, 'utf8')
    assert.doesNotMatch(source, /fonts\.googleapis\.com|fonts\.gstatic\.com/, `${norm(file)} must not load external web fonts`)
  }
})

test('production UI uses semantic design tokens (no raw Tailwind palette colors or decorative gradients)', async () => {
  const rawPalette = /(?<![\w-])(?:bg|text|border|ring|fill|stroke)-(?:red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose|slate|gray|zinc|neutral|stone)-\d{2,3}\b/
  const rawGradient = /(?<![\w-])bg-gradient-to-(?:t|tr|r|br|b|bl|l|tl)\b/
  for (const file of await walk('src')) {
    if (!/\.(ts|tsx)$/.test(file) || /\.(test|spec|fixture)\./.test(file)) continue
    const source = await readFile(file, 'utf8')
    assert.doesNotMatch(source, rawPalette, `${norm(file)} must use --ds-* semantic color tokens instead of raw Tailwind palette classes`)
    assert.doesNotMatch(source, rawGradient, `${norm(file)} must avoid decorative gradient utilities`)
  }
})

test('icons route through src/ui/icons/Icon.tsx with decorative chevrons excluded', async () => {
  const files = await walk('src')
  for (const file of files) {
    if (!/\.(ts|tsx)$/.test(file) || /\.(test|spec|fixture)\./.test(file)) continue
    const rel = norm(file)
    const source = await readFile(file, 'utf8')
    assert.doesNotMatch(source, /\bChevron(?:Down|Up|Left|Right)\b/, `${rel} must not use decorative chevron icons`)
    if (!rel.startsWith('src/ui/icons/')) {
      assert.doesNotMatch(source, /from\s+['"](?:lucide-react|reicon-react|kubai-icons(?:-react)?(?:\/[^'"]*)?)['"]/, `${rel} must import Icon from src/ui/icons/Icon instead of direct icon libraries`)
    }
  }
  const selectSrc = await read('src/ui/base/Select.tsx')
  assert.doesNotMatch(selectSrc, /BaseSelect\.Icon/, 'Select trigger must not render a decorative dropdown indicator')
  assert.equal(existsSync('src/ui/icons/Reicon.tsx'), false, 'Unused Reicon wrapper must not remain alongside Icon')
})

test('embedded general settings components avoid nested card wrappers inside AiProviderCard', async () => {
  const general = await read('src/options/components/GeneralPanel.tsx')
  const embeddedComponents = [...general.matchAll(/<(\w+)\s+embedded\b/g)].map(([, name]) => name)
  assert.ok(embeddedComponents.length > 0, 'Expected embedded settings components in GeneralPanel.tsx')
  for (const name of embeddedComponents) {
    const filePath = `src/options/components/${name}.tsx`
    if (!existsSync(filePath)) continue
    const src = await read(filePath)
    if (/<AiProviderCard\b/.test(src)) {
      assert.match(src, /if\s*\(\s*embedded\s*\)\s*return\b/, `${name}.tsx must short-circuit before <AiProviderCard> when embedded`)
    }
  }
})

test('light mode surfaces avoid dark-only orb/logo/progress/preboot regressions', async () => {
  const aiOrb = await read('src/ui/ai/AiThinkingOrb.tsx')
  const modelSelector = await read('src/ui/ai/ModelSelector.tsx')
  const sheenProgress = await read('src/ui/base/sheen-progress.ts')
  const optionsHtml = await read('src/options/options.html')
  const popupHtml = await read('src/popup/popup.html')
  const popupCss = await read('src/popup/popup.css')
  const optionsCss = await read('src/options/options.css')

  assert.doesNotMatch(aiOrb, /\btheme=["']dark["']/, 'AiThinkingOrb must follow active document theme instead of hardcoding dark')
  assert.match(modelSelector, /\bdark:invert\b/, 'ModelSelector logos must invert only in dark mode')
  assert.doesNotMatch(modelSelector, /object-contain invert\b/, 'ModelSelector logos must not unconditionally invert in light mode')
  assert.match(sheenProgress, /var\(--ds-progress-fill\)/, 'Sheen progress bar must use theme-aware fill token')
  assert.doesNotMatch(optionsHtml, /html,\s*\r?\n\s*body,\s*\r?\n\s*:root\[data-theme="light"\]/, 'options.html must not merge light selector into html/body base rule')
  assert.doesNotMatch(popupHtml, /#popup-preboot-shell,\s*\r?\n\s*:root\[data-theme="light"\]/, 'popup.html must not merge light selector into preboot sizing rule')
  assert.match(popupHtml, /:root\[data-theme="light"\]\s+\.popup-preboot-search/, 'popup.html must style preboot surfaces for light mode')
  assert.match(popupCss, /prefers-reduced-transparency: reduce[\s\S]*?:root\[data-theme="light"\] #popup-root/, 'popup.css reduced-transparency fallback must support light mode')
  assert.match(popupCss, /prefers-contrast: more[\s\S]*?:root\[data-theme="light"\] #popup-root/, 'popup.css high-contrast fallback must support light mode')
  assert.match(optionsCss, /prefers-contrast: more[\s\S]*?:root\[data-theme="light"\] #options-root/, 'options.css high-contrast fallback must support light mode')
})

test('test files never call chrome.action.openPopup or chrome.runtime.reload on user profiles', async () => {
  for (const file of await walk('src')) {
    const rel = norm(file)
    if (rel === 'src/styles/design-contracts.test.mjs') continue
    if (!/\.(test|spec)\.(?:ts|tsx|mjs|js)$/.test(file)) continue
    const source = await readFile(file, 'utf8')
    assert.doesNotMatch(source, /\bchrome\.action\.openPopup\s*\(/, `${rel} must not call chrome.action.openPopup()`)
    assert.doesNotMatch(source, /\bchrome\.runtime\.reload\s*\(/, `${rel} must not call chrome.runtime.reload()`)
  }
})
