import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { getEgoExecutable } from '../testing/ego-qa-extension.mjs'
import { extensionCommand } from '../testing/ego-extension-command.mjs'

const execute = promisify(execFile)
const panel = '#url-title-cleaner-panel', filter = '#title-cleaner-keyword'
const cleanLabel = '批量净化选中标题', undoLabel = '撤销本次净化'
const cases = [
  ...['clean', 'undo'].flatMap(direction => [
    { name: direction + '-race', direction, edit: 'rename' },
    { name: direction + '-fallback-match', direction, fault: 'invalid' },
    { name: direction + '-fallback-rename', direction, fault: 'point', edit: 'rename' },
    { name: direction + '-fallback-missing', direction, edit: 'remove' },
    { name: direction + '-unconfirmed', direction, fault: 'both' }
  ]),
  { name: 'stop-during-read', direction: 'clean', stop: true },
  { name: 'volume-one', direction: 'clean', size: 1 },
  { name: 'volume-across-chunk', direction: 'clean', size: 51 }
]

function attachProbe(ids) {
  const probe = window.qaTitle = { ids, token: '', release: null }
  probe.arm = options => {
    if (probe.token || probe.release) throw new Error('Previous title operation is still running')
    Object.assign(probe, { options, ended: false, held: '', fallback: '', reads: [], writes: [], trees: [], inboxTreeReads: 0, otherTreeCallers: [], yields: 0 })
  }
  const send = chrome.runtime.sendMessage.bind(chrome.runtime)
  chrome.runtime.sendMessage = (msg, ...args) => {
    if (msg?.type === 'curator:suppress-auto-bookmark-mutations') {
      if (msg.action === 'begin' && ['bookmark-title-cleaner', 'bookmark-title-cleaner-undo'].includes(msg.reason)) {
        probe.token = msg.token
      } else if (msg.action === 'end' && msg.token === probe.token) {
        probe.token = ''; probe.ended = true
      }
    }
    return send(msg, ...args)
  }
  const get = chrome.bookmarks.get.bind(chrome.bookmarks), tree = chrome.bookmarks.getTree.bind(chrome.bookmarks)
  const localGet = chrome.storage.local.get.bind(chrome.storage.local)
  let inboxReadThisTurn = false
  chrome.storage.local.get = (keys, ...args) => {
    if (probe.token && Array.isArray(keys) && keys.length === 1 && keys[0] === 'curatorBookmarkInboxState') {
      inboxReadThisTurn = true
      queueMicrotask(() => { inboxReadThisTurn = false })
    }
    return localGet(keys, ...args)
  }
  chrome.bookmarks.get = (id, ...args) => {
    if (!probe.token || !probe.ids.includes(id) || typeof args[0] !== 'function') return get(id, ...args)
    probe.reads.push(id)
    const forward = () => get(id, nodes => { if (chrome.runtime.lastError) probe.fallback = id; args[0](nodes) })
    if (id !== probe.ids[1]) return forward()
    if (probe.options.gate === 'read-b') {
      probe.held = 'read-b'; probe.release = forward; return
    }
    if (!probe.options.fault) return forward()
    probe.fallback = id
    if (probe.options.fault === 'invalid') { queueMicrotask(() => args[0]([])); return }
    throw new Error('QA: single bookmark read unavailable')
  }
  chrome.bookmarks.getTree = (...args) => {
    if (probe.token) {
      const id = probe.fallback
      probe.fallback = ''
      if (!id && inboxReadThisTurn) {
        probe.inboxTreeReads++
        inboxReadThisTurn = false
      } else {
        probe.trees.push(id || 'unattributed tree read')
        if (!id && probe.otherTreeCallers.length < 3) probe.otherTreeCallers.push(new Error('whole-tree caller').stack)
      }
      if (id && probe.options.fault === 'both') throw new Error('QA: fresh bookmark tree unavailable')
    }
    return tree(...args)
  }
  const update = chrome.bookmarks.update.bind(chrome.bookmarks)
  chrome.bookmarks.update = (id, changes, ...args) => {
    if (!probe.token || typeof args[0] !== 'function') return update(id, changes, ...args)
    probe.writes.push([id, changes.title])
    return update(id, changes, node => {
      if (!chrome.runtime.lastError && id === probe.ids[0] && probe.options.gate === 'after-a') {
        probe.held = 'after-a'; probe.release = () => args[0](node); return
      }
      args[0](node)
    })
  }
  const timer = window.setTimeout.bind(window)
  window.setTimeout = (fn, ms, ...args) => { if (probe.token && ms === 0) probe.yields++; return timer(fn, ms, ...args) }
}

