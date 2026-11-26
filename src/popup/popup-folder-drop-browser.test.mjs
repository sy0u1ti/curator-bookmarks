import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { chromium } from 'playwright'

const extensionPath = path.resolve('dist')
const profilePath = await mkdtemp(path.join(tmpdir(), 'curator-folder-drop-'))
let context

try {
  context = await chromium.launchPersistentContext(profilePath, {
    channel: 'chromium',
    headless: true,
    args: [
      `--disable-extensions-except=${extensionPath}`,
      `--load-extension=${extensionPath}`
    ]
  })
  let [worker] = context.serviceWorkers()
  if (!worker) worker = await context.waitForEvent('serviceworker', { timeout: 10_000 })
  const extensionId = new URL(worker.url()).host

  const seeded = await worker.evaluate(async () => {
    const tree = await chrome.bookmarks.getTree()
    const bar = tree[0]?.children?.[0]
    const fA = await chrome.bookmarks.create({ parentId: bar.id, title: '收集箱目录' })
    const fB = await chrome.bookmarks.create({ parentId: bar.id, title: '开发文档目录' })
    const fC = await chrome.bookmarks.create({ parentId: bar.id, title: '设计参考目录' })
    const b1 = await chrome.bookmarks.create({ parentId: fA.id, title: 'Alpha Guide', url: 'https://alpha-guide.example.com/' })
    const b2 = await chrome.bookmarks.create({ parentId: fA.id, title: 'Beta Spec', url: 'https://beta-spec.example.com/' })
    const b3 = await chrome.bookmarks.create({ parentId: fA.id, title: 'Gamma Notes', url: 'https://gamma-notes.example.com/' })
    return { fA, fB, fC, b1, b2, b3 }
  })

  const errors = []
  const popup = await context.newPage()
  popup.on('console', (msg) => {
    if (msg.type() === 'error' && !/Failed to load resource: net::ERR_/.test(msg.text())) {
      errors.push(`popup console: ${msg.text()}`)
    }
  })
  popup.on('pageerror', (err) => errors.push(`popup pageerror: ${err.message}`))

  await popup.setViewportSize({ width: 800, height: 600 })
  await popup.goto(`chrome-extension://${extensionId}/src/popup/popup.html`, { waitUntil: 'domcontentloaded' })
  await popup.locator(`[data-bookmark-id="${seeded.b1.id}"]`).waitFor({ state: 'visible', timeout: 10_000 })

  // 1. Single drag in Popup: reject own parent & virtual root, accept fB, verify ghost geometry & undo
  const b1Box = await popup.locator(`[data-bookmark-id="${seeded.b1.id}"]`).boundingBox()
  const fABox = await popup.locator(`[data-folder-row-id="${seeded.fA.id}"]`).boundingBox()
  const allBox = await popup.locator('[data-folder-row-id="all"]').boundingBox()
  const fBBox = await popup.locator(`[data-folder-row-id="${seeded.fB.id}"]`).boundingBox()
  assert.ok(b1Box && fABox && allBox && fBBox, 'Popup bookmark and folder rows must have bounding boxes')

  await popup.mouse.move(b1Box.x + 80, b1Box.y + b1Box.height / 2)
  await popup.mouse.down()
  await popup.mouse.move(b1Box.x + 60, b1Box.y + b1Box.height / 2, { steps: 4 })
  await popup.locator('.popup-folder-drag-ghost').waitFor({ state: 'visible', timeout: 4_000 })
  const ghostBox = await popup.locator('.popup-folder-drag-ghost').boundingBox()
  assert.ok(ghostBox && ghostBox.width <= 240 && ghostBox.height <= 36, `Compact drag ghost bounds invalid: ${JSON.stringify(ghostBox)}`)

  await popup.mouse.move(allBox.x + 60, allBox.y + allBox.height / 2, { steps: 4 })
  assert.equal(await popup.locator('[data-folder-row-id="all"]').getAttribute('data-drop-over'), null, 'Virtual root must reject drop')
  await popup.mouse.move(fABox.x + 60, fABox.y + fABox.height / 2, { steps: 4 })
  assert.equal(await popup.locator(`[data-folder-row-id="${seeded.fA.id}"]`).getAttribute('data-drop-over'), null, 'Own parent folder must reject single-bookmark drop')

  await popup.mouse.move(fBBox.x + 60, fBBox.y + fBBox.height / 2, { steps: 5 })
  assert.equal(await popup.locator(`[data-folder-row-id="${seeded.fB.id}"]`).getAttribute('data-drop-over'), 'true', 'Target folder row must highlight on hover')
  await popup.mouse.up()

  await popup.waitForTimeout(300)
  const b1ParentAfterMove = await worker.evaluate(async (id) => (await chrome.bookmarks.get(id))[0]?.parentId, seeded.b1.id)
  assert.equal(b1ParentAfterMove, seeded.fB.id, 'Single bookmark must move into dropped folder')

  const undoBtn = popup.getByRole('button', { name: '撤销' }).first()
  await undoBtn.waitFor({ state: 'visible', timeout: 4_000 })
  await undoBtn.click()
  await popup.waitForTimeout(300)
  const b1ParentAfterUndo = await worker.evaluate(async (id) => (await chrome.bookmarks.get(id))[0]?.parentId, seeded.b1.id)
  assert.equal(b1ParentAfterUndo, seeded.fA.id, 'Undo button must move bookmark back to original parent')

  // 1b. Foreground overlay covering a folder row must block drop hit-testing
  await popup.evaluate(() => {
    const cover = document.createElement('div')
    cover.id = '__test-occlusion-overlay'
    cover.style.cssText = 'position:fixed;inset:0;z-index:9999;pointer-events:auto;background:transparent;'
    document.body.appendChild(cover)
  })
  const b1OccludeBox = await popup.locator(`[data-bookmark-id="${seeded.b1.id}"]`).boundingBox()
  await popup.evaluate(() => document.getElementById('__test-occlusion-overlay')?.remove())
  await popup.mouse.move(b1OccludeBox.x + 80, b1OccludeBox.y + b1OccludeBox.height / 2)
  await popup.mouse.down()
  await popup.mouse.move(b1OccludeBox.x + 60, b1OccludeBox.y + b1OccludeBox.height / 2, { steps: 4 })
  await popup.locator('.popup-folder-drag-ghost').waitFor({ state: 'visible', timeout: 4_000 })
  await popup.evaluate((targetId) => {
    const row = document.querySelector(`[data-folder-row-id="${targetId}"]`)
    if (!row) return
    const rect = row.getBoundingClientRect()
    const cover = document.createElement('div')
    cover.id = '__test-occlusion-overlay'
    cover.style.cssText = `position:fixed;left:${rect.left}px;top:${rect.top}px;width:${rect.width}px;height:${rect.height}px;z-index:9999;pointer-events:auto;`
    document.body.appendChild(cover)
  }, seeded.fB.id)
  await popup.mouse.move(fBBox.x + 60, fBBox.y + fBBox.height / 2, { steps: 4 })
  assert.equal(await popup.locator(`[data-folder-row-id="${seeded.fB.id}"]`).getAttribute('data-drop-over'), null, 'Occluded folder row must not accept drop through foreground overlay')
  await popup.keyboard.press('Escape')
  await popup.mouse.up()
  await popup.evaluate(() => document.getElementById('__test-occlusion-overlay')?.remove())

  // 2. Esc cancels drag cleanly without moving bookmark or leaking trailing click on pointerup
  const b2Box = await popup.locator(`[data-bookmark-id="${seeded.b2.id}"]`).boundingBox()
  await popup.mouse.move(b2Box.x + 80, b2Box.y + b2Box.height / 2)
  await popup.mouse.down()
  await popup.mouse.move(fBBox.x + 60, fBBox.y + fBBox.height / 2, { steps: 5 })
  await popup.locator('.popup-folder-drag-ghost').waitFor({ state: 'visible', timeout: 4_000 })
  await popup.keyboard.press('Escape')
  await popup.mouse.up()
  assert.equal(await popup.locator('.popup-folder-drag-ghost').count(), 0, 'Escape must dismiss drag ghost')
  const b2ParentAfterEsc = await worker.evaluate(async (id) => (await chrome.bookmarks.get(id))[0]?.parentId, seeded.b2.id)
  assert.equal(b2ParentAfterEsc, seeded.fA.id, 'Escape-cancelled drag must not move bookmark')

  // 3. Multi-select batch drag onto fC (shows ×2 pill)
  await popup.locator('#popup-selection-mode-toggle').click()
  await popup.locator(`[data-bookmark-id="${seeded.b1.id}"] .popup-list-button`).click()
  await popup.locator(`[data-bookmark-id="${seeded.b2.id}"] .popup-list-button`).click()
  const b1SelBox = await popup.locator(`[data-bookmark-id="${seeded.b1.id}"]`).boundingBox()
  const fCBox = await popup.locator(`[data-folder-row-id="${seeded.fC.id}"]`).boundingBox()
  await popup.mouse.move(b1SelBox.x + 120, b1SelBox.y + b1SelBox.height / 2)
  await popup.mouse.down()
  await popup.mouse.move(fCBox.x + 60, fCBox.y + fCBox.height / 2, { steps: 6 })
  const ghostText = await popup.locator('.popup-folder-drag-ghost').textContent()
  assert.ok(ghostText?.includes('×2'), `Multi-select drag ghost must show ×2 badge, got: ${ghostText}`)
  await popup.mouse.up()
  await popup.waitForTimeout(300)
  const batchParents = await worker.evaluate(async (ids) => Promise.all(ids.map(async (id) => (await chrome.bookmarks.get(id))[0]?.parentId)), [seeded.b1.id, seeded.b2.id])
  assert.deepEqual(batchParents, [seeded.fC.id, seeded.fC.id], 'Batch drag must move all selected bookmarks into target folder')

  // 3b. Esc while holding mouse button over original bookmark row must suppress trailing click on mouseup
  const pagesBeforeEsc = context.pages().length
  const b1EscBox = await popup.locator(`[data-bookmark-id="${seeded.b1.id}"]`).boundingBox()
  await popup.mouse.move(b1EscBox.x + 80, b1EscBox.y + b1EscBox.height / 2)
  await popup.mouse.down()
  await popup.mouse.move(b1EscBox.x + 58, b1EscBox.y + b1EscBox.height / 2, { steps: 4 })
  await popup.locator('.popup-folder-drag-ghost').waitFor({ state: 'visible', timeout: 4_000 })
  await popup.mouse.move(b1EscBox.x + 80, b1EscBox.y + b1EscBox.height / 2, { steps: 3 })
  await popup.keyboard.press('Escape')
  await popup.waitForTimeout(80)
  await popup.mouse.up()
  await popup.waitForTimeout(220)
  assert.equal(context.pages().length, pagesBeforeEsc, 'Escape cancel followed by mouseup over row must not leak trailing click to open bookmark')

  await popup.close()

  // 4. Sidepanel (360px & 390px): splitter drag + keyboard resize + persistence + auto-expand on collapsed drag
  const sp = await context.newPage()
  sp.on('console', (msg) => {
    if (msg.type() === 'error' && !/Failed to load resource: net::ERR_/.test(msg.text())) {
      errors.push(`sidepanel console: ${msg.text()}`)
    }
  })
  sp.on('pageerror', (err) => errors.push(`sidepanel pageerror: ${err.message}`))

  await sp.setViewportSize({ width: 360, height: 820 })
  await sp.goto(`chrome-extension://${extensionId}/src/sidepanel/sidepanel.html`, { waitUntil: 'domcontentloaded' })
  await sp.locator(`[data-bookmark-id="${seeded.b3.id}"]`).waitFor({ state: 'visible', timeout: 10_000 })

  const splitter = sp.locator('[role="separator"][aria-label="调整文件夹树高度"]')
  await splitter.waitFor({ state: 'visible', timeout: 4_000 })
  const paneBefore = (await sp.locator('.t-skel-content .popup-workspace > aside').boundingBox()).height
  const splitterBox = await splitter.boundingBox()
  assert.ok(splitterBox, 'Sidepanel splitter must have bounding box')

  await sp.mouse.move(splitterBox.x + splitterBox.width / 2, splitterBox.y + splitterBox.height / 2)
  await sp.mouse.down()
  await sp.mouse.move(splitterBox.x + splitterBox.width / 2, splitterBox.y + splitterBox.height / 2 + 70, { steps: 6 })
  await sp.mouse.up()
  await sp.waitForTimeout(160)
  const paneAfterDrag = Math.round((await sp.locator('.t-skel-content .popup-workspace > aside').boundingBox()).height)
  assert.ok(paneAfterDrag >= paneBefore + 40, `Splitter drag must increase folder pane height: ${paneBefore} -> ${paneAfterDrag}`)

  await splitter.focus()
  await sp.keyboard.press('ArrowUp')
  await sp.waitForTimeout(160)
  const savedHeight = await worker.evaluate(async () => (await chrome.storage.local.get('curatorBookmarkPopupPreferences')).curatorBookmarkPopupPreferences?.sidepanelFolderHeight)
  assert.equal(savedHeight, paneAfterDrag - 24, 'Splitter keyboard ArrowUp must persist height - 24px')

  await sp.reload({ waitUntil: 'domcontentloaded' })
  await sp.locator(`[data-bookmark-id="${seeded.b3.id}"]`).waitFor({ state: 'visible', timeout: 10_000 })
  await sp.waitForTimeout(250)
  const paneAfterReload = Math.round((await sp.locator('.t-skel-content .popup-workspace > aside').boundingBox()).height)
  assert.ok(Math.abs(paneAfterReload - savedHeight) <= 2, `Reloaded sidepanel must restore persisted height ${savedHeight}, got ${paneAfterReload}`)

  // 4b. Esc during splitter drag must roll back to persisted custom height rather than resetting to auto
  const splitterBoxEsc = await splitter.boundingBox()
  await sp.mouse.move(splitterBoxEsc.x + splitterBoxEsc.width / 2, splitterBoxEsc.y + splitterBoxEsc.height / 2)
  await sp.mouse.down()
  await sp.mouse.move(splitterBoxEsc.x + splitterBoxEsc.width / 2, splitterBoxEsc.y + splitterBoxEsc.height / 2 + 56, { steps: 5 })
  await sp.keyboard.press('Escape')
  await sp.mouse.up()
  await sp.waitForTimeout(160)
  const paneAfterEsc = Math.round((await sp.locator('.t-skel-content .popup-workspace > aside').boundingBox()).height)
  assert.ok(Math.abs(paneAfterEsc - savedHeight) <= 2, `Splitter Escape cancel must restore custom height ${savedHeight}, got ${paneAfterEsc}`)
  const savedAfterEsc = await worker.evaluate(async () => (await chrome.storage.local.get('curatorBookmarkPopupPreferences')).curatorBookmarkPopupPreferences?.sidepanelFolderHeight)
  assert.equal(savedAfterEsc, savedHeight, 'Splitter Escape cancel must preserve persisted height')

  await sp.getByRole('button', { name: '收起文件夹列表', exact: true }).click()
  await sp.locator('#sidepanel-folder-tree').waitFor({ state: 'hidden', timeout: 4_000 })
  await sp.waitForTimeout(160)
  await sp.reload({ waitUntil: 'domcontentloaded' })
  await sp.locator(`[data-bookmark-id="${seeded.b3.id}"]`).waitFor({ state: 'visible', timeout: 10_000 })
  await sp.waitForTimeout(200)
  assert.equal(await sp.locator('#sidepanel-folder-tree').isVisible(), false, 'Reloaded sidepanel must stay collapsed when persisted')

  const b3Box = await sp.locator(`[data-bookmark-id="${seeded.b3.id}"]`).boundingBox()
  await sp.mouse.move(b3Box.x + 80, b3Box.y + b3Box.height / 2)
  await sp.mouse.down()
  await sp.mouse.move(b3Box.x + 80, b3Box.y + b3Box.height / 2 - 14, { steps: 4 })
  await sp.locator('#sidepanel-folder-tree').waitFor({ state: 'visible', timeout: 4_000 })
  await sp.waitForTimeout(280)
  const spFbBox = await sp.locator(`[data-folder-row-id="${seeded.fB.id}"]`).boundingBox()
  assert.ok(spFbBox, 'Temporarily expanded sidepanel folder row must be visible for drop')
  await sp.mouse.move(spFbBox.x + 80, spFbBox.y + spFbBox.height / 2, { steps: 6 })
  assert.equal(await sp.locator(`[data-folder-row-id="${seeded.fB.id}"]`).getAttribute('data-drop-over'), 'true', 'Sidepanel target folder must highlight during drag')
  await sp.mouse.up()
  await sp.locator('#sidepanel-folder-tree').waitFor({ state: 'hidden', timeout: 4_000 })
  const b3ParentAfterDrop = await worker.evaluate(async (id) => (await chrome.bookmarks.get(id))[0]?.parentId, seeded.b3.id)
  assert.equal(b3ParentAfterDrop, seeded.fB.id, 'Sidepanel drag-to-collapsed-tree must move bookmark and restore collapsed state')

  // 4c. Typing folder filter while collapsed must auto-expand AND re-enable splitter
  await sp.locator('#popup-folder-filter-input').fill('开发')
  await sp.locator('#sidepanel-folder-tree').waitFor({ state: 'visible', timeout: 4_000 })
  await splitter.waitFor({ state: 'visible', timeout: 4_000 })
  assert.equal(await splitter.getAttribute('aria-hidden'), null, 'Splitter must re-enable when folder filter auto-expands collapsed sidepanel')
  await sp.locator('#popup-folder-filter-input').fill('')

  for (const width of [360, 390]) {
    await sp.setViewportSize({ width, height: 820 })
    await sp.waitForTimeout(80)
    const overflow = await sp.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)
    assert.equal(overflow, false, `Sidepanel ${width}px must have 0px horizontal overflow`)
  }

  assert.deepEqual(errors, [], `Unexpected console/page errors: ${errors.join('; ')}`)
  console.log('Target 15 (Popup/Sidepanel drag-to-folder-tree & Sidepanel splitter persistence) browser tests passed.')
} finally {
  if (context) await context.close()
  await rm(profilePath, { recursive: true, force: true })
}
