import assert from 'node:assert/strict'
import { test } from 'node:test'
import { startLocalOutboundBlockingProxy } from '../../scripts/verify-real-run.mjs'
import { formatError, withIsolatedOptionsSession } from './external-import-preview-browser-harness.mjs'

function formatTodayFolderTitle() {
  const now = new Date()
  const y = now.getFullYear()
  const m = String(now.getMonth() + 1).padStart(2, '0')
  const d = String(now.getDate()).padStart(2, '0')
  return `外部导入 ${y}-${m}-${d}`
}

async function readFullStateSnapshot(page) {
  return page.evaluate(async () => {
    const tree = await chrome.bookmarks.getTree()
    const bookmarks = []
    const foldersById = {}
    const canonicalize = (nodes) => nodes.map((node) => ({
      id: node.id,
      parentId: node.parentId ?? null,
      title: node.title ?? '',
      url: typeof node.url === 'string' ? node.url : null,
      children: Array.isArray(node.children) ? canonicalize(node.children) : null
    }))
    const walk = (nodes) => {
      for (const node of nodes) {
        if (typeof node.url === 'string') {
          bookmarks.push({ id: node.id, parentId: node.parentId, title: node.title, url: node.url })
        } else {
          foldersById[node.id] = {
            id: node.id,
            parentId: node.parentId,
            title: node.title,
            children: (node.children || []).map((child) => ({
              id: child.id,
              title: child.title,
              url: child.url,
              childUrls: (child.children || []).filter((g) => typeof g.url === 'string').map((g) => g.url)
            }))
          }
          if (node.children?.length) walk(node.children)
        }
      }
    }
    walk(tree)
    const storage = await chrome.storage.local.get(['curatorBookmarkAutoBackupIndex', 'curatorBookmarkTagIndex'])
    const rawAutoBackupIndex = Array.isArray(storage.curatorBookmarkAutoBackupIndex)
      ? storage.curatorBookmarkAutoBackupIndex
      : []
    const committedAutoBackups = rawAutoBackupIndex.filter(
      (entry) => entry && entry.staged !== true && entry.settlement !== 'discard'
    )
    return {
      totalBookmarks: bookmarks.length,
      bookmarks,
      foldersById,
      canonicalTree: canonicalize(tree),
      rawAutoBackupIndex,
      committedAutoBackups,
      tagIndex: storage.curatorBookmarkTagIndex ?? null
    }
  })
}

async function installObservableWriteGate(page) {
  await page.evaluate(() => {
    const origCreate = chrome.bookmarks.create.bind(chrome.bookmarks)
    let gated = false
    let released = false
    let folderCreateCount = 0
    let releaseGate = null
    let markStarted = null
    const startedPromise = new Promise((resolve) => { markStarted = resolve })
    const gatePromise = new Promise((resolve) => { releaseGate = resolve })
    window.__t10bGate = {
      waitForStarted: (timeoutMs) => Promise.race([
        startedPromise.then(() => ({ started: true })),
        new Promise((_, reject) => {
          setTimeout(() => {
            reject(new Error(`Write gate timed out after ${timeoutMs}ms: chrome.bookmarks.create was not triggered`))
          }, timeoutMs)
        })
      ]),
      releaseAndRestore: () => {
        if (!released) {
          released = true
          releaseGate?.()
        }
        chrome.bookmarks.create = origCreate
        return folderCreateCount
      }
    }
    chrome.bookmarks.create = (details, callback) => {
      if (!details?.url) folderCreateCount += 1
      if (!gated) {
        gated = true
        markStarted?.()
        gatePromise.then(() => origCreate(details, callback))
        return undefined
      }
      return origCreate(details, callback)
    }
  })
  return {
    async waitForStarted(timeoutMs = 5000) {
      await page.evaluate((ms) => window.__t10bGate.waitForStarted(ms), timeoutMs)
    },
    async releaseAndRestore() {
      return page.evaluate(() => {
        const count = window.__t10bGate ? window.__t10bGate.releaseAndRestore() : 0
        delete window.__t10bGate
        return count
      })
    }
  }
}

async function selectTargetFolder(page, folderPath) {
  const trigger = page.locator('#external-migration-target-folder-control')
  await trigger.waitFor({ state: 'visible' })
  await trigger.click()
  const option = page.getByRole('option', { name: folderPath, exact: true })
  await option.waitFor({ state: 'visible' })
  await option.click()
}