async function clickButton(page, label, action) {
  await page.waitForFunction(({ panel, label }) => [...document.querySelectorAll(panel + ' button')].some(button => button.innerText.trim().startsWith(label) && !button.disabled), { panel, label })
  await page.evaluate(({ panel, label }) => [...document.querySelectorAll(panel + ' button')].find(button => button.innerText.trim().startsWith(label)).scrollIntoView({ block: 'center', behavior: 'instant' }), { panel, label })
  const match = label === '全选' || label === '取消全选' ? ':text-is' : ':has-text'
  await page.click(panel + ' button' + match + '("' + label + '")', { label: action })
}

async function rows(seed, folder) {
  return seed.evaluate(async id => (await chrome.bookmarks.getChildren(id)).map(node => [node.id, node.title]), folder)
}

async function batch(page, seed, fixture, direction, spec = {}) {
  const { ids, originals, cleaned, manual } = fixture
  const backwards = direction === 'undo', gate = spec.stop ? 'read-b' : spec.edit ? 'after-a' : ''
  await page.evaluate(options => window.qaTitle.arm(options), { gate, fault: spec.fault || '' })
  await clickButton(page, backwards ? undoLabel : cleanLabel, backwards ? 'undo title cleaning' : 'clean selected titles')
  if (gate) {
    await page.waitForFunction(expectedGate => window.qaTitle.held === expectedGate && typeof window.qaTitle.release === 'function', gate)
    const state = new Map(await rows(seed, fixture.folder))
    assert.equal(state.get(ids[0]), backwards ? originals[0] : cleaned[0], 'A must have changed before the interleaving')
    assert.equal(state.get(ids[1]), backwards ? cleaned[1] : originals[1])
    if (spec.edit === 'rename') await seed.evaluate(({id,title}) => chrome.bookmarks.update(id, {title}), {id:ids[1],title:manual})
    if (spec.edit === 'remove') await seed.evaluate(id => chrome.bookmarks.remove(id), ids[1])
    if (spec.stop) await clickButton(page, '停止', 'stop during live read')
    await page.evaluate(() => { const resume = window.qaTitle.release; window.qaTitle.release = null; resume() })
  }
  await page.waitForFunction(panel => {
    const box = document.querySelector(panel), status = box?.querySelector('.curator-status-message-live')?.innerText || ''
    return window.qaTitle.ended && /^已/.test(status) && ![...box.querySelectorAll('button')].some(button => ['正在净化…', '正在撤销…', '扫描中…'].includes(button.innerText.trim()))
  }, panel)
  return page.evaluate(panel => {
    const { reads, writes, trees, inboxTreeReads, yields } = window.qaTitle, box = document.querySelector(panel)
    const undo = [...box.querySelectorAll('button')].find(button => button.innerText.trim().startsWith('撤销本次净化'))
    return { reads, writes, trees, inboxTreeReads, yields, undo: undo?.innerText.trim() || '', status: box.querySelector('.curator-status-message-live').innerText.trim() }
  }, panel)
}

