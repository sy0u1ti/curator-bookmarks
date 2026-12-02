import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseEgoSpaceArg, prepareIsolatedQaExtension, runEgoScenario } from '../testing/ego-qa-extension.mjs'
import { extensionCommand } from '../testing/ego-extension-command.mjs'

async function provideImages(management, targetId, asset) {
  await management.evaluate(async ({ targetId, body }) => {
    const bridge = window.curatorQaBridge
    const replies = new Map()
    let sequence = 10
    let sessionId
    const send = (method, params, session) => new Promise((resolve, reject) => {
      const id = ++sequence
      replies.set(id, response => response.error ? reject(Error(response.error.message)) : resolve(response.result))
      bridge.send(JSON.stringify({ id, method, params, sessionId: session }))
    })
    const pending = []
    let paused = true
    const seenUrls = []
    const failUrls = new Set()
    const provide = (requestId, url) => {
      if (url) seenUrls.push(url)
      if (url && failUrls.has(url)) {
        return send('Fetch.fulfillRequest', { requestId, responseCode: 200, responseHeaders: [{ name: 'Content-Type', value: 'image/webp' }, { name: 'Access-Control-Allow-Origin', value: '*' }, { name: 'Cache-Control', value: 'no-store' }], body: btoa('not-an-image') }, sessionId)
      }
      return send('Fetch.fulfillRequest', { requestId, responseCode: 200, responseHeaders: [{ name: 'Content-Type', value: 'image/webp' }, { name: 'Access-Control-Allow-Origin', value: '*' }], body }, sessionId)
    }
    bridge.onmessage = raw => {
      const event = JSON.parse(raw)
      if (replies.has(event.id)) {
        replies.get(event.id)(event)
        replies.delete(event.id)
      } else if (event.sessionId === sessionId && event.method === 'Fetch.requestPaused') {
        const { requestId, request } = event.params
        if (paused && request.url.startsWith('https://wallpaper-qa.invalid/')) pending.push({ requestId, url: request.url })
        else void provide(requestId, request.url)
      }
    }
    ;({ sessionId } = await send('Target.attachToTarget', { targetId, flatten: true }))
    await send('Fetch.enable', { patterns: ['https://wallpaper-qa.invalid/*','https://images.unsplash.com/*'].map(urlPattern => ({ urlPattern })) }, sessionId)
    window.qaImages = {
      pause() { paused = true },
      get count() { return pending.length },
      setFailUrl(url, broken) { if (broken) failUrls.add(url); else failUrls.delete(url) },
      getUrls(prefix) { return seenUrls.filter(url => url.startsWith(prefix)) },
      async release() { paused = false; await Promise.all(pending.splice(0).map(entry => provide(entry.requestId, entry.url).catch(() => {}))) },
      close: () => send('Target.detachFromTarget', { sessionId })
    }
  }, { targetId, body: await readFile(asset, 'base64') })
}

const category = id => '[data-wallpaper-category="' + id + '"]'

async function selectCategory(page, id) {
  const selector = category(id)
  await page.evaluate(selector => document.querySelector(selector).scrollIntoView({ block: 'nearest', inline: 'center', behavior: 'instant' }), selector)
  await page.click(selector)
}

async function selectFavorites(page, prefix) {
  await selectCategory(page, 'favorites')
  await page.waitForSelector('[data-wallpaper-card="' + prefix + '-direct"]')
}

function snapshot(page) {
  return page.evaluate(() => [...document.querySelectorAll('[data-wallpaper-card]')].map(card => {
    const image = card.querySelector('img')
    const badge = card.querySelector('[data-wallpaper-resolution]')
    const box = card.getBoundingClientRect()
    const badgeBox = badge.getBoundingClientRect()
    const styles = getComputedStyle(badge)
    const paint = document.createElement('canvas').getContext('2d')
    paint.fillStyle = styles.backgroundColor
    paint.fillRect(0, 0, 1, 1)
    const overlays = [...card.querySelectorAll('button > *')].filter(node => node !== badge && getComputedStyle(node).position === 'absolute')
    return { id: card.dataset.wallpaperCard, geometry: [box.x,box.y,box.width,box.height], state: image?.dataset.thumbnailState, filter: image && getComputedStyle(image).filter, blob: image?.currentSrc.startsWith('blob:'), alpha: paint.getImageData(0, 0, 1, 1).data[3] / 255, backdrop: styles.backdropFilter, pad: [styles.paddingLeft,styles.paddingTop], badgeText: badge.textContent, inside: badgeBox.left >= box.left && badgeBox.right <= box.right && badgeBox.bottom <= box.bottom, overlays: overlays.length, text: card.querySelector('button').innerText.trim(), overlap: card.querySelector('[data-wallpaper-favorite]').getBoundingClientRect().bottom > badgeBox.top }
  }))
}

