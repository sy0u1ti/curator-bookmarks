import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseEgoSpaceArg, runEgoScenario } from '../testing/ego-qa-extension.mjs'

const sharedStem = '沿海城市步行调查与公共设施资料汇总共同前缀'
const fixtures = [
  ['工作', '归档', '4101', '项目交付清单'], ['个人', '归档', '4201', '周末阅读笔记'],
  [sharedStem + '工作 团队', '年度', '项目资料', '5101', '蓝图清单'],
  [sharedStem + '个人 计划', '年度', '项目资料', '5201', '私人手绘图'],
  ['唯一目录', '6101', '独立资料卡']
]

const projectPrefix = '大型联合项目资料归档', stagePrefix = '阶段项目共享文件资料'
const quotedParent = '共用资料"\'”’'
const trees = {
  standard: fixtures,
  forks: [[projectPrefix + '甲' + stagePrefix + '工作', '归档', '4101', '项目交付清单'],
    [projectPrefix + '甲' + stagePrefix + '个人', '归档', '4201', '周末阅读笔记'], [projectPrefix + '乙', '归档', '4301', '乙组档案']],
  quotes: [[quotedParent, '工作', '归档', '4101', '项目交付清单'], [quotedParent, '个人', '归档', '4201', '周末阅读笔记']]
}

function seed(trees) {
  const fixture = window.__glassFixture
  if (location.hostname !== '127.0.0.1' || chrome.runtime.id !== 'curator-glass-fixture' || !fixture) throw Error('Expected isolated HTTP bookmark I/O')
  const rows = trees[new URL(location.href).searchParams.get('tree') || 'standard']
  if (!Array.isArray(rows)) throw Error('Unknown test bookmark tree')
  const bar = fixture.tree[0].children[0]
  bar.children = []
  for (const row of rows) {
    const id = row.at(-2), title = row.at(-1)
    let parent = bar
    for (const [depth, name] of row.slice(0, -2).entries()) {
      let folder = parent.children.find(node => !node.url && node.title === name)
      if (!folder) {
        folder = { id: id + '-' + depth, parentId: parent.id, index: parent.children.length, title: name, children: [] }
        parent.children.push(folder)
      }
      parent = folder
    }
    parent.children.push({ id, parentId: parent.id, index: 0, title, url: 'https://folder-context.example.test/' + id, dateAdded: 1780000000000 })
  }
  fixture.data.curatorBookmarkNewTabFolderSettings = { selectedFolderIds: [bar.id], hideFolderNames: false }
  fixture.data.curatorBookmarkPopupPreferences = { naturalSearchEnabled: false }
}

async function serveBuild() {
  const root = path.resolve('dist')
  const shim = await readFile('src/newtab/glass-browser-fixture.mjs', 'utf8')
  const pages = new Map()
  for (const surface of ['popup', 'sidepanel', 'options', 'newtab']) {
    const route = '/src/' + surface + '/' + surface + '.html'
    const html = await readFile(path.join(root, route), 'utf8')
    assert.ok(html.includes('<head>'), 'Missing build entry: ' + route)
    pages.set(route, html.replace('<head>', () => '<head><script>' + shim + '\n;(' + seed.toString() + ')(' + JSON.stringify(trees) + ')</script>'))
  }
  const types = { '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.webp': 'image/webp', '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.json': 'application/json' }
  const server = createServer(async (req, res) => {
    try {
      const route = decodeURIComponent(new URL(req.url, 'http://127.0.0.1').pathname)
      res.setHeader('cache-control', 'no-store')
      if (pages.has(route)) { res.setHeader('content-type', 'text/html; charset=utf-8'); res.end(pages.get(route)); return }
      if (route === '/wallpaper.svg') { res.setHeader('content-type', 'image/svg+xml'); res.end('<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600"><rect width="100%" height="100%" fill="#24272a"/></svg>'); return }
      const file = path.resolve(root, route.startsWith('/_favicon/') ? 'src/assets/icon16.png' : '.' + route)
      if (!file.startsWith(root + path.sep) || !types[path.extname(file)]) { res.writeHead(404); res.end(); return }
      const data = await readFile(file)
      res.setHeader('content-type', types[path.extname(file)]); res.end(data)
    } catch (error) {
      if (error.code !== 'ENOENT') console.error('Folder context fixture:', req.url, error)
      res.writeHead(error.code === 'ENOENT' ? 404 : 500); res.end()
    }
  })
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
  return server
}

