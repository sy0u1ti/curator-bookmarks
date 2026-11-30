import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { getEgoExecutable } from '../testing/ego-qa-extension.mjs'
import { extensionCommand } from '../testing/ego-extension-command.mjs'

const execute = promisify(execFile)
const panel = '#settings-bulk-link-import'
const paste = '#bulk-link-paste-input'
const submit = '#bulk-link-import-submit'
const original = 'https://docs.example.com/start?id=7&utm_source=feed'
const variant = original.replace('feed', 'mail')
const business = original.replace('id=7', 'id=8')
const chapter = original + '#chapter'
const draft = [original, variant, business, chapter].join('\n')
const cleaned = ['https://docs.example.com/start?id=7', 'https://docs.example.com/start?id=8', 'https://docs.example.com/start?id=7#chapter']

async function library(page) {
  return page.evaluate(async () => {
    const pending = [...await chrome.bookmarks.getTree()], rows = []
    while (pending.length) {
      const node = pending.pop()
      if (node.url) rows.push({ id: node.id, url: node.url, title: node.title })
      if (node.children) pending.push(...node.children)
    }
    return rows
  })
}

async function expectPreview(page, urls, checked, counts) {
  const selected = checked.filter(Boolean).length
  await page.waitForFunction(({ urls, selected, counts }) => {
    const card = document.querySelector('#settings-bulk-link-import')
    const text = card?.innerText || ''
    return card?.querySelectorAll('li [role="checkbox"]').length === urls.length &&
      card.querySelector('#bulk-link-import-submit')?.innerText.includes('导入 ' + selected + ' 条链接') &&
      ['文本去重 ', '已存在 ', '新链接 '].every((label, index) => text.includes(label + counts[index]))
  }, { urls, selected, counts })
  const rows = await page.evaluate(selector => [...document.querySelectorAll(selector + ' li')].map(row => ({
    url: row.querySelector('span.truncate[title]')?.title,
    checked: row.querySelector('[role="checkbox"]')?.getAttribute('aria-checked') === 'true'
  })), panel)
  assert.deepEqual(rows, urls.map((url, index) => ({ url, checked: checked[index] })))
  assert.equal(await page.evaluate(selector => document.querySelector(selector).value, paste), draft)
}

async function dedupeCase(page, seed, base, rawMode, screenshots) {
  const baseline = await library(seed)
  assert.ok(!baseline.some(node => [original, variant, business, chapter, ...cleaned].includes(node.url)))
  const stored = await seed.evaluate(url => chrome.bookmarks.create({ parentId: '1', title: 'R9 original', url }), original)
  const before = await library(seed)
  assert.ok(before.some(node => node.id === stored.id && node.url === original))
  await page.goto(base + '/src/options/options.html?fixture=' + (rawMode ? 'raw' : 'default') + '#backup:bulk-links')
  await page.waitForSelector(paste)
  await page.fill(paste, draft)
  await expectPreview(page, cleaned, [false, true, true], [1, 1, 2])
  if (rawMode) {
    await page.click('#bulk-link-clean-tracking', { label: 'compare original URL strings' })
    await expectPreview(page, [original, variant, business, chapter], [false, true, true, true], [0, 1, 3])
    await page.click('#bulk-link-skip-existing', { label: 'allow an existing link' })
    await expectPreview(page, [original, variant, business, chapter], [true, true, true, true], [0, 1, 3])
    await page.click(panel + ' button:text-is("取消全选")', { label: 'clear the preview selection' })
    await page.click(panel + ' li:has(span[title="' + original + '"]) [role="checkbox"]', { label: 'select only original link' })
    await expectPreview(page, [original, variant, business, chapter], [true, false, false, false], [0, 1, 3])
  }
  if (screenshots) {
    await page.evaluate(selector => document.querySelector(selector + ' ul').scrollIntoView({ block: 'center' }), panel)
    await page.screenshot({ path: path.join(screenshots, rawMode ? 'raw-selection.png' : 'default-preview.png') })
  }
  const expected = rawMode ? [original] : cleaned.slice(1)
  await page.click(submit, { label: 'submit selected bookmark links' })
  await page.waitForFunction(count => document.querySelector('#bulk-link-import-status')?.textContent.includes('已导入 ' + count + ' 条链接'), expected.length)
  const after = await library(seed)
  const added = after.filter(node => !before.some(previous => previous.id === node.id))
  assert.deepEqual(added.map(node => node.url).sort(), [...expected].sort())
  assert.equal(new Set(added.map(node => node.id)).size, expected.length)
  assert.deepEqual(after.filter(node => before.some(previous => previous.id === node.id)), before)
  for (const node of [...added, stored]) await seed.evaluate(id => chrome.bookmarks.remove(id), node.id)
  assert.deepEqual(await library(seed), baseline)
  return { mode: rawMode ? 'raw, allow duplicate' : 'clean, skip existing', original: stored.id, added }
}