async function measure(page, management, { width, scheme, reduce, screenshots }) {
  const prefix = [width,scheme,reduce ? 'still' : 'motion'].join('-')
  await page.cdp('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false })
  await page.cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: reduce ? 'reduce' : 'no-preference' }, { name: 'prefers-color-scheme', value: scheme }] })
  await selectCategory(page, 'featured')
  await management.evaluate(() => window.qaImages.pause())
  await page.evaluate(async prefix => {
    const host = 'https://wallpaper-qa.invalid/' + prefix
    const records = [
      { id: prefix + '-direct', category: 'featured', fullUrl: host + '/full-direct', thumbUrl: host + '/thumb-shared', title: '海岸山色', credit: 'Curator QA', resolutionLabel: '2.5K' },
      { id: prefix + '-shared', category: 'featured', fullUrl: host + '/full-shared', thumbUrl: host + '/thumb-shared', title: '海湾暮色', credit: 'Curator QA', resolutionLabel: '2.5K' },
      { id: prefix + '-downsample', category: 'featured', fullUrl: host + '/full-downsample', thumbUrl: host + '/full-downsample', title: '傍晚的树林', credit: 'Curator QA', resolutionLabel: '2.5K' }
    ]
    await chrome.storage.local.set({ curatorNewtabWallpaperFavorites: records })
    window.qaTransitions = []
    if (!window.qaListening) {
      window.qaListening = true
      document.addEventListener('transitionrun', event => {
        if (!event.target.matches('.wallpaper-gallery-thumbnail')) return
        const animation = event.target.getAnimations().find(animation => animation.transitionProperty === event.propertyName)
        if (animation) window.qaTransitions.push({ id: event.target.closest('[data-wallpaper-card]').dataset.wallpaperCard, property: event.propertyName, duration: animation.effect.getTiming().duration, frames: animation.effect.getKeyframes().map(frame => frame[event.propertyName]), easing: getComputedStyle(event.target).transitionTimingFunction })
      })
    }
  }, prefix)
  await selectFavorites(page, prefix)
  await management.waitForFunction(() => window.qaImages.count >= 2)
  await page.waitForFunction(() => !document.getElementById('wallpaper-gallery-dialog').getAnimations().some(animation => animation.playState === 'running'))
  const headerOverlap = await page.evaluate(() => {
    const title = document.getElementById('wallpaper-gallery-title').getBoundingClientRect()
    const actions = document.getElementById('wallpaper-gallery-refresh').parentElement.getBoundingClientRect()
    return title.right > actions.left && title.bottom > actions.top
  })
  assert.equal(headerOverlap, false, prefix + ': header buttons overlap title')
  const before = await snapshot(page)
  assert.equal(before[0].filter, reduce ? 'none' : 'blur(2px)')
  await management.evaluate(() => window.qaImages.release())
  await page.waitForFunction(() => [...document.querySelectorAll('[data-wallpaper-card]')].every(card => {
    const image = card.querySelector('img')
    return image?.naturalWidth > 0 && getComputedStyle(image).opacity === '1' && getComputedStyle(image).filter === 'none'
  }))
  const after = await snapshot(page)
  assert.deepEqual(after.map(item => item.geometry), before.map(item => item.geometry), prefix + ': card positions changed')
  assert.deepEqual(after.map(item => item.blob), [false,false,true])
  for (const card of after) {
    // Only the resolution badge sits on the photo: no title, credit or caption mask.
    assert.equal(card.overlays, 0, prefix + ': photo is covered by a caption overlay')
    assert.equal(card.text, '2.5K', prefix + ': card shows text other than the resolution')
    assert.ok(card.alpha >= 0.5, 'resolution badge must remain readable on bright photos')
    assert.equal(card.backdrop, 'none')
    assert.deepEqual(card.pad, ['8px','4px'])
    assert.equal(card.inside, true, prefix + ': resolution badge leaves the card')
    assert.equal(card.overlap, false, prefix + ': favorite button overlaps resolution badge')
  }
  if (screenshots) await page.screenshot({ path: path.join(screenshots, prefix + '.png') })
  const motion = await page.evaluate(prefix => window.qaTransitions.filter(event => event.id.startsWith(prefix)), prefix)
  if (reduce) assert.deepEqual(motion, [])
  else for (const item of after) {
    const transitions = motion.filter(event => event.id === item.id)
    assert.deepEqual(transitions.map(event => event.property).sort(), ['filter','opacity'], item.id + ': ' + JSON.stringify(motion))
    assert.ok(transitions.every(event => event.duration === 180 && event.easing.includes('cubic-bezier(0.25, 1, 0.5, 1)')))
    assert.deepEqual(transitions.find(event => event.property === 'opacity').frames, ['0','1'])
    assert.deepEqual(transitions.find(event => event.property === 'filter').frames, ['blur(2px)','none'])
  }
  await selectCategory(page, 'featured')
  await selectFavorites(page, prefix)
  await page.waitForFunction(() => [...document.querySelectorAll('[data-wallpaper-card]')].every(card => card.querySelector('img')?.dataset.thumbnailState === 'cached'))
  assert.equal(await page.evaluate(prefix => window.qaTransitions.filter(event => event.id.startsWith(prefix)).length, prefix), motion.length)
  return { prefix, directAndBlob: true, transitions: motion.length }
}


