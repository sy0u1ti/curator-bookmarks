import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import path from 'node:path'
import { chromium } from 'playwright'

const extensionPath = path.resolve('dist')
const tmpRoot = path.resolve('.tmp-test')
await mkdir(tmpRoot, { recursive: true })
const profilePath = await mkdtemp(path.join(tmpRoot, 'newtab-folder-drop-'))
let context

async function waitForNewTabReady(page) {
  await page.locator('#newtab-react-root').waitFor({ state: 'attached', timeout: 15_000 })
  await page.waitForFunction(() => {
    const slot = document.querySelector('.newtab-search-slot')
    return slot instanceof HTMLElement && slot.dataset.searchLayoutReady === 'true'
  }, { timeout: 15_000 })
  await page.waitForTimeout(300)
}

async function seedFixture(worker) {
  return worker.evaluate(async () => {
    await chrome.storage.local.set({
      curatorBookmarkContentSnapshotSettings: {
        autoCaptureOnBookmarkCreate: false,
        fullTextEnabled: false
      }
    })
    const workspace = await chrome.bookmarks.create({ parentId: '1', title: 'Workspace' })
    const design = await chrome.bookmarks.create({ parentId: workspace.id, title: 'Design' })
    const designLinks = []
    for (let i = 1; i <= 4; i += 1) {
      designLinks.push(await chrome.bookmarks.create({
        parentId: design.id,
        title: `Design ${i}`,
        url: `https://design-${i}.example.test/`
      }))
    }
    const oneLinkFolder = await chrome.bookmarks.create({ parentId: workspace.id, title: 'OneLink' })
    await chrome.bookmarks.create({
      parentId: oneLinkFolder.id,
      title: 'Solo',
      url: 'https://solo.example.test/'
    })
    const emptyBox = await chrome.bookmarks.create({ parentId: workspace.id, title: 'EmptyBox' })

    const alpha = await chrome.bookmarks.create({
      parentId: workspace.id,
      title: 'Alpha',
      url: 'https://alpha.example.test/'
    })
    const beta = await chrome.bookmarks.create({
      parentId: workspace.id,
      title: 'Beta',
      url: 'https://beta.example.test/'
    })
    const gamma = await chrome.bookmarks.create({
      parentId: workspace.id,
      title: 'Gamma',
      url: 'https://gamma.example.test/'
    })

    const targetFolder = await chrome.bookmarks.create({ parentId: '1', title: 'ArchiveBin' })
    await chrome.bookmarks.create({
      parentId: targetFolder.id,
      title: 'Archive Seed',
      url: 'https://archive-seed.example.test/'
    })

    return {
      workspaceId: workspace.id,
      designId: design.id,
      designFirstBookmarkId: designLinks[0].id,
      oneLinkId: oneLinkFolder.id,
      emptyBoxId: emptyBox.id,
      alphaId: alpha.id,
      betaId: beta.id,
      gammaId: gamma.id,
      targetFolderId: targetFolder.id
    }
  })
}

async function applySettings(worker, { selectedFolderIds, browseMode, showTitles = true, iconShellSize = 32, hideFolderNames = false }) {
  await worker.evaluate(async (opts) => {
    await chrome.storage.local.set({
      curatorBookmarkOnboardingState: { version: 1, completed: true, completedAt: Date.now() },
      curatorBookmarkNewTabFolderSettings: {
        selectedFolderIds: opts.selectedFolderIds,
        hideFolderNames: opts.hideFolderNames,
        browseMode: opts.browseMode
      },
      curatorBookmarkNewTabIconSettings: {
        pageWidth: 78,
        columnGap: 16,
        rowGap: 12,
        folderGap: 20,
        tileWidth: 184,
        iconShellSize: opts.iconShellSize,
        preset: opts.iconShellSize <= 28 ? 'compact' : 'comfortable',
        layoutMode: 'fixed',
        columns: 5,
        showTitles: opts.showTitles,
        titleLines: 1,
        verticalCenter: false
      },
      curatorBookmarkNewTabSearchSettings: {
        enabled: true,
        webSearchEnabled: true,
        autoVerticalCenter: false,
        width: 44,
        height: 40,
        offsetY: 0
      },
      curatorBookmarkNewTabModuleSettings: {
        version: 2,
        digest: false,
        spaces: false,
        focus: false,
        notes: false,
        widgets: false
      }
    })
  }, { selectedFolderIds, browseMode, showTitles, iconShellSize, hideFolderNames })
}

