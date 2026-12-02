import assert from 'node:assert/strict'
import { mkdir, mkdtemp } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseEgoSpaceArg, prepareIsolatedQaExtension, runEgoScenario } from '../testing/ego-qa-extension.mjs'
import { extensionCommand } from '../testing/ego-extension-command.mjs'

const input = 'input[aria-label="将标签 Source 合并到"]'
const rail = '[aria-label="候选目标标签"]'

async function openEditor(page) {
  await page.waitForFunction(() => [...document.querySelectorAll('#insights-tags-panel li')].some(row => row.querySelector('button .truncate')?.textContent === 'Source'))
  await page.evaluate(() => {
    const row = [...document.querySelectorAll('#insights-tags-panel li')].find(row => row.querySelector('button .truncate')?.textContent === 'Source')
    const button = [...row.querySelectorAll('button')].find(item => item.textContent === '合并到…')
    button.scrollIntoView({ block: 'center' })
    button.click()
  })
  await page.waitForSelector(input)
}

function geometry(page) {
  return page.evaluate(selector => {
    const slot = document.querySelector(selector)
    return [slot.clientHeight, slot.closest('li').offsetHeight, document.documentElement.scrollWidth > innerWidth]
  }, rail)
}

async function seed(page) {
  await page.evaluate(async () => {
    if (!chrome.runtime.getManifest().name.startsWith('Curator QA ')) throw Error('Not a QA extension')
    const bookmark = await chrome.bookmarks.create({ parentId: '1', title: 'QA note', url: 'https://example.test/note' })
    const now = Date.now()
    const record = { bookmarkId: bookmark.id, title: bookmark.title, url: bookmark.url, tags: ['Source'], manualTags: ['Source'], notes: 'A plain note\n\n> Quoted line\nhttps://example.test/note#:~:text=Quoted', updatedAt: now }
    await chrome.storage.local.set({ curatorBookmarkTagIndex: { version: 1, records: { [bookmark.id]: record }, updatedAt: now } })
  })
  await page.reload()
  await openEditor(page)
  const solo = await geometry(page)
  await page.fill(input, 'Fresh')
  await page.waitForFunction(() => document.querySelector('[aria-label="候选目标标签"]').textContent.includes('新标签『Fresh』'))
  assert.deepEqual(await geometry(page), solo)
  assert.equal(solo[0], 32)
  await page.evaluate(async () => {
    const labels = ['Rust','Big Data','Source Docs','网页设计', ...Array.from({ length: 8 }, (_, index) => 'Long Candidate ' + index), 'Source']
    await chrome.storage.local.set({ curatorBookmarkRoutingRules: labels.map((label, index) => ({ id: 'qa-' + index, name: label, enabled: true, field: 'domain', operator: 'equals', pattern: 'qa' + index + '.invalid', targetFolderPath: '', addTags: [label] })) })
  })
}

