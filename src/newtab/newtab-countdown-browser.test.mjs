import assert from 'node:assert/strict'
import { appendFile, mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseEgoSpaceArg, prepareIsolatedQaExtension, runEgoScenario } from '../testing/ego-qa-extension.mjs'
import { extensionCommand } from '../testing/ego-extension-command.mjs'

const name = 'Curator QA Countdown Saves'
const key = 'curatorBookmarkNewTabCountdown', moduleSettings = 'curatorBookmarkNewTabModuleSettings'
const card = '#newtab-countdown-module', form = '#newtab-countdown-composer', submit = '#newtab-countdown-submit'
const title = '#newtab-countdown-title', date = '#newtab-countdown-date', repeat = form + ' button[aria-pressed]'
const open = card + ' button[aria-label="添加倒计时"]', progress = card + ' header button[aria-pressed]'
const feedback = '#newtab-countdown-save-status'

function installProbe(name, key) {
  if (chrome.runtime.getManifest().name !== name) throw new Error('Countdown probe outside its QA extension')
  const localDay = new URL(location.href).searchParams.get('qa-annual-day')
  if (localDay) {
    const NativeDate = Date
    const noon = new NativeDate(localDay + 'T12:00:00').getTime()
    if (!Number.isFinite(noon)) throw new Error('Invalid QA calendar day')
    const fixedNow = () => noon
    window.Date = new Proxy(NativeDate, {
      construct: (target, args, receiver) => Reflect.construct(target, args.length ? args : [noon], receiver),
      apply: () => new NativeDate(noon).toString(),
      get: (target, property, receiver) => property === 'now' ? fixedNow : Reflect.get(target, property, receiver)
    })
  }
  const local = chrome.storage.local, get = local.get.bind(local), set = local.set.bind(local)
  const qa = window.qaCountdown = {
    reads: 0, attempts: [], commits: 0, echoes: 0, gate: false, failRead: location.search.includes('read-denied'),
    holdRead: location.search.includes('read-race'), finishRead: null, reject: null, commit: null, acknowledge: null
  }
  const deny = (callback, message) => {
    if (typeof callback !== 'function') return Promise.reject(new Error(message))
    const old = Object.getOwnPropertyDescriptor(chrome.runtime, 'lastError')
    Object.defineProperty(chrome.runtime, 'lastError', { configurable: true, value: { message } })
    try { callback() } finally {
      if (old) Object.defineProperty(chrome.runtime, 'lastError', old)
      else Reflect.deleteProperty(chrome.runtime, 'lastError')
    }
  }
  chrome.storage.onChanged.addListener((changes, area) => { if (area === 'local' && Object.hasOwn(changes, key)) qa.echoes++ })
  local.get = (keys, ...args) => {
    if (keys === key) {
      qa.reads++
      if (qa.failRead) return deny(args[0], 'QA: countdown read rejected')
      if (qa.holdRead) {
        qa.holdRead = false
        const callback = args[0]
        if (typeof callback !== 'function' || qa.finishRead) throw new Error('Unexpected concurrent countdown read')
        return get(keys, snapshot => {
          if (chrome.runtime.lastError) return callback(snapshot)
          qa.finishRead = reason => {
            qa.finishRead = null
            if (reason) return deny(callback, reason)
            callback(snapshot)
          }
        })
      }
    }
    return get(keys, ...args)
  }
  local.set = (values, ...args) => {
    if (!Object.hasOwn(values, key)) return set(values, ...args)
    qa.attempts.push(structuredClone(values[key]))
    if (!qa.gate) return set(values, ...args)
    qa.gate = false
    const callback = args[0]
    if (typeof callback !== 'function' || qa.reject || qa.acknowledge) throw new Error('Unexpected concurrent countdown request')
    qa.reject = reason => { qa.reject = qa.commit = null; deny(callback, reason) }
    qa.commit = () => {
      qa.reject = qa.commit = null
      return set(values, () => {
        if (chrome.runtime.lastError) return callback()
        qa.commits++
        qa.acknowledge = () => { qa.acknowledge = null; callback() }
      })
    }
  }
  qa.disableWrites = () => { local.set = undefined; if (typeof local.set === 'function') throw new Error('Writable API still present') }
}

