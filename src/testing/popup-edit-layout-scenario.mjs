import assert from 'node:assert/strict'
import path from 'node:path'

const surfaces = [{ surface: 'popup', width: 800, height: 600 }, { surface: 'sidepanel', width: 390, height: 600 }]
const suggestions = ['参考', '待读']
const legacyNotes = '第一段原文\n\n第二段原文'

async function seedEditors({ surfaces, suggestions, legacyNotes }) {
  const bar = (await chrome.bookmarks.getTree())[0]?.children?.[0]
  if (!window.__curatorQa || bar?.title !== 'QA Bookmarks Bar' || !chrome.runtime.getManifest().name.startsWith('Curator QA ')) {
    throw new Error('Refusing to seed non-isolated bookmarks')
  }
  await chrome.storage.local.set({
    curatorBookmarkOnboardingState: { completed: true, dismissed: true },
    curatorBookmarkAiNamingSettings: { autoAnalyzeBookmarks: false },
    curatorBookmarkContentSnapshotSettings: { enabled: false }
  })
  const bookmarks = {}, records = {}
  for (const { surface } of surfaces) {
    const bookmark = await chrome.bookmarks.create({ parentId: bar.id, title: 'EditLayout ' + surface, url: 'https://edit-layout.invalid/' + surface })
    bookmarks[surface] = bookmark
    records[bookmark.id] = { bookmarkId: bookmark.id, title: bookmark.title, url: bookmark.url, tags: suggestions, manualTags: ['资料'], notes: legacyNotes }
  }
  await chrome.storage.local.set({ curatorBookmarkTagIndex: { version: 1, updatedAt: Date.now(), records } })
  return bookmarks
}

function measureEditor({ surface, width, height, suggestions }) {
  const issues = []
  const check = (ok, message) => { if (!ok) issues.push(message) }
  const root = document.getElementById('popup-root'), modal = document.getElementById('edit-modal')
  const host = root.getBoundingClientRect(), card = modal.getBoundingClientRect()
  check(document.documentElement.dataset.curatorSurface === surface && innerWidth === width && innerHeight === height,
    'unexpected surface/viewport: ' + [document.documentElement.dataset.curatorSurface, innerWidth, innerHeight])
  check(Math.abs(host.width - width) <= 1 && Math.abs(host.height - height) <= 1, 'wrong popup container: ' + JSON.stringify(host))
  const parent = modal.parentElement, padding = getComputedStyle(parent)
  const expectedWidth = Math.min(480, parent.clientWidth - 32)
  check(Math.abs(parent.getBoundingClientRect().width - host.width) <= 2, 'dialog parent does not span the popup container')
  check(padding.paddingLeft === '16px' && padding.paddingRight === '16px', 'wrong parent insets: ' + [padding.paddingLeft, padding.paddingRight])
  check(Math.abs(card.width - expectedWidth) <= 1 && card.left >= 15 && card.right <= width - 15 && card.top >= 0 && card.bottom <= height,
    'dialog must fit at ' + expectedWidth + 'px: ' + JSON.stringify(card))

  const form = modal.querySelector('.popup-edit-form')
  check(form && form.scrollHeight === form.clientHeight, 'form height (content/visible): ' + [form?.scrollHeight, form?.clientHeight])
  const containers = new Set([root, document.scrollingElement])
  for (let node = form; node; node = node.parentElement) containers.add(node)
  for (const node of containers) {
    const name = node.id || node.className || node.tagName, style = getComputedStyle(node)
    const scrolls = overflow => ['auto', 'scroll', 'overlay'].includes(overflow) || (node === document.scrollingElement && overflow === 'visible')
    const horizontal = node.scrollWidth - node.clientWidth, vertical = node.scrollHeight - node.clientHeight
    check(!scrolls(style.overflowX) || horizontal <= 1, name + ' horizontal scroll range: ' + horizontal)
    check(!scrolls(style.overflowY) || vertical <= 1, name + ' vertical scroll range: ' + vertical)
    check(node.scrollLeft === 0 && node.scrollTop === 0, name + ' already scrolled: ' + [node.scrollLeft, node.scrollTop])
  }

  const fields = ['edit-modal-title', 'edit-title-input', 'edit-url-input', 'edit-tags-input', 'edit-notes-input', 'cancel-edit', 'save-edit']
  const controls = fields.map(id => [id, modal.querySelector('#' + id)])
  check(!modal.querySelector('[aria-label="可选已有标签"]'), 'inline tag suggestion row must not render')
  check(!document.getElementById('edit-tag-candidates-listbox')?.checkVisibility({ opacityProperty: true, visibilityProperty: true }),
    'tag candidate dropdown must stay closed while idle')
  for (const [name, element] of controls) {
    if (!element?.checkVisibility({ opacityProperty: true, visibilityProperty: true })) {
      issues.push(name + ' missing or invisible')
      continue
    }
    const box = element.getBoundingClientRect()
    check(box.width > 0 && box.height > 0 && box.left >= Math.max(0, card.left) && box.right <= Math.min(innerWidth, card.right) &&
      box.top >= Math.max(0, card.top) && box.bottom <= Math.min(innerHeight, card.bottom), name + ' outside visible dialog: ' + JSON.stringify(box))
    for (const [across, down] of [[0.5, 0.5], [0.1, 0.5], [0.9, 0.5], [0.5, 0.1], [0.5, 0.9]]) {
      const hit = document.elementFromPoint(box.left + box.width * across, box.top + box.height * down)
      const disabled = element.matches(':disabled, [aria-disabled="true"]') && getComputedStyle(element).pointerEvents === 'none'
      check(element.contains(hit) || (disabled && hit === element.parentElement), name + ' covered by ' + (hit?.id || hit?.tagName))
    }
  }
  const notes = modal.querySelector('#edit-notes-input')
  check(notes instanceof HTMLInputElement && notes.type === 'text' && !notes.disabled && !notes.readOnly, 'notes must be an editable single-line input')
  if (issues.length) throw new Error(surface + ' ' + width + '×' + height + ': ' + issues.join('; '))
  return { surface, width, height, dialogWidth: card.width, formHeight: form.clientHeight, formScrollRange: form.scrollHeight - form.clientHeight, suggestions }
}