async function verifyEdgeCases(page, management) {
  await page.cdp('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false })
  await page.cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }, { name: 'prefers-color-scheme', value: 'dark' }] })
  await selectCategory(page, 'featured')

  // Edge Case 1: Unfavoriting C while A is settled, B (same thumb) is mid-decode, and D (blob) is revealed
  await management.evaluate(() => window.qaImages.release())
  await page.evaluate(async () => {
    const host = 'https://wallpaper-qa.invalid/edge-unfav'
    const records = [
      { id: 'edge-a', category: 'featured', fullUrl: host + '/full-a', thumbUrl: host + '/thumb-ab', title: '共享卡 A', credit: 'QA', resolutionLabel: '2K' },
      { id: 'edge-b', category: 'featured', fullUrl: host + '/full-b', thumbUrl: host + '/thumb-ab', title: '共享卡 B', credit: 'QA', resolutionLabel: '2K' },
      { id: 'edge-c', category: 'featured', fullUrl: host + '/full-c', thumbUrl: host + '/thumb-c', title: '待取消 C', credit: 'QA', resolutionLabel: '2K' },
      { id: 'edge-d', category: 'featured', fullUrl: host + '/full-d', thumbUrl: host + '/full-d', title: '已显影 Blob D', credit: 'QA', resolutionLabel: '2K' }
    ]
    await chrome.storage.local.set({ curatorNewtabWallpaperFavorites: records })

    const origDecode = HTMLImageElement.prototype.decode
    window.__origDecode = origDecode
    window.__decodeCounts = {}
    window.__deferredDecodes = {}
    HTMLImageElement.prototype.decode = function patchedDecode() {
      const card = this.closest('[data-wallpaper-card]')
      const cardId = card?.dataset.wallpaperCard || ''
      if (cardId.startsWith('edge-')) {
        window.__decodeCounts[cardId] = (window.__decodeCounts[cardId] || 0) + 1
        if (cardId === 'edge-b') {
          return new Promise((resolve, reject) => {
            window.__deferredDecodes[cardId] = { resolve: () => origDecode.call(this).then(resolve, reject), reject }
          })
        }
      }
      return origDecode.call(this)
    }
  })

  await selectCategory(page, 'favorites')
  await page.waitForFunction(() => {
    const imgA = document.querySelector('[data-wallpaper-card="edge-a"] img')
    const imgB = document.querySelector('[data-wallpaper-card="edge-b"] img')
    const imgD = document.querySelector('[data-wallpaper-card="edge-d"] img')
    return imgA?.dataset.thumbnailState === 'revealed' &&
      imgB?.dataset.thumbnailState === 'pending' &&
      window.__decodeCounts['edge-b'] === 1 &&
      imgD?.dataset.thumbnailState === 'revealed' &&
      imgD?.currentSrc.startsWith('blob:')
  }).catch(async err => {
    const diag = await page.evaluate(() => ({
      a: document.querySelector('[data-wallpaper-card="edge-a"] img')?.dataset.thumbnailState,
      b: document.querySelector('[data-wallpaper-card="edge-b"] img')?.dataset.thumbnailState,
      d: document.querySelector('[data-wallpaper-card="edge-d"] img')?.dataset.thumbnailState,
      dSrc: document.querySelector('[data-wallpaper-card="edge-d"] img')?.currentSrc,
      decodes: window.__decodeCounts
    }))
    throw new Error('Edge1 wait failed: ' + JSON.stringify(diag) + ' :: ' + err.message)
  })

  await page.evaluate(() => {
    window.__edgeImgB = document.querySelector('[data-wallpaper-card="edge-b"] img')
    window.__edgeImgD = document.querySelector('[data-wallpaper-card="edge-d"] img')
  })

  // Unfavorite C while B is mid-decode and D is revealed blob
  await page.click('[data-wallpaper-favorite="edge-c"]')
  await page.waitForFunction(() => !document.querySelector('[data-wallpaper-card="edge-c"]'))
  await page.waitForFunction(() => document.getElementById('wallpaper-gallery-status')?.textContent?.includes('已取消收藏')).catch(async err => {
    const txt = await page.evaluate(() => document.getElementById('wallpaper-gallery-status')?.textContent)
    throw new Error('Status wait failed: ' + JSON.stringify(txt) + ' :: ' + err.message)
  })

  const duringUnfav = await page.evaluate(() => {
    const imgB = document.querySelector('[data-wallpaper-card="edge-b"] img')
    const imgD = document.querySelector('[data-wallpaper-card="edge-d"] img')
    return {
      sameNodeB: imgB === window.__edgeImgB,
      sameNodeD: imgD === window.__edgeImgD,
      stateB: imgB?.dataset.thumbnailState,
      stateD: imgD?.dataset.thumbnailState,
      decodeB: window.__decodeCounts['edge-b'],
      decodeD: window.__decodeCounts['edge-d']
    }
  })
  assert.deepEqual(duringUnfav, {
    sameNodeB: true,
    sameNodeD: true,
    stateB: 'pending',
    stateD: 'revealed',
    decodeB: 1,
    decodeD: 1
  })

  // Release B decode -> must settle to 'revealed' (not 'cached')
  await page.evaluate(() => window.__deferredDecodes['edge-b'].resolve())
  await page.waitForFunction(() => document.querySelector('[data-wallpaper-card="edge-b"] img')?.dataset.thumbnailState === 'revealed')
  assert.equal(await page.evaluate(() => window.__decodeCounts['edge-b']), 1)

  // Edge Case 2: Broken thumbnail + unfavorite C during failure -> falls back to fullUrl exactly once, NOT marked broken
  const brokenHost = 'https://wallpaper-qa.invalid/edge-broken'
  await management.evaluate(url => window.qaImages.setFailUrl(url, true), brokenHost + '/thumb-bad')
  await selectCategory(page, 'featured')
  await page.evaluate(async host => {
    const records = [
      { id: 'edge-bad', category: 'featured', fullUrl: host + '/full-ok', thumbUrl: host + '/thumb-bad', title: '损坏缩略图', credit: 'QA', resolutionLabel: '2K' },
      { id: 'edge-side', category: 'featured', fullUrl: host + '/full-side', thumbUrl: host + '/thumb-side', title: '旁路卡', credit: 'QA', resolutionLabel: '2K' }
    ]
    await chrome.storage.local.set({ curatorNewtabWallpaperFavorites: records })
    HTMLImageElement.prototype.decode = window.__origDecode
  }, brokenHost)

  await selectCategory(page, 'favorites')
  await page.waitForFunction(() => {
    const img = document.querySelector('[data-wallpaper-card="edge-bad"] img')
    return img && img.naturalWidth > 0 && img.dataset.thumbnailState === 'revealed'
  }).catch(async err => {
    const diag = await page.evaluate(() => ({
      broken: Boolean(document.querySelector('[data-wallpaper-broken="edge-bad"]')),
      state: document.querySelector('[data-wallpaper-card="edge-bad"] img')?.dataset.thumbnailState,
      src: document.querySelector('[data-wallpaper-card="edge-bad"] img')?.currentSrc,
      nw: document.querySelector('[data-wallpaper-card="edge-bad"] img')?.naturalWidth
    }))
    throw new Error('Edge2 wait failed: ' + JSON.stringify(diag) + ' :: ' + err.message)
  })
  const brokenCheck = await page.evaluate(() => ({
    isBroken: Boolean(document.querySelector('[data-wallpaper-broken="edge-bad"]')),
    src: document.querySelector('[data-wallpaper-card="edge-bad"] img')?.currentSrc || ''
  }))
  assert.equal(brokenCheck.isBroken, false)
  assert.ok(brokenCheck.src.includes('blob:') || brokenCheck.src.includes('/full-ok'))
  const fullHits = await management.evaluate(prefix => window.qaImages.getUrls(prefix), brokenHost + '/full-ok')
  assert.equal(fullHits.length, 1)

  // Edge Case 3: Preheated shared direct URL -> A.error followed by stale B.load must NOT poison cache for C
  // Use Cache-Control: no-store? Or better: preheat URL (loads cleanly), then mark URL broken on Fetch + clear browser cache via CDP Network.clearBrowserCache so remounted A & B genuinely hit network.
  const staleHost = 'https://wallpaper-qa.invalid/edge-stale'
  await selectCategory(page, 'featured')
  await page.evaluate(async host => {
    await chrome.storage.local.set({
      curatorNewtabWallpaperFavorites: [
        { id: 'edge-warm-seed', category: 'featured', fullUrl: host + '/full-seed', thumbUrl: host + '/thumb-shared', title: '预热卡', credit: 'QA', resolutionLabel: '2K' }
      ]
    })
  }, staleHost)
  await selectCategory(page, 'favorites')
  await page.waitForFunction(() => document.querySelector('[data-wallpaper-card="edge-warm-seed"] img')?.dataset.thumbnailState === 'revealed')

  // Clear browser HTTP cache and pause Fetch so remounted A & B enter with app-warm cache ('cached') while network responses are still in-flight!
  await selectCategory(page, 'featured')
  await page.cdp('Network.setCacheDisabled', { cacheDisabled: true })
  await management.evaluate(() => window.qaImages.pause())
  await page.evaluate(async host => {
    const origDecode = window.__origDecode
    window.__staleDecodeCountB = 0
    HTMLImageElement.prototype.decode = function patchedStaleDecode() {
      const cardId = this.closest('[data-wallpaper-card]')?.dataset.wallpaperCard || ''
      if (cardId === 'edge-stale-b') {
        window.__staleDecodeCountB += 1
      }
      return origDecode.call(this)
    }
    await chrome.storage.local.set({
      curatorNewtabWallpaperFavorites: [
        { id: 'edge-stale-a', category: 'featured', fullUrl: host + '/full-a', thumbUrl: host + '/thumb-shared', title: '共享失效 A', credit: 'QA', resolutionLabel: '2K' },
        { id: 'edge-stale-b', category: 'featured', fullUrl: host + '/full-b', thumbUrl: host + '/thumb-shared', title: '共享迟到 B', credit: 'QA', resolutionLabel: '2K' }
      ]
    })
  }, staleHost)

  // Both A and B mount immediately with warm app cache ('cached', epoch 0) while their img fetch is paused in flight
  await selectCategory(page, 'favorites')
  await page.waitForFunction(() => {
    const imgA = document.querySelector('[data-wallpaper-card="edge-stale-a"] img')
    const imgB = document.querySelector('[data-wallpaper-card="edge-stale-b"] img')
    return imgA?.dataset.thumbnailState === 'cached' && imgB?.dataset.thumbnailState === 'cached' && imgA.complete === false && imgB.complete === false
  }).catch(async err => {
    const d = await page.evaluate(() => ({
      a: document.querySelector('[data-wallpaper-card="edge-stale-a"] img')?.dataset.thumbnailState,
      b: document.querySelector('[data-wallpaper-card="edge-stale-b"] img')?.dataset.thumbnailState,
      aComp: document.querySelector('[data-wallpaper-card="edge-stale-a"] img')?.complete,
      bComp: document.querySelector('[data-wallpaper-card="edge-stale-b"] img')?.complete
    }))
    throw new Error('Edge3 AB paused failed: ' + JSON.stringify(d) + ' :: ' + err.message)
  })

  // Step 1: A errors first (invalidates epoch 0 -> epoch 1, clears loadedDirectUrls & revealedSourceKeys)
  await page.evaluate(() => {
    document.querySelector('[data-wallpaper-card="edge-stale-a"] img').dispatchEvent(new Event('error'))
  })
  await page.waitForFunction(() => {
    const imgA = document.querySelector('[data-wallpaper-card="edge-stale-a"] img')
    return !imgA || imgA.src.includes('/full-a') || imgA.currentSrc.startsWith('blob:')
  })

  // Step 2: Now release network so stale B receives its load event AFTER A.error!
  // B must call decode() (not skip decode!) and must NOT re-write thumb-shared into shared caches.
  await management.evaluate(() => window.qaImages.release())
  await page.waitForFunction(() => window.__staleDecodeCountB === 1)
  await page.waitForFunction(() => document.querySelector('[data-wallpaper-card="edge-stale-b"] img')?.naturalWidth > 0)

  // Step 3: Mount fresh card C sharing thumb-shared with deferred decode ->
  // C MUST mount as 'pending' (NOT 'cached'), run decode() once, and settle to 'revealed' (restoring cache for subsequent visits)
  await selectCategory(page, 'featured')
  await management.evaluate(() => window.qaImages.pause())
  await page.evaluate(async host => {
    const origDecode = window.__origDecode
    window.__staleDecodeCountC = 0
    window.__resolveStaleC = null
    HTMLImageElement.prototype.decode = function patchedDecodeC() {
      const cardId = this.closest('[data-wallpaper-card]')?.dataset.wallpaperCard || ''
      if (cardId === 'edge-stale-c') {
        window.__staleDecodeCountC += 1
        return new Promise((resolve, reject) => {
          window.__resolveStaleC = () => origDecode.call(this).then(resolve, reject)
        })
      }
      return origDecode.call(this)
    }
    await chrome.storage.local.set({
      curatorNewtabWallpaperFavorites: [
        { id: 'edge-stale-c', category: 'featured', fullUrl: host + '/full-c', thumbUrl: host + '/thumb-shared', title: '新挂卡 C', credit: 'QA', resolutionLabel: '2K' }
      ]
    })
  }, staleHost)
  await selectCategory(page, 'favorites')
  await page.waitForFunction(() => Boolean(document.querySelector('[data-wallpaper-card="edge-stale-c"] img')))
  const stateCBeforeRelease = await page.evaluate(() => document.querySelector('[data-wallpaper-card="edge-stale-c"] img')?.dataset.thumbnailState)
  assert.equal(stateCBeforeRelease, 'pending', 'C must mount as pending after A.error -> stale B.load')
  await management.evaluate(() => window.qaImages.release())
  await page.waitForFunction(() => window.__staleDecodeCountC === 1 && typeof window.__resolveStaleC === 'function')
  await page.evaluate(() => {
    HTMLImageElement.prototype.decode = window.__origDecode
    window.__resolveStaleC()
  })
  await page.waitForFunction(() => document.querySelector('[data-wallpaper-card="edge-stale-c"] img')?.dataset.thumbnailState === 'revealed')

  // Edge Case 4: Same card ID (B) switches U -> V (queued, no slot) -> U while 4 cold slots are full
  // after A invalidated U: B MUST queue without mounting any img[src=U] until a slot is freed!
  const gateHost = 'https://wallpaper-qa.invalid/edge-gate'
  const sharedU = gateHost + '/thumb-u'
  await selectCategory(page, 'featured')
  await page.evaluate(async host => {
    HTMLImageElement.prototype.decode = window.__origDecode
    await chrome.storage.local.set({
      curatorNewtabWallpaperFavorites: [
        { id: 'gate-seed', category: 'featured', fullUrl: host + '/full-seed', thumbUrl: host + '/thumb-u', title: '预热 U', credit: 'QA', resolutionLabel: '2K' }
      ]
    })
  }, gateHost)
  await management.evaluate(() => window.qaImages.release())
  await selectCategory(page, 'favorites')
  await page.waitForFunction(() => document.querySelector('[data-wallpaper-card="gate-seed"] img')?.dataset.thumbnailState === 'revealed').catch(async err => {
    const d = await page.evaluate(() => ({ state: document.querySelector('[data-wallpaper-card="gate-seed"] img')?.dataset.thumbnailState }))
    throw new Error('Edge4 seed wait failed: ' + JSON.stringify(d) + ' :: ' + err.message)
  })

  // Remount with A & B sharing warm U while network is paused (cacheDisabled=true so complete=false); A errors -> invalidates U (epoch 1)
  await selectCategory(page, 'featured')
  await page.cdp('Network.setCacheDisabled', { cacheDisabled: true })
  await management.evaluate(() => window.qaImages.pause())
  await page.evaluate(async host => {
    await chrome.storage.local.set({
      curatorNewtabWallpaperFavorites: [
        { id: 'gate-a', category: 'featured', fullUrl: host + '/full-a', thumbUrl: host + '/thumb-u', title: '门禁 A', credit: 'QA', resolutionLabel: '2K' },
        { id: 'gate-b', category: 'featured', fullUrl: host + '/full-b', thumbUrl: host + '/thumb-u', title: '门禁 B', credit: 'QA', resolutionLabel: '2K' }
      ]
    })
  }, gateHost)
  await selectCategory(page, 'favorites')
  await page.waitForFunction(() => {
    const imgA = document.querySelector('[data-wallpaper-card="gate-a"] img')
    const imgB = document.querySelector('[data-wallpaper-card="gate-b"] img')
    return imgA?.dataset.thumbnailState === 'cached' && imgB?.dataset.thumbnailState === 'cached' && imgA.complete === false && imgB.complete === false
  }).catch(async err => {
    const d = await page.evaluate(() => ({
      a: document.querySelector('[data-wallpaper-card="gate-a"] img')?.dataset.thumbnailState,
      b: document.querySelector('[data-wallpaper-card="gate-b"] img')?.dataset.thumbnailState
    }))
    throw new Error('Edge4 AB warm wait failed: ' + JSON.stringify(d) + ' :: ' + err.message)
  })

  // Hold all 4 direct gate slots with 4 cold cards (s1..s4), trigger A.error, and switch B's thumbUrl U -> V (still same id 'gate-b')
  await page.evaluate(async host => {
    document.querySelector('[data-wallpaper-card="gate-a"] img').dispatchEvent(new Event('error'))
  }, gateHost)
  await page.waitForFunction(() => {
    const imgA = document.querySelector('[data-wallpaper-card="gate-a"] img')
    return !imgA || imgA.src.includes('/full-a') || imgA.currentSrc.startsWith('blob:')
  }).catch(async err => {
    const d = await page.evaluate(() => ({ aSrc: document.querySelector('[data-wallpaper-card="gate-a"] img')?.src || 'none' }))
    throw new Error('Edge4 A.error failed: ' + JSON.stringify(d) + ' :: ' + err.message)
  })

  // First mount 4 cold holders alongside gate-b (still on warm/invalidated U, which keeps its mounted node) so hold-1..4 grab ALL 4 gate slots
  await page.evaluate(async host => {
    const coldHolders = [1, 2, 3, 4].map(n => ({
      id: 'gate-hold-' + n, category: 'featured', fullUrl: host + '/full-h' + n, thumbUrl: host + '/thumb-h' + n, title: '占槽 ' + n, credit: 'QA', resolutionLabel: '2K'
    }))
    await chrome.storage.local.set({
      curatorNewtabWallpaperFavorites: [
        ...coldHolders,
        { id: 'gate-b', category: 'featured', fullUrl: host + '/full-b', thumbUrl: host + '/thumb-u', title: '门禁 B', credit: 'QA', resolutionLabel: '2K' }
      ]
    })
  }, gateHost)
  await page.waitForFunction(() => [1, 2, 3, 4].every(n => Boolean(document.querySelector('[data-wallpaper-card="gate-hold-' + n + '"] img')))).catch(async err => {
    const d = await page.evaluate(() => ({
      holders: [1, 2, 3, 4].map(n => Boolean(document.querySelector('[data-wallpaper-card="gate-hold-' + n + '"] img'))),
      hasB: Boolean(document.querySelector('[data-wallpaper-card="gate-b"] img')),
      cards: [...document.querySelectorAll('[data-wallpaper-card]')].map(e => e.dataset.wallpaperCard)
    }))
    throw new Error('Edge4 initial 4 holders failed: ' + JSON.stringify(d) + ' :: ' + err.message)
  })

  // Now all 4 gate slots are held by hold-1..4! Switch SAME card B from U -> V and add C with U:
  // B's old U node disconnects and B(V) + C(U) must BOTH queue (no img)
  await page.evaluate(async host => {
    const coldHolders = [1, 2, 3, 4].map(n => ({
      id: 'gate-hold-' + n, category: 'featured', fullUrl: host + '/full-h' + n, thumbUrl: host + '/thumb-h' + n, title: '占槽 ' + n, credit: 'QA', resolutionLabel: '2K'
    }))
    await chrome.storage.local.set({
      curatorNewtabWallpaperFavorites: [
        ...coldHolders,
        { id: 'gate-b', category: 'featured', fullUrl: host + '/full-b', thumbUrl: host + '/thumb-v', title: '门禁 B', credit: 'QA', resolutionLabel: '2K' },
        { id: 'gate-c', category: 'featured', fullUrl: host + '/full-c', thumbUrl: host + '/thumb-u', title: '门禁 C', credit: 'QA', resolutionLabel: '2K' }
      ]
    })
  }, gateHost)
  await page.waitForFunction(() => {
    const holders = [1, 2, 3, 4].map(n => document.querySelector('[data-wallpaper-card="gate-hold-' + n + '"] img'))
    const imgB = document.querySelector('[data-wallpaper-card="gate-b"] img')
    const imgC = document.querySelector('[data-wallpaper-card="gate-c"] img')
    return holders.every(Boolean) && !imgB && !imgC
  }).catch(async err => {
    const d = await page.evaluate(() => ({
      holders: [1, 2, 3, 4].map(n => Boolean(document.querySelector('[data-wallpaper-card="gate-hold-' + n + '"] img'))),
      hasB: Boolean(document.querySelector('[data-wallpaper-card="gate-b"] img')),
      hasC: Boolean(document.querySelector('[data-wallpaper-card="gate-c"] img')),
      bSrc: document.querySelector('[data-wallpaper-card="gate-b"] img')?.src || ''
    }))
    throw new Error('Edge4 holders wait failed: ' + JSON.stringify(d) + ' :: ' + err.message)
  })

  // Switch SAME card B (id='gate-b') back from V -> U while the 4 cold holders still occupy all 4 slots!
  await page.evaluate(async host => {
    const coldHolders = [1, 2, 3, 4].map(n => ({
      id: 'gate-hold-' + n, category: 'featured', fullUrl: host + '/full-h' + n, thumbUrl: host + '/thumb-h' + n, title: '占槽 ' + n, credit: 'QA', resolutionLabel: '2K'
    }))
    await chrome.storage.local.set({
      curatorNewtabWallpaperFavorites: [
        ...coldHolders,
        { id: 'gate-b', category: 'featured', fullUrl: host + '/full-b', thumbUrl: host + '/thumb-u', title: '门禁 B', credit: 'QA', resolutionLabel: '2K' },
        { id: 'gate-c', category: 'featured', fullUrl: host + '/full-c', thumbUrl: host + '/thumb-u', title: '门禁 C', credit: 'QA', resolutionLabel: '2K' }
      ]
    })
  }, gateHost)
  await page.waitForFunction(() => document.querySelectorAll('[data-wallpaper-card]').length === 6)
  // Give React a frame to settle any accidental render/effect
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))

  const gateCheck = await page.evaluate(() => ({
    holderImgs: [1, 2, 3, 4].filter(n => Boolean(document.querySelector('[data-wallpaper-card="gate-hold-' + n + '"] img'))).length,
    hasImgB: Boolean(document.querySelector('[data-wallpaper-card="gate-b"] img')),
    hasImgC: Boolean(document.querySelector('[data-wallpaper-card="gate-c"] img'))
  }))
  assert.deepEqual(gateCheck, { holderImgs: 4, hasImgB: false, hasImgC: false }, 'Same card B switching U->V->U must NOT bypass full 4-slot gate')

  // Release network -> holders settle and free slots -> B & C acquire slots and settle cleanly to 'revealed'
  await management.evaluate(() => window.qaImages.release())
  await page.waitForFunction(() => {
    const imgB = document.querySelector('[data-wallpaper-card="gate-b"] img')
    const imgC = document.querySelector('[data-wallpaper-card="gate-c"] img')
    return imgB?.dataset.thumbnailState === 'revealed' && imgC?.dataset.thumbnailState === 'revealed'
  }).catch(async err => {
    const d = await page.evaluate(() => ({
      b: document.querySelector('[data-wallpaper-card="gate-b"] img')?.dataset.thumbnailState,
      c: document.querySelector('[data-wallpaper-card="gate-c"] img')?.dataset.thumbnailState,
      holders: [1, 2, 3, 4].map(n => document.querySelector('[data-wallpaper-card="gate-hold-' + n + '"] img')?.dataset.thumbnailState)
    }))
    throw new Error('Edge4 release wait failed: ' + JSON.stringify(d) + ' :: ' + err.message)
  })

  // Edge Case 5: Cross-representation isolation in real browser —
  // B (fullUrl=thumbUrl=U -> blob) settles to revealed; A (fullUrl=V, thumbUrl=U -> direct) fails on U;
  // Revisiting B keeps the SAME resident blob, runs decode once, and triggers 0 opacity/filter transitions!
  const crossHost = 'https://wallpaper-qa.invalid/edge-cross'
  const crossU = crossHost + '/shared-u'
  await page.cdp('Network.setCacheDisabled', { cacheDisabled: false })
  await management.evaluate(() => window.qaImages.release())
  await selectCategory(page, 'featured')
  await page.evaluate(async u => {
    window.qaTransitions = []
    await chrome.storage.local.set({
      curatorNewtabWallpaperFavorites: [
        { id: 'cross-b', category: 'featured', fullUrl: u, thumbUrl: u, title: '驻留 Blob B', credit: 'QA', resolutionLabel: '2K' }
      ]
    })
  }, crossU)
  await selectCategory(page, 'favorites')
  await page.waitForFunction(() => {
    const img = document.querySelector('[data-wallpaper-card="cross-b"] img')
    return img?.dataset.thumbnailState === 'revealed' && img.currentSrc.startsWith('blob:')
  })
  const firstBlobSrc = await page.evaluate(() => document.querySelector('[data-wallpaper-card="cross-b"] img').currentSrc)

  // Switch away so B unmounts (while blob stays resident in defaultWallpaperThumbnailCache), then mount direct card A on same U and make A fail
  await selectCategory(page, 'featured')
  await management.evaluate(url => window.qaImages.setFailUrl(url, true), crossU)
  await page.cdp('Network.setCacheDisabled', { cacheDisabled: true })
  await page.evaluate(async ({ host, u }) => {
    await chrome.storage.local.set({
      curatorNewtabWallpaperFavorites: [
        { id: 'cross-a', category: 'featured', fullUrl: host + '/full-v', thumbUrl: u, title: '直连失败 A', credit: 'QA', resolutionLabel: '2K' }
      ]
    })
  }, { host: crossHost, u: crossU })
  await selectCategory(page, 'favorites')
  // Wait for A's direct U to fail and fall back to full-v (blob)
  await page.waitForFunction(() => {
    const img = document.querySelector('[data-wallpaper-card="cross-a"] img')
    return img && img.naturalWidth > 0 && img.currentSrc.startsWith('blob:')
  })
  await management.evaluate(url => window.qaImages.setFailUrl(url, false), crossU)

  // Now revisit B (same fullUrl=thumbUrl=U) and verify: SAME blob URL, state === 'cached', decode === 1, 0 reveal transitions!
  await selectCategory(page, 'featured')
  await page.evaluate(async u => {
    window.qaTransitions = []
    window.__crossRevisitDecodeB = 0
    const origDecode = window.__origDecode
    HTMLImageElement.prototype.decode = function patchedCrossDecode() {
      const cardId = this.closest('[data-wallpaper-card]')?.dataset.wallpaperCard || ''
      if (cardId === 'cross-b') {
        window.__crossRevisitDecodeB += 1
      }
      return origDecode.call(this)
    }
    await chrome.storage.local.set({
      curatorNewtabWallpaperFavorites: [
        { id: 'cross-b', category: 'featured', fullUrl: u, thumbUrl: u, title: '驻留 Blob B', credit: 'QA', resolutionLabel: '2K' }
      ]
    })
  }, crossU)
  await selectCategory(page, 'favorites')
  await page.waitForFunction(() => {
    const img = document.querySelector('[data-wallpaper-card="cross-b"] img')
    return img?.dataset.thumbnailState === 'cached' && img.naturalWidth > 0
  })
  const crossResult = await page.evaluate(() => {
    HTMLImageElement.prototype.decode = window.__origDecode
    const img = document.querySelector('[data-wallpaper-card="cross-b"] img')
    return {
      blobSrc: img.currentSrc,
      state: img.dataset.thumbnailState,
      decodeCount: window.__crossRevisitDecodeB,
      transitions: window.qaTransitions.filter(event => event.id === 'cross-b').length
    }
  })
  assert.equal(crossResult.blobSrc, firstBlobSrc, 'B must reuse the exact same resident blob URL')
  assert.equal(crossResult.state, 'cached')
  assert.equal(crossResult.decodeCount, 1)
  assert.equal(crossResult.transitions, 0, 'Resident blob B must NOT replay reveal transition after direct A failed on U')

  await page.cdp('Network.setCacheDisabled', { cacheDisabled: false })
  return { edgeUnfavAndFallback: true, fullFallbackRequests: fullHits.length, staleCacheIsolated: true, sameCardRequeueEnforced: true, crossBlobIsolated: true }
}

