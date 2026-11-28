import assert from 'node:assert/strict'
import http from 'node:http'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseEgoSpaceArg, prepareIsolatedQaExtension, runEgoScenario } from '../testing/ego-qa-extension.mjs'
import { extensionCommand } from '../testing/ego-extension-command.mjs'

function startHashRouteServer() {
  const html = `<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8"><title>Hash Route Docs</title></head>
<body>
  <h1 id="doc-heading"></h1>
  <p id="doc-body"></p>
  <div id="route-hash"></div>
  <script>
    function renderRoute() {
      const rawHash = location.hash || '';
      const cleanHash = rawHash.includes(':~:') ? rawHash.slice(0, rawHash.indexOf(':~:')) : rawHash;
      document.getElementById('route-hash').textContent = cleanHash;
      if (cleanHash === '#/docs/a' || cleanHash === '#!/docs/a') {
        document.title = 'Doc A';
        document.getElementById('doc-heading').textContent = 'Document Alpha';
        document.getElementById('doc-body').textContent = 'Alpha route content for test verification.';
      } else if (cleanHash === '#/docs/b' || cleanHash === '#!/docs/b') {
        document.title = 'Doc B';
        document.getElementById('doc-heading').textContent = 'Document Beta';
        document.getElementById('doc-body').textContent = 'Beta route unique highlight passage for R6-1.';
      } else {
        document.title = 'Docs Root';
        document.getElementById('doc-heading').textContent = 'Root Home';
        document.getElementById('doc-body').textContent = 'Root landing page without hash route.';
      }
    }
    window.addEventListener('hashchange', renderRoute);
    renderRoute();
  </script>
</body>
</html>`
  return new Promise((resolve, reject) => {
    const server = http.createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      res.end(html)
    })
    server.on('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      resolve({
        baseUrl: `http://127.0.0.1:${address.port}/app`,
        close: () => new Promise(done => {
          server.closeAllConnections?.()
          server.close(() => done())
        })
      })
    })
  })
}

async function readTagRecords(page) {
  return page.evaluate(async () => {
    const map = {}
    try {
      const db = await new Promise((resolve, reject) => {
        const req = indexedDB.open('curatorData')
        req.onerror = () => reject(req.error)
        req.onsuccess = () => resolve(req.result)
      })
      if (db.objectStoreNames.contains('bookmarkTags')) {
        const rows = await new Promise((resolve, reject) => {
          const tx = db.transaction('bookmarkTags', 'readonly')
          const req = tx.objectStore('bookmarkTags').getAll()
          req.onerror = () => reject(req.error)
          req.onsuccess = () => resolve(req.result || [])
        })
        for (const row of rows) {
          if (row?.bookmarkId) map[row.bookmarkId] = row
        }
      }
      db.close()
    } catch {}
    if (Object.keys(map).length > 0) return map
    const stored = await chrome.storage.local.get('curatorBookmarkTagIndex')
    return stored?.curatorBookmarkTagIndex?.records || {}
  })
}