async function runCase(page, seed, base, spec, screenshots) {
  const fixture = await seed.evaluate(async ({name, size}) => {
    const folder = await chrome.bookmarks.create({parentId:'1',title:'QA '+name})
    const urlPrefix = 'https://qa.invalid/r10-title/' + name + '/', ids = [], originals = [], cleaned = []
    for (let index = 0; index < size; index++) {
      const title = 'QA ' + (['Alpha','Bravo','Charlie'][index] || 'Row '+index)
      const node = await chrome.bookmarks.create({parentId:folder.id,title:'(1) '+title,url:urlPrefix+index})
      ids.push(node.id); originals.push(node.title); cleaned.push(title)
    }
    return { folder:folder.id, urlPrefix, ids, originals, cleaned, manual:'用户手改 '+name }
  }, { name:spec.name, size:spec.size || 3 })
  const { folder, ids, originals, cleaned, manual } = fixture
  await page.goto(base + '/src/options/options.html?titleCase=' + spec.name + '#url-cleaner:titles')
  await page.waitForFunction(sel => !!document.querySelector(sel), filter)
  await page.evaluate(sel => document.querySelector(sel).scrollIntoView({block:'center',behavior:'instant'}), filter)
  await page.fill(filter, fixture.urlPrefix)
  await page.waitForFunction(({ panel, originals }) => {
    const boxes = [...document.querySelectorAll(panel + ' li [role="checkbox"]')]
    return boxes.length === originals.length && boxes.every((box, index) => box.getAttribute('aria-label') === '选择净化书签标题：' + originals[index] && box.getAttribute('aria-checked') === 'true')
  }, { panel, originals })
  if (spec.name.endsWith('-race')) {
    await clickButton(page, '取消全选', 'clear title selection')
    await clickButton(page, '全选', 'select three test titles')
  }
  await page.evaluate(attachProbe, ids)
  const backwards = spec.direction === 'undo'
  if (backwards) {
    await batch(page, seed, fixture, 'clean')
    assert.deepEqual(await rows(seed, folder), ids.map((id, index) => [id, cleaned[index]]))
  }
  const result = await batch(page, seed, fixture, spec.direction, spec)
  const current = backwards ? originals : cleaned, previous = backwards ? cleaned : originals
  const expected = ids.flatMap((id, index) => {
    if (index === 1 && spec.edit === 'remove') return []
    if (index === 1 && spec.edit === 'rename') return [[id, manual]]
    if ((index === 1 && spec.fault === 'both') || (spec.stop && index > 0)) return [[id, previous[index]]]
    return [[id, current[index]]]
  })
  const actual = await rows(seed, folder)
  assert.deepEqual(actual, expected, spec.name + ': native ID/title mismatch: '+JSON.stringify({actual,expected,writes:result.writes,status:result.status}))
  const written = ids.filter((id, index) => !(id === ids[1] && (spec.edit || spec.fault === 'both')) && !(spec.stop && index > 0))
  assert.deepEqual(result.writes, written.map(id => [id, current[ids.indexOf(id)]]))
  assert.deepEqual(result.reads, spec.stop ? ids.slice(0, 2) : ids)
  assert.deepEqual(result.trees, spec.fault || spec.edit === 'remove' ? [ids[1]] : [])
  if (spec.size === 51) assert.ok(result.yields >= 1, 'A multi-chunk clean must yield')
  assert.ok(result.status.includes((backwards ? '恢复 ' : '净化 ') + written.length + ' 条'), result.status)
  if (spec.edit) assert.ok(result.status.includes('已跳过 1 条已变更或已删除的书签'), result.status)
  if (spec.fault === 'both') {
    assert.ok(result.status.includes(backwards ? '1 条恢复失败' : '1 条更新失败'), result.status)
    assert.doesNotMatch(result.status, /已跳过/)
  }
  if (spec.stop) assert.ok(result.status.includes('已停止净化（已处理 1 / 3）'), result.status)
  const undoCount = backwards ? (spec.fault === 'both' ? 1 : 0) : written.length
  assert.equal(result.undo, undoCount ? '撤销本次净化 (' + undoCount + ')' : '')
  if (screenshots && (spec.name.endsWith('-race') || spec.name==='undo-unconfirmed' || spec.stop)) {
    await page.evaluate(sel => document.querySelector(sel+' .curator-status-message-live').scrollIntoView({block:'center',behavior:'instant'}), panel)
    await page.screenshot({path:path.join(screenshots,spec.name+'.png')})
  }
  if (spec.name === 'clean-race' || spec.stop || (backwards && spec.fault==='both')) {
    const retry = await batch(page, seed, fixture, 'undo')
    const expectedIds = backwards ? [ids[1]] : written
    assert.deepEqual(retry.reads,expectedIds)
    assert.deepEqual(retry.writes,expectedIds.map(id=>[id,originals[ids.indexOf(id)]]))
    assert.deepEqual(retry.trees,[]); assert.equal(retry.undo,'')
    const restored = new Map(actual); for (const id of expectedIds) restored.set(id, originals[ids.indexOf(id)])
    assert.deepEqual(await rows(seed,folder), [...restored])
  }
  return { name: spec.name, checked: result.reads.length, titleTreeReads: result.trees.length, inboxTreeReads: result.inboxTreeReads, writes: result.writes.length,
    status:result.status, middle:spec.size?undefined:actual.find(([id])=>id===ids[1])||null }
}