export async function checkWallpaperGallery(task, config) {
  const management = task.page('p1')
  await management.goto('chrome://extensions/')
  const { id } = await extensionCommand(task, management, 'Extensions.loadUnpacked', { path: config.extension })
  const page = await task.newPage()
  try {
    await page.info()
    await provideImages(management, page.targetId, config.asset)
    await page.goto('chrome-extension://' + id + '/src/newtab/newtab.html')
    await page.waitForSelector('#newtab-settings-trigger')
    await page.click('#newtab-settings-trigger')
    await page.click('#settings-tab-appearance')
    await page.click('#open-wallpaper-gallery')
    await page.waitForSelector('#wallpaper-gallery-dialog')
    const results = []
    for (const width of [1440,768,390]) {
      for (const scheme of ['light','dark']) {
        results.push(await measure(page, management, { width, scheme, reduce: false, screenshots: config.screenshots }))
      }
    }
    results.push(await measure(page, management, { width: 390, scheme: 'dark', reduce: true, screenshots: config.screenshots }))
    results.push(await verifyEdgeCases(page, management))
    return results
  } finally {
    try { await management.evaluate(() => window.qaImages?.close()) }
    finally { await extensionCommand(task, management, 'Extensions.uninstall', { id }) }
  }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const parent = path.resolve('.tmp-test')
  await mkdir(parent, { recursive: true })
  const root = await mkdtemp(path.join(parent, 'wallpaper-panels-'))
  const extension = await prepareIsolatedQaExtension({ name: 'Curator QA Wallpaper Gallery', root, entries: ['newtab'] })
  const screenshots = process.argv.includes('--screenshots') ? path.join(parent, 'r55-gallery-screenshots') : null
  if (screenshots) await mkdir(screenshots, { recursive: true })
  await runEgoScenario({ root, space: parseEgoSpaceArg(), title: 'Curator QA Wallpaper Gallery', scenarioFile: process.argv[1], exportName: 'checkWallpaperGallery', config: { extension, screenshots, asset: path.resolve('src/assets/curator-newtab.webp') } })
}