const stored = (seed) => seed.evaluate(async key => (await chrome.storage.local.get(key))[key] ?? null, key)
const arm = page => page.evaluate(() => { window.qaCountdown.gate = true })
const waitRequest = page => page.waitForFunction(() => typeof window.qaCountdown.reject === 'function')
const notes = page => page.evaluate(() => ({ calls: window.qaCountdown.attempts.length, commits: window.qaCountdown.commits, echoes: window.qaCountdown.echoes }))
async function view(page) {
  return page.evaluate(({card,form,title,date,repeat,submit}) => ({
    open: Boolean(document.querySelector(form)), title: document.querySelector(title)?.value ?? null,
    date: document.querySelector(date)?.value ?? null, repeat: document.querySelector(repeat)?.getAttribute('aria-pressed') ?? null,
    disabled: document.querySelector(submit)?.disabled ?? null,
    rows: [...document.querySelectorAll(card+' li')].map(node=>node.querySelector('.truncate')?.textContent.trim()),
    progress: document.querySelector(card+' header button[aria-pressed]')?.getAttribute('aria-pressed')
  }), { card, form, title, date, repeat, submit })
}
async function openForm(page, label, when) {
  await page.waitForFunction(sel => document.querySelector(sel) && !document.querySelector(sel).disabled, open)
  await page.evaluate(sel => document.querySelector(sel).scrollIntoView({block:'center',behavior:'instant'}), card)
  await page.click(open, { label: 'open countdown form' })
  await page.waitForSelector(title)
  await page.fill(title, label)
  await page.evaluate(({date, when}) => {
    const field = document.querySelector(date)
    if (field.type !== 'date') throw new Error('Expected the native target-date input')
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, when)
    field.dispatchEvent(new Event('input', { bubbles: true }))
    field.dispatchEvent(new Event('change', { bubbles: true }))
  }, {date, when})
  await page.click(repeat, { label: 'repeat every year' })
  await page.waitForFunction(({submit,date,when})=>document.querySelector(date)?.value===when&&!document.querySelector(submit)?.disabled,{submit,date,when})
}
async function layout(page, withForm) {
  return page.evaluate(async ({ withForm, selectors, formSelectors }) => {
    await document.fonts.ready
    const nodes = (withForm ? [...selectors,...formSelectors] : selectors).map(sel=>document.querySelector(sel))
    const boxes = () => nodes.map(el => { const rect=el.getBoundingClientRect(); return [rect.left,rect.top,rect.width,rect.height] })
    let previous, current, stable=0
    for(let frame=0;frame<50 && stable<4;frame++) {
      await new Promise(resolve=>requestAnimationFrame(resolve))
      current = boxes()
      stable = previous && current.every((box, index) => box.every((value, dimension) => Math.abs(value - previous[index][dimension]) < .15)) ? stable + 1 : 0
      previous = current
    }
    const hit = nodes.map((el,index) => {
      const [left,top,width,height]=current[index],target=document.elementFromPoint(left+width/2,top+height/2)
      return width>0&&height>0&&(el.contains(target)||(el.disabled&&el.parentElement.contains(target)))
    })
    return { boxes:current, hit, stable }
  }, {withForm,selectors:[progress,open],formSelectors:[title,date,repeat,submit]})
}
async function checkFrame(page, config, width, stage, initial, formVisible=true) {
  const state=await layout(page,formVisible)
  assert.equal(state.stable,4,'Unstable layout '+width+' '+stage)
  assert.ok(state.hit.every(Boolean),'Occluded countdown control '+width+' '+stage+': '+JSON.stringify(state))
  if(initial) state.boxes.forEach((box,index)=>box.forEach((value,dim)=>assert.ok(Math.abs(value-initial[index][dim])<=1.2,
    'Control moved '+width+' '+stage+': '+JSON.stringify({index,box,initial:initial[index]}))))
  if(config.screenshots){const shot=await page.cdp('Page.captureScreenshot',{format:'png',fromSurface:true,captureBeyondViewport:false});await writeFile(path.join(config.screenshots,width+'-'+stage+'.png'),Buffer.from(shot.data,'base64'))}
  return state.boxes
}
async function addCase(page, seed, url, width, config) {
  await seed.evaluate(key=>chrome.storage.local.remove(key),key)
  await page.cdp('Emulation.setDeviceMetricsOverride',{width,height:900,deviceScaleFactor:1,mobile:width===390})
  await page.goto(url+'?save='+width)
  const when=await page.evaluate(()=>new Date().getFullYear()+'-12-31'),label='保留日程 '+width
  await openForm(page,label,when)
  const baseline=await checkFrame(page,{screenshots:null},width,'draft',null)
  const draft={ open:true,title:label,date:when,repeat:'true',disabled:true,rows:[],progress:'true' }
  await arm(page)
  await page.press(title,'Enter')
  await waitRequest(page)
  const pending=await view(page)
  if(!pending.open||pending.title!==label||pending.rows.length){
    await page.evaluate(()=>window.qaCountdown.reject('QA: first save rejected'))
    throw new Error('Unconfirmed write already changed the draft or list: '+JSON.stringify({pending,afterRejection:await view(page),stored:await stored(seed)}))
  }
  assert.deepEqual(pending,draft)
  await checkFrame(page,config,width,'pending',baseline)
  const point=await page.evaluate(sel=>{const rect=document.querySelector(sel).getBoundingClientRect();return [rect.x+rect.width/2,rect.y+rect.height/2]},submit)
  await page.mouse.click(point[0],point[1],{label:'try repeated countdown submit'})
  await page.evaluate(sel=>document.querySelector(sel).requestSubmit(),form)
  assert.equal((await notes(page)).calls,1)
  assert.equal(await stored(seed),null)
  const longError='QA: '+ '存储暂时拒绝写入，日程应仍可编辑。'.repeat(24)+'详情末尾'
  await page.evaluate(message=>window.qaCountdown.reject(message),longError)
  await page.waitForFunction(sel=>document.querySelector(sel)?.innerText.includes('未保存'),feedback)
  assert.deepEqual(await view(page),{...draft,disabled:false})
  assert.equal(await stored(seed),null)
  assert.equal(await page.evaluate(sel=>{const node=document.querySelector(sel);return node.textContent.endsWith('详情末尾')&&node.scrollHeight>node.clientHeight&&node.tabIndex===0},feedback),true)
  await checkFrame(page,config,width,'error',baseline)
  await arm(page)
  await page.waitForFunction(selector => document.querySelector(selector)?.contains(document.activeElement), form)
  for (let step = 0; step < 14 && !await page.evaluate(selector => document.activeElement?.matches(selector), submit); step++) {
    await page.keyboard.press('Tab')
  }
  assert.equal(await page.evaluate(sel=>document.activeElement?.matches(sel),submit),true)
  await page.keyboard.press('Enter'); await waitRequest(page)
  assert.deepEqual(await view(page),draft)
  await checkFrame(page,config,width,'retry',baseline)
  await page.evaluate(()=>window.qaCountdown.commit())
  await page.waitForFunction(()=>typeof window.qaCountdown.acknowledge==='function'&&window.qaCountdown.echoes>0)
  const saved=await stored(seed)
  assert.equal(saved.items.length,1)
  const item=saved.items[0]; assert.ok(item.id);assert.deepEqual([item.title,item.targetDate,item.repeatYearly],[label,when,true])
  assert.deepEqual(await view(page),draft,'An early storage event must not acknowledge the submit')
  await checkFrame(page,config,width,'awaiting-receipt',baseline)
  await page.evaluate(()=>window.qaCountdown.acknowledge())
  await page.waitForFunction(({card,form,label})=>!document.querySelector(form)&&document.querySelector(card+' li')?.innerText.includes(label),{card,form,label})
  assert.deepEqual(await notes(page),{calls:2,commits:1,echoes:1})
  await checkFrame(page,config,width,'success',baseline,false)
  await page.reload()
  await page.waitForFunction(({card,label,when})=>{const row=document.querySelector(card+' li');return row?.innerText.includes(label)&&row.innerText.includes(when)&&row.innerText.includes('年循环')},{card,label,when})
  assert.deepEqual((await stored(seed)).items,[item])
  return {width,id:item.id,attempts:2,stored:1,retainedBeforeReceipt:true}
}