async function readSavedBookmark(id) {
  const result = request => new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
  const database = await result(indexedDB.open('curatorData'))
  try {
    const record = await result(database.transaction('bookmarkTags').objectStore('bookmarkTags').get(id))
    return { title: (await chrome.bookmarks.get(id))[0].title, notes: record?.notes }
  } finally { database.close() }
}

export async function checkPopupEditLayout(page, { baseUrl, screenshots, setViewport, settleUi }) {
  const bookmarks = await page.evaluate(seedEditors, { surfaces, suggestions, legacyNotes })
  const report = []
  for (const size of surfaces) {
    const { surface, width, height } = size, bookmark = bookmarks[surface]
    await setViewport(page, width, height)
    await page.goto(baseUrl + '/src/' + surface + '/' + surface + '.html')
    await page.fill('#search-input', 'EditLayout')
    const openEditor = async () => {
      // After a save the pointer rests over the list, so the hover preview can
      // open on top of the next target row in the narrow side panel.
      await page.hover('#search-input', { label: '移开书签悬停预览' })
      await page.waitForFunction(() => !document.getElementById('bookmark-peek-popover')?.checkVisibility(), undefined, { timeout: 5000 })
      await page.click('#popup-search-result-' + bookmark.id, { button: 'right', label: '打开书签操作菜单' })
      await page.click('#popup-bookmark-context-menu [data-bookmark-context-action="edit"]', { label: '编辑测试书签' })
      await page.waitForSelector('#edit-tags-input:enabled', { state: 'visible' })
      await settleUi(page)
    }
    const save = async () => {
      await page.waitForSelector('#save-edit:enabled', { state: 'visible' })
      await page.evaluate(measureEditor, { ...size, suggestions })
      await page.click('#save-edit:enabled', { label: '保存书签修改' })
      await page.waitForSelector('#edit-modal', { state: 'hidden' })
    }
    await openEditor()
    if (screenshots) await page.screenshot({ path: path.join(screenshots, surface + '-' + width + 'x' + height + '.png') })
    report.push(await page.evaluate(measureEditor, { ...size, suggestions }))
    await page.click('#edit-tags-input', { label: '聚焦标签输入框' })
    await page.fill('#edit-tags-input', '参')
    await page.waitForSelector('#edit-tag-candidates-listbox [data-edit-tag-candidate="参考"]', { state: 'visible' })
    await page.waitForSelector('#edit-tag-candidates-listbox [data-edit-tag-create="true"]', { state: 'visible' })
    await page.keyboard.press('Escape')
    await page.waitForSelector('#edit-tag-candidates-listbox', { state: 'hidden' })
    assert.equal(await page.evaluate(() => Boolean(document.getElementById('edit-modal')?.checkVisibility())), true,
      surface + ': first Escape must close only tag candidates')
    await page.fill('#edit-tags-input', '')
    const title = bookmark.title + ' 改名'
    await page.fill('#edit-title-input', title)
    await save()
    assert.deepEqual(await page.evaluate(readSavedBookmark, bookmark.id), { title, notes: legacyNotes }, surface + ': title-only save changed the original notes')
    await openEditor()
    const notes = '新保存的单行备注'
    await page.fill('#edit-notes-input', notes)
    await save()
    assert.deepEqual(await page.evaluate(readSavedBookmark, bookmark.id), { title, notes }, surface + ': single-line note was not saved')
    assert.deepEqual(await page.evaluate(() => window.__curatorQa.errors), [], surface + ': unexpected page errors')
  }
  return report
}
