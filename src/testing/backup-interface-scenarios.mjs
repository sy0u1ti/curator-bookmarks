import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'

/** Production controls and recovery records in the agent-owned QA extension. */
export async function runBackupInterfaceChecks(page, directory) {
  const checks = [], screenshots = []
  const record = text => { checks.push(text); console.log('PASS backup UI ' + text) }
  const shot = async name => {
    const filename = `${directory}/${name}.png`
    await page.screenshot({ path: filename })
    screenshots.push(filename)
  }
  const geometry = () => page.evaluate(() => {
    const card = document.querySelector('#settings-full-backup')
    const title = document.querySelector('#recovery-points-title')
    const first = card.querySelector('ol li button')
    const main = document.querySelector('.options-main-scroll')
    const rect = node => {
      const box = node.getBoundingClientRect()
      return [Math.round(box.x), Math.round(box.y + (main?.scrollTop || 0)), Math.round(box.width), Math.round(box.height)]
    }
    return {
      card: rect(card), title: rect(title), row: rect(first),
      titleWeight: getComputedStyle(title).fontWeight,
      rowWeight: getComputedStyle(first.querySelector('span span')).fontWeight,
      buttons: [...card.querySelectorAll(':scope > header button')].map(button => button.getAttribute('aria-label')),
      overflow: document.documentElement.scrollWidth > innerWidth
    }
  })
  await page.evaluate(async () => {
    const reasons = ['清理重复书签之前', '批量更新 23 条重定向 URL', '批量更新 5 条重定向 URL', '整理工作资料之前', '清理失效书签之前']
    for (const [index, reason] of reasons.entries()) {
      await window.__qaApi.createAutoBackupBeforeDangerousOperation({
        kind: 'restore', source: 'options', reason, now: Date.now() - index * 86400000
      })
    }
  })
  await page.waitForFunction(() => document.querySelectorAll('#settings-recovery-points ol li').length === 5)

  for (const width of [1440, 768, 390]) {
    await page.cdp('Emulation.setDeviceMetricsOverride', { width, height: 1000, deviceScaleFactor: 1, mobile: false })
    // Centre the card so the options shell's sticky mobile header cannot cover
    // its controls; block:start would place the title behind that header.
    await page.evaluate(() => document.querySelector('#settings-full-backup').scrollIntoView({ block: 'center' }))
    await page.waitForFunction(() => document.getAnimations().every(animation => animation.playState !== 'running'), undefined, { timeout: 5000 })
    const before = await geometry()
    assert.ok(before.buttons.includes('备份到文件') && before.buttons.includes('从文件恢复'))
    assert.equal(before.buttons.filter(label => /导出|导入|清空/.test(label || '')).length, 0)
    assert.ok(Number(before.titleWeight) > Number(before.rowWeight), 'recovery title must outrank its records')
    assert.ok(before.row[0] > before.title[0] + 12, 'recovery rows belong inside their own indented group')
    assert.equal(before.overflow, false)
    await shot(`backup-${width}`)
    await page.click('[aria-label="查看备份范围"]')
    await page.waitForSelector('[role="dialog"]:has-text("备份范围")')
    assert.match(await page.evaluate(() => [...document.querySelectorAll('[role="dialog"]')].find(node => node.textContent.includes('备份范围'))?.textContent || ''), /不包含 API Key/)
    await page.keyboard.press('Escape')
    await page.focus('#settings-recovery-points ol li button >> nth=0')
    await page.keyboard.press('Enter')
    await page.waitForSelector('#backup-preview-title')
    await page.waitForFunction(() => document.querySelector('#backup-preview-source')?.textContent.includes('清理重复书签之前'))
    assert.deepEqual((await geometry()).row, before.row, 'opening the preview must preserve the recovery list position')
    const dialog = await page.evaluate(() => {
      const panel = document.querySelector('#backup-preview-title').closest('[role="dialog"]')
      const box = panel.getBoundingClientRect()
      return { left: box.left, right: box.right, bottom: box.bottom, width: innerWidth, height: innerHeight, overflow: panel.scrollWidth > panel.clientWidth }
    })
    assert.ok(dialog.left >= 0 && dialog.right <= dialog.width && dialog.bottom <= dialog.height && !dialog.overflow)
    await shot(`backup-${width}-preview`)
    await page.click('[aria-label="部分恢复"]')
    await page.waitForSelector('[role="menu"][aria-label="部分恢复"]')
    for (const label of ['书签与标签', '仅标签数据', '仅新标签页设置']) {
      assert.ok(await page.evaluate(label => [...document.querySelectorAll('[role="menuitem"]')].some(node => node.textContent.trim() === label), label))
    }
    await page.keyboard.press('Escape')
    await page.keyboard.press('Escape')
    await page.waitForSelector('#backup-preview-title', { state: 'hidden' })
    await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === '预览恢复点：清理重复书签之前', undefined, { timeout: 5000 })
    await page.click('[aria-label="其他备份操作"]')
    await page.waitForSelector('[role="menu"][aria-label="其他备份操作"]')
    await shot(`backup-${width}-more`)
    await page.keyboard.press('Escape')
    record(`${width}px: two main actions, indented history, scoped help, keyboard preview and partial recovery`)
  }

  const treeBeforeRestore = await page.evaluate(() => chrome.bookmarks.getTree())
  await page.click('#settings-recovery-points ol li button >> nth=0')
  await page.waitForSelector('#backup-preview-title')
  await page.click('[aria-label="部分恢复"]')
  await page.click('[role="menuitem"][aria-label="仅标签数据"]')
  await page.waitForSelector('#confirm-modal-title')
  await page.click('[role="dialog"][aria-labelledby="confirm-modal-title"] button:has-text("只恢复标签数据")')
  await page.waitForFunction(() => document.querySelector('#backup-preview-title')?.closest('[role="dialog"]')
    ?.querySelector('.curator-dialog-footer [role="status"]')?.textContent.includes('恢复完成'), undefined, { timeout: 30000 })
  assert.equal(await page.evaluate(() => Boolean(document.querySelector('[aria-label="从备份预览恢复全部可安全恢复的数据"]'))), false,
    'a completed preview must not offer the same restore a second time')
  assert.deepEqual(await page.evaluate(() => chrome.bookmarks.getTree()), treeBeforeRestore)
  await shot('backup-restored-success')
  await page.click('[role="dialog"][aria-labelledby="backup-preview-title"] button:has-text("完成")')
  await page.waitForSelector('#backup-preview-title', { state: 'hidden' })
  record('Confirmed partial restore shows its result, preserves bookmarks and finishes without a repeat-restore action')

  await page.click('[aria-label="其他备份操作"]')
  const htmlDownload = page.waitForEvent('download')
  await page.click('[role="menuitem"][aria-label="导出 HTML 书签"]')
  await (await htmlDownload).saveAs(`${directory}/bookmarks.html`)
  assert.match(await readFile(`${directory}/bookmarks.html`, 'utf8'), /NETSCAPE-Bookmark-file-1/)
  await page.waitForFunction(() => document.querySelector('#backup-action-status')?.textContent.includes('HTML 书签已导出'))
  await page.click('[aria-label="其他备份操作"]')
  const tagDownload = page.waitForEvent('download')
  await page.click('[role="menuitem"][aria-label="导出标签数据"]')
  await (await tagDownload).saveAs(`${directory}/tags.json`)
  assert.match(await readFile(`${directory}/tags.json`, 'utf8'), /qa-restored-tag/)
  await page.waitForFunction(() => document.querySelector('#backup-action-status')?.textContent.includes('条标签记录'))
  await page.click('[aria-label="其他备份操作"]')
  await page.click('[role="menuitem"][aria-label="清空标签数据"]')
  await page.waitForSelector('#confirm-modal-title')
  assert.match(await page.evaluate(() => document.querySelector('#confirm-modal-copy').textContent), /不会删除 Chrome 书签/)
  assert.equal(await page.evaluate(() => document.activeElement?.textContent.trim()), '取消')
  await page.keyboard.press('Escape')
  assert.match(await page.evaluate(async () => JSON.stringify(await window.__qaApi.loadBookmarkTagIndex())), /qa-restored-tag/)
  record('Secondary formats still export correctly; clearing tags retains confirmation and cancel safety')
  await writeFile(`${directory}/invalid-backup.json`, '{"app":"not-a-backup"}')
  await page.setInputFiles('[aria-label="导入完整备份文件"]', [`${directory}/invalid-backup.json`])
  await page.waitForSelector('#backup-action-status[role="alert"]')
  assert.equal(await page.evaluate(() => document.querySelectorAll('#settings-recovery-points ol li').length), 5)
  assert.equal(await page.evaluate(() => Boolean(document.querySelector('#backup-preview-title'))), false)
  record('Invalid files report an error without clearing or shifting the recovery list')

  const exportTarget = await page.evaluate(async () => {
    const index = await window.__qaApi.loadBookmarkTagIndex()
    const record = Object.values(index.records).find(item =>
      item.manualTags?.includes('qa-restored-tag') || item.tags?.includes('qa-restored-tag')
    )
    if (!record) throw new Error('Missing qa-restored-tag record for export checks')
    await window.__qaApi.setBookmarkNotes(
      { id: record.bookmarkId, title: record.title, url: record.url, path: record.path },
      '迁移首行备注\n迁移次行备注'
    )
    const stored = await chrome.storage.local.get('curatorBookmarkTagIndex')
    return { record, marker: stored.curatorBookmarkTagIndex }
  })
  assert.equal(exportTarget.marker?.migratedTo, 'indexedDB')
  assert.ok(Number(exportTarget.marker?.recordCount) >= 1)
  assert.deepEqual(exportTarget.marker?.records, {})

  await page.evaluate(() => {
    const originalTransaction = IDBDatabase.prototype.transaction
    const originalCreateObjectURL = URL.createObjectURL.bind(URL)
    const originalWarn = console.warn.bind(console)
    window.__qaExportProbe = {
      failTagStore: false,
      downloadCount: 0,
      injectedErrors: 0,
      warnings: [],
      restore() {
        IDBDatabase.prototype.transaction = originalTransaction
        URL.createObjectURL = originalCreateObjectURL
        console.warn = originalWarn
      }
    }
    IDBDatabase.prototype.transaction = function(storeNames, ...rest) {
      const names = Array.isArray(storeNames) ? storeNames : [storeNames]
      if (window.__qaExportProbe.failTagStore && this.name === 'curatorData' && names.includes('bookmarkTags')) {
        const injectedError = new DOMException(
          'simulated bookmarkTags read failure https://curator-qa.invalid/backup 迁移首行备注\n迁移次行备注',
          'UnknownError'
        )
        Object.defineProperty(injectedError, 'code', {
          value: 'tag-repository:patient-consent-note',
          enumerable: true,
          configurable: true
        })
        if (injectedError.code !== 'tag-repository:patient-consent-note' || !injectedError.message.includes('迁移首行备注')) {
          throw new Error('qa injected error fixture setup failed')
        }
        window.__qaExportProbe.injectedErrors += 1
        throw injectedError
      }
      return originalTransaction.call(this, storeNames, ...rest)
    }
    URL.createObjectURL = (...args) => {
      window.__qaExportProbe.downloadCount += 1
      return originalCreateObjectURL(...args)
    }
    console.warn = (...args) => {
      window.__qaExportProbe.warnings.push(args.map(item => typeof item === 'string' ? item : JSON.stringify(item)).join(' '))
      return originalWarn(...args)
    }
  })
  try {
    await page.evaluate(() => {
      window.__qaExportProbe.failTagStore = true
      window.__qaExportProbe.downloadCount = 0
      window.__qaExportProbe.injectedErrors = 0
      window.__qaExportProbe.warnings = []
    })
    const expectBlockedExport = async (trigger, expectedStage, checkBackupAlert = true) => {
      const before = await page.evaluate(() => ({
        warnings: window.__qaExportProbe.warnings.length,
        injectedErrors: window.__qaExportProbe.injectedErrors
      }))
      await trigger()
      await page.waitForFunction(({ warningCount, injectedCount, stage, requireAlert }) => {
        const newWarnings = window.__qaExportProbe.warnings.slice(warningCount)
        const alertReady = !requireAlert ||
          Boolean(document.querySelector('#backup-action-status[role="alert"]')?.textContent.includes('无法读取标签与备注数据'))
        return window.__qaExportProbe.injectedErrors > injectedCount &&
          newWarnings.some(line => line.includes('tag-repository:read-indexeddb') && line.includes('storage-read-error')) &&
          newWarnings.some(line => line.includes(stage) && line.includes('tag-repository:read-indexeddb')) &&
          alertReady &&
          !document.querySelector('[aria-label="备份到文件"]')?.hasAttribute('disabled')
      }, {
        warningCount: before.warnings,
        injectedCount: before.injectedErrors,
        stage: expectedStage,
        requireAlert: checkBackupAlert
      }, { timeout: 10000 })
      const snapshot = await page.evaluate(() => ({
        status: document.querySelector('#backup-action-status')?.textContent || '',
        downloads: window.__qaExportProbe.downloadCount
      }))
      assert.equal(snapshot.downloads, 0)
      if (checkBackupAlert) {
        assert.doesNotMatch(snapshot.status, /已导出|已备份/)
      }
    }
    await expectBlockedExport(async () => {
      await page.click('[aria-label="其他备份操作"]')
      await page.click('[role="menuitem"][aria-label="导出 HTML 书签"]')
    }, 'options-export:html-read-tags')
    await expectBlockedExport(async () => {
      await page.click('[aria-label="其他备份操作"]')
      await page.click('[role="menuitem"][aria-label="导出 Markdown 书签"]')
    }, 'options-export:markdown-read-tags')
    await expectBlockedExport(async () => {
      await page.click('[aria-label="备份到文件"]')
    }, 'options-export:full-backup')
    assert.match(await page.evaluate(() => document.querySelector('[aria-label="备份到文件"]')?.textContent || ''), /重试备份/)
    await expectBlockedExport(async () => {
      await page.click('[aria-label="其他备份操作"]')
      await page.click('[role="menuitem"][aria-label="导出标签数据"]')
    }, 'options-export:tags-read-tags', false)
    const warningDump = await page.evaluate(() => window.__qaExportProbe.warnings.join('\n'))
    assert.ok(await page.evaluate(() => window.__qaExportProbe.injectedErrors) >= 4)
    assert.match(warningDump, /storage-read-error/)
    assert.match(warningDump, /tag-repository:read-indexeddb/)
    assert.doesNotMatch(warningDump, /UnknownError|TypeError|迁移首行备注|迁移次行备注|qa-restored-tag|curator-qa\.invalid|patient-consent-note/)
    assert.doesNotMatch(await page.evaluate(() => document.querySelector('#backup-action-status')?.textContent || ''), /迁移首行备注|curator-qa\.invalid/)

    await page.evaluate(() => { window.__qaExportProbe.failTagStore = false })
    const retryJson = page.waitForEvent('download')
    await page.click('[aria-label="备份到文件"]')
    await (await retryJson).saveAs(`${directory}/retry-backup.json`)
    assert.equal(await page.evaluate(() => window.__qaExportProbe.downloadCount), 1)
    const retryBackup = JSON.parse(await readFile(`${directory}/retry-backup.json`, 'utf8'))
    const jsonRecord = retryBackup.storage.bookmarkTagIndex.records[exportTarget.record.bookmarkId]
    assert.ok(jsonRecord?.manualTags?.includes('qa-restored-tag'))
    assert.equal(jsonRecord?.notes, '迁移首行备注\n迁移次行备注')

    await page.click('[aria-label="其他备份操作"]')
    const retryHtml = page.waitForEvent('download')
    await page.click('[role="menuitem"][aria-label="导出 HTML 书签"]')
    await (await retryHtml).saveAs(`${directory}/retry-bookmarks.html`)
    assert.equal(await page.evaluate(() => window.__qaExportProbe.downloadCount), 2)
    const htmlText = await readFile(`${directory}/retry-bookmarks.html`, 'utf8')
    assert.match(htmlText, /TAGS="qa-restored-tag"/)
    assert.match(htmlText, /<DD>迁移首行备注&#10;迁移次行备注/)

    await page.click('[aria-label="其他备份操作"]')
    const retryMd = page.waitForEvent('download')
    await page.click('[role="menuitem"][aria-label="导出 Markdown 书签"]')
    await (await retryMd).saveAs(`${directory}/retry-bookmarks.md`)
    assert.equal(await page.evaluate(() => window.__qaExportProbe.downloadCount), 3)
    const mdText = await readFile(`${directory}/retry-bookmarks.md`, 'utf8')
    assert.match(mdText, /\`#qa-restored-tag\`/)
    assert.match(mdText, /> 笔记：迁移首行备注\n  > 迁移次行备注/)

    await page.evaluate(async record => {
      const db = await new Promise((resolve, reject) => {
        const req = indexedDB.open('curatorData', 1)
        req.onsuccess = () => resolve(req.result)
        req.onerror = () => reject(req.error)
      })
      await new Promise((resolve, reject) => {
        const tx = db.transaction('metadata', 'readwrite')
        tx.objectStore('metadata').delete('bookmarkTags')
        tx.oncomplete = resolve
        tx.onerror = () => reject(tx.error)
      })
      db.close()
      await chrome.storage.local.set({
        curatorBookmarkTagIndex: {
          version: 1,
          updatedAt: record.updatedAt || Date.now(),
          records: {
            [record.bookmarkId]: {
              ...record,
              notes: '迁移首行备注\n迁移次行备注'
            }
          }
        }
      })
    }, exportTarget.record)
    await page.click('[aria-label="其他备份操作"]')
    const orphanReconcileHtml = page.waitForEvent('download')
    await page.click('[role="menuitem"][aria-label="导出 HTML 书签"]')
    await (await orphanReconcileHtml).saveAs(`${directory}/orphan-reconcile.html`)
    const orphanHtmlText = await readFile(`${directory}/orphan-reconcile.html`, 'utf8')
    assert.match(orphanHtmlText, /TAGS="qa-restored-tag"/)
    assert.match(orphanHtmlText, /<DD>迁移首行备注&#10;迁移次行备注/)
    record('Unreadable migrated tags block HTML, Markdown and JSON exports; single retry after recovery preserves tags and multiline notes')
  } finally {
    await page.evaluate(() => { window.__qaExportProbe?.restore(); delete window.__qaExportProbe })
  }

  const resetTagStorage = async legacyEntry => page.evaluate(async legacyEntry => {
    await new Promise((resolve, reject) => {
      const req = indexedDB.deleteDatabase('curatorData')
      req.onsuccess = () => resolve()
      req.onerror = () => reject(req.error || new Error('deleteDatabase failed'))
    })
    if (legacyEntry) await chrome.storage.local.set({ curatorBookmarkTagIndex: legacyEntry })
    else await chrome.storage.local.remove('curatorBookmarkTagIndex')
  }, legacyEntry)

  await resetTagStorage(null)
  await page.click('[aria-label="其他备份操作"]')
  const emptyHtml = page.waitForEvent('download')
  await page.click('[role="menuitem"][aria-label="导出 HTML 书签"]')
  await (await emptyHtml).saveAs(`${directory}/empty-bookmarks.html`)
  assert.doesNotMatch(await readFile(`${directory}/empty-bookmarks.html`, 'utf8'), /TAGS=/)
  await page.click('[aria-label="其他备份操作"]')
  const emptyMd = page.waitForEvent('download')
  await page.click('[role="menuitem"][aria-label="导出 Markdown 书签"]')
  await (await emptyMd).saveAs(`${directory}/empty-bookmarks.md`)
  assert.doesNotMatch(await readFile(`${directory}/empty-bookmarks.md`, 'utf8'), /\`#/)
  const emptyJson = page.waitForEvent('download')
  await page.click('[aria-label="备份到文件"]')
  await (await emptyJson).saveAs(`${directory}/empty-backup.json`)
  assert.deepEqual(JSON.parse(await readFile(`${directory}/empty-backup.json`, 'utf8')).storage.bookmarkTagIndex.records, {})

  await resetTagStorage({
    version: 1,
    updatedAt: Date.now(),
    records: {
      [exportTarget.record.bookmarkId]: {
        ...exportTarget.record,
        manualTags: ['qa-legacy-copy'],
        tags: ['qa-legacy-copy'],
        notes: '旧副本首行\n旧副本次行'
      }
    }
  })
  await page.click('[aria-label="其他备份操作"]')
  const legacyHtml = page.waitForEvent('download')
  await page.click('[role="menuitem"][aria-label="导出 HTML 书签"]')
  await (await legacyHtml).saveAs(`${directory}/legacy-bookmarks.html`)
  const legacyHtmlText = await readFile(`${directory}/legacy-bookmarks.html`, 'utf8')
  assert.match(legacyHtmlText, /TAGS="qa-legacy-copy"/)
  assert.match(legacyHtmlText, /<DD>旧副本首行&#10;旧副本次行/)
  await page.click('[aria-label="其他备份操作"]')
  const legacyMd = page.waitForEvent('download')
  await page.click('[role="menuitem"][aria-label="导出 Markdown 书签"]')
  await (await legacyMd).saveAs(`${directory}/legacy-bookmarks.md`)
  const legacyMdText = await readFile(`${directory}/legacy-bookmarks.md`, 'utf8')
  assert.match(legacyMdText, /\`#qa-legacy-copy\`/)
  assert.match(legacyMdText, /> 笔记：旧副本首行\n  > 旧副本次行/)
  await page.evaluate(async record => {
    await window.__qaApi.saveManualBookmarkTags(
      { id: record.bookmarkId, title: record.title, url: record.url, path: record.path },
      ['qa-restored-tag']
    )
    await window.__qaApi.setBookmarkNotes(
      { id: record.bookmarkId, title: record.title, url: record.url, path: record.path },
      ''
    )
  }, exportTarget.record)
  record('Vacuum library and valid legacy local copy both export accurate tags and multiline notes')
  return { checks, screenshots }
}