test('T10b: external bookmark import preview, dynamic roots, cross-page lock, 20MB cap, observable write gate, and error recovery', async () => {
  await withIsolatedOptionsSession(async ({ context, extensionBaseUrl }) => {
    const page = await context.newPage()
    await page.goto(`${extensionBaseUrl}/src/options/options.html#backup`, {
      waitUntil: 'domcontentloaded'
    })
    await page.locator('#settings-full-backup').waitFor({ state: 'visible' })

    const seeded = await page.evaluate(async () => {
      await chrome.storage.local.set({
        curatorBookmarkAiNamingSettings: { autoAnalyzeBookmarks: false },
        curatorBookmarkContentSnapshotSettings: { enabled: false, autoCaptureOnBookmarkCreate: false },
        curatorBookmarkInboxSettings: { autoAnalyzeEnabled: false }
      })
      const existingDup = await chrome.bookmarks.create({
        parentId: '1',
        title: '已存在重复书签',
        url: 'https://existing-dup.example.invalid/doc'
      })
      const customTarget = await chrome.bookmarks.create({
        parentId: '1',
        title: '测试导入目标'
      })
      const migrationTarget = await chrome.bookmarks.create({
        parentId: '1',
        title: '迁移目标目录'
      })
      return {
        existingDupId: existingDup.id,
        customTargetId: customTarget.id,
        migrationTargetId: migrationTarget.id
      }
    })

    await page.reload({ waitUntil: 'domcontentloaded' })
    await page.locator('#settings-full-backup').waitFor({ state: 'visible' })

    const baselineSnap = await readFullStateSnapshot(page)
    assert.equal(baselineSnap.totalBookmarks, 1)
    assert.equal(baselineSnap.rawAutoBackupIndex.length, 0)

    // Blocker #7: Derive root folder titles dynamically from live chrome.bookmarks.getTree().
    const barRootTitle = baselineSnap.foldersById['1']?.title || '书签栏'
    const otherRootTitle = baselineSnap.foldersById['2']?.title || '其他书签'
    const todayFolderTitle = formatTodayFolderTitle()
    const defaultTargetDisplay = `${otherRootTitle} / ${todayFolderTitle}`
    const customTargetPath = `${barRootTitle} / 测试导入目标`
    const customTargetDisplay = `${customTargetPath} / ${todayFolderTitle}`
    const migrationTargetPath = `${barRootTitle} / 迁移目标目录`
    const migrationTargetDisplay = `${migrationTargetPath} / ${todayFolderTitle}`

    const mixedMarkdown = [
      '- [已存在重复书签](https://existing-dup.example.invalid/doc)',
      '- [快速新书签一](https://quick-new-1.example.invalid/a)',
      '- [快速新书签二](https://quick-new-2.example.invalid/b)'
    ].join('\n')

    // 1. Trigger Quick Import via real menu item and verify exact copy + Cancel + Close button zero-mutation.
    await page.getByRole('button', { name: '其他备份操作', exact: true }).click()
    const [quickChooser] = await Promise.all([
      page.waitForEvent('filechooser'),
      page.getByRole('menuitem', { name: '快速导入 HTML / CSV / Markdown / JSON', exact: true }).click()
    ])
    await quickChooser.setFiles({
      name: 'mixed-quick.md',
      mimeType: 'text/markdown',
      buffer: Buffer.from(mixedMarkdown, 'utf8')
    })

    const quickInput = page.locator('input[aria-label="导入外部书签文件"]')
    const dialog = page.locator('#external-migration-dialog')
    await dialog.waitFor({ state: 'visible' })
    await dialog.locator('[data-migration-preview="true"]').waitFor({ state: 'visible' })

    assert.equal((await dialog.locator('#external-migration-title').innerText()).trim(), '确认导入外部书签')
    assert.deepEqual(await readFullStateSnapshot(page), baselineSnap)

    const countMetric = dialog.locator('[data-import-metric="count"]')
    const dupMetric = dialog.locator('[data-import-metric="duplicate"]')
    const targetMetric = dialog.locator('[data-import-metric="target"]')
    assert.equal((await countMetric.locator('dt').innerText()).trim(), '识别条目')
    assert.equal((await countMetric.locator('dd').innerText()).trim(), '3')
    assert.equal((await dupMetric.locator('dt').innerText()).trim(), '重复项（跳过）')
    assert.equal((await dupMetric.locator('dd').innerText()).trim(), '1')
    assert.equal((await targetMetric.locator('dt').innerText()).trim(), '目标文件夹')
    assert.equal((await targetMetric.locator('dd').innerText()).trim(), defaultTargetDisplay)

    const summaryEl = dialog.locator('#external-migration-preview-summary')
    assert.equal(
      (await summaryEl.innerText()).trim(),
      `共识别 3 条书签，将导入到「${defaultTargetDisplay}」（其中 1 条与现有书签重复，默认跳过不覆盖，仅补全缺失的标签或笔记）。正式写入前会自动创建一个本地恢复点，随时可回退。`
    )
    assert.equal(
      (await dialog.locator('#external-migration-recovery-note').innerText()).trim(),
      '正式写入前会自动创建本地恢复点；重复链接不会覆盖原书签，仅补全缺失的标签与笔记。'
    )

    const confirmBtn = dialog.locator('#external-migration-confirm')
    assert.equal(await confirmBtn.isEnabled(), true)
    assert.equal((await confirmBtn.locator('.curator-stable-label-text').innerText()).trim(), '确认导入（3 条）')

    // Blocker #8 negative test: when chrome.bookmarks.create is NOT triggered, gate times out cleanly and restores.
    const negativeGate = await installObservableWriteGate(page)
    try {
      await dialog.getByRole('button', { name: '取消', exact: true }).click()
      await dialog.waitFor({ state: 'detached' })
      await assert.rejects(
        () => negativeGate.waitForStarted(250),
        /Write gate timed out after 250ms: chrome\.bookmarks\.create was not triggered/
      )
    } finally {
      assert.equal(await negativeGate.releaseAndRestore(), 0)
    }
    assert.deepEqual(await readFullStateSnapshot(page), baselineSnap)

    // Todo #4: Close button ("关闭外部书签导入预览") also aborts cleanly with zero tree/recovery-point mutation.
    await quickInput.setInputFiles({
      name: 'mixed-quick.md',
      mimeType: 'text/markdown',
      buffer: Buffer.from(mixedMarkdown, 'utf8')
    })
    await dialog.waitFor({ state: 'visible' })
    await dialog.locator('[data-migration-preview="true"]').waitFor({ state: 'visible' })
    await dialog.getByRole('button', { name: '关闭外部书签导入预览', exact: true }).click()
    await dialog.waitFor({ state: 'detached' })
    assert.deepEqual(await readFullStateSnapshot(page), baselineSnap)

    // Blocker #5: 20 MB file size cap rejects BEFORE file.text() on BOTH Quick Import and Migration Dialog.
    for (const mode of ['quick', 'migration']) {
      if (mode === 'migration') {
        await page.getByRole('button', { name: '其他备份操作', exact: true }).click()
        await page.getByRole('menuitem', { name: '从其他工具迁移（Pocket / Omnivore / Karakeep）' }).click()
        await dialog.waitFor({ state: 'visible' })
      }
      const selector = mode === 'quick'
        ? 'input[aria-label="导入外部书签文件"]'
        : 'input[aria-label="选择迁移导入文件"]'
      const textCalls = await page.evaluate((sel) => {
        const input = document.querySelector(sel)
        if (!(input instanceof HTMLInputElement)) throw new Error(`Missing input ${sel}`)
        let calls = 0
        window.__t10bOversizedTextCalls = () => calls
        const file = new File(['- [Oversized](https://big.example.invalid/1)\n'], 'oversized.md', {
          type: 'text/markdown'
        })
        Object.defineProperty(file, 'size', { value: 20 * 1024 * 1024 + 1, configurable: true })
        Object.defineProperty(file, 'text', {
          value: async () => { calls += 1; return '- [Oversized](https://big.example.invalid/1)\n' },
          configurable: true
        })
        const dt = new DataTransfer()
        dt.items.add(file)
        try {
          Object.defineProperty(input, 'files', { value: dt.files, configurable: true })
          input.dispatchEvent(new Event('change', { bubbles: true }))
        } finally {
          delete input.files
        }
        return calls
      }, selector)
      await dialog.waitFor({ state: 'visible' })
      await dialog.locator('#external-migration-error').getByText('文件体积超过 20 MB 上限，请拆分后再导入。').waitFor({ state: 'visible' })
      assert.equal(textCalls, 0)
      assert.equal(await page.evaluate(() => window.__t10bOversizedTextCalls()), 0, `${mode} entry must never call file.text() over 20 MB`)
      assert.equal(await confirmBtn.isDisabled(), true)
      assert.deepEqual(await readFullStateSnapshot(page), baselineSnap)
      await dialog.getByRole('button', { name: '取消', exact: true }).click()
      await dialog.waitFor({ state: 'detached' })
    }

    // Blocker #7: Non-Chinese root titles (English "Bookmarks bar" / "Other bookmarks") render exact paths & summaries.
    await page.evaluate(() => {
      const origGetTree = chrome.bookmarks.getTree.bind(chrome.bookmarks)
      window.__t10bRestoreGetTree = () => { chrome.bookmarks.getTree = origGetTree }
      const remap = (nodes) => nodes.map((node) => ({
        ...node,
        title: node.id === '1' ? 'Bookmarks bar' : node.id === '2' ? 'Other bookmarks' : node.title,
        children: Array.isArray(node.children) ? remap(node.children) : node.children
      }))
      chrome.bookmarks.getTree = (cb) => {
        const promise = origGetTree().then(remap)
        if (typeof cb === 'function') {
          promise.then(cb)
          return undefined
        }
        return promise
      }
    })
    try {
      await quickInput.setInputFiles({
        name: 'en-roots.md',
        mimeType: 'text/markdown',
        buffer: Buffer.from(mixedMarkdown, 'utf8')
      })
      await dialog.waitFor({ state: 'visible' })
      await dialog.locator('[data-migration-preview="true"]').waitFor({ state: 'visible' })
      const enDefaultDisplay = `Other bookmarks / ${todayFolderTitle}`
      const enCustomPath = 'Bookmarks bar / 测试导入目标'
      const enCustomDisplay = `${enCustomPath} / ${todayFolderTitle}`
      assert.equal((await targetMetric.locator('dd').innerText()).trim(), enDefaultDisplay)
      await selectTargetFolder(page, enCustomPath)
      assert.equal((await targetMetric.locator('dd').innerText()).trim(), enCustomDisplay)
      assert.equal(
        (await summaryEl.innerText()).trim(),
        `共识别 3 条书签，将导入到「${enCustomDisplay}」（其中 1 条与现有书签重复，默认跳过不覆盖，仅补全缺失的标签或笔记）。正式写入前会自动创建一个本地恢复点，随时可回退。`
      )
      await dialog.getByRole('button', { name: '取消', exact: true }).click()
      await dialog.waitFor({ state: 'detached' })
    } finally {
      await page.evaluate(() => { window.__t10bRestoreGetTree?.(); delete window.__t10bRestoreGetTree })
    }

    // Blocker #6 + Todo #4: Recovery point failure maps to approved Chinese with 0 writes and zero raw English leaks.
    await page.evaluate(() => {
      const origSet = chrome.storage.local.set.bind(chrome.storage.local)
      window.__t10bRestoreStorageSet = () => { chrome.storage.local.set = origSet }
      chrome.storage.local.set = (items, cb) => {
        if (items && Object.prototype.hasOwnProperty.call(items, 'curatorBookmarkAutoBackupIndex')) {
          throw new Error('QUOTA_BYTES quota exceeded')
        }
        return origSet(items, cb)
      }
    })
    try {
      await quickInput.setInputFiles({
        name: 'backup-fail.md',
        mimeType: 'text/markdown',
        buffer: Buffer.from('- [不应写入](https://backup-fail.example.invalid/1)\n', 'utf8')
      })
      await dialog.waitFor({ state: 'visible' })
      await dialog.locator('[data-migration-preview="true"]').waitFor({ state: 'visible' })
      await confirmBtn.click()
      const errLocator = dialog.locator('#external-migration-error')
      await errLocator.getByText('外部书签导入失败，未写入任何书签或标签/笔记；请检查目标文件夹状态后重试。').waitFor({ state: 'visible' })
      assert.doesNotMatch(await errLocator.innerText(), /QUOTA_BYTES|quota exceeded/i)
      assert.deepEqual(await readFullStateSnapshot(page), baselineSnap)
      await dialog.getByRole('button', { name: '取消', exact: true }).click()
      await dialog.waitFor({ state: 'detached' })
    } finally {
      await page.evaluate(() => { window.__t10bRestoreStorageSet?.(); delete window.__t10bRestoreStorageSet })
    }

    // 2. Quick Import with custom target + observable write gate + pre-first-write recovery point + dual-page concurrent lock!
    await quickInput.setInputFiles({
      name: 'mixed-quick.md',
      mimeType: 'text/markdown',
      buffer: Buffer.from(mixedMarkdown, 'utf8')
    })
    await dialog.waitFor({ state: 'visible' })
    await dialog.locator('[data-migration-preview="true"]').waitFor({ state: 'visible' })

    await selectTargetFolder(page, customTargetPath)
    assert.equal((await targetMetric.locator('dd').innerText()).trim(), customTargetDisplay)
    assert.equal(
      (await summaryEl.innerText()).trim(),
      `共识别 3 条书签，将导入到「${customTargetDisplay}」（其中 1 条与现有书签重复，默认跳过不覆盖，仅补全缺失的标签或笔记）。正式写入前会自动创建一个本地恢复点，随时可回退。`
    )

    const writeGate = await installObservableWriteGate(page)
    let folderCreates = 0
    try {
      // Rapid double-click in same tick.
      await page.evaluate(() => {
        const btn = document.getElementById('external-migration-confirm')
        btn?.click()
        btn?.click()
      })

      await writeGate.waitForStarted(5000)
      assert.equal(await dialog.isVisible(), true, 'dialog must stay open while import is in progress')
      assert.equal(await confirmBtn.isDisabled(), true, 'confirm button must be disabled while importing')
      assert.equal(await confirmBtn.getAttribute('aria-busy'), 'true')
      assert.equal((await confirmBtn.locator('.curator-stable-label-text').innerText()).trim(), '正在导入…')
      assert.equal(await dialog.getByRole('button', { name: '取消', exact: true }).isDisabled(), true)
      assert.equal(await dialog.getByRole('button', { name: '关闭外部书签导入预览', exact: true }).isDisabled(), true)

      // Todo #4: Verify staged auto recovery point already exists BEFORE the first bookmark write completes.
      const preWriteSnap = await readFullStateSnapshot(page)
      assert.equal(preWriteSnap.totalBookmarks, baselineSnap.totalBookmarks, 'first bookmark write must still be gated')
      assert.equal(preWriteSnap.rawAutoBackupIndex.length, 1, 'staged auto recovery point must exist before first write')
      assert.equal(preWriteSnap.rawAutoBackupIndex[0].staged, true)
      assert.equal(preWriteSnap.rawAutoBackupIndex[0].operationReason, '外部书签导入 2 条')
      assert.ok((preWriteSnap.rawAutoBackupIndex[0].sizeBytes ?? 0) > 0, 'staged auto recovery point must carry a non-empty snapshot payload')
      assert.equal(preWriteSnap.rawAutoBackupIndex[0].mutationBaseline?.bookmarkUrlCount, baselineSnap.totalBookmarks)

      // Blocker #4: Second real options.html tab triggers concurrent import -> immediately blocked with approved Chinese copy.
      const page2 = await context.newPage()
      try {
        await page2.goto(`${extensionBaseUrl}/src/options/options.html#backup`, { waitUntil: 'domcontentloaded' })
        await page2.locator('#settings-full-backup').waitFor({ state: 'visible' })
        await page2.locator('input[aria-label="导入外部书签文件"]').setInputFiles({
          name: 'concurrent-page2.md',
          mimeType: 'text/markdown',
          buffer: Buffer.from('- [并发书签](https://concurrent-page2.example.invalid/1)\n', 'utf8')
        })
        const dialog2 = page2.locator('#external-migration-dialog')
        await dialog2.waitFor({ state: 'visible' })
        await dialog2.locator('[data-migration-preview="true"]').waitFor({ state: 'visible' })
        await dialog2.locator('#external-migration-confirm').click()
        await dialog2.locator('#external-migration-error').getByText(
          '当前已有其他备份或外部书签导入任务正在进行，未开始本次导入；请等待其完成后再试。'
        ).waitFor({ state: 'visible' })
        assert.equal(await dialog2.isVisible(), true)
        const midSnap = await readFullStateSnapshot(page)
        assert.equal(midSnap.totalBookmarks, baselineSnap.totalBookmarks)
        assert.equal(midSnap.rawAutoBackupIndex.length, 1, 'rejected concurrent import must create 0 recovery points')
      } finally {
        await page2.close()
      }

      // Attempt Escape dismissal and another click while busy; dialog must remain open and locked.
      await page.keyboard.press('Escape')
      await page.evaluate(() => { document.getElementById('external-migration-confirm')?.click() })
      assert.equal(await dialog.isVisible(), true, 'Escape must not dismiss dialog while importing')
    } finally {
      folderCreates = await writeGate.releaseAndRestore()
    }

    await dialog.waitFor({ state: 'detached' })
    assert.equal(folderCreates, 1, 'rapid double-click must only trigger one import folder creation')

    const afterQuickSnap = await readFullStateSnapshot(page)
    assert.equal(afterQuickSnap.totalBookmarks, 3, 'must add exactly 2 new bookmarks without recreating duplicate')
    assert.equal(
      afterQuickSnap.bookmarks.filter((item) => item.url === 'https://existing-dup.example.invalid/doc').length,
      1
    )
    const customTargetNode = afterQuickSnap.foldersById[seeded.customTargetId]
    assert.equal(customTargetNode.children.length, 1)
    assert.equal(customTargetNode.children[0].title, todayFolderTitle)
    assert.deepEqual(customTargetNode.children[0].childUrls, [
      'https://quick-new-1.example.invalid/a',
      'https://quick-new-2.example.invalid/b'
    ])
    assert.equal(afterQuickSnap.foldersById['2'].children.length, 0)

    const recoveryList = page.locator('ol[aria-label="可用的自动恢复点"]')
    await recoveryList.getByText('外部书签导入 2 条').waitFor({ state: 'visible' })
    assert.equal(afterQuickSnap.committedAutoBackups.length, 1)
    assert.equal(afterQuickSnap.committedAutoBackups[0].operationReason, '外部书签导入 2 条')

    // 3. Migration entry with 0 duplicates (T10B_IMPORT_PREVIEW_SUMMARY_NO_DUP) + custom target import.
    await page.getByRole('button', { name: '其他备份操作', exact: true }).click()
    await page.getByRole('menuitem', { name: '从其他工具迁移（Pocket / Omnivore / Karakeep）' }).click()
    await dialog.waitFor({ state: 'visible' })
    assert.equal(await confirmBtn.isDisabled(), true)

    const pureNewMarkdown = [
      '- [迁移新书签一](https://mig-new-1.example.invalid/1)',
      '- [迁移新书签二](https://mig-new-2.example.invalid/2)'
    ].join('\n')
    await dialog.locator('input[aria-label="选择迁移导入文件"]').setInputFiles({
      name: 'pure-new.md',
      mimeType: 'text/markdown',
      buffer: Buffer.from(pureNewMarkdown, 'utf8')
    })
    await dialog.locator('[data-migration-preview="true"]').waitFor({ state: 'visible' })
    assert.equal((await countMetric.locator('dd').innerText()).trim(), '2')
    assert.equal((await dupMetric.locator('dd').innerText()).trim(), '0')
    assert.equal(
      (await summaryEl.innerText()).trim(),
      `共识别 2 条新书签，将导入到「${defaultTargetDisplay}」（未发现重复项）。正式写入前会自动创建一个本地恢复点，随时可回退。`
    )
    assert.equal((await confirmBtn.locator('.curator-stable-label-text').innerText()).trim(), '确认导入（2 条）')

    await selectTargetFolder(page, migrationTargetPath)
    assert.equal(
      (await summaryEl.innerText()).trim(),
      `共识别 2 条新书签，将导入到「${migrationTargetDisplay}」（未发现重复项）。正式写入前会自动创建一个本地恢复点，随时可回退。`
    )
    await confirmBtn.click()
    await dialog.waitFor({ state: 'detached' })

    const afterMigrationSnap = await readFullStateSnapshot(page)
    assert.equal(afterMigrationSnap.totalBookmarks, 5)
    const migrationTargetNode = afterMigrationSnap.foldersById[seeded.migrationTargetId]
    assert.equal(migrationTargetNode.children.length, 1)
    assert.equal(migrationTargetNode.children[0].title, todayFolderTitle)
    assert.deepEqual(migrationTargetNode.children[0].childUrls, [
      'https://mig-new-1.example.invalid/1',
      'https://mig-new-2.example.invalid/2'
    ])
    assert.equal(afterMigrationSnap.committedAutoBackups.length, 2)

    // 4. File with 0 valid bookmarks displays approved Chinese error, keeps confirm disabled, writes 0 items.
    await quickInput.setInputFiles({
      name: 'invalid-only.md',
      mimeType: 'text/markdown',
      buffer: Buffer.from('- [无效链接](javascript:alert(1))\n', 'utf8')
    })
    await dialog.waitFor({ state: 'visible' })
    await dialog.locator('#external-migration-error').getByText(
      '读取或解析外部书签文件失败，请确认文件完整且为受支持的导出格式后重试。'
    ).waitFor({ state: 'visible' })
    assert.equal(await dialog.locator('[data-migration-preview="true"]').count(), 0)
    assert.equal(await confirmBtn.isDisabled(), true)
    assert.deepEqual(await readFullStateSnapshot(page), afterMigrationSnap)
    await dialog.getByRole('button', { name: '取消', exact: true }).click()
    await dialog.waitFor({ state: 'detached' })

    // 5. Blocker #2: Deleting chosen target clears selection, keeps confirm disabled on repeat clicks, and only re-enables + clears error after user explicitly picks a new writable folder.
    const transientFolderId = await page.evaluate(async () => {
      const folder = await chrome.bookmarks.create({ parentId: '1', title: '待删除目标目录' })
      return folder.id
    })
    await quickInput.setInputFiles({
      name: 'deleted-target.md',
      mimeType: 'text/markdown',
      buffer: Buffer.from('- [重选后写入的书签](https://reselected-target.example.invalid/1)\n', 'utf8')
    })
    await dialog.waitFor({ state: 'visible' })
    await dialog.locator('[data-migration-preview="true"]').waitFor({ state: 'visible' })
    await selectTargetFolder(page, `${barRootTitle} / 待删除目标目录`)

    await page.evaluate((id) => chrome.bookmarks.remove(id), transientFolderId)
    const beforeDeletedConfirmSnap = await readFullStateSnapshot(page)

    await confirmBtn.click()
    await dialog.locator('#external-migration-error').getByText(
      '所选目标文件夹已不存在、已被删除或受浏览器管理不可写入，未写入任何书签；请重新选择目标文件夹。'
    ).waitFor({ state: 'visible' })
    assert.equal(await dialog.isVisible(), true)
    // Selection must be cleared (placeholder shown, NEVER auto-reselected to default folder), and confirm stays disabled.
    assert.equal((await dialog.locator('#external-migration-target-folder-control').innerText()).trim(), '选择目标文件夹')
    assert.equal(await confirmBtn.isDisabled(), true, 'confirm must stay disabled after target deletion until manual re-selection')
    // Attempting a repeat click while disabled must not write anything.
    await page.evaluate(() => { document.getElementById('external-migration-confirm')?.click() })
    assert.deepEqual(await readFullStateSnapshot(page), beforeDeletedConfirmSnap)

    // R3 To-Fix #1: Replacing the file after target invalidation must keep the target-invalid prompt visible and confirm disabled until the user explicitly picks a writable folder.
    await dialog.locator('input[aria-label="选择迁移导入文件"]').setInputFiles({
      name: 'replaced-after-target-invalid.md',
      mimeType: 'text/markdown',
      buffer: Buffer.from('- [重选后写入的书签](https://reselected-target.example.invalid/1)\n', 'utf8')
    })
    await dialog.locator('[data-migration-preview="true"]').waitFor({ state: 'visible' })
    assert.equal(
      (await dialog.locator('#external-migration-error').innerText()).trim(),
      '所选目标文件夹已不存在、已被删除或受浏览器管理不可写入，未写入任何书签；请重新选择目标文件夹。',
      'swapping file must NOT erase target-invalid guidance'
    )
    assert.equal(await confirmBtn.isDisabled(), true, 'confirm must stay disabled after swapping file without target')

    // User explicitly picks a new writable folder -> error clears and confirm re-enables -> writes into newly chosen folder!
    await selectTargetFolder(page, customTargetPath)
    await dialog.locator('#external-migration-error').waitFor({ state: 'hidden' })
    assert.equal(await dialog.locator('#external-migration-error').isVisible(), false)
    assert.equal(
      await page.evaluate(() => (document.getElementById('external-migration-error')?.textContent ?? '').trim()),
      ''
    )
    assert.equal(await confirmBtn.isEnabled(), true, 'confirm must re-enable after user explicitly selects a new folder')
    await confirmBtn.click()
    await dialog.waitFor({ state: 'detached' })

    const afterReselectSnap = await readFullStateSnapshot(page)
    assert.equal(afterReselectSnap.totalBookmarks, 6)
    assert.ok(
      afterReselectSnap.bookmarks.some((b) => b.url === 'https://reselected-target.example.invalid/1'),
      'bookmark must be written after explicit target re-selection'
    )
    assert.equal(afterReselectSnap.foldersById['2'].children.length, 0, 'default folder must still be untouched')
    assert.equal(afterReselectSnap.committedAutoBackups.length, 3)

    // 6. Without a usable Web Lock the import stops with its own message, never the busy one, and writes nothing.
    for (const mode of ['throws', 'missing', 'rejects']) {
      await quickInput.setInputFiles({
        name: 'no-lock.md',
        mimeType: 'text/markdown',
        buffer: Buffer.from('- [不应写入](https://no-lock.example.invalid/1)\n', 'utf8')
      })
      await dialog.locator('[data-migration-preview="true"]').waitFor({ state: 'visible' })
      await page.evaluate((kind) => {
        Object.defineProperty(navigator, 'locks', {
          configurable: true,
          get() {
            if (kind === 'throws') throw new Error('SecurityError: locks denied')
            return kind === 'missing' ? undefined : { request: () => Promise.reject(new Error('NotSupportedError')) }
          }
        })
      }, mode)
      try {
        await confirmBtn.click()
        await dialog.locator('#external-migration-error').getByText(
          '当前浏览器环境暂时无法启用并发写入保护，已中止导入且未写入任何书签；请刷新或重新打开设置页后重试。',
          { exact: true }
        ).waitFor({ state: 'visible' })
      } finally {
        await page.evaluate(() => { delete navigator.locks })
      }
      assert.deepEqual(await readFullStateSnapshot(page), afterReselectSnap, mode)
      await dialog.getByRole('button', { name: '取消', exact: true }).click()
      await dialog.waitFor({ state: 'detached' })
    }

    // 7. The folder list and the preview read the tree side by side; neither result may hide the other's failure.
    const loadFailed = dialog.locator('#external-migration-error').getByText('无法读取浏览器目标文件夹，请稍后重试或重新打开设置页。', { exact: true })
    const armTreeReads = (plan) => page.evaluate((steps) => {
      const getTree = chrome.bookmarks.getTree
      const queue = [...steps]
      window.__t10bReleaseTree = null
      chrome.bookmarks.getTree = function (cb) {
        const step = queue.shift()
        if (!queue.length) chrome.bookmarks.getTree = getTree
        if (step === 'fail') throw new Error('RAW_TREE_FAILURE')
        if (step === 'hold') {
          window.__t10bReleaseTree = () => getTree.call(chrome.bookmarks, cb)
          return undefined
        }
        return getTree.call(chrome.bookmarks, cb)
      }
    }, plan)
    const validFile = {
      name: 'valid.md',
      mimeType: 'text/markdown',
      buffer: Buffer.from('- [有效](https://tree-race.example.invalid/1)\n', 'utf8')
    }
    await armTreeReads(['hold', 'fail'])
    await quickInput.setInputFiles(validFile)
    await loadFailed.waitFor({ state: 'visible' })
    await page.evaluate(() => window.__t10bReleaseTree())
    await page.waitForFunction(() => !document.getElementById('external-migration-target-folder-control')?.disabled)
    assert.equal(await loadFailed.isVisible(), true, 'a late folder list must not hide the failed preview')
    assert.equal(await dialog.locator('[data-migration-preview="true"]').count(), 0)
    assert.equal(await confirmBtn.isDisabled(), true)
    await dialog.locator('input[aria-label="选择迁移导入文件"]').setInputFiles(validFile)
    await dialog.locator('[data-migration-preview="true"]').waitFor({ state: 'visible' })
    await loadFailed.waitFor({ state: 'hidden' })
    assert.equal(await confirmBtn.isEnabled(), true)
    await dialog.getByRole('button', { name: '取消', exact: true }).click()
    await dialog.waitFor({ state: 'detached' })

    await armTreeReads(['fail', 'pass'])
    await quickInput.setInputFiles(validFile)
    await dialog.locator('[data-migration-preview="true"]').waitFor({ state: 'visible' })
    assert.equal(await loadFailed.isVisible(), true, 'a successful preview must not hide the failed folder list')
    assert.equal(await confirmBtn.isDisabled(), true)
    await dialog.getByRole('button', { name: '取消', exact: true }).click()
    await dialog.waitFor({ state: 'detached' })
    assert.deepEqual(await readFullStateSnapshot(page), afterReselectSnap)
  })
})