const fixture = () => ({showProgressBars:true,items:[{id:'kept',title:'已有日程',targetDate:'2026-08-20',repeatYearly:false,pinned:false,createdAt:1000}]})
async function otherActions(page,seed,url){
  const initial=fixture();await seed.evaluate(({key,initial})=>chrome.storage.local.set({[key]:initial}),{key,initial})
  await page.goto(url+'?shared-actions');const pin=card+' button[aria-label="置顶倒计时：已有日程"]',remove=card+' button[aria-label="删除倒计时：已有日程"]'
  await page.waitForSelector(pin)
  for(const [selector,action] of [[pin,'pin'],[progress,'progress'],[remove,'remove']]){
    await arm(page);await page.click(selector,{label:'check rejected '+action});await waitRequest(page)
    assert.deepEqual((await view(page)).rows,['已有日程'])
    await page.evaluate(action=>window.qaCountdown.reject('QA: '+action+' rejected'),action)
    await page.waitForFunction(({card,action})=>document.querySelector(card+' [role="alert"]')?.textContent.includes('QA: '+action+' rejected'),{card,action})
    const current=await view(page);assert.deepEqual(current.rows,['已有日程']);assert.equal(current.progress,'true')
    assert.equal(await page.evaluate(sel=>document.querySelector(sel)?.getAttribute('aria-pressed'),pin),'false')
    assert.deepEqual(await stored(seed),initial)
    await page.click(card+' button[aria-label="关闭提示"]',{label:'dismiss inspected failure'})
  }
  assert.deepEqual(await notes(page),{calls:3,commits:0,echoes:0})
  return 'pin, progress and removal kept their saved values'
}
async function readDenied(page,seed,url){
  const initial=fixture(); await seed.evaluate(({key,initial})=>chrome.storage.local.set({[key]:initial}),{key,initial});await page.goto(url+'?read-denied')
  await page.waitForFunction(sel=>document.querySelector(sel)?.innerText.includes('已暂停写入'),card)
  assert.ok(await page.evaluate(sel => document.querySelector(sel + ' [role="alert"]')?.textContent.includes('QA: countdown read rejected'), card))
  assert.equal(await page.evaluate(sel=>document.querySelector(sel).disabled,open),true)
  const external={...initial,showProgressBars:false};await seed.evaluate(({key,external})=>chrome.storage.local.set({[key]:external}),{key,external})
  await page.waitForFunction(()=>window.qaCountdown.echoes>0)
  assert.equal(await page.evaluate(sel=>document.querySelector(sel).disabled,open),true)
  assert.equal((await notes(page)).calls,0)
  assert.deepEqual(await stored(seed),external)
  await page.evaluate(()=>{window.qaCountdown.failRead=false})
  await page.click(card+' [role="alert"] button',{label:'retry the blocked read'})
  await page.waitForFunction(sel=>document.querySelector(sel+' li')?.innerText.includes('已有日程'),card)
  assert.equal((await view(page)).progress,'false');assert.equal((await notes(page)).calls,0)
  return 'read failure stayed read-only until a successful retry'
}
async function readChangeRace(page, seed, url) {
  const baseline = fixture()
  const notified = { ...baseline, showProgressBars: false, items: [{ ...baseline.items[0], title: '首读尚未返回' }] }
  const latest = { ...notified, items: [{ ...notified.items[0], title: '重读期间的最新日程' }] }
  const changedAgain = { ...latest, items: [{ ...latest.items[0], title: '读取成功后继续同步' }] }
  const publish = state => seed.evaluate(({ key, state }) => chrome.storage.local.set({ [key]: state }), { key, state })
  const notification = async state => {
    const previous = (await notes(page)).echoes
    await publish(state)
    await page.waitForFunction(previous => window.qaCountdown.echoes > previous, previous)
  }
  const gate = () => page.evaluate(async ({ card, open, progress }) => {
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    const blocked = selector => {
      const button = document.querySelector(selector)
      return button.disabled || button.getAttribute('aria-disabled') === 'true'
    }
    return {
      addBlocked: blocked(open), progressBlocked: blocked(progress),
      rows: [...document.querySelectorAll(card + ' li')].map(node => node.querySelector('.truncate')?.textContent.trim()),
      error: document.querySelector(card + ' [role="alert"]')?.textContent || '',
      reads: window.qaCountdown.reads, writes: window.qaCountdown.attempts.length
    }
  }, { card, open, progress })
  const awaitRead = () => page.waitForFunction(() => typeof window.qaCountdown.finishRead === 'function')
  const release = reason => page.evaluate(message => window.qaCountdown.finishRead(message), reason)

  await publish(baseline)
  await page.goto(url + '?read-race')
  await awaitRead()
  await notification(notified)
  const pending = await gate()
  const reason = 'QA: initial read rejected after external change'
  await release(reason)
  const failed = await gate()
  const point = await page.evaluate(selector => {
    const target = document.querySelector(selector)
    target.scrollIntoView({ block: 'center', behavior: 'instant' })
    const rect = target.getBoundingClientRect()
    return [rect.x + rect.width / 2, rect.y + rect.height / 2]
  }, progress)
  await page.mouse.click(...point, { label: 'attempt update after failed read' })
  if (!failed.progressBlocked) await page.waitForFunction(() => window.qaCountdown.attempts.length > 0)
  const attempted = await gate(), disk = await stored(seed)
  assert.ok(pending.addBlocked && pending.progressBlocked && !pending.rows.length && failed.addBlocked && failed.progressBlocked &&
    !failed.rows.length && failed.error.includes(reason) && attempted.writes === 0,
  'An early notification must not authorize writes or hide the read failure: ' + JSON.stringify({ pending, failed, attempted, disk }))
  assert.deepEqual(disk, notified)
  assert.equal(failed.reads, 1)

  await page.evaluate(() => { window.qaCountdown.holdRead = true })
  await page.click(card + ' [role="alert"] button', { label: 'explicitly retry the first read' })
  await awaitRead()
  await notification(latest)
  const retry = await gate()
  assert.ok(retry.addBlocked && retry.progressBlocked && !retry.rows.length)
  assert.equal(retry.writes, 0)
  await release('')
  await page.waitForFunction(({ card, open, label }) => !document.querySelector(open)?.disabled &&
    document.querySelector(card + ' li')?.textContent.includes(label), { card, open, label: latest.items[0].title })
  const ready = await gate()
  assert.equal(ready.reads, 2)
  assert.equal(ready.writes, 0)
  assert.deepEqual(await stored(seed), latest)
  await notification(changedAgain)
  await page.waitForFunction(({ card, label }) => document.querySelector(card + ' li')?.textContent.includes(label), { card, label: changedAgain.items[0].title })
  await page.click(progress, { label: 'change progress after verified reload' })
  await seed.waitForFunction(async key => (await chrome.storage.local.get(key))[key]?.showProgressBars === true, key)
  assert.equal((await notes(page)).calls, 1)
  assert.deepEqual(await stored(seed), { ...changedAgain, showProgressBars: true })
  return { earlyNotification: 'blocked', rejectedRead: 'visible', writesBeforeRetryReceipt: ready.writes, reads: ready.reads, manualWrites: 1 }
}