async function getBookmarkNode(worker, bookmarkId) {
  return worker.evaluate(async (id) => {
    const nodes = await chrome.bookmarks.get(id)
    return nodes[0] || null
  }, bookmarkId)
}

async function dragElementToTarget(page, sourceSelector, targetSelector) {
  const sourceLoc = page.locator(sourceSelector).first()
  const targetLoc = page.locator(targetSelector).first()
  await sourceLoc.waitFor({ state: 'visible', timeout: 10_000 })
  await targetLoc.waitFor({ state: 'visible', timeout: 10_000 })
  const srcBox = await sourceLoc.boundingBox()
  const dstBox = await targetLoc.boundingBox()
  assert.ok(srcBox && dstBox, `Bounding boxes required for ${sourceSelector} -> ${targetSelector}`)

  const startX = srcBox.x + srcBox.width / 2
  const startY = srcBox.y + srcBox.height / 2
  const endX = dstBox.x + dstBox.width / 2
  const endY = dstBox.y + dstBox.height / 2

  await page.mouse.move(startX, startY)
  await page.mouse.down()
  await page.mouse.move(startX + 12, startY + 8, { steps: 3 })
  await page.mouse.move(endX, endY, { steps: 10 })
  await page.waitForTimeout(120)

  const dropOverActive = await targetLoc.getAttribute('data-drop-over')
  await page.mouse.up()
  await page.waitForTimeout(250)
  return { dropOverActive }
}