test('R3 Blocker #7: when second resource startup fails, first acquired proxy is closed and primary + cleanup errors are preserved', async () => {
  // Case 1: Real blocking proxy starts, 2nd resource (local probe) fails -> proxy.close() must run cleanly.
  let realProxyCloseCalled = false
  let caughtPrimary = null
  try {
    await withIsolatedOptionsSession(
      async () => {
        throw new Error('should-never-enter-session-body')
      },
      {
        startProxy: async (opts) => {
          const proxy = await startLocalOutboundBlockingProxy(opts)
          return {
            url: proxy.url,
            async close() {
              realProxyCloseCalled = true
              await proxy.close()
            }
          }
        },
        startProbe: async () => {
          throw new Error('probe-bind-failed')
        }
      }
    )
  } catch (error) {
    caughtPrimary = error
  }
  assert.equal(realProxyCloseCalled, true, 'first acquired proxy must be closed when second resource fails to start')
  assert.ok(caughtPrimary instanceof Error)
  assert.match(caughtPrimary.message, /probe-bind-failed/)

  // Case 2: Both 2nd resource startup AND 1st resource cleanup fail -> AggregateError preserves BOTH errors.
  let closeCalledBoth = false
  let caughtAggregate = null
  try {
    await withIsolatedOptionsSession(
      async () => {},
      {
        startProxy: async () => ({
          url: 'http://127.0.0.1:0',
          async close() {
            closeCalledBoth = true
            throw new Error('proxy-close-failed')
          }
        }),
        startProbe: async () => {
          throw new Error('probe-start-failed')
        }
      }
    )
  } catch (error) {
    caughtAggregate = error
  }
  assert.equal(closeCalledBoth, true)
  assert.ok(caughtAggregate instanceof AggregateError, 'must preserve both primary and cleanup errors via AggregateError')
  const messages = caughtAggregate.errors.map((e) => formatError(e))
  assert.ok(messages.some((m) => m.includes('probe-start-failed')))
  assert.ok(messages.some((m) => m.includes('proxy-close-failed')))
})