async function resultIds(page, tab, expected, rows = fixtures) {
  const state = { tab, expected: [...expected].sort(), known: rows.map(row => [row.at(-2), row.at(-1)]) }
  const inspect = ({ tab, known }) => tab
    ? [...document.querySelectorAll('#newtab-search-suggestions [role=option]:not([data-syntax-autocomplete])')]
      .filter(node => node.getAttribute('aria-label')?.startsWith('打开书签：'))
      .map(node => known.find(([id, title]) => node.getAttribute('aria-label') === '打开书签：' + title && node.innerText.includes('folder-context.example.test/' + id))?.[0] || 'unidentified').sort()
    : [...document.querySelectorAll('.popup-main-row[data-bookmark-id]')].map(node => node.dataset.bookmarkId).sort()
  await page.waitForFunction('(' + inspect.toString() + ')(' + JSON.stringify(state) + ').join() === ' + JSON.stringify(state.expected.join()), undefined, { timeout: 8000 })
  const actual = await page.evaluate(inspect, state)
  assert.deepEqual(actual, state.expected)
  return actual
}

async function inspectRows(page, selectors) {
  return page.evaluate(({ options, input, tab }) => {
    const items = [...document.querySelectorAll(options)]
    const list = items[0]?.parentElement
    const below = document.querySelector(tab ? '.bookmark-tile' : '.popup-workspace')
    const container = document.querySelector('#popup-root')
    return {
      viewport: innerWidth, container: container?.getBoundingClientRect().width ?? null,
      containerName: container && getComputedStyle(container).containerName, listWidth: list?.getBoundingClientRect().width,
      overflow: document.documentElement.scrollWidth - innerWidth, listTop: below?.getBoundingClientRect().top ?? null,
      focus: document.activeElement === document.querySelector(input),
      options: items.map(node => {
        const [primary, alias] = node.children[1].children
        const count = node.lastElementChild, rect = node.getBoundingClientRect(), text = primary.getBoundingClientRect(), side = alias?.getBoundingClientRect()
        return { text: primary.textContent, alias: alias?.textContent ?? '', count: count.textContent,
          active: node.getAttribute('aria-selected') === 'true', height: rect.height, width: rect.width,
          primaryX: text.x, primaryRight: text.right, aliasX: side?.x, aliasRight: side?.right, countRight: count.getBoundingClientRect().right,
          rowRight: rect.right, aliasFits: !!alias && alias.scrollWidth <= alias.clientWidth + 1 && Math.abs(side.top + side.height / 2 - text.top - text.height / 2) < 1.1,
          primaryFits: primary.scrollWidth <= primary.clientWidth + 1 }
      })
    }
  }, selectors)
}