async function unavailable(page,seed,url){
  const initial=fixture();await seed.evaluate(({key,initial})=>chrome.storage.local.set({[key]:initial}),{key,initial});await page.goto(url+'?missing-storage')
  await page.waitForFunction(sel=>document.querySelector(sel+' li')?.innerText.includes('已有日程'),card)
  const toggle=enable=>seed.evaluate(async({moduleSettings,enable})=>{const settings=(await chrome.storage.local.get(moduleSettings))[moduleSettings];await chrome.storage.local.set({[moduleSettings]:{...settings,countdown:enable}})},{moduleSettings,enable})
  await toggle(false);await page.waitForFunction(sel=>!document.querySelector(sel),card)
  await page.evaluate(()=>window.qaCountdown.disableWrites());await toggle(true)
  await openForm(page,'无存储草稿','2028-05-17')
  assert.deepEqual((await view(page)).rows,[])
  await page.click(submit,{label:'try without writable storage'})
  await page.waitForFunction(({form,feedback,card}) => document.querySelector(feedback)?.textContent.includes('无法写入本地存储') ||
    !document.querySelector(form) || document.querySelector(card+' li')?.innerText.includes('无存储草稿'), {form,feedback,card})
  const result = await view(page)
  assert.deepEqual(result,{open:true,title:'无存储草稿',date:'2028-05-17',repeat:'true',disabled:false,rows:[],progress:'true'},
    'Missing storage cannot acknowledge a save: '+JSON.stringify({result,stored:await stored(seed)}))
  assert.ok(await page.evaluate(selector=>document.querySelector(selector)?.innerText.includes('无法写入本地存储'),feedback))
  assert.equal((await notes(page)).calls,0);assert.deepEqual(await stored(seed),initial)
  return 'empty preview retained the draft and made zero writes'
}