test('R4: audit session reports the primary error together with every cleanup and collection failure', async () => {
  const run = async ({ gotoError, probeCloseError, bodyError, throwsBody = Boolean(bodyError), collectError, closeError, drainError }) => {
    const raise = (message) => { if (message) throw new Error(message) }
    const steps = []
    let drains = 0
    let caught
    let rejected = false
    try {
      await withIsolatedOptionsSession(async () => { if (throwsBody) throw bodyError }, {
        startProxy: async () => ({ url: 'http://127.0.0.1:1', close: async () => { steps.push('proxy') } }),
        startProbe: async () => ({ url: 'http://127.0.0.1:2/', wasPageServed: () => true, close: async () => { steps.push('probe') } }),
        createSwMonitor: () => ({
          attachWorker() {},
          collect: async () => { steps.push('collect'); raise(collectError) },
          waitForPendingInstalls: async () => { drains += 1; if (drains > 1) { steps.push('drain'); raise(drainError) } }
        }),
        launchContext: async () => ({
          serviceWorker: {},
          context: { newPage: async () => ({ goto: async () => raise(gotoError), close: async () => raise(probeCloseError) }) },
          close: async () => { steps.push('session'); raise(closeError) }
        })
      })
    } catch (error) {
      rejected = true
      caught = error
    }
    return { rejected, steps, messages: (caught instanceof AggregateError ? caught.errors : rejected ? [caught] : []).map(formatError) }
  }
  const everyStep = ['collect', 'session', 'probe', 'proxy', 'drain']

  const probe = await run({ gotoError: 'goto-failed', probeCloseError: 'probe-close-failed' })
  assert.equal(probe.messages.length, 2)
  assert.match(probe.messages[0], /goto-failed/)
  assert.match(probe.messages[1], /probe-close-failed/)
  assert.deepEqual(probe.steps, everyStep)

  const all = await run({ bodyError: new Error('body-failed'), collectError: 'collect-failed', closeError: 'close-failed', drainError: 'drain-failed' })
  assert.equal(all.messages.length, 4)
  for (const [index, name] of ['body', 'collect', 'close', 'drain'].entries()) assert.match(all.messages[index], new RegExp(`${name}-failed`))
  assert.deepEqual(all.steps, everyStep)

  for (const falsy of [undefined, 0, '']) {
    const result = await run({ bodyError: falsy, throwsBody: true })
    assert.deepEqual([result.rejected, result.messages], [true, [String(falsy)]])
  }
  assert.deepEqual(await run({}), { rejected: false, messages: [], steps: everyStep })
})
