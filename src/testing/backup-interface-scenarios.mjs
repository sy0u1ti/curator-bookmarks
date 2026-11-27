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
    for (let index = reasons.length - 1; index >= 0; index -= 1) {
      await window.__qaApi.createAutoBackupBeforeDangerousOperation({
        kind: 'restore', source: 'options', reason: reasons[index], now: Date.now() - index * 86400000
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

  const longEmptyRecycleFile = 'curator-backup-very-long-filename-2026-11-27-for-narrow-viewport-wrapping-and-replace-clarity-check.json'
  const longEmptyRecyclePath = `${directory}/${longEmptyRecycleFile}`
  const withNotesPath = `${directory}/curator-backup-with-newtab-notes-2026-11-27.json`
  const baseBackupPayload = {
    app: 'curator-bookmarks',
    kind: 'full-backup',
    schemaVersion: 1,
    exportedAt: '2026-11-27T00:00:00.000Z',
    extensionVersion: '1.6.1',
    manifestVersion: 3,
    source: 'manual',
    chromeBookmarks: { exportedAt: '2026-11-27T00:00:00.000Z', tree: [] },
    storage: {
      bookmarkTagIndex: { version: 1, updatedAt: 100, records: {} },
      recycleBin: [],
      ignoreRules: { bookmarks: [], domains: [], folders: [] },
      redirectCache: null,
      newTab: { backgroundSettings: { type: 'color', value: '#111111' } },
      preferences: {},
      popupPreferences: null,
      aiRejectedSuggestions: [],
      aiProviderSettings: { apiKeyRedacted: true }
    }
  }
  await writeFile(longEmptyRecyclePath, JSON.stringify(baseBackupPayload), 'utf8')
  await writeFile(withNotesPath, JSON.stringify({
    ...baseBackupPayload,
    storage: {
      ...baseBackupPayload.storage,
      newTab: {
        backgroundSettings: { type: 'color', value: '#111111' },
        notes: { content: '备份里的便签内容', updatedAt: 200 }
      }
    }
  }), 'utf8')

  const previousLocalBackupFixtures = await page.evaluate(async () => {
    const keys = ['curatorBookmarkRecycleBin', 'curatorBookmarkNewTabNotes']
    const prev = await chrome.storage.local.get(keys)
    await chrome.storage.local.set({
      curatorBookmarkRecycleBin: [
        { recycleId: 'qa-rec-1', title: 'QA Deleted 1', url: 'https://qa-deleted.invalid/1', deletedAt: Date.now() - 2000 },
        { recycleId: 'qa-rec-2', title: 'QA Deleted 2', url: 'https://qa-deleted.invalid/2', deletedAt: Date.now() - 1000 }
      ],
      curatorBookmarkNewTabNotes: { content: 'QA 本地便签', updatedAt: Date.now() }
    })
    return prev
  })
  try {
    for (const width of [1440, 768, 390]) {
      await page.cdp('Emulation.setDeviceMetricsOverride', { width, height: 1000, deviceScaleFactor: 1, mobile: false })
      await page.setInputFiles('[aria-label="导入完整备份文件"]', [longEmptyRecyclePath])
      await page.waitForSelector('#backup-preview-title')
      await page.waitForFunction(name => document.querySelector('#backup-preview-source')?.textContent.includes(name), longEmptyRecycleFile)

      const previewAudit = await page.evaluate(() => {
        const panel = document.querySelector('#backup-preview-title').closest('[role="dialog"]')
        const box = panel.getBoundingClientRect()
        const impact = panel.querySelector('[aria-label="完整恢复影响范围"]')
        const impactLines = impact ? [...impact.querySelectorAll('p')].map(p => p.textContent?.trim() || '') : []
        const warningText = panel.querySelector('[aria-label="恢复提示"]')?.textContent || ''
        const primaryBtn = panel.querySelector('[aria-label="从备份预览恢复全部可安全恢复的数据"]')?.getBoundingClientRect()
        const partialBtn = panel.querySelector('[aria-label="部分恢复"]')?.getBoundingClientRect()
        return {
          inViewport: box.left >= 0 && box.right <= innerWidth + 0.5 && box.bottom <= innerHeight + 0.5,
          panelOverflow: panel.scrollWidth > panel.clientWidth + 1,
          docOverflow: document.documentElement.scrollWidth > innerWidth + 1,
          impactLines,
          warningText,
          buttonsReadable: Boolean(primaryBtn && partialBtn && primaryBtn.width > 40 && partialBtn.width > 40 && primaryBtn.right <= box.right + 1)
        }
      })
      assert.equal(previewAudit.inViewport, true, `${width}px preview inViewport: ${JSON.stringify(previewAudit)}`)
      assert.equal(previewAudit.panelOverflow, false, `${width}px preview panelOverflow`)
      assert.equal(previewAudit.docOverflow, false, `${width}px preview docOverflow`)
      assert.equal(previewAudit.buttonsReadable, true, `${width}px preview buttonsReadable`)
      assert.equal(previewAudit.impactLines.length, 2, `${width}px preview two-line summary`)
      assert.match(previewAudit.impactLines[0], /会替换：.*回收站（备份为空，将清空当前 2 条）/)
      assert.match(previewAudit.impactLines[1], /会保留：.*现有 Chrome 书签树/)
      assert.match(previewAudit.warningText, /空回收站清空本地现有的 2 条回收站记录/)

      const inspectConfirmAndCancel = async (openAction) => {
        await openAction()
        await page.waitForSelector('#confirm-modal-title')
        const modal = await page.evaluate(() => {
          const panel = document.querySelector('#confirm-modal-title').closest('[role="dialog"]')
          const box = panel.getBoundingClientRect()
          const copy = document.querySelector('#confirm-modal-copy')
          const lines = [...copy.querySelectorAll('p')].map(p => p.textContent?.trim() || '')
          const buttons = [...panel.querySelectorAll('button')].map(b => {
            const r = b.getBoundingClientRect()
            return { text: b.textContent?.trim() || '', inPanel: r.left >= box.left - 1 && r.right <= box.right + 1 && r.width > 30 && r.height >= 32 }
          })
          return {
            lines,
            inViewport: box.left >= 0 && box.right <= innerWidth + 0.5 && box.bottom <= innerHeight + 0.5,
            panelOverflow: panel.scrollWidth > panel.clientWidth + 1,
            docOverflow: document.documentElement.scrollWidth > innerWidth + 1,
            activeText: document.activeElement?.textContent?.trim() || '',
            buttons
          }
        })
        assert.equal(modal.inViewport, true, `${width}px confirm inViewport`)
        assert.equal(modal.panelOverflow, false, `${width}px confirm panelOverflow`)
        assert.equal(modal.docOverflow, false, `${width}px confirm docOverflow`)
        assert.equal(modal.activeText, '取消', `${width}px confirm initial focus on 取消`)
        assert.ok(modal.buttons.length >= 2 && modal.buttons.every(b => b.inPanel), `${width}px confirm buttons readable`)
        assert.equal(modal.lines.length, 2, `${width}px confirm two-line layout`)
        await page.keyboard.press('Escape')
        await page.waitForSelector('#confirm-modal-title', { state: 'hidden' })
        return modal.lines
      }

      const openPartialMenuAndClick = async (itemLabel) => {
        await page.waitForFunction(() => {
          const trigger = document.querySelector('[aria-label="部分恢复"]')
          const confirmDlg = document.querySelector('#confirm-modal-title')?.closest('[role="dialog"]')
          return Boolean(trigger) && (!confirmDlg || confirmDlg.hasAttribute('data-closed') || confirmDlg.hasAttribute('hidden'))
        }, undefined, { timeout: 5000 })
        await page.click('[aria-label="部分恢复"]')
        await page.waitForSelector('[role="menu"][aria-label="部分恢复"]')
        await page.click(`[role="menuitem"][aria-label="${itemLabel}"]`)
      }

      const fullLines = await inspectConfirmAndCancel(() => page.click('[aria-label="从备份预览恢复全部可安全恢复的数据"]'))
      assert.match(fullLines[0], /^会替换：.*回收站（备份为空，将清空当前 2 条）/)
      assert.match(fullLines[1], /^会保留：.*现有 Chrome 书签树/)

      const bookmarksLines = await inspectConfirmAndCancel(() => openPartialMenuAndClick('书签与标签'))
      assert.match(bookmarksLines[0], /^会替换：/)
      assert.match(bookmarksLines[1], /^会保留：.*回收站、忽略规则与其他清理记录/)

      const newTabNoNotesLines = await inspectConfirmAndCancel(() => openPartialMenuAndClick('仅新标签页设置'))
      assert.match(newTabNoNotesLines[0], /^会替换：.*新标签页外观与布局/)
      assert.doesNotMatch(newTabNoNotesLines[0], /便签|订阅|提醒|稍后读/)
      assert.match(newTabNoNotesLines[1], /^会保留：.*本备份未包含的新标签页项/)

      const afterCancelState = await page.evaluate(async () => {
        const stored = await chrome.storage.local.get(['curatorBookmarkRecycleBin', 'curatorBookmarkNewTabNotes'])
        return {
          recycleCount: Array.isArray(stored.curatorBookmarkRecycleBin) ? stored.curatorBookmarkRecycleBin.length : 0,
          notesContent: stored.curatorBookmarkNewTabNotes?.content || '',
          recoveryRows: document.querySelectorAll('#settings-recovery-points ol li').length
        }
      })
      assert.equal(afterCancelState.recycleCount, 2, 'cancelling restore must perform zero writes to recycle bin')
      assert.equal(afterCancelState.notesContent, 'QA 本地便签', 'cancelling restore must preserve local notes')
      assert.equal(afterCancelState.recoveryRows, 5, 'cancelling restore must not create auto backups')

      await page.keyboard.press('Escape')
      await page.waitForSelector('#backup-preview-title', { state: 'hidden' })

      await page.setInputFiles('[aria-label="导入完整备份文件"]', [withNotesPath])
      await page.waitForSelector('#backup-preview-title')
      const newTabWithNotesLines = await inspectConfirmAndCancel(() => openPartialMenuAndClick('仅新标签页设置'))
      assert.match(newTabWithNotesLines[0], /^会替换：.*新标签页外观与布局.*便签/)
      assert.doesNotMatch(newTabWithNotesLines[0], /订阅|提醒|稍后读/)
      await page.keyboard.press('Escape')
      await page.waitForSelector('#backup-preview-title', { state: 'hidden' })

      const shieldBackupPath = `${directory}/curator-backup-privacy-shield-close.json`
      await writeFile(shieldBackupPath, JSON.stringify({
        ...baseBackupPayload,
        storage: {
          ...baseBackupPayload.storage,
          newTab: {
            privacyMode: false,
            folderSettings: { selectedFolderIds: [] },
            frequentSitesPrefs: { hiddenHosts: ['new.example'] }
          }
        }
      }), 'utf8')
      const prevShield = await page.evaluate(async () => {
        const keys = ['curatorBookmarkNewTabPrivacyMode', 'curatorBookmarkNewTabFolderSettings', 'curatorBookmarkNewTabFrequentSitesPrefs']
        const prev = await chrome.storage.local.get(keys)
        await chrome.storage.local.set({
          curatorBookmarkNewTabPrivacyMode: true,
          curatorBookmarkNewTabFolderSettings: { selectedFolderIds: ['1'] },
          curatorBookmarkNewTabFrequentSitesPrefs: { viewMode: 'top', hiddenHosts: ['old.example'] }
        })
        return prev
      })
      try {
        await page.setInputFiles('[aria-label="导入完整备份文件"]', [shieldBackupPath])
        await page.waitForSelector('#backup-preview-title')
        const shieldWarning = await page.evaluate(() => document.querySelector('#backup-preview-title')?.closest('[role="dialog"]')?.querySelector('[aria-label="恢复提示"]')?.textContent || '')
        assert.match(shieldWarning, /关闭当前已开启的演示隐私护盾/)
        const shieldNewTabLines = await inspectConfirmAndCancel(() => openPartialMenuAndClick('仅新标签页设置'))
        assert.doesNotMatch(shieldNewTabLines[0], /新标签页外观与布局/)
        assert.match(shieldNewTabLines[0], /演示隐私护盾（将关闭当前护盾）/)
        assert.match(shieldNewTabLines[0], /书签来源文件夹（备份为空，将清空当前 1 个）/)
        assert.match(shieldNewTabLines[0], /常访站隐藏列表/)
        assert.equal(await page.evaluate(async () => (await chrome.storage.local.get('curatorBookmarkNewTabPrivacyMode')).curatorBookmarkNewTabPrivacyMode), true)
        await page.keyboard.press('Escape')
        await page.waitForSelector('#backup-preview-title', { state: 'hidden' })
      } finally {
        await page.evaluate(async prev => {
          const toSet = {}, toRemove = []
          for (const key of ['curatorBookmarkNewTabPrivacyMode', 'curatorBookmarkNewTabFolderSettings', 'curatorBookmarkNewTabFrequentSitesPrefs']) {
            if (Object.prototype.hasOwnProperty.call(prev, key)) toSet[key] = prev[key]
            else toRemove.push(key)
          }
          if (Object.keys(toSet).length) await chrome.storage.local.set(toSet)
          if (toRemove.length) await chrome.storage.local.remove(toRemove)
        }, prevShield)
      }
      record(`${width}px: restore preview and confirmation disclose exact replace/preserve scope with long filename and cancel safety`)
    }
  } finally {
    await page.evaluate(async prev => {
      const toSet = {}
      const toRemove = []
      for (const key of ['curatorBookmarkRecycleBin', 'curatorBookmarkNewTabNotes']) {
        if (Object.prototype.hasOwnProperty.call(prev, key)) toSet[key] = prev[key]
        else toRemove.push(key)
      }
      if (Object.keys(toSet).length) await chrome.storage.local.set(toSet)
      if (toRemove.length) await chrome.storage.local.remove(toRemove)
    }, previousLocalBackupFixtures)
    await page.cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false })
  }

  // R4-4: External bookmark file import recovery point & batched backfill failure/retry
  const r44Fixture = await page.evaluate(async () => {
    const folder = await chrome.bookmarks.create({ parentId: '1', title: 'QA R4-4 External Import' })
    const dupNoop = await chrome.bookmarks.create({ parentId: folder.id, title: 'R4-4 Noop', url: 'https://qa-r4-4.invalid/noop' })
    const dupFill = await chrome.bookmarks.create({ parentId: folder.id, title: 'R4-4 Fill', url: 'https://qa-r4-4.invalid/fill' })
    const dupMixed = await chrome.bookmarks.create({ parentId: folder.id, title: 'R4-4 Mixed Existing', url: 'https://qa-r4-4.invalid/mixed-existing' })
    const batchBookmarks = []
    for (let i = 1; i <= 101; i += 1) {
      const bm = await chrome.bookmarks.create({
        parentId: folder.id,
        title: `Batch Item ${i}`,
        url: `https://qa-r4-4-batch.invalid/item-${i}`
      })
      batchBookmarks.push({ id: bm.id, url: bm.url, title: bm.title })
    }
    await window.__qaApi.saveManualBookmarkTags(
      { id: dupNoop.id, title: dupNoop.title, url: dupNoop.url, path: 'Bookmarks Bar / QA R4-4 External Import' },
      ['existing-tag']
    )
    await window.__qaApi.setBookmarkNotes(
      { id: dupNoop.id, title: dupNoop.title, url: dupNoop.url, path: 'Bookmarks Bar / QA R4-4 External Import' },
      'existing-note'
    )
    return { folderId: folder.id, dupNoopId: dupNoop.id, dupFillId: dupFill.id, dupMixedId: dupMixed.id, batchBookmarks }
  })

  await page.evaluate(() => {
    const origTx = IDBDatabase.prototype.transaction
    const origPut = IDBObjectStore.prototype.put
    const origSet = chrome.storage.local.set.bind(chrome.storage.local)
    const origCreate = chrome.bookmarks.create.bind(chrome.bookmarks)
    const origWarn = console.warn.bind(console)
    window.__qaR44 = {
      bookmarkCreates: 0,
      tagWriteBatches: 0,
      autoBackupWrites: 0,
      failAutoBackup: false,
      failNthTagWrite: 0,
      failNextTagLocalFallback: false,
      failBookmarkUrl: '',
      warnings: [],
      reset() {
        this.bookmarkCreates = 0
        this.tagWriteBatches = 0
        this.autoBackupWrites = 0
        this.failAutoBackup = false
        this.failNthTagWrite = 0
        this.failNextTagLocalFallback = false
        this.failBookmarkUrl = ''
        this.warnings = []
      },
      restore() {
        IDBDatabase.prototype.transaction = origTx
        IDBObjectStore.prototype.put = origPut
        chrome.storage.local.set = origSet
        chrome.bookmarks.create = origCreate
        console.warn = origWarn
      }
    }
    IDBDatabase.prototype.transaction = function(storeNames, mode, ...rest) {
      const names = Array.isArray(storeNames) ? storeNames : [storeNames]
      if (mode === 'readwrite' && names.includes('autoBackups') && window.__qaR44.failAutoBackup) {
        throw new DOMException('simulated auto-backup storage failure', 'QuotaExceededError')
      }
      if (mode === 'readwrite' && this.name === 'curatorData' && names.includes('bookmarkTags')) {
        window.__qaR44.tagWriteBatches += 1
        if (window.__qaR44.failNthTagWrite > 0 && window.__qaR44.tagWriteBatches === window.__qaR44.failNthTagWrite) {
          window.__qaR44.failNextTagLocalFallback = true
          throw new DOMException('simulated batch 2 IDB write failure', 'QuotaExceededError')
        }
      }
      return origTx.call(this, storeNames, mode, ...rest)
    }
    IDBObjectStore.prototype.put = function(...args) {
      if (this.name === 'autoBackups') {
        window.__qaR44.autoBackupWrites += 1
      }
      return origPut.apply(this, args)
    }
    chrome.storage.local.set = (payload, callback) => {
      if (payload && Object.prototype.hasOwnProperty.call(payload, 'curatorBookmarkTagIndex') && window.__qaR44.failNextTagLocalFallback) {
        window.__qaR44.failNextTagLocalFallback = false
        throw new Error('QUOTA_BYTES simulated batch 2 fallback failure')
      }
      return origSet(payload, callback)
    }
    chrome.bookmarks.create = (details, ...rest) => {
      if (details && window.__qaR44.failBookmarkUrl && details.url === window.__qaR44.failBookmarkUrl) {
        throw new Error('simulated bookmark create failure')
      }
      window.__qaR44.bookmarkCreates += 1
      return origCreate(details, ...rest)
    }
    console.warn = (...args) => {
      window.__qaR44.warnings.push(args.map(v => typeof v === 'string' ? v : JSON.stringify(v)).join(' '))
      return origWarn(...args)
    }
  })

  const waitForExternalImportStatus = async (expectedSubstring) => {
    await page.waitForFunction((needle) => {
      const status = document.querySelector('#backup-action-status')?.textContent || ''
      const busy = document.querySelector('[aria-label="备份到文件"]')?.hasAttribute('disabled')
      return !busy && status.includes(needle)
    }, expectedSubstring, { timeout: 20000 })
    return page.evaluate(() => document.querySelector('#backup-action-status')?.textContent || '')
  }

  try {
    const noopCsvPath = `${directory}/r4-4-noop.csv`
    await writeFile(noopCsvPath, [
      'Title,URL,Tags,Note',
      'R4-4 Noop,https://qa-r4-4.invalid/noop,ignored-tag,ignored-note'
    ].join('\n'), 'utf8')
    await page.evaluate(() => window.__qaR44.reset())
    await page.setInputFiles('[aria-label="导入外部书签文件"]', [noopCsvPath])
    await waitForExternalImportStatus('全部书签已存在，已跳过 1 条重复链接')
    const noopState = await page.evaluate(async (id) => ({
      counts: {
        bookmarks: window.__qaR44.bookmarkCreates,
        tagWrites: window.__qaR44.tagWriteBatches,
        backups: window.__qaR44.autoBackupWrites
      },
      record: (await window.__qaApi.loadBookmarkTagIndex()).records[id]
    }), r44Fixture.dupNoopId)
    assert.deepEqual(noopState.counts, { bookmarks: 0, tagWrites: 0, backups: 0 })
    assert.deepEqual(noopState.record?.manualTags, ['existing-tag'])
    assert.equal(noopState.record?.notes, 'existing-note')

    const fillHtmlPath = `${directory}/r4-4-fill.html`
    await writeFile(fillHtmlPath, [
      '<!DOCTYPE NETSCAPE-Bookmark-file-1>',
      '<DL><p>',
      '<DT><A HREF="https://qa-r4-4.invalid/fill" TAGS="r44-filled-tag">R4-4 Fill</A>',
      '<DD>r44-filled-note',
      '</DL><p>'
    ].join('\n'), 'utf8')
    await page.evaluate(() => {
      window.__qaR44.reset()
      window.__qaR44.failAutoBackup = true
    })
    await page.setInputFiles('[aria-label="导入外部书签文件"]', [fillHtmlPath])
    const backupFailText = await waitForExternalImportStatus('自动备份失败')
    assert.match(backupFailText, /自动备份失败/)
    const backupFailState = await page.evaluate(async (id) => ({
      bookmarks: window.__qaR44.bookmarkCreates,
      tagWrites: window.__qaR44.tagWriteBatches,
      backups: window.__qaR44.autoBackupWrites,
      record: (await window.__qaApi.loadBookmarkTagIndex()).records[id] || null
    }), r44Fixture.dupFillId)
    assert.equal(backupFailState.bookmarks, 0)
    assert.equal(backupFailState.tagWrites, 0)
    assert.equal(backupFailState.backups, 0)
    assert.equal(backupFailState.record, null)

    await page.evaluate(() => window.__qaR44.reset())
    await page.setInputFiles('[aria-label="导入外部书签文件"]', [fillHtmlPath])
    await waitForExternalImportStatus('已补全 1 条标签/笔记')
    const fillOkState = await page.evaluate(async (id) => ({
      bookmarks: window.__qaR44.bookmarkCreates,
      backups: window.__qaR44.autoBackupWrites,
      record: (await window.__qaApi.loadBookmarkTagIndex()).records[id]
    }), r44Fixture.dupFillId)
    assert.equal(fillOkState.bookmarks, 0)
    assert.equal(fillOkState.backups, 1)
    assert.deepEqual(fillOkState.record?.manualTags, ['r44-filled-tag'])
    assert.equal(fillOkState.record?.notes, 'r44-filled-note')

    const batchCsvPath = `${directory}/r4-4-batch101.csv`
    const batchLines = ['Title,URL,Tags,Note']
    for (let i = 1; i <= 101; i += 1) {
      batchLines.push(`Batch Item ${i},https://qa-r4-4-batch.invalid/item-${i},btag-${i},bnote-${i}`)
    }
    await writeFile(batchCsvPath, batchLines.join('\n'), 'utf8')
    await page.evaluate(() => {
      window.__qaR44.reset()
      window.__qaR44.failNthTagWrite = 2
    })
    await page.setInputFiles('[aria-label="导入外部书签文件"]', [batchCsvPath])
    const batchFailText = await waitForExternalImportStatus('已补全 100 条已有书签的标签/笔记')
    assert.match(batchFailText, /重试/)
    const batchFailState = await page.evaluate(async (items) => {
      const idx = await window.__qaApi.loadBookmarkTagIndex()
      const filledCount = items.filter((it) => Boolean(idx.records[it.id]?.notes)).length
      return {
        bookmarks: window.__qaR44.bookmarkCreates,
        backups: window.__qaR44.autoBackupWrites,
        filledCount,
        lastRecord: idx.records[items[100].id] || null,
        warnings: [...window.__qaR44.warnings]
      }
    }, r44Fixture.batchBookmarks)
    assert.equal(batchFailState.bookmarks, 0)
    assert.equal(batchFailState.backups, 1)
    assert.equal(batchFailState.filledCount, 100)
    assert.equal(batchFailState.lastRecord, null)
    assert.ok(batchFailState.warnings.some((line) => line.includes('[Curator] 外部书签导入失败') && line.includes('"backfilledMetadataCount":100')))

    await page.evaluate(() => window.__qaR44.reset())
    await page.setInputFiles('[aria-label="导入外部书签文件"]', [batchCsvPath])
    await waitForExternalImportStatus('已补全 1 条标签/笔记')
    const batchRetryState = await page.evaluate(async (items) => {
      const idx = await window.__qaApi.loadBookmarkTagIndex()
      return {
        bookmarks: window.__qaR44.bookmarkCreates,
        tagWriteBatches: window.__qaR44.tagWriteBatches,
        backups: window.__qaR44.autoBackupWrites,
        lastRecord: idx.records[items[100].id]
      }
    }, r44Fixture.batchBookmarks)
    assert.equal(batchRetryState.bookmarks, 0)
    assert.equal(batchRetryState.tagWriteBatches, 1)
    assert.equal(batchRetryState.backups, 1)
    assert.equal(batchRetryState.lastRecord?.notes, 'bnote-101')

    const mixedMdPath = `${directory}/r4-4-mixed.md`
    await writeFile(mixedMdPath, [
      '# Mixed Import',
      '- [R4-4 Mixed Existing](https://qa-r4-4.invalid/mixed-existing) `#mixed-old`',
      '  > 笔记：old-mixed-note',
      '- [R4-4 Mixed New](https://qa-r4-4.invalid/mixed-new) `#mixed-new`',
      '  > 笔记：new-mixed-note'
    ].join('\n'), 'utf8')
    await page.evaluate(() => window.__qaR44.reset())
    await page.setInputFiles('[aria-label="导入外部书签文件"]', [mixedMdPath])
    await waitForExternalImportStatus('另补全 1 条已有书签的标签/笔记')
    const mixedState = await page.evaluate(async (existingId) => {
      const idx = await window.__qaApi.loadBookmarkTagIndex()
      const newRec = Object.values(idx.records).find((r) => r.url === 'https://qa-r4-4.invalid/mixed-new') || null
      return {
        backups: window.__qaR44.autoBackupWrites,
        existingRecord: idx.records[existingId],
        newRecord: newRec
      }
    }, r44Fixture.dupMixedId)
    assert.equal(mixedState.backups, 1)
    assert.equal(mixedState.existingRecord?.notes, 'old-mixed-note')
    assert.equal(mixedState.newRecord?.notes, 'new-mixed-note')
    record('External import protects backfill-only and mixed imports with one recovery point, zero-writes no-ops, and retries 101-item batch 2 cleanly')
    // 6. Note-only CSV backfill -> open newly created recovery point in UI -> restore back to empty pre-import state
    const noteOnlyBm = await page.evaluate(async (folderId) => {
      const bm = await chrome.bookmarks.create({ parentId: folderId, title: 'R4-4 Note Only', url: 'https://qa-r4-4.invalid/note-only' })
      return { id: bm.id, url: bm.url }
    }, r44Fixture.folderId)
    const noteOnlyCsvPath = `${directory}/r4-4-note-only.csv`
    await writeFile(noteOnlyCsvPath, ['Title,URL,Tags,Note', 'R4-4 Note Only,https://qa-r4-4.invalid/note-only,,r44-note-only-body'].join('\n'), 'utf8')
    await page.evaluate(() => window.__qaR44.reset())
    await page.setInputFiles('[aria-label="导入外部书签文件"]', [noteOnlyCsvPath])
    await waitForExternalImportStatus('已补全 1 条标签/笔记')
    const afterNoteImport = await page.evaluate(async (id) => (await window.__qaApi.loadBookmarkTagIndex()).records[id] || null, noteOnlyBm.id)
    assert.equal(afterNoteImport?.notes, 'r44-note-only-body')
    assert.equal(afterNoteImport?.manualTags, undefined)
    await page.waitForFunction(() => document.querySelector('#settings-recovery-points ol li button')?.getAttribute('aria-label')?.includes('外部书签补全 1 条标签/笔记'), undefined, { timeout: 10000 })
    await page.click('#settings-recovery-points ol li button >> nth=0')
    await page.waitForSelector('#backup-preview-title')
    const notePointPreviewText = await page.evaluate(() => document.querySelector('#backup-restore-preview')?.textContent || '')
    assert.match(notePointPreviewText, /清除 1 条本地标签\/笔记记录|清除当前 1 条范围内无备份记录的本地标签\/笔记/)
    await page.click('[aria-label="部分恢复"]')
    await page.waitForSelector('[role="menu"][aria-label="部分恢复"]')
    await page.click('[role="menuitem"][aria-label="仅标签数据"]')
    await page.waitForSelector('#confirm-modal-title')
    await page.click('[role="dialog"][aria-labelledby="confirm-modal-title"] button:has-text("只恢复标签数据")')
    await page.waitForFunction(() => document.querySelector('#backup-preview-title')?.closest('[role="dialog"]')
      ?.querySelector('.curator-dialog-footer [role="status"]')?.textContent.includes('恢复完成'), undefined, { timeout: 20000 })
    const afterNoteRestore = await page.evaluate(async (id) => (await window.__qaApi.loadBookmarkTagIndex()).records[id] || null, noteOnlyBm.id)
    assert.equal(afterNoteRestore, null)
    await page.click('[role="dialog"][aria-labelledby="backup-preview-title"] button:has-text("完成")')
    await page.waitForSelector('#backup-preview-title', { state: 'hidden' })
    // 7. First-bookmark failure with Folder=QA-A/QA-B cleans up empty folders, discards unused staged backup, and shows retry guidance
    const folderFailCsvPath = `${directory}/r4-4-folder-fail.csv`
    await writeFile(folderFailCsvPath, ['Title,URL,Folder,Tags,Note', 'Fail First,https://qa-r4-4.invalid/folder-fail,QA-A / QA-B,tag1,note1'].join('\n'), 'utf8')
    const backupIdsBeforeFolderFail = await page.evaluate(async () => {
      window.__qaR44.reset()
      window.__qaR44.failBookmarkUrl = 'https://qa-r4-4.invalid/folder-fail'
      const stored = await chrome.storage.local.get('curatorBookmarkAutoBackupIndex')
      return (stored.curatorBookmarkAutoBackupIndex || []).map((e) => e.backupId)
    })
    await page.setInputFiles('[aria-label="导入外部书签文件"]', [folderFailCsvPath])
    const folderFailText = await waitForExternalImportStatus('未写入任何书签或标签/笔记')
    assert.match(folderFailText, /请重新选择同一文件重试/)
    const folderFailAfter = await page.evaluate(async () => {
      const stored = await chrome.storage.local.get('curatorBookmarkAutoBackupIndex')
      const tree = await chrome.bookmarks.getTree()
      let foundEmptyQa = false
      const walk = (nodes) => {
        for (const n of nodes || []) {
          if (!n.url && (n.title === 'QA-A' || n.title === 'QA-B')) foundEmptyQa = true
          if (n.children) walk(n.children)
        }
      }
      walk(tree)
      return { backupIds: (stored.curatorBookmarkAutoBackupIndex || []).map((e) => e.backupId), foundEmptyQa }
    })
    assert.equal(folderFailAfter.foundEmptyQa, false)
    assert.deepEqual(folderFailAfter.backupIds, backupIdsBeforeFolderFail)
    record('Note-only recovery point previews/restores cleanly and first-bookmark folder failure cleans up empty folders & staged backup')
    // 8. Concurrent tag write during suspended onRefreshCatalog never regresses Options tagIndex count
    const raceSetup = await page.evaluate(async (folderId) => {
      const bmA = await chrome.bookmarks.create({ parentId: folderId, title: 'R4-4 Race A', url: 'https://qa-r4-4.invalid/race-a' })
      const bmB = await chrome.bookmarks.create({ parentId: folderId, title: 'R4-4 Race B', url: 'https://qa-r4-4.invalid/race-b' })
      const beforeCount = Object.keys((await window.__qaApi.loadBookmarkTagIndex()).records).length
      window.__qaR44.reset()
      const origGetTree = chrome.bookmarks.getTree.bind(chrome.bookmarks)
      let pausedRefresh = false
      let releaseRefresh = null
      const refreshGate = new Promise((resolve) => { releaseRefresh = resolve })
      window.__qaR44Race = {
        paused: false,
        release() { releaseRefresh?.() },
        restore() { chrome.bookmarks.getTree = origGetTree }
      }
      chrome.bookmarks.getTree = (cb) => {
        const run = async () => {
          if (!pausedRefresh && window.__qaR44.tagWriteBatches > 0) {
            pausedRefresh = true
            window.__qaR44Race.paused = true
            await refreshGate
          }
          return await origGetTree()
        }
        if (typeof cb === 'function') {
          void run().then((res) => cb(res))
          return
        }
        return run()
      }
      return { bmA: { id: bmA.id, url: bmA.url, title: bmA.title }, bmB: { id: bmB.id, url: bmB.url, title: bmB.title }, beforeCount }
    }, r44Fixture.folderId)
    const raceCsvPath = `${directory}/r4-4-race-a.csv`
    await writeFile(raceCsvPath, ['Title,URL,Tags,Note', 'R4-4 Race A,https://qa-r4-4.invalid/race-a,,r44-race-a-note'].join('\n'), 'utf8')
    try {
      await page.setInputFiles('[aria-label="导入外部书签文件"]', [raceCsvPath])
      await page.waitForFunction(() => Boolean(window.__qaR44Race?.paused), undefined, { timeout: 10000 })
      await page.evaluate(async (bmB) => {
        await window.__qaApi.setBookmarkNotes({ id: bmB.id, url: bmB.url, title: bmB.title, path: 'QA Bookmarks Bar / QA R4-4 External Import' }, 'r44-race-b-note')
      }, raceSetup.bmB)
      await page.evaluate(() => new Promise((r) => setTimeout(r, 260)))
      await page.evaluate(() => window.__qaR44Race.release())
      await waitForExternalImportStatus('已补全 1 条标签/笔记')
      await page.click('[aria-label="其他备份操作"]')
      await page.waitForSelector('[role="menu"][aria-label="其他备份操作"]')
      await page.click('[role="menuitem"][aria-label="清空标签数据"]')
      await page.waitForSelector('#confirm-modal-title')
      const clearTitle = await page.evaluate(() => document.querySelector('#confirm-modal-title')?.textContent?.trim() || '')
      assert.equal(clearTitle, `清空 ${raceSetup.beforeCount + 2} 条标签数据？`)
      await page.keyboard.press('Escape')
      await page.waitForSelector('#confirm-modal-title', { state: 'hidden' })
      record('Concurrent tag write during suspended import catalog refresh preserves latest Options tagIndex count')
    } finally {
      await page.evaluate(() => {
        window.__qaR44Race?.release?.()
        window.__qaR44Race?.restore?.()
        delete window.__qaR44Race
      })
    }
  } finally {
    await page.evaluate(async (folderId) => {
      window.__qaR44?.restore?.()
      delete window.__qaR44
      await chrome.bookmarks.removeTree(folderId).catch(() => {})
      const tree = await chrome.bookmarks.getTree()
      const removeImportFolders = async (nodes) => {
        for (const node of nodes || []) {
          if (!node.url && typeof node.title === 'string' && node.title.startsWith('外部导入 ')) {
            await chrome.bookmarks.removeTree(node.id).catch(() => {})
          } else if (node.children) {
            await removeImportFolders(node.children)
          }
        }
      }
      await removeImportFolders(tree)
    }, r44Fixture.folderId)
  }

  return { checks, screenshots }
}