export async function checkTitleCleaner({root, profile, extension, screenshots, only}) {
  const task=await taskSpace('Curator QA native title cleaning')
  await writeFile(path.join(root,'space.json'),JSON.stringify(task.spaceId))
  const manage=task.page('p1'); await manage.goto('chrome://version/')
  const profilePath=await manage.evaluate(()=>document.querySelector('#profile_path')?.textContent.trim())
  assert.equal(path.dirname(await realpath(profilePath)),await realpath(profile),'Refusing to use a non-test bookmark profile')
  assert.equal(path.dirname(await realpath(root)),await realpath(fileURLToPath(new URL('../../.tmp-test/',import.meta.url))))
  assert.equal(await realpath(profile),await realpath(path.join(root,'profile')))
  await manage.goto('chrome://extensions/')
  const {id}=await extensionCommand(task,manage,'Extensions.loadUnpacked',{path:extension})
  try {
    const url='chrome-extension://'+id, seed=await task.newPage(), page=await task.newPage()
    await seed.goto(url+'/src/options/options.html#general')
    await page.cdp('Emulation.setDeviceMetricsOverride',{width:1440,height:900,deviceScaleFactor:1,mobile:false})
    const selected = cases.filter(spec => !only || only === spec.name)
    assert.ok(selected.length, 'Unknown title-cleaner test case')
    for (const spec of selected) {
      try { console.log('R10-1', JSON.stringify(await runCase(page,seed,url,spec,screenshots))) }
      catch(error) {
        const receipt=await page.evaluate(sel=>({status:document.querySelector(sel+' .curator-status-message-live')?.innerText,
          held:window.qaTitle?.held, reads:window.qaTitle?.reads, writes:window.qaTitle?.writes, trees:window.qaTitle?.trees, otherTrees:window.qaTitle?.otherTreeCallers}),panel)
        throw new Error(spec.name+': '+error.message+'; '+JSON.stringify(receipt),{cause:error})
      }
    }
  } finally { await extensionCommand(task,manage,'Extensions.uninstall',{id}) }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const binary=process.env.EGO_LITE_EXECUTABLE || (process.platform==='win32' ? path.join(process.env.ProgramFiles,'Citro Labs/ego lite/Application/ego.exe') : '')
  if (!binary) throw new Error('Set EGO_LITE_EXECUTABLE to the installed Ego Lite browser')
  const index = process.argv.indexOf('--case'), only = index < 0 ? null : process.argv[index + 1]
  if (index >= 0 && !cases.some(spec => spec.name === only)) throw new Error('Unknown or missing --case')
  const parent=path.resolve('.tmp-test'); await mkdir(parent,{recursive:true})
  const root=await mkdtemp(path.join(parent,'title-clean-native-')), profile=path.join(root,'profile'), service='curator-qa-'+randomUUID()
  let screenshots=null
  if(process.argv.includes('--screenshots')){await mkdir('output',{recursive:true});screenshots=await mkdtemp(path.resolve('output','r10-1-qa-'))}
  const env={...process.env,TEMP:root,TMP:root,TMPDIR:root}
  const browser=spawn(binary,['--headless=new','--user-data-dir='+profile,'--ego-server-name='+service,'--no-first-run','--no-default-browser-check',
    '--disable-sync','--disable-background-networking','--enable-unsafe-extension-debugging','about:blank'],{env,stdio:'ignore',windowsHide:true})
  const closed=new Promise((resolve,reject)=>{browser.once('exit',resolve); browser.once('error',reject)})
  async function ego(code) {
    const { stdout, stderr } = await execute(getEgoExecutable(), ['--ego-server-name=' + service, 'nodejs', '-e', code], {
      env, windowsHide: true, timeout: 240000, maxBuffer: 2 * 1024 * 1024
    })
    if (stdout) process.stdout.write(stdout)
    if (stderr) process.stderr.write(stderr)
  }
  try {
    await new Promise((resolve,reject)=>{browser.once('spawn',resolve);browser.once('error',reject)})
    const file=path.join(root,'scenario.mjs'),config={root,profile,extension:path.resolve('dist'),screenshots,only}
    await writeFile(file,'import {checkTitleCleaner} from '+JSON.stringify(import.meta.url)+';\nawait checkTitleCleaner('+JSON.stringify(config)+');\n')
    await ego('await import('+JSON.stringify(pathToFileURL(file).href)+')')
    if(screenshots)console.log('Rendered screenshots:',screenshots)
  } finally {
    try {
      let space
      try { space = JSON.parse(await readFile(path.join(root, 'space.json'), 'utf8')) }
      catch (error) { if (error.code !== 'ENOENT') throw error }
      if (space) await ego('const task=await taskSpace(' + space + ');console.log(await task.finish({keep:[]}))')
    } finally {
      if (browser.exitCode === null) browser.kill()
      await closed
      await rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 })
    }
  }
}