async function checkView(page, options, shot) {
  await page.goto(options + '#insights:tags')
  await page.reload()
  await openEditor(page)
  await page.fill(input, 'Long')
  await page.waitForFunction(() => document.querySelectorAll('[aria-label="候选目标标签"] button').length === 8)
  const initial = await geometry(page)
  assert.equal(initial[0], 32)
  assert.equal(initial[2], false)
  assert.equal(await page.evaluate(selector => document.querySelector(selector).hasAttribute('list'), input), false)
  await shot(rail, 'tags')
  for (const [draft, expected, selected] of [['#Rust','Rust',true],['Big  Data','Big Data',true],['#Source','相同',false],['网页','无效',false],['Fresh','新标签『Fresh』',false],['rUsT','Rust',true]]) {
    await page.fill(input, draft)
    await page.waitForFunction(({ expected, selected }) => {
      const slot = document.querySelector('[aria-label="候选目标标签"]')
      const pressed = slot.querySelector('[aria-pressed="true"]')
      return slot.textContent.includes(expected) && (selected ? pressed?.textContent.includes(expected) : !pressed)
    }, { expected, selected })
    assert.deepEqual(await geometry(page), initial, draft)
  }
  const tagPadding = await page.evaluate(selector => {
    const field = document.querySelector(selector)
    for (const key of ['Enter','Escape']) field.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, isComposing: true, keyCode: 229 }))
    return [field, field.parentElement.querySelector('button')].map(node => getComputedStyle(node).paddingLeft)
  }, input)
  assert.deepEqual(tagPadding, ['12px','12px'])
  assert.equal(await page.evaluate(selector => document.querySelector(selector)?.value, input), 'rUsT')
  await page.goto(options + '#insights:highlights')
  await page.waitForSelector('#insights-highlights-panel blockquote')
  const notes = await page.evaluate(() => {
    const scope = document.getElementById('insights-highlights-panel')
    const quote = scope.querySelector('blockquote').parentElement
    const plain = [...scope.querySelectorAll('p')].find(node => node.textContent === 'A plain note')
    const sides = node => ['borderTopWidth','borderRightWidth','borderBottomWidth','borderLeftWidth'].map(prop => getComputedStyle(node)[prop])
    return { quote: sides(quote), plain: sides(plain), padding: getComputedStyle(scope.querySelector('.base-input')).paddingLeft, filters: [...scope.querySelectorAll('.base-toggle-group-item')].map(node => getComputedStyle(node).paddingTop), icons: scope.querySelectorAll('.t-icon-swap').length, overflow: document.documentElement.scrollWidth > innerWidth }
  })
  assert.deepEqual(notes, { quote: ['0px','0px','0px','2px'], plain: ['0px','0px','0px','0px'], padding: '12px', filters: ['0px','0px','0px'], icons: 3, overflow: false })
  await shot('#insights-highlights-panel blockquote', 'notes')
  await page.goto(options + '#rules:rules')
  await page.waitForSelector('#rules-new-rule')
  await page.click('#rules-new-rule')
  await page.waitForSelector('#rules-new-pattern')
  await page.fill('#rules-new-pattern', 'https://www.GitHub.com/features')
  await page.evaluate(() => document.getElementById('rules-new-pattern').blur())
  await page.waitForFunction(() => document.getElementById('rules-new-pattern').value === 'github.com')
  await shot('#rules-new-pattern', 'rules')
  const gaps = await page.evaluate(() => [...document.querySelectorAll('#rules-rules-panel .base-select')].map(node => getComputedStyle(node).rowGap))
  assert.deepEqual(gaps, ['8px'])
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false)
  await page.press('#rules-new-pattern', 'Escape')
  await page.waitForFunction(() => !document.getElementById('rules-new-pattern'))
}

export async function checkTagManagementPanels(task, { extension, screenshots }) {
  const page = task.page('p1')
  await page.goto('chrome://extensions/')
  const { id } = await extensionCommand(task, page, 'Extensions.loadUnpacked', { path: extension })
  const options = 'chrome-extension://' + id + '/src/options/options.html'
  const views = []
  try {
    await page.goto(options + '#insights:tags')
    await seed(page)
    for (const width of [1440, 768, 390]) {
      for (const scheme of ['light', 'dark']) {
        await page.cdp('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false })
        await page.cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: scheme }] })
        await checkView(page, options, async (selector, name) => {
          if (!screenshots) return
          await page.evaluate(selector => document.querySelector(selector).scrollIntoView({ block: 'center' }), selector)
          await page.screenshot({ path: path.join(screenshots, name + '-' + width + '-' + scheme + '.png') })
        })
        views.push(width + '/' + scheme)
      }
    }
    await page.goto(options + '#insights:tags')
    await page.reload()
    await openEditor(page)
    await page.fill(input, 'rUsT')
    await page.press(input, 'Enter')
    await page.waitForFunction(async () => {
      const rules = (await chrome.storage.local.get('curatorBookmarkRoutingRules')).curatorBookmarkRoutingRules
      return rules.find(rule => rule.name === 'Source')?.addTags[0] === 'Rust' && [...document.querySelectorAll('#insights-tags-panel li')].some(row => row.querySelector('button .truncate')?.textContent === 'Rust' && row.textContent.includes('1 条'))
    })
    assert.deepEqual(await page.evaluate(() => window.__curatorQa.errors), [])
    return { views, candidateHeight: 32, storedTarget: 'Rust' }
  } finally {
    await page.goto('chrome://extensions/')
    await extensionCommand(task, page, 'Extensions.uninstall', { id })
  }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const parent = path.resolve('.tmp-test')
  await mkdir(parent, { recursive: true })
  const root = await mkdtemp(path.join(parent, 'tag-panels-'))
  const extension = await prepareIsolatedQaExtension({ name: 'Curator QA Tag Panels', root, entries: ['options'] })
  const screenshots = process.argv.includes('--screenshots') ? path.join(parent, 'r54-panel-screenshots') : null
  if (screenshots) await mkdir(screenshots, { recursive: true })
  await runEgoScenario({ root, space: parseEgoSpaceArg(), title: 'Curator QA Tag Panels', scenarioFile: process.argv[1], exportName: 'checkTagManagementPanels', config: { extension, screenshots } })
}