try {
  context = await chromium.launchPersistentContext(profilePath, {
    channel: 'chromium',
    headless: true,
    viewport: { width: 1440, height: 900 },
    args: [
      `--disable-extensions-except=${extensionPath}`,
      `--load-extension=${extensionPath}`
    ]
  })

  let [worker] = context.serviceWorkers()
  if (!worker) {
    worker = await context.waitForEvent('serviceworker', { timeout: 15_000 })
  }

  const ids = await seedFixture(worker)
  const page = await context.newPage()
  const errors = []
  page.on('console', (msg) => {
    if (msg.type() === 'error' && !/Failed to load resource: net::ERR_/.test(msg.text())) {
      errors.push(`console: ${msg.text()}`)
    }
  })
  page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`))

  // Scenario 1 & 2: Navigation mode 2x2 preview cards + drag onto subfolder card + exact undo
  await applySettings(worker, {
    selectedFolderIds: [ids.workspaceId],
    browseMode: 'navigation',
    showTitles: true,
    iconShellSize: 32
  })
  await page.goto('chrome://newtab/', { waitUntil: 'domcontentloaded' })
  await waitForNewTabReady(page)

  // Enter Workspace from navigation root
  await page.locator(`[data-folder-card-id="${ids.workspaceId}"]`).click()
  await page.locator(`[data-folder-card-id="${ids.designId}"]`).waitFor({ state: 'visible', timeout: 10_000 })

  const previewAudit = await page.evaluate(({ designId, oneLinkId, emptyBoxId }) => {
    const inspect = (fid) => {
      const card = document.querySelector(`[data-folder-card-id="${fid}"]`)
      const iconShell = card?.querySelector('.bookmark-folder-card-icon')
      const grid = card?.querySelector('[data-folder-preview-grid="true"]')
      const shellRect = iconShell?.getBoundingClientRect()
      const gridRect = grid?.getBoundingClientRect()
      return {
        exists: Boolean(card),
        hasGrid: Boolean(grid),
        previewCount: grid?.getAttribute('data-folder-preview-count') || null,
        imgCount: grid ? grid.querySelectorAll('img').length : 0,
        emptySlots: grid ? grid.querySelectorAll('[data-folder-preview-empty="true"]').length : 0,
        hasFallbackIcon: Boolean(iconShell?.querySelector('svg')),
        fitsInsideShell: shellRect && gridRect
          ? gridRect.left >= shellRect.left - 1 &&
            gridRect.right <= shellRect.right + 1 &&
            gridRect.top >= shellRect.top - 1 &&
            gridRect.bottom <= shellRect.bottom + 1
          : true
      }
    }
    return {
      design: inspect(designId),
      oneLink: inspect(oneLinkId),
      emptyBox: inspect(emptyBoxId)
    }
  }, ids)

  assert.equal(previewAudit.design.hasGrid, true)
  assert.equal(previewAudit.design.previewCount, '4')
  assert.equal(previewAudit.design.emptySlots, 0)
  assert.equal(previewAudit.design.fitsInsideShell, true)

  assert.equal(previewAudit.oneLink.hasGrid, true)
  assert.equal(previewAudit.oneLink.previewCount, '1')
  assert.equal(previewAudit.oneLink.emptySlots, 3)
  assert.equal(previewAudit.oneLink.fitsInsideShell, true)

  assert.equal(previewAudit.emptyBox.hasGrid, false)
  assert.equal(previewAudit.emptyBox.hasFallbackIcon, true)

  // Record exact Beta parent & index before dragging into EmptyBox
  const betaBefore = await getBookmarkNode(worker, ids.betaId)
  assert.equal(betaBefore.parentId, ids.workspaceId)

  const dropToSubfolder = await dragElementToTarget(
    page,
    `a.bookmark-tile[data-bookmark-id="${ids.betaId}"]`,
    `[data-folder-card-id="${ids.emptyBoxId}"]`
  )
  assert.equal(dropToSubfolder.dropOverActive, 'true', 'Subfolder card must highlight data-drop-over="true" during drag')

  await page.waitForFunction(() => {
    const toast = document.querySelector('.newtab-delete-toast')
    return Boolean(toast && toast.textContent && toast.textContent.includes('已移动书签'))
  }, { timeout: 10_000 })

  const betaAfterDrop = await getBookmarkNode(worker, ids.betaId)
  assert.equal(betaAfterDrop.parentId, ids.emptyBoxId, 'Beta must move into EmptyBox')
  assert.equal(
    await page.locator(`[data-folder-card-id="${ids.emptyBoxId}"]`).getAttribute('data-drop-over'),
    null,
    'data-drop-over must clear after drop'
  )
  await page.locator(`[data-folder-card-id="${ids.emptyBoxId}"] [data-folder-preview-grid="true"][data-folder-preview-count="1"]`)
    .waitFor({ state: 'visible', timeout: 10_000 })

  // Click Undo on glass toast
  await page.locator('.newtab-delete-toast button', { hasText: '撤销' }).click()
  await page.waitForFunction((betaId) => {
    return Boolean(document.querySelector(`a.bookmark-tile[data-bookmark-id="${betaId}"]`))
  }, ids.betaId, { timeout: 10_000 })
  await page.waitForTimeout(200)

  const betaAfterUndo = await getBookmarkNode(worker, ids.betaId)
  assert.equal(betaAfterUndo.parentId, betaBefore.parentId, 'Undo must restore original parentId')
  assert.equal(betaAfterUndo.index, betaBefore.index, 'Undo must restore exact original index')

  // Scenario 3: Enter Design subfolder and drag bookmark onto ancestor Workspace breadcrumb
  await page.locator(`[data-folder-card-id="${ids.designId}"]`).click()
  await page.locator(`a.bookmark-tile[data-bookmark-id="${ids.designFirstBookmarkId}"]`).waitFor({ state: 'visible', timeout: 10_000 })
  const designBmBefore = await getBookmarkNode(worker, ids.designFirstBookmarkId)

  const dropToBreadcrumb = await dragElementToTarget(
    page,
    `a.bookmark-tile[data-bookmark-id="${ids.designFirstBookmarkId}"]`,
    `button.bookmark-breadcrumb-item[data-folder-drop-id="${ids.workspaceId}"]`
  )
  assert.equal(dropToBreadcrumb.dropOverActive, 'true', 'Ancestor breadcrumb must highlight data-drop-over="true" during drag')

  await page.waitForFunction(() => {
    const toast = document.querySelector('.newtab-delete-toast')
    return Boolean(toast && toast.textContent && toast.textContent.includes('已移动书签'))
  }, { timeout: 10_000 })
  const designBmAfter = await getBookmarkNode(worker, ids.designFirstBookmarkId)
  assert.equal(designBmAfter.parentId, ids.workspaceId, 'Bookmark must move to ancestor breadcrumb folder')

  await page.locator('.newtab-delete-toast button', { hasText: '撤销' }).click()
  await page.waitForFunction((bmId) => {
    return Boolean(document.querySelector(`a.bookmark-tile[data-bookmark-id="${bmId}"]`))
  }, ids.designFirstBookmarkId, { timeout: 10_000 })
  const designBmRestored = await getBookmarkNode(worker, ids.designFirstBookmarkId)
  assert.equal(designBmRestored.parentId, designBmBefore.parentId)
  assert.equal(designBmRestored.index, designBmBefore.index)

  // Scenario 4: Expanded mode drag onto another folder section header (with hideFolderNames=true!)
  await applySettings(worker, {
    selectedFolderIds: [ids.workspaceId, ids.targetFolderId],
    browseMode: 'expanded',
    showTitles: true,
    iconShellSize: 32,
    hideFolderNames: true
  })
  await page.goto('chrome://newtab/', { waitUntil: 'domcontentloaded' })
  await waitForNewTabReady(page)
  await page.locator(`a.bookmark-tile[data-bookmark-id="${ids.gammaId}"]`).waitFor({ state: 'visible', timeout: 10_000 })
  const gammaBefore = await getBookmarkNode(worker, ids.gammaId)

  const dropToHeader = await dragElementToTarget(
    page,
    `a.bookmark-tile[data-bookmark-id="${ids.gammaId}"]`,
    `button.folder-section-header[data-folder-drag-handle="${ids.targetFolderId}"]`
  )
  assert.equal(dropToHeader.dropOverActive, 'true', 'Target folder section header must highlight data-drop-over="true" during drag')
  await page.waitForFunction(() => {
    const toast = document.querySelector('.newtab-delete-toast')
    return Boolean(toast && toast.textContent && toast.textContent.includes('已移动书签'))
  }, { timeout: 10_000 })
  const gammaAfter = await getBookmarkNode(worker, ids.gammaId)
  assert.equal(gammaAfter.parentId, ids.targetFolderId, 'Gamma must move into ArchiveBin via section header drop')

  await page.locator('.newtab-delete-toast button', { hasText: '撤销' }).click()
  await page.waitForTimeout(350)
  const gammaRestored = await getBookmarkNode(worker, ids.gammaId)
  assert.equal(gammaRestored.parentId, gammaBefore.parentId)
  assert.equal(gammaRestored.index, gammaBefore.index)

  // Scenario 5: Icon-only compact mode (28px icon shell, showTitles=false) 2x2 preview fit check
  await applySettings(worker, {
    selectedFolderIds: [ids.workspaceId],
    browseMode: 'navigation',
    showTitles: false,
    iconShellSize: 28
  })
  await page.goto('chrome://newtab/', { waitUntil: 'domcontentloaded' })
  await waitForNewTabReady(page)
  await page.locator(`[data-folder-card-id="${ids.workspaceId}"]`).click()
  await page.locator(`[data-folder-card-id="${ids.designId}"] [data-folder-preview-grid="true"]`).waitFor({ state: 'visible', timeout: 10_000 })

  const compactAudit = await page.evaluate((designId) => {
    const card = document.querySelector(`[data-folder-card-id="${designId}"]`)
    const shell = card?.querySelector('.bookmark-folder-card-icon')
    const grid = card?.querySelector('[data-folder-preview-grid="true"]')
    const shellRect = shell?.getBoundingClientRect()
    const gridRect = grid?.getBoundingClientRect()
    return {
      shellWidth: shellRect?.width || 0,
      shellHeight: shellRect?.height || 0,
      gridWidth: gridRect?.width || 0,
      gridHeight: gridRect?.height || 0,
      horizontalOverflow: document.documentElement.scrollWidth > window.innerWidth + 1
    }
  }, ids.designId)
  assert.ok(compactAudit.shellWidth <= 30 && compactAudit.shellHeight <= 30, `Expected ~28px compact shell, got ${JSON.stringify(compactAudit)}`)
  assert.ok(compactAudit.gridWidth <= compactAudit.shellWidth + 1 && compactAudit.gridHeight <= compactAudit.shellHeight + 1, `2x2 grid overflowed 28px shell: ${JSON.stringify(compactAudit)}`)
  assert.equal(compactAudit.horizontalOverflow, false)

  // Scenario 6: Folder-card outer edge avoids false drop capture, and same-folder reorder still works in navigation mode
  await applySettings(worker, {
    selectedFolderIds: [ids.workspaceId],
    browseMode: 'navigation',
    showTitles: true,
    iconShellSize: 32
  })
  await page.goto('chrome://newtab/', { waitUntil: 'domcontentloaded' })
  await waitForNewTabReady(page)
  await page.locator('[data-folder-card-id="' + ids.workspaceId + '"]').click()
  await page.locator('a.bookmark-tile[data-bookmark-id="' + ids.alphaId + '"]').waitFor({ state: 'visible', timeout: 10_000 })

  const alphaBox = await page.locator('a.bookmark-tile[data-bookmark-id="' + ids.alphaId + '"]').boundingBox()
  const gammaBox = await page.locator('a.bookmark-tile[data-bookmark-id="' + ids.gammaId + '"]').boundingBox()
  const designCardLoc = page.locator('[data-folder-card-id="' + ids.designId + '"]')
  const designCardBox = await designCardLoc.boundingBox()
  assert.ok(alphaBox && gammaBox && designCardBox)

  await page.mouse.move(alphaBox.x + alphaBox.width / 2, alphaBox.y + alphaBox.height / 2)
  await page.mouse.down()
  await page.mouse.move(alphaBox.x + alphaBox.width / 2 + 12, alphaBox.y + alphaBox.height / 2, { steps: 3 })
  await page.mouse.move(designCardBox.x + 3, designCardBox.y + designCardBox.height / 2, { steps: 8 })
  await page.waitForTimeout(100)
  assert.equal(await designCardLoc.getAttribute('data-drop-over'), null, 'Outer edge of folder card must not trigger drop-over')

  await page.mouse.move(gammaBox.x + gammaBox.width - 6, gammaBox.y + gammaBox.height / 2, { steps: 8 })
  await page.waitForTimeout(100)
  await page.mouse.up()
  await page.waitForTimeout(400)

  const workspaceOrderAfterReorder = await worker.evaluate(async (wsId) => {
    const children = await chrome.bookmarks.getChildren(wsId)
    return children.filter((c) => Boolean(c.url)).map((c) => c.id)
  }, ids.workspaceId)
  assert.equal(workspaceOrderAfterReorder[workspaceOrderAfterReorder.length - 1], ids.alphaId, 'Same-folder drag reorder in navigation mode must move Alpha after Gamma')

  // Scenario 7a: Pressing Escape while hovering a drop target clears data-drop-over and cancels the move
  const betaBeforeEsc = await getBookmarkNode(worker, ids.betaId)
  const betaBoxEsc = await page.locator('a.bookmark-tile[data-bookmark-id="' + ids.betaId + '"]').boundingBox()
  const emptyBoxEsc = await page.locator('[data-folder-card-id="' + ids.emptyBoxId + '"]').boundingBox()
  assert.ok(betaBoxEsc && emptyBoxEsc)
  await page.mouse.move(betaBoxEsc.x + betaBoxEsc.width / 2, betaBoxEsc.y + betaBoxEsc.height / 2)
  await page.mouse.down()
  await page.mouse.move(betaBoxEsc.x + betaBoxEsc.width / 2 + 12, betaBoxEsc.y + betaBoxEsc.height / 2, { steps: 3 })
  await page.mouse.move(emptyBoxEsc.x + emptyBoxEsc.width / 2, emptyBoxEsc.y + emptyBoxEsc.height / 2, { steps: 8 })
  await page.waitForTimeout(100)
  assert.equal(await page.locator('[data-folder-card-id="' + ids.emptyBoxId + '"]').getAttribute('data-drop-over'), 'true', 'Hovering EmptyBox must activate data-drop-over before Escape')
  await page.keyboard.press('Escape')
  await page.waitForTimeout(80)
  assert.equal(await page.locator('[data-folder-card-id="' + ids.emptyBoxId + '"]').getAttribute('data-drop-over'), null, 'Pressing Escape must immediately clear data-drop-over')
  await page.mouse.up()
  await page.waitForTimeout(250)
  const betaAfterEsc = await getBookmarkNode(worker, ids.betaId)
  assert.equal(betaAfterEsc.parentId, betaBeforeEsc.parentId, 'Releasing mouse after Escape must not move bookmark')

  // Scenario 7b: Dragging over an occluding overlay (#newtab-settings-drawer) must not penetrate to folder cards underneath
  await page.setViewportSize({ width: 1024, height: 800 })
  await applySettings(worker, {
    selectedFolderIds: [ids.workspaceId],
    browseMode: 'navigation',
    showTitles: true,
    iconShellSize: 32
  })
  await page.goto('chrome://newtab/', { waitUntil: 'domcontentloaded' })
  await waitForNewTabReady(page)
  await page.locator('[data-folder-card-id="' + ids.workspaceId + '"]').click()
  await page.locator('[data-folder-card-id="' + ids.emptyBoxId + '"]').waitFor({ state: 'visible', timeout: 10_000 })
  await page.getByRole('button', { name: '打开设置', exact: true }).click()
  const drawerLoc = page.locator('#newtab-settings-drawer .settings-drawer-panel')
  await drawerLoc.waitFor({ state: 'visible', timeout: 10_000 })
  await page.waitForTimeout(250)
  const overlapProbe = await page.evaluate(() => {
    const drawer = document.querySelector('#newtab-settings-drawer .settings-drawer-panel')
    if (!drawer) return null
    const dr = drawer.getBoundingClientRect()
    const cards = Array.from(document.querySelectorAll('[data-folder-card-id]'))
    for (const card of cards) {
      const cr = card.getBoundingClientRect()
      const left = Math.max(dr.left + 8, cr.left + cr.width * 0.2)
      const right = Math.min(dr.right - 8, cr.right - cr.width * 0.2)
      const top = Math.max(dr.top + 8, cr.top + cr.height * 0.2)
      const bottom = Math.min(dr.bottom - 8, cr.bottom - cr.height * 0.2)
      if (right > left && bottom > top) {
        return { folderId: card.getAttribute('data-folder-card-id'), x: (left + right) / 2, y: (top + bottom) / 2 }
      }
    }
    return null
  })
  assert.ok(overlapProbe, 'Non-modal settings drawer at 1024px should overlap a folder card center hotzone')
  const gammaBeforeDrawer = await getBookmarkNode(worker, ids.gammaId)
  const gammaBoxDrawer = await page.locator('a.bookmark-tile[data-bookmark-id="' + ids.gammaId + '"]').boundingBox()
  assert.ok(gammaBoxDrawer)
  await page.mouse.move(gammaBoxDrawer.x + gammaBoxDrawer.width / 2, gammaBoxDrawer.y + gammaBoxDrawer.height / 2)
  await page.mouse.down()
  await page.mouse.move(gammaBoxDrawer.x + gammaBoxDrawer.width / 2 + 12, gammaBoxDrawer.y + gammaBoxDrawer.height / 2, { steps: 3 })
  await page.mouse.move(overlapProbe.x, overlapProbe.y, { steps: 10 })
  await page.waitForTimeout(120)
  assert.equal(
    await page.locator('[data-folder-card-id="' + overlapProbe.folderId + '"]').getAttribute('data-drop-over'),
    null,
    'Folder card occluded by #newtab-settings-drawer must not activate data-drop-over'
  )
  await page.mouse.up()
  await page.waitForTimeout(250)
  const gammaAfterDrawer = await getBookmarkNode(worker, ids.gammaId)
  assert.equal(gammaAfterDrawer.parentId, gammaBeforeDrawer.parentId, 'Dropping over #newtab-settings-drawer must not move bookmark into occluded folder')

  // Scenario 7c: Single broken preview icon falls back to initial glyph while sibling preview imgs stay intact
  await worker.evaluate(async (brokenBookmarkId) => {
    await chrome.storage.local.set({
      curatorBookmarkNewTabCustomIcons: {
        [brokenBookmarkId]: 'data:image/png;base64,invalid-corrupt-icon-bytes'
      }
    })
  }, ids.designFirstBookmarkId)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('chrome://newtab/', { waitUntil: 'domcontentloaded' })
  await waitForNewTabReady(page)
  await page.locator('[data-folder-card-id="' + ids.workspaceId + '"]').click()
  await page.locator('[data-folder-card-id="' + ids.designId + '"] [data-folder-preview-fallback="true"]').waitFor({ state: 'visible', timeout: 10_000 })
  const fallbackAudit = await page.evaluate((designId) => {
    const grid = document.querySelector('[data-folder-card-id="' + designId + '"] [data-folder-preview-grid="true"]')
    const fallback = grid?.querySelector('[data-folder-preview-fallback="true"]')
    return {
      fallbackCount: grid ? grid.querySelectorAll('[data-folder-preview-fallback="true"]').length : 0,
      fallbackText: fallback?.textContent?.trim() || '',
      imgCount: grid ? grid.querySelectorAll('img').length : 0
    }
  }, ids.designId)
  assert.equal(fallbackAudit.fallbackCount, 1, 'Broken custom icon must render exactly 1 fallback slot')
  assert.equal(fallbackAudit.fallbackText, 'D', 'Fallback slot must show bookmark initial')
  assert.equal(fallbackAudit.imgCount, 3, 'Other 3 preview slots must keep rendering img elements')

  assert.deepEqual(errors, [], `Unexpected browser errors: ${errors.join('; ')}`)
  console.log('New Tab cross-folder drag-drop & 2x2 folder preview browser tests passed.')
} finally {
  if (context) {
    await context.close()
  }
  await rm(profilePath, { recursive: true, force: true })
}
