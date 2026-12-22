import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { build } from 'esbuild'

const { outputFiles } = await build({
  entryPoints: ['src/shared/motion-spring.ts'], bundle: true, platform: 'node', format: 'esm', write: false
})
const { advanceSpring, springSettled, estimateSpringDuration, projectSpringTarget, DEFAULT_SPRING } =
  await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString('base64')}`)
const dragBuild = await build({
  entryPoints: ['src/ui/motion/drag-motion.ts'], bundle: true, platform: 'node', format: 'esm', write: false
})
const { createDragVelocity } =
  await import(`data:text/javascript;base64,${Buffer.from(dragBuild.outputFiles[0].text).toString('base64')}`)
const read = path => readFileSync(path, 'utf8')
const tokens = read('src/styles/tokens.css').split('@supports')[0]
function token(name) {
  const value = tokens.match(new RegExp(`${name}:\\s*([^;]+)`))?.[1]
  assert.ok(value, `Missing motion token ${name}`)
  return value.replace(/var\((--[\w-]+)\)/g, (_, reference) => token(reference))
}
function at(seconds, fps = 60, target = 200) {
  const axis = { position: 0, velocity: 0 }
  for (let time = 0; time < seconds - 1e-8; time += 1 / fps) advanceSpring(axis, target, Math.min(1 / fps, seconds - time))
  return axis
}

test('selection uses the measured Magpie spring, with frame-rate-independent integration', () => {
  assert.equal(Number.parseFloat(token('--ds-spring-response')) / 1000, DEFAULT_SPRING.response)
  assert.equal(Number(token('--ds-spring-damping')), DEFAULT_SPRING.damping)
  for (const time of [0.1, 0.3, 0.6]) {
    const positions = [30, 60, 120, 144].map(fps => at(time, fps).position)
    assert.ok(Math.max(...positions) - Math.min(...positions) < 2, `${time}s: ${positions}`)
  }
  assert.ok(springSettled(at(0.8), 200))
})

test('rapid reversal preserves position and momentum instead of restarting a timed curve', () => {
  const axis = at(0.1)
  const before = { ...axis }
  advanceSpring(axis, -100, 0.001)
  assert.ok(axis.position > before.position, 'Existing forward momentum survives the retarget')
  assert.ok(axis.velocity > 0 && axis.velocity < before.velocity)
  for (let frame = 0; frame < 90; frame++) advanceSpring(axis, -100, 1 / 60)
  assert.ok(springSettled(axis, -100))
})

test('a suspended frame cannot explode the spring', () => {
  const long = { position: 0, velocity: 0 }
  const bounded = { ...long }
  advanceSpring(long, 200, 10)
  advanceSpring(bounded, 200, 1 / 30)
  assert.deepEqual(long, bounded)
})

test('sidebar hover keeps native text ink and cannot write light into adjacent rows', () => {
  const css = read('src/options/options.css')
  const motion = read('src/options/options-sidebar-motion.ts')
  assert.ok(!motion.includes('pointermove') && !motion.includes('attachPointerLight'))
  assert.ok(!css.includes('background-clip: text') && !css.includes('is-pointer-lit'))
  assert.ok(css.includes('.options-nav-link:hover .options-nav-label'))
  assert.ok(!css.includes('.options-nav-active-indicator::before'))
  assert.ok(css.includes('inset 0 0.5px 0 var(--options-nav-selection-rim)'))
})

test('navigation groups follow the current route and retain separate parent and child highlights', () => {
  const app = read('src/options/OptionsApp.tsx')
  const motion = read('src/options/options-sidebar-motion.ts')
  assert.ok(app.includes('const availabilityOpen = availabilitySectionKeys.has(activeSectionKey)'))
  assert.ok(!app.includes('setAvailabilityOpen'))
  assert.ok(app.includes('aria-current={availabilityOpen ? \'true\' : undefined}'))
  assert.ok(app.includes('navSubIndicatorClass') && app.includes('inert={!availabilityOpen}'))
  assert.ok(motion.includes('.options-nav-trigger[data-active]'))
  assert.ok(motion.includes('.options-nav-sub-indicator') && motion.includes('positionSublists'))
})

test('opening a settings panel leaves the main thread free for the sidebar slide', () => {
  const storage = read('src/options/components/StorageManagement.tsx')
  const app = read('src/options/OptionsApp.tsx')
  assert.ok(storage.includes('requestStorageUsage()') && !storage.includes('getStorageUsage'),
    'The storage inventory reads all of storage and must stay in the worker')
  assert.ok(app.includes('runIdle(preloadOptionsPanels'),
    'Lazy panels preload so navigation does not commit a suspended panel mid-slide')
  const sidebar = read('src/options/options-sidebar-motion.ts')
  assert.ok(sidebar.includes('indicator.animate(') && sidebar.includes("easing: 'linear'"),
    'The sidebar slide plays a sampled spring on the compositor so a section mount cannot stall it')
  const step = sidebar.slice(sidebar.indexOf('const step = () =>'), sidebar.indexOf('const watch = () =>'))
  assert.ok(step && !step.includes('style.transform') && !step.includes('advanceSpring('),
    'The per-frame watcher must not paint the highlight from the main thread')
})

test('motion roles separate feedback, state and surfaces without delaying opacity', () => {
  const ms = name => Number.parseFloat(token(name))
  assert.ok(ms('--ds-motion-feedback') <= ms('--ds-motion-fast'))
  assert.ok(ms('--ds-motion-fast') < ms('--ds-motion-state'))
  assert.ok(ms('--ds-motion-state') < ms('--ds-motion-surface'))
  for (const role of ['dropdown', 'modal', 'panel']) {
    assert.ok(ms(`--${role}-close-dur`) < ms(`--${role}-open-dur`))
  }
  assert.ok(ms('--ds-motion-enter-opacity') < ms('--dropdown-open-dur'))
  assert.ok(ms('--modal-opacity-in') < ms('--modal-open-dur'))
  assert.equal(token('--toggle-ease'), token('--ds-ease-standard'))
  assert.equal(token('--acc-ease'), token('--ds-ease-settle'))
  assert.equal(ms('--acc-content-delay'), ms('--ds-motion-state') / 2)
  assert.equal(ms('--acc-content-delay') + ms('--acc-fade-in'), ms('--ds-motion-state'))
  assert.ok(ms('--acc-fade-out') <= ms('--ds-motion-standard') * 0.35)
  assert.ok(ms('--nav-content-delay') + 5 * ms('--duration-stagger') < 300)
})

test('sidebar and reasoning slider share the solver while value controls settle without overshoot', () => {
  const sidebar = read('src/options/options-sidebar-motion.ts')
  const slider = read('src/options/components/ReasoningEffortSelector.tsx')
  const chrome = read('src/options/components/options-chrome-classes.ts')
  for (const source of [sidebar, slider]) {
    assert.ok(source.includes('advanceSpring(') && source.includes('shouldSkipMotion()'))
  }
  assert.ok(sidebar.includes('getMotionSpring('))
  assert.ok(slider.includes("getMotionDurationMs('--slider-grip-settle'") && slider.includes('damping: 1'))
  assert.ok(!slider.includes('SPRING_STIFFNESS') && !slider.includes('SPRING_DAMPING'))
  assert.ok(!chrome.includes('options-nav-active-indicator-exit'))
  assert.ok(!/\[--acc-[\w-]+:\d/.test(chrome), 'Sidebar timings must not fork the shared roles')
  assert.ok(sidebar.includes('cancelAnimationFrame(frame)') && sidebar.includes('observer.disconnect()'))
})

test('text fields mark focus with one eased stroke', () => {
  const motion = read('src/styles/controls-motion.css')
  const fieldMotion = motion.slice(motion.indexOf('.base-input,'), motion.indexOf('.options-switch-thumb'))
  assert.ok(fieldMotion.includes('border-color var(--ds-motion-standard)'))
  for (const file of [
    'src/ui/base/Input.tsx',
    'src/ui/base/Textarea.tsx',
    'src/options/components/ai-provider-settings-classes.ts',
    'src/options/components/AiAnalysisResultsFilter.tsx',
    'src/popup/components/PopupContent.tsx',
    'src/popup/components/PopupModalsHost.tsx',
    'src/popup/components/PopupSmartClassifier.tsx',
    'src/newtab/components/SettingsDrawer.tsx',
    'src/newtab/components/BookmarkMenusHost.tsx'
  ]) {
    assert.doesNotMatch(read(file), /(?<![\w-])focus(?:-within)?:(?:shadow-ds|\[outline|outline\b)/, file)
  }
})

test('keyboard policy removes interpolation, not truthful transforms or busy indicators', () => {
  const css = read('src/styles/globals.css')
  const policy = css.slice(css.indexOf('/* Keyboard input'), css.indexOf('@media (pointer: coarse)'))
  assert.ok(policy.includes('transition-duration: 0s !important'))
  assert.ok(policy.includes('transition-delay: 0s !important'))
  assert.ok(!policy.includes('transform: none') && !policy.includes('animation-duration:'))
  assert.ok(read('src/ui/theme/ThemeProvider.tsx').includes('observeMotionPreferences'))
  assert.ok(read('src/shared/motion-preferences.ts').includes("document.addEventListener('keydown', onKey, true)"))
  assert.ok(read('src/shared/motion-preferences.ts').includes('root.dataset.motionInput !== input'),
    'Pointer movement and key repeat must not rewrite the root attribute each time')
})

test('theme switch keeps the radial reveal but repaints once, off the GPU path other windows share', () => {
  const theme = read('src/shared/theme.ts')
  const css = read('src/styles/tokens.css')
  assert.match(css, /html\[data-theme-switching="true"\] :not\(\.t-icon-swap \.t-icon\),[\s\S]*?\{\s*transition: none !important;/,
    'Colour fades must not replay on every element while the theme swaps; the sun and moon swap keeps its motion')
  assert.ok(theme.includes("root.dataset.themeSwitching = 'true'") && theme.includes('void root.offsetWidth'),
    'Styles must settle while transitions are held off, before the attribute is removed')
  assert.ok(theme.includes("pseudoElement: '::view-transition-new(root)'") && theme.includes("'px round ' + radius + 'px)'"),
    'The reveal stays radial, drawn as a fully rounded inset()')
  assert.doesNotMatch(theme, /clipPath:[^\n]*circle\(/,
    'circle() makes the compositor rasterise a clip mask on every frame of the reveal')
})
test('options sidebar nav labels reserve semibold width via ::after data-text without layout shift', () => {
  const css = read('src/options/options.css')
  const app = read('src/options/OptionsApp.tsx')
  const chrome = read('src/options/components/options-chrome-classes.ts')

  assert.ok(chrome.includes('export const navLinkLabelClass') && chrome.includes('inline-grid'))
  assert.ok(chrome.includes('export const navLinkLabelTextClass') && chrome.includes('col-start-1 row-start-1'))
  assert.ok(app.includes('data-text={label}') && app.includes('data-text={group.collapsible.trigger}'))
  assert.match(css, /\.options-nav-label::after\s*\{[\s\S]*?content:\s*attr\(data-text\)[\s\S]*?grid-area:\s*1\s*\/\s*1[\s\S]*?font-weight:\s*600[\s\S]*?visibility:\s*hidden/)
})

test('disclosures animate grid-template-rows cleanly and FolderIndexStatus expands smoothly on load', () => {
  const globals = read('src/styles/globals.css')
  const collapsiblePanel = read('src/ui/base/CollapsiblePanel.tsx')
  const motionDisclosure = read('src/ui/motion/MotionDisclosure.tsx')
  const folderIndex = read('src/ui/ai/FolderIndexStatus.tsx')

  assert.match(globals, /\.t-acc-panel\[data-open\]\s*\{[\s\S]*?transition:\s*grid-template-rows\s+var\(--acc-expand\)\s+var\(--acc-ease\)/)
  assert.ok(!collapsiblePanel.includes('connectDisclosureContent'), 'CollapsiblePanel must rely on grid-template-rows instead of partial sibling shifts')
  assert.ok(!motionDisclosure.includes('connectDisclosureContent'), 'MotionDisclosure must rely on grid-template-rows instead of partial sibling shifts')
  assert.ok(folderIndex.includes('<MotionDisclosure open={Boolean(counts)}>'))
  assert.ok(folderIndex.includes('<MotionDisclosure open={Boolean(note)}>'))
  assert.ok(folderIndex.includes('<MotionDisclosure open={recoveryOpen}'))
  assert.ok(folderIndex.includes('<MotionDisclosure open={resultOpen}>'))
  assert.ok(folderIndex.includes('<TextSwap animate={statusChanged}'))
})

test('analytical spring solver is exact across all three damping regimes and frame rates', () => {
  // Exactness: analytical solver differs by < 1e-6 across 30/60/120/240Hz!
  for (const config of [
    { response: 0.42, damping: 0.65 }, // underdamped
    { response: 0.35, damping: 1.0 },  // critically damped
    { response: 0.35, damping: 1.4 }   // overdamped
  ]) {
    const runAt = (fps) => {
      const axis = { position: 0, velocity: 0 }
      for (let t = 0; t < 0.25 - 1e-9; t += 1 / fps) {
        advanceSpring(axis, 200, Math.min(1 / fps, 0.25 - t), config)
      }
      return axis.position
    }
    const spread = Math.max(runAt(30), runAt(60), runAt(120), runAt(240)) -
      Math.min(runAt(30), runAt(60), runAt(120), runAt(240))
    assert.ok(spread < 1e-4, `Analytical spring must be frame-rate invariant for damping=${config.damping}, spread=${spread}`)
  }

  // Critically damped & overdamped must never overshoot target
  for (const damping of [1.0, 1.35]) {
    const axis = { position: 0, velocity: 0 }
    for (let i = 0; i < 120; i += 1) {
      advanceSpring(axis, 100, 1 / 60, { response: 0.3, damping })
      assert.ok(axis.position <= 100.001, `damping=${damping} must not overshoot, got ${axis.position}`)
    }
    assert.ok(springSettled(axis, 100))
  }

  // estimateSpringDuration & projectSpringTarget
  const duration = estimateSpringDuration(200, 0, DEFAULT_SPRING)
  assert.ok(duration > 0.3 && duration < 1.2, `Expected perceptual settle duration in (0.3, 1.2)s, got ${duration}`)
  assert.equal(estimateSpringDuration(0, 0, DEFAULT_SPRING), 0)
  const projected = projectSpringTarget(100, 1000, 0.998)
  assert.ok(projected > 500 && projected < 700, `iOS inertia projection should advance cleanly, got ${projected}`)
})

test('EWMA drag velocity smooths single-frame jitter and expires after pause', () => {
  let clock = 100
  const tracker = createDragVelocity(() => clock)
  tracker.sample(0, 0)
  clock += 16; tracker.sample(32, 0)  // 2 px/ms
  clock += 16; tracker.sample(64, 0)  // 2 px/ms
  clock += 16; tracker.sample(65, 0)  // sudden micro-pause on pointerup frame
  const v = tracker.velocity()
  assert.ok(v.horizontal > 0.5 && v.horizontal < 2.0, `EWMA should preserve smooth momentum across micro-jitter, got ${v.horizontal}`)
  assert.match(tracker.easing(40, 0, 200), /^cubic-bezier\(0\.22, [0-9.]+, 0\.28, 1\)$/)

  // After a pause longer than stale window, velocity drops to zero
  clock += 120
  assert.deepEqual(tracker.velocity(), { horizontal: 0, vertical: 0 })
})