async function annualDates(page, seed, url, config) {
  const reference = '2026-11-30', ordinary = '未来普通周年', leap = '未来闰日周年'
  const visit = localDay => page.goto(url + '?qa-annual-day=' + localDay)
  const readRows = async () => {
    await page.waitForFunction(selector => document.querySelectorAll(selector + ' li').length === 2, card)
    return page.evaluate(selector => {
      const now = new Date()
      const localDay = [now.getFullYear(), String(now.getMonth() + 1).padStart(2, '0'), String(now.getDate()).padStart(2, '0')].join('-')
      const rows = [...document.querySelectorAll(selector + ' li')].map(row => ({
        label: row.querySelector('.truncate')?.innerText,
        date: row.querySelector('span.truncate')?.innerText,
        remaining: row.innerText.match(/今天|还有 \d+ 天|已过 \d+ 天/)?.[0],
        yearly: row.innerText.includes('年循环')
      }))
      return { localDay, rows }
    }, card)
  }
  await seed.evaluate(key => chrome.storage.local.remove(key), key)
  await page.cdp('Emulation.setDeviceMetricsOverride', { width: 768, height: 900, deviceScaleFactor: 1, mobile: false })
  await visit(reference)
  for (const [label, targetDate] of [[ordinary, '2028-11-30'], [leap, '2028-02-29']]) {
    await openForm(page, label, targetDate)
    await page.click(submit, { label: 'save future yearly countdown' })
    await page.waitForFunction(({ card, form, label }) => !document.querySelector(form) &&
      [...document.querySelectorAll(card + ' li')].some(row => row.innerText.includes(label)), { card, form, label })
  }
  const disk = await stored(seed), before = await readRows()
  assert.equal((await notes(page)).calls, 2)
  assert.deepEqual(disk.items.map(item => [item.title, item.targetDate, item.repeatYearly]), [
    [ordinary, '2028-11-30', true], [leap, '2028-02-29', true]
  ])
  assert.equal(new Set(disk.items.map(item => item.id)).size, 2)
  await checkFrame(page, config, 768, 'annual-saved', null, false)
  await page.reload()
  const refreshed = await readRows()
  const expected = { localDay: reference, rows: [
    { label: leap, date: '2028-02-29', remaining: '还有 456 天', yearly: true },
    { label: ordinary, date: '2028-11-30', remaining: '还有 731 天', yearly: true }
  ] }
  assert.deepEqual(before, expected, 'Future annual rows before/after reload: ' + JSON.stringify({ before, refreshed }))
  assert.deepEqual(refreshed, expected)
  assert.deepEqual(await stored(seed), disk)
  await checkFrame(page, config, 768, 'annual-refreshed', null, false)
  const transitions = []
  for (const [localDay, label, expectedDate, remaining] of [
    ['2028-02-29', leap, '2028-02-29', '今天'], ['2028-03-01', leap, '2029-02-28', '还有 364 天'],
    ['2028-11-30', ordinary, '2028-11-30', '今天'], ['2028-12-01', ordinary, '2029-11-30', '还有 364 天']
  ]) {
    await visit(localDay)
    const state = await readRows(), row = state.rows.find(entry => entry.label === label)
    assert.equal(state.localDay, localDay)
    assert.deepEqual(row, { label, date: expectedDate, remaining, yearly: true })
    assert.equal((await notes(page)).calls, 0)
    assert.deepEqual(await stored(seed), disk)
    transitions.push([localDay, row.date, row.remaining])
  }
  return { fixedDay: reference, addedIds: disk.items.map(item => item.id), rows: refreshed.rows, transitions }
}