export async function checkFolderContext(task, { origin, shots, only }) {
  const page = task.page('p1'), receipts = []
  const cases = [['popup', 800, 320], ['popup', 800, 390], ['sidepanel', 320, 320], ['sidepanel', 390, 390],
    ['options', 1440, null], ['newtab', 390, null], ['newtab', 768, null], ['newtab', 1440, null],
    ...['forks', 'quotes'].flatMap(tree => [['popup', 800, 320, tree], ['sidepanel', 320, 320, tree], ['newtab', 390, null, tree]])]
  for (const [surface, viewport, width, tree = 'standard'] of cases) {
    if (only && only !== tree) continue
    const tab = surface === 'newtab', prefix = surface + '-' + (width || viewport) + (tree === 'standard' ? '' : '-' + tree), reduced = (width || viewport) === 390
    const input = tab ? 'input[aria-controls="newtab-search-suggestions"]' : '#search-input'
    const options = tab ? '#newtab-search-suggestions [data-syntax-autocomplete]' : '#popup-search-autocomplete [role=option]'
    const selectors = { tab, input, options }, receipt = { surface, viewport, width, reduced, tree }
    let stage = 'load entry'
    const shot = async label => { if (shots) await page.screenshot({ path: path.join(shots, prefix + '-' + label + '.png') }) }
    const nextQuery = async query => {
      await page.fill(input, ''); await page.click(input, { label: 'focus bookmark search' }); await page.fill(input, query)
    }
    const assertQuery = async query => {
      await page.waitForFunction(({ input, query }) => document.querySelector(input)?.value === query, { input, query }, { timeout: 4500 })
      assert.equal(await page.evaluate(input => document.querySelector(input).value, input), query)
    }
    const walkTo = async alias => {
      for (let steps = 0; steps < 6; steps++) {
        const view = await inspectRows(page, selectors)
        assert.ok(view.focus, 'Search lost keyboard focus')
        if (view.options.some(row => row.active && row.alias.includes(alias))) return
        await page.press(input, 'ArrowDown')
      }
      throw Error('Cannot reach folder ' + alias + ' by keyboard')
    }
    try {
      await page.cdp('Emulation.setDeviceMetricsOverride', { width: viewport, height: 900, mobile: false, deviceScaleFactor: 1 })
      await page.cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: reduced ? 'reduce' : 'no-preference' }] })
      await page.goto(origin + '/src/' + surface + '/' + surface + '.html?tree=' + tree + (surface === 'options' ? '#bookmarks' : ''))
      assert.equal(await page.evaluate(() => chrome.runtime.id), 'curator-glass-fixture')
      await page.waitForSelector(input, { state: 'visible', timeout: 12000 })
      if (surface === 'popup') await page.evaluate(width => { document.querySelector('#popup-root').style.width = width + 'px' }, width)
      await page.evaluate(() => document.fonts.ready.then(() => true))
      stage = 'short query and visible folder context'
      await nextQuery('in:归档'); await page.waitForSelector(options, { state: 'visible' })
      if (tree !== 'standard') {
        const rows = trees[tree], words = tree === 'forks' ? ['工作', '个人', '乙'] : ['工作', '个人']
        receipt.manual = await resultIds(page, tab, rows.map(row => row.at(-2)), rows)
        receipt.geometry = await inspectRows(page, selectors)
        if (width) assert.equal(receipt.geometry.container, width)
        await shot('choices')
        receipt.ink = await page.evaluate(({ options, words }) => words.map(word => {
          const aliases = [...document.querySelectorAll(options)].map(row => row.children[1].children[1]).filter(node => node?.textContent.includes(word))
          if (aliases.length !== 1) throw Error('Expected one rendered parent containing ' + word + ', got ' + aliases.length)
          const alias = aliases[0], range = document.createRange(), walker = document.createTreeWalker(alias, NodeFilter.SHOW_TEXT)
          for (let node = walker.nextNode(); node; node = walker.nextNode()) {
            const start = node.textContent.indexOf(word)
            if (start < 0) continue
            range.setStart(node, start); range.setEnd(node, start + word.length)
            const ink = range.getBoundingClientRect(), slot = alias.getBoundingClientRect()
            return { word, label: alias.textContent, left: ink.left, right: ink.right, slotLeft: slot.left, slotRight: slot.right,
              width: ink.width, fits: alias.scrollWidth <= alias.clientWidth + 1, rects: range.getClientRects().length }
          }
          throw Error('Cannot measure ' + word)
        }), { options, words })
        for (const glyph of receipt.ink) assert.ok(glyph.width > 0 && glyph.rects === 1 && glyph.fits && glyph.left >= glyph.slotLeft - 1 && glyph.right <= glyph.slotRight + 1, JSON.stringify(glyph))
        const archiveRows = receipt.geometry.options.filter(row => row.text === 'in:归档')
        assert.equal(archiveRows.length, words.length)
        assert.ok(archiveRows.every(row => Math.abs(row.height - 30) < 0.01 && row.primaryFits))
        const names = (await page.cdp('Accessibility.getFullAXTree')).nodes.filter(node => !node.ignored && node.role?.value === 'option').map(node => node.name?.value || '').filter(name => name.includes('in:归档'))
        for (const word of words) assert.equal(names.filter(name => name.includes(word)).length, 1)
        receipt.ax = names; receipt.selections = []
        for (const [index, word] of words.entries()) {
          await nextQuery('in:归档'); await page.waitForSelector(options)
          if (index === 0) {
            const id = await page.evaluate(({ options, word }) => {
              const matches = [...document.querySelectorAll(options)].filter(node => node.children[1].firstElementChild.textContent === 'in:归档' && node.children[1].children[1]?.textContent.includes(word))
              if (matches.length !== 1 || !matches[0].id) throw Error('Expected a unique visible archive option for ' + word)
              return matches[0].id
            }, { options, word })
            await page.click('#' + id, { label: 'pick folder by displayed context' })
          } else { await walkTo(word); await page.press(input, 'Tab') }
          const target = tree === 'quotes' ? word + ' / 归档' : '书签栏 / ' + rows[index][0] + ' / 归档'
          await assertQuery('in:"' + target + '" ')
          receipt.selections.push({ word, query: await page.evaluate(input => document.querySelector(input).value, input), ids: await resultIds(page, tab, [rows[index].at(-2)], rows) })
        }
        if (tree === 'quotes') {
          await nextQuery('-folder:归档'); await page.waitForSelector(options); await walkTo('工作'); await page.press(input, 'Enter')
          await assertQuery('-folder:"工作 / 归档" '); receipt.negative = await resultIds(page, tab, ['4201'], rows)
        }
        await shot('result'); receipts.push(receipt); console.log(prefix, JSON.stringify(receipt.selections)); continue
      }
      await resultIds(page, tab, ['4101', '4201'])
      const first = await inspectRows(page, selectors)
      assert.deepEqual(first.options.map(row => row.alias).sort(), ['个人', '工作'].sort(), 'Different archive folders must have different visible parents')
      if (width) { assert.ok(Math.abs(first.container - width) < 1); assert.equal(first.containerName, 'popup') }
      assert.equal(first.viewport, viewport); assert.ok(first.listWidth > 0 && first.overflow <= 1)
      const verifyLines = (view, word) => {
        for (const row of view.options) {
          assert.equal(row.text, word)
          assert.ok(Math.abs(row.height - 30) < 0.01, `Expected a 30px folder suggestion, measured ${row.height}px`)
          assert.equal(row.count, '1')
          assert.ok(row.primaryFits && row.aliasFits && row.aliasX >= row.primaryRight - 1 && row.aliasRight < row.countRight && row.countRight <= row.rowRight)
          assert.ok(Math.abs(row.countRight - view.options[0].countRight) <= 1)
        }
      }
      verifyLines(first, 'in:归档')
      const ax = (await page.cdp('Accessibility.getFullAXTree')).nodes.filter(node => !node.ignored && node.role?.value === 'option')
        .map(node => node.name?.value || '').filter(name => name.includes('in:归档'))
      for (const branch of ['个人', '工作']) assert.equal(ax.filter(name => name.includes(branch)).length, 1, JSON.stringify(ax))
      await shot('choices'); await page.press(input, 'ArrowDown'); await page.press(input, 'ArrowUp')
      const after = await inspectRows(page, selectors)
      assert.ok(after.focus && first.listTop !== null && Math.abs(after.listTop - first.listTop) <= 1)
      for (const [index, row] of after.options.entries()) for (const key of ['primaryX', 'aliasX', 'countRight']) assert.ok(Math.abs(row[key] - first.options[index][key]) < 1.1)
      receipt.geometry = first; receipt.ax = ax
      stage = 'mouse work, keyboard personal'
      await page.click(options + ':has-text("工作")', { label: 'select work archive' }); await assertQuery('in:"书签栏 / 工作 / 归档" ')
      receipt.mouse = await resultIds(page, tab, ['4101']); await shot('work-result')
      await nextQuery('in:归档'); await page.waitForSelector(options); await walkTo('个人'); await page.press(input, 'Tab')
      await assertQuery('in:"书签栏 / 个人 / 归档" '); receipt.keyboard = await resultIds(page, tab, ['4201'])
      stage = 'dismiss and negate'
      await nextQuery('in:归档'); await page.waitForSelector(options); await page.press(input, 'Escape'); await assertQuery('in:归档')
      await page.waitForFunction(sel => ![...document.querySelectorAll(sel)].some(n => !n.closest('[inert],[hidden],[aria-hidden="true"]') && n.getBoundingClientRect().height), options)
      await nextQuery('-in:归档'); await page.waitForSelector(options); await walkTo('工作'); await page.press(input, 'Enter')
      await assertQuery('-in:"书签栏 / 工作 / 归档" '); receipt.negative = await resultIds(page, tab, ['4201', '5101', '5201', '6101'])
      stage = 'long ancestor and unique name'
      await nextQuery('folder:项目资料'); await page.waitForSelector(options); const long = await inspectRows(page, selectors)
      verifyLines(long, 'folder:项目资料'); assert.equal(long.options.length, 2)
      for (const branch of ['工作 团队', '个人 计划']) assert.equal(long.options.filter(row => row.alias.includes(branch)).length, 1)
      receipt.long = long.options; await shot('long'); await walkTo('个人 计划'); await page.press(input, 'Tab')
      await assertQuery('folder:"书签栏 / ' + sharedStem + '个人 计划 / 年度 / 项目资料" '); receipt.spaced = await resultIds(page, tab, ['5201'])
      await nextQuery('in:唯一'); await page.waitForSelector(options); await page.press(input, 'Tab'); await assertQuery('in:唯一目录 ')
      receipt.unique = await resultIds(page, tab, ['6101']); receipts.push(receipt)
      console.log(prefix, 'container', first.container, 'list', first.listWidth, 'mouse', receipt.mouse, 'keyboard', receipt.keyboard)
    } catch (error) {
      const detail = await page.evaluate(({ input, options }) => ({ path: location.pathname + location.hash, query: document.querySelector(input)?.value,
        options: [...document.querySelectorAll(options)].map(n => n.textContent), errors: window.__glassFixture?.errors, page: document.body.innerText.slice(0,480) }), { input, options })
      await shot('failure'); throw new Error(prefix + ' / ' + stage + ': ' + error.message + '; ' + JSON.stringify(detail), { cause: error })
    }
  }
  if (shots) await writeFile(path.join(shots, 'receipts.json'), JSON.stringify(receipts))
  return receipts.map(({ surface, width, viewport, tree, mouse, keyboard, negative, spaced, unique, selections }) => ({ surface, width, viewport, tree, mouse, keyboard, negative, spaced, unique, selections }))
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const index = process.argv.indexOf('--case'), only = index < 0 ? null : process.argv[index + 1]
  if (index >= 0 && !Object.hasOwn(trees, only)) throw Error('Unknown test case')
  const root = path.resolve('.tmp-test'); await mkdir(root, { recursive: true })
  const temp = await mkdtemp(path.join(root, 'folder-context-'))
  const shots = process.argv.includes('--screenshots') ? await mkdtemp(path.resolve('output', 'folder-context-')) : null
  if (shots) console.log('Review evidence:', shots)
  const server = await serveBuild()
  try {
    await runEgoScenario({ root: temp, space: parseEgoSpaceArg(), title: 'Curator folder context QA', scenarioFile: process.argv[1],
      exportName: 'checkFolderContext', config: { origin: 'http://127.0.0.1:' + server.address().port, shots, only } })
  } finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)) }
}
