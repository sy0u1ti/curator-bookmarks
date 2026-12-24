import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { extensionCommand } from './ego-extension-command.mjs'

/** @dynamic-entry */
export async function runPopupSyncChecks(task, config) {
  const page = (await task.pages())[0]
  const management = await task.newPage()
  await management.goto('chrome://extensions/')
  const { id } = await extensionCommand(task, management, 'Extensions.loadUnpacked', { path: config.extension })
  const url = `chrome-extension://${id}`
  const checks = [], screenshots = []
  const note = name => { checks.push(name); console.log('PASS ' + name) }
  const send = message => page.evaluate(async message => {
    const response = await chrome.runtime.sendMessage(message)
    if (!response?.ok) throw new Error(response?.error || 'No background reply')
    return response.result
  }, message)
  const finishMotion = () => page.evaluate(() => document.querySelector('.popup-sync-stage')?.getAnimations({ subtree: true })
    .filter(animation => animation.effect?.getTiming().iterations !== Infinity).forEach(animation => animation.finish()))
  const syncIconPositions = () => page.evaluate(() =>
    ['#popup-sync-toggle svg', '.popup-sync-header-icon'].map(selector => {
      const rect = document.querySelector(selector).getBoundingClientRect()
      return [rect.x + rect.width / 2, rect.y + rect.height / 2]
    }))
  const shellRim = () => page.evaluate(() => {
    const rim = getComputedStyle(document.querySelector('.popup-sync-surface'), '::after')
    return [rim.content, rim.boxShadow, rim.opacity, rim.pointerEvents]
  })
  const shot = async name => {
    await finishMotion()
    const clip = await page.evaluate(() => {
      const box = document.getElementById('popup-app-shell').getBoundingClientRect()
      return { x: box.x + scrollX, y: box.y + scrollY, width: box.width, height: box.height }
    })
    const path = `${config.root}/${name}.png`
    await page.screenshot({ path, clip })
    screenshots.push(path)
  }
  const waitForRun = async profileId => {
    await page.waitForFunction(async id => {
      const response = await chrome.runtime.sendMessage({ type: 'sync:list' })
      const profile = response?.result?.find(item => item.id === id)
      return profile && !profile.data.syncing && !profile.data.scheduled && (profile.data.error || profile.data.lastSync)
    }, profileId, { timeout: 45000 })
    const profile = (await send({ type: 'sync:list' })).find(item => item.id === profileId)
    assert.equal(profile.data.error || null, null, profile.data.error)
    return profile
  }
  const profilePatch = (id, patch) => page.evaluate(async ({ id, patch }) => {
    const key = 'curatorSync:accounts'
    let accounts = (await chrome.storage.local.get(key))[key]
    while (typeof accounts === 'string') accounts = JSON.parse(accounts)
    Object.assign(accounts[id], patch)
    await chrome.storage.local.set({ [key]: JSON.stringify(accounts) })
  }, { id, patch })

  try {
    await page.goto(`${url}/src/popup/popup.html`)
    await page.waitForFunction(() => document.getElementById('popup-root')?.dataset.popupReady === 'true' &&
      window.__syncQa.requests.includes('sync:status'))
    assert.equal(await page.evaluate(() => Boolean(document.getElementById('popup-sync-toggle'))), false)
    assert.equal(await page.evaluate(() => performance.getEntriesByType('resource').some(entry => /PopupSyncWorkspace|sync-engine/.test(entry.name))), false)
    note('Cold popup reads only the lightweight summary and hides sync when unconfigured')
    const seeded = await page.evaluate(async base => {
      const tree = await chrome.bookmarks.getTree()
      if (tree[0].children[0].title !== 'QA Bookmarks Bar') throw new Error('Refusing to modify non-isolated bookmarks')
      await chrome.storage.local.set({
        curatorBookmarkOnboardingState: { completed: true, dismissed: true },
        curatorBookmarkAiNamingSettings: { autoAnalyzeBookmarks: false },
        curatorBookmarkContentSnapshotSettings: { enabled: false },
        curatorModelsDevSync: { autoUpdate: false }
      })
      const folder = await chrome.bookmarks.create({ parentId: '1', title: '同步测试' })
      const current = await chrome.bookmarks.create({ parentId: folder.id, title: 'Curator QA current page', url: 'https://curator-qa.invalid/current' })
      for (let index = 0; index < 15; index++) await chrome.bookmarks.create({ parentId: folder.id, title: `Reference ${index}`, url: `https://curator-qa.invalid/${index}` })
      let response
      for (let attempt = 0; attempt < 20; attempt++) {
        response = await chrome.runtime.sendMessage({ type: 'sync:create', data: {
          type: 'webdav', localRoot: folder.id, url: base + '/dav/', username: 'curator', password: 'fixture-token',
          bookmark_file: 'popup.xbel', enabled: false, syncIntervalEnabled: false, syncOnStartupEnabled: false, failsafe: true, strategy: 'default'
        } })
        if (response?.ok || !String(response?.error || '').includes('批量书签变更期间已暂停同步触发')) break
        await new Promise(resolve => setTimeout(resolve, 100))
      }
      if (!response?.ok) throw new Error(response?.error)
      return { folder: folder.id, profile: response.result, current: current.id }
    }, config.base)
    await page.waitForSelector('#popup-sync-toggle')
    await page.waitForFunction(() => document.querySelector('.popup-workspace-reveal')?.classList.contains('is-revealed'))
    await page.snapshot()
    await shot('popup-resting')
    const initialRim = await shellRim()
    assert.notEqual(initialRim[0], 'none')
    assert.match(initialRim[1], /inset/)
    assert.deepEqual(initialRim.slice(2), ['1', 'none'])
    await page.evaluate(() => {
      const shell = document.querySelector('.popup-sync-surface')
      const observer = new MutationObserver(() => {
        const canvas = shell.querySelector('.popup-sync-dissolve')
        if (!canvas) return
        window.__syncTextDissolved = canvas.width > 0 && canvas.height > 0 &&
          canvas.getAttribute('aria-hidden') === 'true' && getComputedStyle(canvas).pointerEvents === 'none'
        observer.disconnect()
      })
      observer.observe(shell, { childList: true })
    })
    await page.click('#popup-sync-toggle')
    await page.waitForSelector('.popup-sync-profile')
    assert.equal(await page.evaluate(() => window.__syncTextDissolved), true)
    await finishMotion()
    await page.waitForFunction(() => !document.querySelector('.popup-sync-dissolve'))
    assert.deepEqual(await shellRim(), initialRim)
    await page.click('#popup-sync-collapse')
    await finishMotion()
    assert.deepEqual(await shellRim(), initialRim)
    note('The island keeps one visible rim and retires its temporary text particles after opening')
    await page.fill('#search-input', 'Reference')
    await page.waitForFunction(() => document.querySelectorAll('[data-bookmark-id]').length > 5)
    const original = await page.evaluate(() => {
      const viewport = document.querySelector('.popup-main-pane [role="list"]') || document.querySelector('.popup-main-pane [data-scroll-viewport]')
      if (viewport) viewport.scrollTop = 45
      window.__syncContentIdentity = document.getElementById('content')
      return { query: document.getElementById('search-input').value, viewportScroll: viewport?.scrollTop }
    })
    await page.click('#popup-sync-toggle')
    await page.waitForSelector('.popup-sync-profile')
    await finishMotion()
    assert.equal(await page.evaluate(() => Boolean(document.querySelector('.popup-sync-cockpit'))), true)
    assert.equal(await page.evaluate(() => Boolean(document.querySelector('.popup-sync-orb'))), true)
    assert.equal(await page.evaluate(() => [...document.querySelectorAll('.popup-sync-footer button')].some(button => button.textContent.includes('同步全部'))), false)
    assert.ok(await page.evaluate(() => document.querySelector('.popup-sync-bookmarks').inert &&
      getComputedStyle(document.querySelector('.popup-sync-bookmarks')).opacity === '0'))
    await page.click('button[aria-label="立即同步：同步测试"]')
    const first = await waitForRun(seeded.profile)
    assert.ok(first.data.lastSync)
    assert.ok(await page.evaluate(() => chrome.bookmarks.getTree().then(tree => tree[0].children[0].title === 'QA Bookmarks Bar')))
    assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('.popup-sync-direction')].map(button => [button.title, button.textContent.trim()])),
      [['下载一次', ''], ['上传一次', '']])
    note('Real popup sends WebDAV sync through MV3; icon-only one-shot actions keep their titles')
    await shot('popup-synced')
    const restingIcons = await syncIconPositions()
    await page.keyboard.press('Escape')
    assert.deepEqual(await syncIconPositions(), restingIcons, 'Closing sync must keep the icon inside the trigger')
    await finishMotion()
    assert.deepEqual(await page.evaluate(() => ({
      sameContent: window.__syncContentIdentity === document.getElementById('content'),
      query: document.getElementById('search-input').value,
      focus: document.activeElement?.id
    })), { sameContent: true, query: original.query, focus: 'popup-sync-toggle' })
    note('Closing restores the same bookmark DOM, search input and sync-button focus')
    await page.click('#popup-sync-toggle')
    const pushMotion = await page.evaluate(() => {
      const stage = document.querySelector('.popup-sync-stage')
      const bookmarks = document.querySelector('.popup-sync-bookmarks')
      const surface = document.querySelector('.popup-sync-surface')
      const bookmarksAnim = bookmarks?.getAnimations().find(animation => animation.transitionProperty === 'transform')
      const surfaceAnim = surface?.getAnimations().find(animation => animation.transitionProperty === 'clip-path')
      if (!stage || !bookmarks || !surface || !bookmarksAnim || !surfaceAnim) {
        return { ok: false, reason: 'missing active sync transitions' }
      }
      const sampleTime = 115
      bookmarksAnim.pause()
      surfaceAnim.pause()
      bookmarksAnim.currentTime = sampleTime
      surfaceAnim.currentTime = sampleTime
      const stageRect = stage.getBoundingClientRect()
      const bookmarksRect = bookmarks.getBoundingClientRect()
      const stageStyle = getComputedStyle(stage)
      const activitySize = parseFloat(stageStyle.getPropertyValue('--popup-activity-size'))
      const expectedGap = parseFloat(stageStyle.getPropertyValue('--popup-sync-gap'))
      const matrix = new DOMMatrixReadOnly(getComputedStyle(bookmarks).transform)
      const bookmarksTiming = bookmarksAnim.effect.getComputedTiming()
      const surfaceTiming = surfaceAnim.effect.getComputedTiming()
      const expectedSurfaceBottom = stageRect.top + activitySize + surfaceTiming.progress * (stageRect.height - activitySize)
      return {
        ok: true,
        bookmarksDuration: bookmarksTiming.duration,
        surfaceDuration: surfaceTiming.duration,
        progressDelta: Math.abs(bookmarksTiming.progress - surfaceTiming.progress),
        scaleX: matrix.a,
        scaleY: matrix.d,
        translateY: matrix.f,
        widthDelta: Math.abs(bookmarksRect.width - stageRect.width),
        leftDelta: Math.abs(bookmarksRect.left - stageRect.left),
        rightDelta: Math.abs(bookmarksRect.right - stageRect.right),
        gapDelta: Math.abs((bookmarksRect.top - expectedSurfaceBottom) - expectedGap)
      }
    })
    assert.equal(pushMotion.ok, true, JSON.stringify(pushMotion))
    assert.equal(pushMotion.bookmarksDuration, pushMotion.surfaceDuration, JSON.stringify(pushMotion))
    assert.ok(pushMotion.progressDelta < 0.001, JSON.stringify(pushMotion))
    assert.ok(Math.abs(pushMotion.scaleX - 1) < 0.001 && Math.abs(pushMotion.scaleY - 1) < 0.001, JSON.stringify(pushMotion))
    assert.ok(pushMotion.translateY > 20, JSON.stringify(pushMotion))
    assert.ok(pushMotion.widthDelta < 0.5 && pushMotion.leftDelta < 0.5 && pushMotion.rightDelta < 0.5, JSON.stringify(pushMotion))
    assert.ok(pushMotion.gapDelta < 0.5, JSON.stringify(pushMotion))
    assert.deepEqual(await shellRim(), initialRim)
    assert.deepEqual(await syncIconPositions(), restingIcons, 'The header icon must appear in place when opening sync')
    await finishMotion()
    note('Opening sync pushes bookmarks straight down at full width with a locked 8px gap')
    await page.click('button[aria-label="下载一次：同步测试"]')
    await page.waitForSelector('#popup-sync-confirm-title')
    assert.match(await page.evaluate(() => document.getElementById('popup-sync-confirm-title').textContent), /覆盖本机/)
    await page.keyboard.press('Escape')
    await page.waitForSelector('#popup-sync-confirm-title', { state: 'hidden' })
    assert.equal(await page.evaluate(() => document.querySelector('.popup-sync-stage').dataset.syncOpen), 'true')
    await page.click('button[aria-label="上传一次：同步测试"]')
    await page.waitForSelector('#popup-sync-confirm-title')
    assert.match(await page.evaluate(() => document.getElementById('popup-sync-confirm-title').textContent), /覆盖服务器/)
    await page.click('#popup-sync-confirm-cancel')
    note('One-shot overwrites explain the direction; dismissing confirmation keeps the sync page open')

    await page.click('button[aria-label="同步测试的同步选项"]')
    await page.waitForSelector('#sync-editor-title')
    const enterMotion = await page.evaluate(() => {
      const layer = document.querySelector('.popup-sync-subview-layer')
      const home = document.querySelector('.popup-sync-home')
      return {
        phase: layer?.dataset.phase,
        covered: home?.dataset.covered,
        homeInert: Boolean(home?.inert),
        layerProps: layer?.getAnimations().map(animation => animation.transitionProperty) ?? [],
        homeProps: home?.getAnimations().map(animation => animation.transitionProperty) ?? []
      }
    })
    assert.equal(enterMotion.phase, 'open')
    assert.equal(enterMotion.covered, 'true')
    assert.equal(enterMotion.homeInert, true)
    assert.ok(enterMotion.layerProps.includes('transform') && enterMotion.homeProps.includes('transform'),
      `Expected pointer navigation into settings to animate transform: ${JSON.stringify(enterMotion)}`)
    await page.snapshot()
    assert.ok(await page.evaluate(() => document.querySelector('.popup-sync-editor input') && document.querySelector('.popup-sync-editor .curator-dialog-body').scrollHeight > 0))
    await shot('popup-editor')
    await page.click('.popup-sync-editor-header button[data-sync-back]')
    const exitMotion = await page.evaluate(() => {
      const layer = document.querySelector('.popup-sync-subview-layer')
      const home = document.querySelector('.popup-sync-home')
      return {
        phase: layer?.dataset.phase,
        layerInert: Boolean(layer?.inert),
        covered: home?.dataset.covered,
        homeInert: Boolean(home?.inert),
        layerProps: layer?.getAnimations().map(animation => animation.transitionProperty) ?? []
      }
    })
    assert.equal(exitMotion.phase, 'closing')
    assert.equal(exitMotion.layerInert, true)
    assert.equal(exitMotion.covered, 'false')
    assert.equal(exitMotion.homeInert, false)
    assert.ok(exitMotion.layerProps.includes('transform'), `Expected closing settings to animate transform: ${JSON.stringify(exitMotion)}`)
    await finishMotion()
    await page.waitForSelector('#sync-editor-title', { state: 'hidden' })
    note('Sync settings push in and pop back with interruptible transform/opacity transitions')
    await page.click('button[aria-label="同步测试的同步选项"]')
    await page.waitForSelector('#sync-editor-title')
    await finishMotion()
    await page.keyboard.press('Escape')
    await page.waitForSelector('#sync-editor-title', { state: 'hidden' })
    await page.click('button[aria-label="更多同步操作"]')
    await page.waitForSelector('button[aria-label="导出配置"]')
    await page.click('button[aria-label="导出配置"]')
    await page.waitForSelector('.popup-sync-subview')
    const downloadPromise = page.waitForEvent('download', { timeout: 15000 })
    await page.click('.popup-sync-subview button:text-is("导出 1 项")')
    const download = await downloadPromise
    const exportedPath = `${config.root}/exported-profiles.json`
    await download.saveAs(exportedPath)
    assert.match(await readFile(exportedPath, 'utf8'), /webdav/)
    await page.click('button[aria-label="更多同步操作"]')
    await page.click('button[aria-label="导入配置"]')
    await page.waitForSelector('input[aria-label="同步配置文件"]')
    await page.setInputFiles('input[aria-label="同步配置文件"]', [exportedPath])
    await page.waitForFunction(() => document.querySelector('.popup-sync-subview')?.textContent.includes('将添加 1 项配置'))
    await page.click('.popup-sync-subview button:text-is("导入配置")')
    await page.waitForFunction(() => Boolean(document.getElementById('sync-editor-title')) || document.querySelectorAll('.popup-sync-profile').length === 2)
    const imported = await send({ type: 'sync:list' })
    assert.equal(imported.length, 2)
    note('Embedded editor and real export/import round trip remain usable inside the popup')
    if (await page.evaluate(() => Boolean(document.getElementById('sync-editor-title')))) await page.keyboard.press('Escape')
    await page.waitForFunction(() => document.querySelectorAll('.popup-sync-profile').length === 2)
    assert.equal(await page.evaluate(() => Boolean(document.querySelector('.popup-sync-cockpit'))), false)
    assert.equal(await page.evaluate(() => [...document.querySelectorAll('.popup-sync-footer button')].some(button => button.textContent.includes('同步全部'))), true)
    await shot('popup-multi')
    const second = imported.find(profile => profile.id !== seeded.profile)
    await send({ type: 'sync:delete', id: second.id })
    await page.waitForFunction(() => Boolean(document.querySelector('.popup-sync-cockpit')))
    await finishMotion()

    const twoProfilesPath = `${config.root}/two-import-profiles.json`
    const badJsonPath = `${config.root}/bad-import.json`
    const badAdapterPath = `${config.root}/bad-adapter.json`
    const protoAdapterPath = `${config.root}/proto-adapter.json`
    await writeFile(twoProfilesPath, JSON.stringify([
      { type: 'google-drive', bookmark_file: 'qa-import-gd.xbel', enabled: true, syncIntervalEnabled: true },
      { type: 'webdav', url: `${config.base}/dav/`, username: 'qa', password: 'qa', bookmark_file: 'qa-import-dav.xbel', bookmark_file_type: 'xbel', enabled: true, syncIntervalEnabled: true }
    ]), 'utf8')
    await writeFile(badJsonPath, '{broken', 'utf8')
    await writeFile(badAdapterPath, JSON.stringify([{ type: 'unknown', url: 'https://x.example/' }]), 'utf8')
    await writeFile(protoAdapterPath, JSON.stringify([{ type: 'constructor', url: 'https://sample.test/' }]), 'utf8')

    const verifyImportRefreshRetry = async (surfaceLabel) => {
      const beforeProfiles = await send({ type: 'sync:list' })
      const beforeIds = new Set(beforeProfiles.map(item => item.id))
      const bootId = `${surfaceLabel}-boot-${Date.now()}`
      await page.evaluate(id => {
        window.__pageBootId = id
        sessionStorage.removeItem('curator:background-page-recovery')
        const origSend = chrome.runtime.sendMessage
        window.__importQa = {
          origSend,
          failList: false,
          failListReject: false,
          failStatusReject: false,
          holdNextListMode: '',
          heldLists: [],
          dropImport: false,
          writeThenDropImport: false,
          heldImports: [],
          extraAddedIds: [],
          importCalls: 0,
          listCalls: 0,
          statusCalls: 0,
          lastReceipt: null,
          restore() { chrome.runtime.sendMessage = origSend }
        }
        chrome.runtime.sendMessage = async (...args) => {
          const msg = args[0]
          if (msg?.type === 'sync:status') {
            window.__importQa.statusCalls += 1
            if (window.__importQa.failStatusReject) throw new Error('The message port closed before a response was received.')
          }
          if (msg?.type === 'sync:import') {
            window.__importQa.importCalls += 1
            if (window.__importQa.dropImport) {
              window.__importQa.dropImport = false
              throw new Error('The message port closed before a response was received.')
            }
            if (window.__importQa.writeThenDropImport) {
              window.__importQa.writeThenDropImport = false
              const reply = await origSend(...args)
              if (reply?.ok && Array.isArray(reply.result?.ids)) window.__importQa.extraAddedIds.push(...reply.result.ids)
              await new Promise(resolve => { window.__importQa.heldImports.push(resolve) })
              throw new Error('The message port closed before a response was received.')
            }
            const reply = await origSend(...args)
            if (reply?.ok) window.__importQa.lastReceipt = reply.result
            return reply
          }
          if (msg?.type === 'sync:list') {
            window.__importQa.listCalls += 1
            if (window.__importQa.holdNextListMode) {
              const mode = window.__importQa.holdNextListMode
              window.__importQa.holdNextListMode = ''
              return new Promise((resolve, reject) => {
                window.__importQa.heldLists.push(() => {
                  if (mode === 'reject') reject(new Error('The message port closed before a response was received.'))
                  else resolve({ ok: true, result: [] })
                })
              })
            }
            if (window.__importQa.failListReject) throw new Error('The message port closed before a response was received.')
            if (window.__importQa.failList) return { ok: false, error: 'simulated list refresh failure' }
          }
          return origSend(...args)
        }
      }, bootId)
      let addedIds = []
      try {
        await page.click('button[aria-label="更多同步操作"]')
        await page.click('button[aria-label="导入配置"]')
        await page.waitForSelector('input[aria-label="同步配置文件"]')
        await page.setInputFiles('input[aria-label="同步配置文件"]', [badJsonPath])
        await page.waitForFunction(() => document.querySelector('.popup-sync-subview .popup-sync-footer-message')?.textContent.includes('有效的 JSON'))
        await page.setInputFiles('input[aria-label="同步配置文件"]', [badAdapterPath])
        await page.waitForFunction(() => document.querySelector('.popup-sync-subview .popup-sync-footer-message')?.textContent.includes('不支持的同步方式'))
        await page.setInputFiles('input[aria-label="同步配置文件"]', [protoAdapterPath])
        await page.waitForFunction(() => document.querySelector('.popup-sync-subview .popup-sync-footer-message')?.textContent.includes('不支持的同步方式'))
        assert.equal(await page.evaluate(() => window.__importQa.importCalls), 0)
        assert.equal(await page.evaluate(() => document.querySelector('.popup-sync-subview .popup-sync-footer button')?.disabled), true)

        // Case A: pre-import hung sync:list (rejecting) + usePopupSyncMonitor sync:status channel drop must not reload page
        await page.evaluate(async () => {
          window.__importQa.holdNextListMode = 'reject'
          window.__importQa.listCalls = 0
          const key = 'curatorSync:accounts'
          const raw = (await chrome.storage.local.get(key))[key]
          const nextRaw = typeof raw === 'string' && raw.endsWith(' ') ? raw.trimEnd() : `${raw} `
          await chrome.storage.local.set({ [key]: nextRaw })
        })
        await page.waitForFunction(() => window.__importQa.heldLists.length === 1)
        await page.evaluate(() => { window.__importQa.failListReject = true; window.__importQa.failList = true; window.__importQa.failStatusReject = true; window.__importQa.statusCalls = 0 })
        await page.setInputFiles('input[aria-label="同步配置文件"]', [twoProfilesPath])
        await page.waitForFunction(() => document.querySelector('.popup-sync-subview')?.textContent.includes('将添加 2 项配置'))
        await page.click('.popup-sync-subview button:text-is("导入配置")')
        await page.waitForFunction(() =>
          document.querySelector('.popup-sync-subview .popup-sync-footer button')?.textContent === '刷新列表' &&
          document.querySelector('.popup-sync-subview .popup-sync-footer-message')?.textContent.includes('已导入 2 项配置，列表未刷新'))
        await page.evaluate(async () => {
          const key = 'curatorSync:accounts'
          const raw = (await chrome.storage.local.get(key))[key]
          const nextRaw = typeof raw === 'string' && raw.endsWith(' ') ? raw.trimEnd() : `${raw} `
          await chrome.storage.local.set({ [key]: nextRaw })
        })
        await page.waitForFunction(() => window.__importQa.statusCalls > 0)
        await page.waitForTimeout(60)
        assert.equal(await page.evaluate(() => window.__pageBootId), bootId)
        assert.equal(await page.evaluate(() => sessionStorage.getItem('curator:background-page-recovery')), null)
        assert.ok(await page.evaluate(() =>
          document.querySelector('.popup-sync-subview .popup-sync-footer button')?.textContent === '刷新列表' &&
          document.querySelector('.popup-sync-subview .popup-sync-footer-message')?.textContent.includes('已导入 2 项配置，列表未刷新')))
        await page.evaluate(() => { window.__importQa.failStatusReject = false })
        assert.ok(await page.evaluate(() => {
          const shell = document.getElementById('popup-app-shell')
          return shell.scrollWidth <= shell.clientWidth
        }))
        const afterFirstFail = await page.evaluate(() => ({
          importCalls: window.__importQa.importCalls,
          listCalls: window.__importQa.listCalls,
          receipt: window.__importQa.lastReceipt
        }))
        assert.equal(afterFirstFail.importCalls, 1)
        assert.equal(afterFirstFail.receipt?.ids?.length, 2)
        assert.equal(afterFirstFail.receipt?.incomplete?.id, afterFirstFail.receipt?.ids?.[0])
        addedIds = afterFirstFail.receipt.ids

        await page.click('.popup-sync-subview button:text-is("刷新列表")')
        await page.waitForFunction(prev => window.__importQa.listCalls > prev && !document.querySelector('.popup-sync-subview .popup-sync-footer button')?.disabled, afterFirstFail.listCalls)
        const afterSecondFail = await page.evaluate(() => ({ importCalls: window.__importQa.importCalls, listCalls: window.__importQa.listCalls }))
        await page.evaluate(() => { window.__importQa.failListReject = false })
        await page.click('.popup-sync-subview button:text-is("刷新列表")')
        await page.waitForFunction(prev => window.__importQa.listCalls > prev && !document.querySelector('.popup-sync-subview .popup-sync-footer button')?.disabled, afterSecondFail.listCalls)
        assert.equal(await page.evaluate(() => window.__importQa.importCalls), 1)

        await page.evaluate(() => { window.__importQa.failList = false; window.__importQa.failListReject = false })
        await page.click('.popup-sync-subview button:text-is("刷新列表")')
        await page.waitForSelector('#sync-editor-title', { state: 'visible' })
        // Reject stale pre-import sync:list AFTER retry succeeded and opened the auth editor -> must not reload or close editor
        assert.equal(await page.evaluate(() => window.__importQa.heldLists.length), 1)
        await page.evaluate(() => { while (window.__importQa.heldLists.length) window.__importQa.heldLists.shift()() })
        await page.waitForTimeout(60)
        assert.equal(await page.evaluate(() => window.__pageBootId), bootId)
        assert.equal(await page.evaluate(() => sessionStorage.getItem('curator:background-page-recovery')), null)
        assert.equal(await page.evaluate(() => window.__importQa.importCalls), 1)
        assert.ok(await page.evaluate(() =>
          document.getElementById('sync-editor-title')?.textContent === '同步设置' &&
          [...document.querySelectorAll('.popup-sync-editor button')].some(b => b.textContent?.includes('使用 Google 登录'))))
        const listAfterImport = await send({ type: 'sync:list' })
        const createdProfiles = listAfterImport.filter(item => !beforeIds.has(item.id))
        assert.equal(createdProfiles.length, 2)
        assert.deepEqual(createdProfiles.map(item => item.id).sort(), [...addedIds].sort())
        assert.ok(createdProfiles.every(item => !item.data.enabled && !item.data.syncIntervalEnabled && !item.data.syncOnStartupEnabled))
        await page.keyboard.press('Escape')
        await page.waitForSelector('#sync-editor-title', { state: 'hidden' })
        await finishMotion()

        await page.click('button[aria-label="更多同步操作"]')
        await page.click('button[aria-label="导入配置"]')
        await page.waitForSelector('input[aria-label="同步配置文件"]')
        await page.evaluate(() => { window.__importQa.dropImport = true })
        await page.setInputFiles('input[aria-label="同步配置文件"]', [twoProfilesPath])
        await page.waitForFunction(() => document.querySelector('.popup-sync-subview')?.textContent.includes('将添加 2 项配置'))
        await page.click('.popup-sync-subview button:text-is("导入配置")')
        await page.waitForFunction(() =>
          document.querySelector('.popup-sync-subview .popup-sync-footer button')?.textContent === '刷新列表' &&
          document.querySelector('.popup-sync-subview .popup-sync-footer-message')?.textContent.includes('未收到导入回执'))
        const dropText = await page.evaluate(() => (document.querySelector('.popup-sync-subview')?.textContent || ''))
        assert.match(dropText, /未收到导入回执/)
        assert.match(dropText, /刷新列表核对/)
        assert.doesNotMatch(dropText, /已导入|零写入|未导入/)
        assert.equal(await page.evaluate(() => window.__importQa.importCalls), 2)
        await page.click('.popup-sync-subview button:text-is("刷新列表")')
        await page.waitForSelector('.popup-sync-subview', { state: 'hidden' })
        await finishMotion()
        assert.equal(await page.evaluate(() => window.__importQa.importCalls), 2)
        assert.match(await page.evaluate(() => document.querySelector('.popup-sync-footer-message')?.textContent || ''), /列表已刷新，请核对同步配置/)
        // Case B: real write + lost receipt while returning to home + stale pre-write empty sync:list must stay unconfirmed
        const profilesBeforeCaseB = (await send({ type: 'sync:list' })).length
        await page.click('button[aria-label="更多同步操作"]')
        await page.click('button[aria-label="导入配置"]')
        await page.waitForSelector('input[aria-label="同步配置文件"]')
        await page.evaluate(async () => {
          window.__importQa.holdNextListMode = 'resolve'
          const key = 'curatorSync:accounts'
          const raw = (await chrome.storage.local.get(key))[key]
          const nextRaw = typeof raw === 'string' && raw.endsWith(' ') ? raw.trimEnd() : `${raw} `
          await chrome.storage.local.set({ [key]: nextRaw })
        })
        await page.waitForFunction(() => window.__importQa.heldLists.length === 1)
        await page.evaluate(() => { window.__importQa.writeThenDropImport = true })
        await page.setInputFiles('input[aria-label="同步配置文件"]', [twoProfilesPath])
        await page.waitForFunction(() => document.querySelector('.popup-sync-subview')?.textContent.includes('将添加 2 项配置'))
        await page.click('.popup-sync-subview button:text-is("导入配置")')
        await page.waitForFunction(() => window.__importQa.heldImports.length === 1)
        await page.click('.popup-sync-subview button[data-sync-back]')
        await page.waitForSelector('.popup-sync-subview', { state: 'hidden' })
        await finishMotion()
        assert.equal(await page.evaluate(() => window.__importQa.heldLists.length), 1)
        await page.evaluate(() => { while (window.__importQa.heldImports.length) window.__importQa.heldImports.shift()() })
        await page.waitForFunction(() => {
          const msg = document.querySelector('.popup-sync-home .popup-sync-footer-message')?.textContent || ''
          const retry = [...document.querySelectorAll('.popup-sync-home .popup-sync-footer button')].find(b => b.textContent?.trim() === '重试')
          return msg.includes('未收到回执，请刷新核对') && Boolean(retry) && !retry.disabled
        })
        await page.evaluate(() => { while (window.__importQa.heldLists.length) window.__importQa.heldLists.shift()() })
        await page.waitForTimeout(60)
        assert.equal(await page.evaluate(() => window.__pageBootId), bootId)
        assert.equal(await page.evaluate(() => sessionStorage.getItem('curator:background-page-recovery')), null)
        assert.ok(await page.evaluate(() => {
          const msg = document.querySelector('.popup-sync-home .popup-sync-footer-message')?.textContent || ''
          const homeText = document.querySelector('.popup-sync-home')?.textContent || ''
          const retry = [...document.querySelectorAll('.popup-sync-home .popup-sync-footer button')].find(b => b.textContent?.trim() === '重试')
          return msg.includes('未收到回执，请刷新核对') && !msg.includes('列表已刷新') && !homeText.includes('还没有同步配置') && Boolean(retry) && !retry.disabled
        }))
        await page.click('.popup-sync-home .popup-sync-footer button:has-text("重试")')
        await page.waitForFunction(expectedCount =>
          (document.querySelector('.popup-sync-home .popup-sync-footer-message')?.textContent || '').includes('列表已刷新，请核对同步配置') &&
          document.querySelectorAll('.popup-sync-profile').length === expectedCount, profilesBeforeCaseB + 2)
        assert.equal(await page.evaluate(() => window.__importQa.importCalls), 3)
        assert.equal(await page.evaluate(() => window.__importQa.extraAddedIds.length), 2)
        assert.equal(await page.evaluate(() => window.__pageBootId), bootId)
        note(`${surfaceLabel}: two-profile import retries refresh only, blocks bystander reloads, ignores stale empty lists, and handles lost receipts safely`)
      } finally {
        const extraIds = await page.evaluate(() => { const ids = [...(window.__importQa?.extraAddedIds || [])]; window.__importQa?.restore(); delete window.__importQa; return ids }).catch(() => [])
        for (const id of [...addedIds, ...extraIds]) await send({ type: 'sync:delete', id }).catch(() => {})
        await page.waitForFunction(count => count === 1 ? Boolean(document.querySelector('.popup-sync-cockpit')) : document.querySelectorAll('.popup-sync-profile').length === count, beforeProfiles.length).catch(() => {})
        await finishMotion()
      }
    }
    await verifyImportRefreshRetry('Popup')

    await profilePatch(seeded.profile, { error: '网络连接失败。'.repeat(60), syncing: false, scheduled: false })
    await page.waitForFunction(() => document.querySelector('.popup-sync-profile-status')?.dataset.tone === 'error')
    await shot('popup-error')
    const beforeErrorDetail = await page.evaluate(() => document.querySelector('.popup-sync-footer').getBoundingClientRect().top)
    await page.click('.popup-sync-error')
    assert.ok((await page.evaluate(() => document.querySelector('.popup-sync-detail').textContent)).length > 120)
    await page.keyboard.press('Escape')
    assert.equal(await page.evaluate(() => document.querySelector('.popup-sync-footer').getBoundingClientRect().top), beforeErrorDetail)
    await profilePatch(seeded.profile, { error: null, syncing: 0.42 })
    await page.waitForFunction(() => document.querySelector('.popup-sync-cockpit-side')?.textContent.includes('正在同步'))
    assert.equal(await page.evaluate(() => Boolean(document.querySelector('.popup-sync-stage [role="progressbar"]'))), false)
    assert.equal(await page.evaluate(() => document.querySelector('.popup-sync-cockpit')?.textContent.includes('%')), false)
    await shot('popup-syncing')
    await profilePatch(seeded.profile, { error: null, syncing: 1 })
    await page.waitForFunction(() => document.querySelector('.popup-sync-cockpit-side')?.textContent.includes('正在完成'))
    assert.equal((await send({ type: 'sync:status' })).state, 'running')
    await profilePatch(seeded.profile, { syncing: false })
    note('Long errors stay readable without displacing controls; finishing does not claim success')

    // Browser login leaves a transient popup. Transfer the real unsaved form
    // through storage.session and let the persistent options editor consume it.
    await page.click('.popup-sync-footer button:text-is("添加配置")')
    await page.waitForSelector('#sync-editor-title')
    await page.snapshot()
    await page.click('[aria-label="同步服务"]')
    await page.click('[role="option"]:has-text("Google Drive")')
    await page.click('[aria-label="要同步的本地文件夹"]')
    await page.click('[role="option"]:has-text("同步测试")')
    const passphraseField = await page.evaluate(() => {
      const label = [...document.querySelectorAll('.popup-sync-editor label')].find(label => label.textContent === '加密口令')
      return '[id="' + label.htmlFor + '"]'
    })
    await page.fill(passphraseField, 'qa-unsaved-passphrase')
    await page.waitForFunction(() => [...document.querySelectorAll('.popup-sync-editor button')].some(button =>
      button.textContent.includes('使用 Google 登录') && !button.disabled))
    await page.click('.popup-sync-editor button:has-text("使用 Google 登录")')
    await page.waitForFunction(() => window.__syncQa.createdTabs.length === 1 && window.__syncQa.closed)
    const continuation = await page.evaluate(() => window.__syncQa.createdTabs[0])
    assert.ok(!continuation.includes('qa-unsaved-passphrase'))
    await page.goto(continuation)
    await page.waitForSelector('#sync-editor-title')
    assert.ok(await page.evaluate(() => [...document.querySelectorAll('input')].some(input => input.value === 'qa-unsaved-passphrase')))
    assert.equal(await page.evaluate(() => location.search.includes('syncEditor=')), false)
    assert.equal(await page.evaluate(async () => Object.keys(await chrome.storage.session.get(null)).some(key => key.startsWith('curatorSync:editor-transfer:'))), false)
    note('OAuth continuation preserves unsaved input once, clears its session entry, and keeps credentials out of the URL')

    for (const width of [1440, 768, 390]) {
      await page.cdp('Emulation.setDeviceMetricsOverride', { width, height: 720, deviceScaleFactor: 1, mobile: false })
      await page.goto(`${url}/src/sidepanel/sidepanel.html`)
      await page.waitForSelector('#popup-sync-toggle')
      await page.click('#popup-sync-toggle')
      await page.waitForSelector('.popup-sync-profile')
      await finishMotion()
      assert.equal(await page.evaluate(() => Boolean(document.querySelector('.popup-sync-cockpit'))), true)
      assert.ok(await page.evaluate(() => {
        const root = document.getElementById('popup-app-shell')
        const stage = document.querySelector('.popup-sync-stage').getBoundingClientRect()
        const footer = document.querySelector('.popup-sync-footer').getBoundingClientRect()
        return root.scrollWidth <= root.clientWidth && Math.abs(footer.bottom - stage.bottom) < 2
      }))
      await shot(`sidepanel-${width}`)
      assert.deepEqual(await page.evaluate(() => window.__syncQa.errors), [])
      if (width === 390) await verifyImportRefreshRetry('Side Panel 390px')
    }
    await page.cdp('Emulation.clearDeviceMetricsOverride')
    note('The production side panel keeps sync controls inside its 1440/768/390px container')
    return { checks, screenshots, extensionId: id, spaceId: task.spaceId }
  } catch (error) {
    await shot('failure')
    await writeFile(`${config.root}/failure.json`, JSON.stringify({ checks, error: error.message }, null, 2))
    console.log(await page.snapshot())
    throw error
  } finally {
    await extensionCommand(task, management, 'Extensions.uninstall', { id }).catch(() => {})
  }
}