async function waitUntil(check, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs
  let lastValue = null
  while (Date.now() < deadline) {
    lastValue = await check()
    if (lastValue) return lastValue
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  throw new Error(`Timed out waiting for ${label}: ${JSON.stringify(lastValue)}`)
}

async function listBookmarksByUrl(page, targetUrl) {
  return page.evaluate(async url => {
    const flatten = nodes => nodes.flatMap(node => (node.url ? [node] : flatten(node.children || [])))
    const tree = await chrome.bookmarks.getTree()
    return flatten(tree).filter(node => node.url === url).map(node => ({ id: node.id, title: node.title, url: node.url, parentId: node.parentId }))
  }, targetUrl)
}

export async function runClipHashRouteChecks(task, { extension, baseUrl }) {
  const management = task.page('p1')
  await management.goto('chrome://extensions/')
  const { id } = await extensionCommand(task, management, 'Extensions.loadUnpacked', { path: extension })
  const optionsUrl = `chrome-extension://${id}/src/options/options.html#insights:highlights`
  const optionsPage = await task.newPage()
  const routePage = await task.newPage()
  try {
    await optionsPage.goto(optionsUrl)
    await optionsPage.waitForSelector('#insights-highlights-panel')

    const urlA = `${baseUrl}#/docs/a`
    const urlB = `${baseUrl}#/docs/b`
    const urlBTracked = `${baseUrl}?utm_source=digest#/docs/b`
    const urlBangB = `${baseUrl}#!/docs/b`

    // Scenario 1: Open real test route page B with tracking query, genuinely select text in DOM, trigger clip
    const seeded = await optionsPage.evaluate(async ({ urlA, urlB }) => {
      const bmA = await chrome.bookmarks.create({ parentId: '1', title: 'Doc A', url: urlA })
      const bmB = await chrome.bookmarks.create({ parentId: '1', title: 'Doc B', url: urlB })
      await chrome.storage.local.set({
        curatorBookmarkTagIndex: {
          version: 1,
          updatedAt: Date.now(),
          records: {
            [bmA.id]: {
              bookmarkId: bmA.id,
              url: urlA,
              title: 'Doc A',
              tags: [],
              manualTags: [],
              aiTags: [],
              notes: 'Existing Note A',
              updatedAt: Date.now()
            }
          }
        }
      })
      return { idA: bmA.id, idB: bmB.id }
    }, { urlA, urlB })

    await routePage.goto(urlBTracked)
    await routePage.waitForFunction(() => document.getElementById('doc-heading')?.textContent === 'Document Beta')
    const realSelection = await routePage.evaluate(() => {
      const bodyEl = document.getElementById('doc-body')
      const range = document.createRange()
      range.selectNodeContents(bodyEl)
      const sel = window.getSelection()
      sel.removeAllRanges()
      sel.addRange(range)
      return {
        pageUrl: location.href,
        title: document.title,
        selectionText: sel.toString()
      }
    })
    assert.equal(realSelection.pageUrl, urlBTracked)
    assert.equal(realSelection.selectionText, 'Beta route unique highlight passage for R6-1.')

    const clip1Res = await optionsPage.evaluate(sel => new Promise(resolve => {
      chrome.runtime.sendMessage({
        type: 'qa:trigger-context-menu-click',
        info: {
          menuItemId: 'curator-context-clip-selection',
          pageUrl: sel.pageUrl,
          selectionText: sel.selectionText
        },
        tab: { id: 101, url: sel.pageUrl, title: sel.title, windowId: 1 }
      }, resolve)
    }), realSelection)
    assert.equal(clip1Res?.ok, true)

    const records1 = await waitUntil(async () => {
      const records = await readTagRecords(optionsPage)
      return records[seeded.idB]?.notes?.includes(realSelection.selectionText) ? records : null
    }, 8000, 'Doc B clip persisted')

    assert.equal(records1[seeded.idA]?.notes || '', 'Existing Note A', 'Doc A notes must remain untouched when clipping Doc B')
    assert.ok(records1[seeded.idB].notes.includes(`> ${realSelection.selectionText}`))
    assert.ok(records1[seeded.idB].notes.includes('#/docs/b:~:text='), 'fragmentUrl must preserve #/docs/b')

    // Click "定位原文" in HighlightsLibraryPanel and actually open the URL on a real page to verify Doc B renders
    await optionsPage.reload()
    await optionsPage.waitForSelector('#insights-highlights-panel blockquote')
    await optionsPage.evaluate(() => {
      window.__curatorQa.createdTabs.length = 0
      const items = [...document.querySelectorAll('#insights-highlights-panel li')]
      const rowB = items.find(li => li.textContent.includes('Doc B'))
      const jumpBtn = [...rowB.querySelectorAll('button')].find(btn => btn.textContent.includes('定位原文'))
      jumpBtn.click()
    })
    await optionsPage.waitForFunction(() => window.__curatorQa.createdTabs.length === 1)
    const openedJumpUrl = await optionsPage.evaluate(() => window.__curatorQa.createdTabs[0].url)
    assert.ok(openedJumpUrl.includes('#/docs/b:~:text='), 'Jump URL must preserve #/docs/b route')

    const destPage = await task.newPage()
    await destPage.goto(openedJumpUrl)
    await destPage.waitForFunction(() => document.getElementById('doc-heading')?.textContent === 'Document Beta')
    const renderedDoc = await destPage.evaluate(() => ({
      heading: document.getElementById('doc-heading')?.textContent,
      routeHash: document.getElementById('route-hash')?.textContent,
      body: document.getElementById('doc-body')?.textContent
    }))
    assert.deepEqual(renderedDoc, {
      heading: 'Document Beta',
      routeHash: '#/docs/b',
      body: 'Beta route unique highlight passage for R6-1.'
    })

    // Scenario 2: Only A is bookmarked (delete old B) -> select on real route page B (with stale :~:text=) and #!/docs/b
    await optionsPage.evaluate(async ({ idB }) => {
      await chrome.bookmarks.remove(idB)
    }, { idB: seeded.idB })

    await routePage.goto(urlB + ':~:text=stale')
    await routePage.waitForFunction(() => document.getElementById('doc-heading')?.textContent === 'Document Beta')
    const sel2 = await routePage.evaluate(() => {
      const el = document.getElementById('doc-body')
      const range = document.createRange()
      range.selectNodeContents(el)
      const sel = window.getSelection()
      sel.removeAllRanges()
      sel.addRange(range)
      return { pageUrl: location.href, title: document.title, selectionText: sel.toString() }
    })
    const clip2Res = await optionsPage.evaluate(sel => new Promise(resolve => {
      chrome.runtime.sendMessage({
        type: 'qa:trigger-context-menu-click',
        info: {
          menuItemId: 'curator-context-clip-selection',
          pageUrl: sel.pageUrl,
          selectionText: sel.selectionText
        },
        tab: { id: 102, url: sel.pageUrl, title: sel.title, windowId: 1 }
      }, resolve)
    }), sel2)
    assert.equal(clip2Res?.ok, true)

    await routePage.goto(urlBangB)
    await routePage.waitForFunction(() => document.getElementById('route-hash')?.textContent === '#!/docs/b')
    const selBang = await routePage.evaluate(() => {
      const el = document.getElementById('doc-body')
      const range = document.createRange()
      range.selectNodeContents(el)
      const sel = window.getSelection()
      sel.removeAllRanges()
      sel.addRange(range)
      return { pageUrl: location.href, title: document.title, selectionText: sel.toString() }
    })
    const clipBangRes = await optionsPage.evaluate(sel => new Promise(resolve => {
      chrome.runtime.sendMessage({
        type: 'qa:trigger-context-menu-click',
        info: {
          menuItemId: 'curator-context-clip-selection',
          pageUrl: sel.pageUrl,
          selectionText: sel.selectionText
        },
        tab: { id: 103, url: sel.pageUrl, title: sel.title, windowId: 1 }
      }, resolve)
    }), selBang)
    assert.equal(clipBangRes?.ok, true)

    // Verify exact bookmark tree counts (1 new B with new id !== old idB, 1 new #!/docs/b) and their real tag records
    const newBList = await waitUntil(async () => {
      const list = await listBookmarksByUrl(optionsPage, urlB)
      return list.length === 1 && list[0].id !== seeded.idB ? list : null
    }, 8000, 'exactly one newly created #/docs/b bookmark in tree')
    const newBangList = await waitUntil(async () => {
      const list = await listBookmarksByUrl(optionsPage, urlBangB)
      return list.length === 1 ? list : null
    }, 8000, 'exactly one newly created #!/docs/b bookmark in tree')

    const newBId = newBList[0].id
    const newBangId = newBangList[0].id
    assert.notEqual(newBId, seeded.idA)
    assert.notEqual(newBId, seeded.idB)
    assert.notEqual(newBangId, seeded.idA)

    const records2 = await waitUntil(async () => {
      const records = await readTagRecords(optionsPage)
      const okB = records[newBId]?.notes?.includes(sel2.selectionText)
      const okBang = records[newBangId]?.notes?.includes(selBang.selectionText)
      return okB && okBang ? records : null
    }, 8000, 'new B and hashbang B tag records written by real bookmark IDs')

    assert.equal(records2[seeded.idA]?.notes || '', 'Existing Note A', 'Doc A must remain untouched')
    assert.equal(records2[newBId].notes.includes(':~:text=stale'), false, 'must not duplicate stale fragment directive')
    assert.ok(records2[newBId].notes.includes('#/docs/b:~:text='))
    assert.ok(records2[newBangId].notes.includes('#!/docs/b:~:text='))

    // Verify inbox state recorded the two newly created bookmarks
    const inboxIds = await optionsPage.evaluate(async () => {
      const res = await chrome.storage.local.get('curatorBookmarkInboxState')
      const items = res?.curatorBookmarkInboxState?.items || []
      return items.map(item => item.bookmarkId)
    })
    assert.ok(inboxIds.includes(newBId), 'new B must be recorded in curatorBookmarkInboxState')
    assert.ok(inboxIds.includes(newBangId), 'new #!/docs/b must be recorded in curatorBookmarkInboxState')

    // Scenario 3: Auto-clean on create ENABLED ->
    // 3a) ref_url=A exists; clip twice sequentially on ref_url=B&utm_source=mail#/docs/b -> creates EXACTLY 1 bookmark keeping ref_url=B and appends both quotes to it
    // 3b) utm_source=one & utm_source=two exist (ambiguous); clip twice sequentially on utm_source=three -> creates EXACTLY 1 bookmark keeping utm_source=three and appends both quotes to it
    // 3c) Normal save-page on same ref_url=B&utm_source=mail#/docs/b still runs auto-clean
    const refUrlA = `${baseUrl}?ref_url=A#/docs/b`
    const refUrlB = `${baseUrl}?ref_url=B&utm_source=mail#/docs/b`
    const utmOne = `${baseUrl}?utm_source=one#/docs/a`
    const utmTwo = `${baseUrl}?utm_source=two#/docs/a`
    const utmThree = `${baseUrl}?utm_source=three#/docs/a`

    const seeded3 = await optionsPage.evaluate(async ({ refUrlA, utmOne, utmTwo }) => {
      await chrome.storage.local.set({ curatorAutoCleanUrlOnCreate: true })
      const bmRefA = await chrome.bookmarks.create({ parentId: '1', title: 'Ref A', url: refUrlA })
      const bmUtm1 = await chrome.bookmarks.create({ parentId: '1', title: 'UTM 1', url: utmOne })
      const bmUtm2 = await chrome.bookmarks.create({ parentId: '1', title: 'UTM 2', url: utmTwo })
      return { idRefA: bmRefA.id, idUtm1: bmUtm1.id, idUtm2: bmUtm2.id }
    }, { refUrlA, utmOne, utmTwo })

    for (const quote of ['First ref B quote', 'Second ref B quote']) {
      const r = await optionsPage.evaluate(({ url, quote }) => new Promise(resolve => {
        chrome.runtime.sendMessage({
          type: 'qa:trigger-context-menu-click',
          info: { menuItemId: 'curator-context-clip-selection', pageUrl: url, selectionText: quote },
          tab: { id: 110, url, title: 'Ref B Doc', windowId: 1 }
        }, resolve)
      }), { url: refUrlB, quote })
      assert.equal(r?.ok, true)
      await waitUntil(async () => {
        const list = await listBookmarksByUrl(optionsPage, refUrlB)
        if (list.length !== 1) return null
        const recs = await readTagRecords(optionsPage)
        return recs[list[0].id]?.notes?.includes(quote) ? list : null
      }, 8000, `ref B clip ${quote}`)
    }

    const refBMatches = await listBookmarksByUrl(optionsPage, refUrlB)
    assert.equal(refBMatches.length, 1, 'sequential clips on ref_url=B with auto-clean ON must create exactly 1 bookmark preserving ref_url=B')
    const recsAfter3a = await readTagRecords(optionsPage)
    assert.equal(recsAfter3a[seeded3.idRefA]?.notes || '', '', 'Ref A must stay untouched')
    assert.ok(recsAfter3a[refBMatches[0].id]?.notes?.includes('First ref B quote'))
    assert.ok(recsAfter3a[refBMatches[0].id]?.notes?.includes('Second ref B quote'))

    for (const quote of ['First utm three quote', 'Second utm three quote']) {
      const r = await optionsPage.evaluate(({ url, quote }) => new Promise(resolve => {
        chrome.runtime.sendMessage({
          type: 'qa:trigger-context-menu-click',
          info: { menuItemId: 'curator-context-clip-selection', pageUrl: url, selectionText: quote },
          tab: { id: 111, url, title: 'UTM 3 Doc', windowId: 1 }
        }, resolve)
      }), { url: utmThree, quote })
      assert.equal(r?.ok, true)
      await waitUntil(async () => {
        const list = await listBookmarksByUrl(optionsPage, utmThree)
        if (list.length !== 1) return null
        const recs = await readTagRecords(optionsPage)
        return recs[list[0].id]?.notes?.includes(quote) ? list : null
      }, 8000, `utm three clip ${quote}`)
    }

    const utmThreeMatches = await listBookmarksByUrl(optionsPage, utmThree)
    assert.equal(utmThreeMatches.length, 1, 'sequential clips on ambiguous utm_source=three must reuse the newly created single bookmark')
    const recsAfter3b = await readTagRecords(optionsPage)
    assert.equal(recsAfter3b[seeded3.idUtm1]?.notes || '', '')
    assert.equal(recsAfter3b[seeded3.idUtm2]?.notes || '', '')
    assert.ok(recsAfter3b[utmThreeMatches[0].id]?.notes?.includes('First utm three quote'))
    assert.ok(recsAfter3b[utmThreeMatches[0].id]?.notes?.includes('Second utm three quote'))

    // 3c) Control check: normal save-page on a URL with ref_url & utm_source still applies auto-clean
    const normalSaveUrl = `${baseUrl}?ref_url=Z&utm_source=mail#/docs/a`
    const cleanedNormalUrl = `${baseUrl}#/docs/a`
    const beforeNormalCount = (await listBookmarksByUrl(optionsPage, cleanedNormalUrl)).length
    const saveRes = await optionsPage.evaluate(({ url }) => new Promise(resolve => {
      chrome.runtime.sendMessage({
        type: 'qa:trigger-context-menu-click',
        info: { menuItemId: 'curator-context-save-page', pageUrl: url },
        tab: { id: 112, url, title: 'Normal Save Cleaned', windowId: 1 }
      }, resolve)
    }), { url: normalSaveUrl })
    assert.equal(saveRes?.ok, true)
    await waitUntil(async () => {
      const list = await listBookmarksByUrl(optionsPage, cleanedNormalUrl)
      return list.length === beforeNormalCount + 1 ? list : null
    }, 8000, 'normal save-page still auto-cleans when curatorAutoCleanUrlOnCreate=true')

    return {
      scenario1MatchedB: true,
      jumpOpenedHeading: renderedDoc.heading,
      jumpRouteHash: renderedDoc.routeHash,
      newBId,
      oldBId: seeded.idB,
      newBangId,
      inboxRecorded: true,
      autoCleanClipPreservedRefB: true,
      autoCleanClipPreservedAmbiguousUtm: true,
      normalSaveStillCleaned: true
    }
  } finally {
    await management.goto('chrome://extensions/')
    await extensionCommand(task, management, 'Extensions.uninstall', { id })
  }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const server = await startHashRouteServer()
  try {
    const parent = path.resolve('.tmp-test')
    await mkdir(parent, { recursive: true })
    const root = await mkdtemp(path.join(parent, 'clip-hash-route-'))
    const extension = await prepareIsolatedQaExtension({ name: 'Curator QA Clip Hash Route', root, entries: ['options'] })

    // Inject test-only shim in QA extension service worker to invoke registered chrome.contextMenus.onClicked listeners
    const manifestPath = path.join(extension, 'manifest.json')
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
    const workerPath = path.join(extension, manifest.background.service_worker)
    const workerSource = await readFile(workerPath, 'utf8')
    await writeFile(path.join(extension, 'qa-context-menu-hook.js'), `
(() => {
  if (!chrome.runtime.getManifest().name.startsWith('Curator QA ')) return;
  const listeners = [];
  const origAdd = chrome.contextMenus?.onClicked?.addListener?.bind(chrome.contextMenus.onClicked);
  if (origAdd) {
    chrome.contextMenus.onClicked.addListener = (fn) => {
      listeners.push(fn);
      return origAdd(fn);
    };
  }
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg && msg.type === 'qa:trigger-context-menu-click') {
      Promise.all(listeners.map(fn => Promise.resolve(fn(msg.info, msg.tab))))
        .then(() => sendResponse({ ok: true, count: listeners.length }))
        .catch(err => sendResponse({ ok: false, error: String(err) }));
      return true;
    }
  });
})();
`, 'utf8')
    await writeFile(workerPath, `import './qa-context-menu-hook.js';\n${workerSource}`, 'utf8')

    await runEgoScenario({
      root,
      space: parseEgoSpaceArg(),
      title: 'Curator QA Clip Hash Route',
      scenarioFile: process.argv[1],
      exportName: 'runClipHashRouteChecks',
      config: { extension, baseUrl: server.baseUrl }
    })
  } finally {
    await server.close()
  }
}