export async function checkCountdown(task,config){
  const management=task.page('p1');await management.goto('chrome://extensions/')
  const {id}=await extensionCommand(task,management,'Extensions.loadUnpacked',{path:config.extension})
  let page, scenario = 'seed'
  try{
    const base='chrome-extension://'+id,seed=await task.newPage(),url=base+'/src/newtab/newtab.html'
    page=await task.newPage()
    await seed.goto(base+'/qa-countdown-seed.html')
    await seed.evaluate(({name,moduleSettings})=>{if(chrome.runtime.getManifest().name!==name)throw new Error('Wrong seed origin');return chrome.storage.local.set({
      curatorBookmarkOnboardingState:{version:1,completed:true},curatorBookmarkNewTabBackgroundSettings:{type:'color',color:'#101013',maskEnabled:false},
      [moduleSettings]:{version:2,countdown:true,placement:{countdown:'below'}}})},{name,moduleSettings})
    const results=[]
    if (!config.only || config.only === 'save') for (const width of [390, 768, 1440]) {
      scenario = 'save ' + width
      const result = await addCase(page, seed, url, width, config)
      console.log('R10-2 save', JSON.stringify(result)); results.push(result)
    }
    for (const [kind, check] of [['controls', otherActions], ['read', readDenied], ['read-race', readChangeRace], ['unavailable', unavailable]]) {
      if (config.only && config.only !== kind) continue
      scenario = kind
      const result = await check(page, seed, url)
      console.log('R10-2', result); results.push(result)
    }
    if (!config.only || config.only === 'annual') {
      scenario = 'annual'
      const result = await annualDates(page, seed, url, config)
      console.log('R10-3 annual', JSON.stringify(result)); results.push(result)
    }
    assert.deepEqual(await page.evaluate(()=>window.__curatorQa.errors),[])
    if(config.screenshots)console.log('Rendered screenshots:',config.screenshots)
    return results
  } catch (error) {
    const detail = page && await page.evaluate(({card,form}) => ({
      path: location.pathname + location.search, card: document.querySelector(card)?.innerText.slice(0,300),
      form: document.querySelector(form)?.innerText.slice(0,180), date: document.querySelector('#newtab-countdown-date')?.value,
      title: document.querySelector('#newtab-countdown-title')?.value, focus: document.activeElement?.id,
      widgets: [...document.querySelectorAll('section[id*="module"]')].map(element=>element.id).slice(0,12),
      reads: window.qaCountdown?.reads, calls: window.qaCountdown?.attempts.length,
      errors: window.__curatorQa?.errors?.slice(0,3), body: document.body.innerText.slice(0,180)
    }), {card,form})
    throw new Error(scenario + ': ' + error.message + '; ' + JSON.stringify(detail), { cause: error })
  } finally { await extensionCommand(task,management,'Extensions.uninstall',{id}) }
}

if(process.argv[1]&&pathToFileURL(path.resolve(process.argv[1])).href===import.meta.url){
  const index=process.argv.indexOf('--case'),only=index<0?null:process.argv[index+1]
  if(index>=0&&!['save','controls','read','read-race','unavailable','annual'].includes(only))throw new Error('Unknown countdown case')
  const parent=path.resolve('.tmp-test');await mkdir(parent,{recursive:true});const root=await mkdtemp(path.join(parent,'countdown-saves-'))
  const extension=await prepareIsolatedQaExtension({name,root,entries:['newtab']})
  await appendFile(path.join(extension,'qa-page.js'),'\n;('+installProbe.toString()+')('+JSON.stringify(name)+','+JSON.stringify(key)+');\n')
  await writeFile(path.join(extension,'qa-countdown-seed.html'),'<!doctype html><title>Curator QA countdown seed</title>')
  let screenshots=null
  if(process.argv.includes('--screenshots')){await mkdir('output',{recursive:true});screenshots=await mkdtemp(path.resolve('output','countdown-qa-'))}
  await runEgoScenario({root,space:parseEgoSpaceArg(),title:name,scenarioFile:process.argv[1],exportName:'checkCountdown',config:{extension,screenshots,only}})
}