export async function checkBulkImport(config) {
  const task = await taskSpace('Curator QA native bulk link import')
  await writeFile(path.join(config.root, 'space.json'), JSON.stringify(task.spaceId))
  const management = task.page('p1')
  await management.goto('chrome://version/')
  const actualProfile = await management.evaluate(() => document.querySelector('#profile_path')?.textContent.trim())
  assert.equal(path.dirname(await realpath(actualProfile)), await realpath(config.profile), 'Refusing to use bookmarks outside the disposable Ego profile')
  await management.goto('chrome://extensions/')
  const { id } = await extensionCommand(task, management, 'Extensions.loadUnpacked', { path: config.extension })
  try {
    const base = 'chrome-extension://' + id
    const seed = await task.newPage(), page = await task.newPage()
    await seed.goto(base + '/src/options/options.html#general')
    await seed.evaluate(() => chrome.storage.local.set({ curatorAutoCleanUrlOnCreate: false }))
    await page.cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false })
    const cases = []
    for (const rawMode of [false, true]) cases.push(await dedupeCase(page, seed, base, rawMode, config.screenshots))
    console.log('R9-1 native bookmark receipts:', JSON.stringify(cases))
  } finally {
    await extensionCommand(task, management, 'Extensions.uninstall', { id })
  }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const browserPath = process.env.EGO_LITE_EXECUTABLE || (process.platform === 'win32'
    ? path.join(process.env.ProgramFiles, 'Citro Labs/ego lite/Application/ego.exe') : '')
  if (!browserPath) throw new Error('Set EGO_LITE_EXECUTABLE to the installed Ego Lite browser executable')
  const parent = path.resolve('.tmp-test')
  await mkdir(parent, { recursive: true })
  const root = await mkdtemp(path.join(parent, 'bulk-link-native-'))
  const profile = path.join(root, 'profile'), service = 'curator-qa-' + randomUUID()
  const screenshots = process.argv.includes('--screenshots') ? await mkdtemp(path.join(parent, 'bulk-link-shots-')) : null
  const env = { ...process.env, TEMP: root, TMP: root, TMPDIR: root }
  const browser = spawn(browserPath, ['--headless=new', '--user-data-dir=' + profile, '--ego-server-name=' + service,
    '--no-first-run', '--no-default-browser-check', '--disable-sync', '--disable-background-networking', '--enable-unsafe-extension-debugging', 'about:blank'], { env, windowsHide: true, stdio: 'ignore' })
  const closed = new Promise((resolve, reject) => { browser.once('exit', resolve); browser.once('error', reject) })
  async function ego(script) {
    const { stdout, stderr } = await execute(getEgoExecutable(), ['--ego-server-name=' + service, 'nodejs', '-e', script], { env, windowsHide: true, timeout: 120000, maxBuffer: 2 * 1024 * 1024 })
    if (stdout) process.stdout.write(stdout)
    if (stderr) process.stderr.write(stderr)
  }
  try {
    await new Promise((resolve, reject) => { browser.once('spawn', resolve); browser.once('error', reject) })
    const config = { root, profile, extension: path.resolve('dist'), screenshots }
    await writeFile(path.join(root, 'scenario.mjs'), 'import { checkBulkImport } from ' + JSON.stringify(import.meta.url) + ';\nawait checkBulkImport(' + JSON.stringify(config) + ');\n')
    await ego('await import(' + JSON.stringify(pathToFileURL(path.join(root, 'scenario.mjs')).href) + ')')
    if (screenshots) console.log('Rendered screenshots:', screenshots)
  } finally {
    try {
      let space
      try { space = JSON.parse(await readFile(path.join(root, 'space.json'), 'utf8')) } catch (error) { if (error.code !== 'ENOENT') throw error }
      if (space) await ego('const task=await taskSpace(' + space + ');console.log(await task.finish({keep:[]}))')
    } finally {
      if (browser.exitCode === null) browser.kill()
      await closed
      await rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 })
    }
  }
}
