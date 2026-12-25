import assert from 'node:assert/strict'
import http from 'node:http'
import test from 'node:test'
import { startLocalOutboundBlockingProxy } from '../../scripts/verify-real-run.mjs'
import {
  createFakeContext,
  createMockHarnessDeps,
  installT18aPopupMocks,
  runT18aIsolatedAudit
} from './open-tabs-archive-browser-harness.mjs'

test('T18a audit self-test: preserves dual primary + cleanup errors in AggregateError and collects SW before close', async () => {
  const deps = createMockHarnessDeps({ closeThrows: true })
  await assert.rejects(
    () =>
      runT18aIsolatedAudit({
        ...deps,
        runScenario: async () => {
          throw new Error('PRIMARY_FAILURE')
        }
      }),
    (err) => {
      assert.ok(err instanceof AggregateError)
      const messages = err.errors.map((e) => e.message).join(' | ')
      assert.match(messages, /PRIMARY_FAILURE/)
      assert.match(messages, /SESSION_CLOSE_FAIL/)
      return true
    }
  )
  assert.deepEqual(deps.order, ['sw.collect', 'session.close', 'sw.wait'])
  assert.deepEqual(deps.closed, ['proxy', 'fixture'])
})

test('T18a audit self-test: falsy primary throws (false and 0) still reject', async () => {
  for (const falsy of [false, 0]) {
    const deps = createMockHarnessDeps()
    await assert.rejects(
      () =>
        runT18aIsolatedAudit({
          ...deps,
          runScenario: async () => {
            throw falsy
          }
        }),
      (err) => {
        assert.equal(err.message, String(falsy))
        return true
      }
    )
  }
})

test('T18a audit self-test: real loopback blocking proxy 403 hit and proxy onError both reject audit', async () => {
  let activeProxyUrl = ''
  const deps = createMockHarnessDeps()
  await assert.rejects(
    () =>
      runT18aIsolatedAudit({
        ...deps,
        startProxy: startLocalOutboundBlockingProxy,
        runScenario: async () => {
          const proxyUrl = new URL(activeProxyUrl)
          const statusCode = await new Promise((resolve, reject) => {
            const req = http.request(
              {
                hostname: proxyUrl.hostname,
                port: Number(proxyUrl.port),
                method: 'GET',
                path: 'http://blocked.example.invalid/ping',
                headers: { host: 'blocked.example.invalid' }
              },
              (res) => {
                res.resume()
                res.on('end', () => resolve(res.statusCode))
              }
            )
            req.on('error', reject)
            req.end()
          })
          assert.equal(statusCode, 403)
        },
        launchSession: async ({ proxyServer, onContextCreated, onBeforeCleanup }) => {
          activeProxyUrl = proxyServer
          const ctx = createFakeContext()
          await onContextCreated(ctx)
          return {
            context: ctx,
            close: async () => {
              await onBeforeCleanup({ netLogPath: '/fake/netlog.json', browser: { engine: 'ego-lite' } })
            }
          }
        }
      }),
    /Blocked outbound proxy requests/
  )

  let triggerProxyError = null
  const errDeps = createMockHarnessDeps()
  await assert.rejects(
    () =>
      runT18aIsolatedAudit({
        ...errDeps,
        startProxy: async ({ onError }) => {
          triggerProxyError = onError
          return { url: 'http://127.0.0.1:41239', close: async () => {} }
        },
        runScenario: async () => {
          triggerProxyError(new Error('PROXY_SOCKET_ERR'))
        }
      }),
    /PROXY_SOCKET_ERR/
  )
})

test('T18a audit self-test: missing probe / wasPageServed throw and exact expectedLocalUrl stay enforced on primary failure', async () => {
  const auditedUrls = []
  const deps = createMockHarnessDeps({
    served: false,
    onAudit: (opts) => {
      auditedUrls.push(opts.expectedLocalUrl)
      opts.recordRuntimeError('NETLOG_PROBE_MISSING')
    }
  })
  await assert.rejects(
    () =>
      runT18aIsolatedAudit({
        ...deps,
        visitProbe: false,
        runScenario: async () => {
          throw new Error('MAIN_STEP_FAIL')
        }
      }),
    (err) => {
      assert.ok(err instanceof AggregateError)
      const messages = err.errors.map((e) => e.message).join(' | ')
      assert.match(messages, /MAIN_STEP_FAIL/)
      assert.match(messages, /Exclusive local fixture probe was never served/)
      assert.match(messages, /NETLOG_PROBE_MISSING/)
      return true
    }
  )
  assert.deepEqual(auditedUrls, ['http://127.0.0.1:41234/fixture/t18a'])

  const servedThrowDeps = createMockHarnessDeps({ servedThrows: true })
  await assert.rejects(
    () =>
      runT18aIsolatedAudit({
        ...servedThrowDeps,
        runScenario: async () => {}
      }),
    /WAS_SERVED_THROW/
  )
  assert.deepEqual(servedThrowDeps.closed, ['proxy', 'fixture'])
})

for (const barTitle of ['书签栏', 'Bookmarks bar']) test(`T18a browser E2E (root folder "${barTitle}"): strict zero-write preview/cancel/Esc, full-path & live target check, active-search view-result jump, conflict undo, and narrow viewport`, async () => {
  await runT18aIsolatedAudit({
    runScenario: async ({ session, attachPageListeners }) => {
      const extensionId = session.extensionId
      const popup = await session.context.newPage()
      attachPageListeners(popup)
      await installT18aPopupMocks(popup, {
        tabs: [
          { id: 601, windowId: 9, title: '架构设计文档', url: 'https://arch.example.test/design', active: true, pinned: false, groupId: -1 },
          { id: 602, windowId: 9, title: '接口规范手册', url: 'https://api.example.test/spec', active: false, pinned: false, groupId: -1 },
          { id: 603, windowId: 9, title: '性能分析笔记', url: 'https://perf.example.test/notes', active: false, pinned: false, groupId: 77 },
          { id: 604, windowId: 9, title: '架构设计重复页', url: 'https://arch.example.test/design', active: false, pinned: false, groupId: -1 },
          { id: 605, windowId: 9, title: 'Extensions', url: 'chrome://extensions', active: false, pinned: false, groupId: -1 }
        ],
        groups: [{ id: 77, title: '性能专项' }],
        barTitle
      })

      await popup.setViewportSize({ width: 800, height: 640 })
      await popup.goto(`chrome-extension://${extensionId}/src/popup/popup.html`, {
        waitUntil: 'domcontentloaded'
      })
      const seeded = await popup.evaluate(async () => {
        const tree = await chrome.bookmarks.getTree()
        const bar = tree[0]?.children?.[0]
        const deptA = await chrome.bookmarks.create({ parentId: bar.id, title: '研究部' })
        const deptB = await chrome.bookmarks.create({ parentId: bar.id, title: '产品部' })
        const techA = await chrome.bookmarks.create({ parentId: deptA.id, title: '技术研究' })
        const techB = await chrome.bookmarks.create({ parentId: deptB.id, title: '技术研究' })
        const preExistingBm = await chrome.bookmarks.create({
          parentId: techA.id,
          title: '既有参考资料',
          url: 'https://existing.example.test/ref'
        })
        await chrome.bookmarks.create({
          parentId: techB.id,
          title: '产品部既有项',
          url: 'https://product.example.test/ref'
        })
        await chrome.storage.local.set({ curatorBookmarkOnboardingState: { completed: true } })
        return { barTitle: bar.title, deptAId: deptA.id, techAId: techA.id, techBId: techB.id, preExistingBmId: preExistingBm.id }
      })
      assert.equal(seeded.barTitle, barTitle)
      await popup.reload({ waitUntil: 'domcontentloaded' })
      await popup.locator('#popup-open-tabs-toggle').waitFor({ state: 'visible', timeout: 10_000 })
      await popup.locator('#popup-open-tabs-toggle').click()
      await popup.locator('[data-open-tab-row="601"]').waitFor({ state: 'visible', timeout: 5_000 })
      assert.equal(await popup.locator('[data-open-tab-row]').count(), 4)

      const readWriteCalls = () =>
        popup.evaluate(() => {
          const c = window.__t18a.calls
          return {
            create: c.bookmarksCreate,
            remove: c.bookmarksRemove,
            removeTree: c.bookmarksRemoveTree,
            update: c.bookmarksUpdate,
            move: c.bookmarksMove,
            tabsRemove: c.tabsRemove
          }
        })

      // 1. Hooked strict 0-write / 0-close verification across Preview -> Cancel -> Re-open -> Escape
      const callsBeforePreview = await readWriteCalls()
      await popup.locator('[data-open-tab-select="601"]').click()
      await popup.locator('[data-open-tab-select="602"]').click()
      await popup.locator('[data-open-tab-select="604"]').click()
      await popup.locator('#popup-open-tabs-archive-trigger').click()
      await popup.locator('#popup-open-tabs-snapshot-folder-btn').click()
      await popup.locator('#popup-open-tabs-archive-preview').waitFor({ state: 'visible', timeout: 5_000 })
      assert.deepEqual(await readWriteCalls(), callsBeforePreview, 'Opening preview must trigger 0 write/close APIs')
      assert.equal(await popup.locator('#popup-open-tabs-archive-preview-title').textContent(), '确认归档 2 个标签页')
      assert.equal(await popup.locator('[data-archive-preview-target="true"]').textContent(), '目标位置：标签页快照')
      assert.match(
        (await popup.locator('[data-archive-preview-structure="true"]').textContent()) || '',
        /^将在「标签页快照」下新建文件夹「标签页快照 .+」，直接保存 2 条书签。$/
      )
      assert.equal(
        await popup.locator('[data-archive-preview-skipped="true"]').textContent(),
        '已自动跳过 1 个重复网址或非网页标签页。'
      )

      await popup.locator('#popup-open-tabs-preview-cancel').click()
      await popup.locator('#popup-open-tabs-archive-preview').waitFor({ state: 'hidden', timeout: 5_000 })
      assert.deepEqual(await readWriteCalls(), callsBeforePreview, 'Clicking Cancel must trigger 0 write/close APIs')

      await popup.locator('#popup-open-tabs-archive-trigger').click()
      await popup.locator('#popup-open-tabs-snapshot-folder-btn').click()
      await popup.locator('#popup-open-tabs-archive-preview').waitFor({ state: 'visible', timeout: 5_000 })
      await popup.locator('#popup-open-tabs-preview-cancel').focus()
      await popup.keyboard.press('Escape')
      await popup.locator('#popup-open-tabs-archive-preview').waitFor({ state: 'hidden', timeout: 5_000 })
      assert.deepEqual(await readWriteCalls(), callsBeforePreview, 'Pressing Esc must trigger 0 write/close APIs')

      // 2. Re-open preview, verify <=1px layout stability on close checkbox toggle, confirm archive
      await popup.locator('#popup-open-tabs-archive-trigger').click()
      await popup.locator('#popup-open-tabs-snapshot-folder-btn').click()
      await popup.locator('#popup-open-tabs-archive-preview').waitFor({ state: 'visible', timeout: 5_000 })
      const hintLocator = popup.locator('[data-archive-preview-close-hint="true"] .curator-status-message-live')
      assert.equal(await hintLocator.textContent(), '未勾选：归档后将保留当前窗口中的所有原标签页不关闭。')

      const beforeToggle = await popup.evaluate(() => {
        const hint = document.querySelector('[data-archive-preview-close-hint="true"]')?.getBoundingClientRect()
        const confirmBtn = document.getElementById('popup-open-tabs-preview-confirm')?.getBoundingClientRect()
        return { hintHeight: hint?.height ?? 0, confirmTop: confirmBtn?.top ?? 0 }
      })
      await popup.getByRole('checkbox', { name: '归档后关闭原标签页' }).click()
      assert.equal(await hintLocator.textContent(), '已勾选：归档完成后将自动关闭这 2 个原标签页。')
      const afterToggle = await popup.evaluate(() => {
        const hint = document.querySelector('[data-archive-preview-close-hint="true"]')?.getBoundingClientRect()
        const confirmBtn = document.getElementById('popup-open-tabs-preview-confirm')?.getBoundingClientRect()
        return { hintHeight: hint?.height ?? 0, confirmTop: confirmBtn?.top ?? 0 }
      })
      assert.ok(Math.abs(afterToggle.hintHeight - beforeToggle.hintHeight) <= 1)
      assert.ok(Math.abs(afterToggle.confirmTop - beforeToggle.confirmTop) <= 1)

      await popup.locator('#popup-open-tabs-preview-confirm').click()
      await popup.locator('#popup-open-tabs-archive-feedback').waitFor({ state: 'visible', timeout: 5_000 })
      assert.match(
        (await popup.locator('[data-archive-feedback-message="true"]').textContent()) || '',
        /^已归档 2 个标签页到「标签页快照 .+」，并关闭 2 个原标签页$/
      )
      assert.equal(
        await popup.locator('#popup-open-tabs-archive-dismiss').getAttribute('aria-label'),
        '关闭归档结果提示'
      )
      assert.equal(
        await popup.locator('[data-open-tabs-undo-safety-note="true"]').textContent(),
        '撤销只会移除本次新建的书签和仍为空的新建文件夹，绝不删除你后续新增或修改的内容；已关闭的标签页可在浏览器的“最近关闭的标签页”中重新打开。'
      )
      assert.deepEqual(await popup.evaluate(() => window.__t18a.calls.removedTabIds), [601, 602])

      // 3. New snapshot 「查看结果」 landing + conflict-protected undo preserving renamed/user-added items & non-empty folder
      const createdSnapshot = await popup.evaluate(async () => {
        const tree = await chrome.bookmarks.getTree()
        let found = null
        const walk = (nodes) => {
          for (const node of nodes) {
            if (!node.url && /^标签页快照 \d{4}-/.test(node.title || '')) found = node
            if (node.children?.length) walk(node.children)
          }
        }
        walk(tree)
        const children = await chrome.bookmarks.getChildren(found.id)
        return {
          folderId: found.id,
          folderTitle: found.title,
          children: children.map((c) => ({ id: c.id, title: c.title }))
        }
      })
      assert.deepEqual(
        createdSnapshot.children.map((c) => c.title),
        ['架构设计文档', '接口规范手册']
      )
      const viewResultBtn = popup.locator('#popup-open-tabs-archive-view-result')
      assert.equal(await viewResultBtn.textContent(), '查看结果')
      assert.equal(
        await viewResultBtn.getAttribute('aria-label'),
        `在书签列表中定位并查看「${createdSnapshot.folderTitle}」`
      )
      await viewResultBtn.click()
      await popup.locator('#popup-open-tabs-panel').waitFor({ state: 'hidden', timeout: 5_000 })
      await popup.waitForFunction(
        () => {
          const text = document.body.innerText || ''
          return text.includes('架构设计文档') && text.includes('接口规范手册') && !text.includes('既有参考资料')
        },
        undefined,
        { timeout: 5_000 }
      )
      await popup.locator('#popup-open-tabs-toggle').click()
      await popup.locator('#popup-open-tabs-archive-undo').waitFor({ state: 'visible', timeout: 5_000 })
      assert.equal(
        await popup.locator('#popup-open-tabs-archive-undo').getAttribute('aria-label'),
        '撤销本次标签页归档（仅移除本次新建的书签与空文件夹）'
      )

      const userAddedBmId = await popup.evaluate(
        async ({ folderId, renameId }) => {
          await chrome.bookmarks.update(renameId, { title: '架构设计文档（已手动改名）' })
          const added = await chrome.bookmarks.create({
            parentId: folderId,
            title: '用户后续新增书签',
            url: 'https://user-added.example.test/keep'
          })
          return added.id
        },
        { folderId: createdSnapshot.folderId, renameId: createdSnapshot.children[0].id }
      )
      await popup.locator('#popup-open-tabs-archive-undo').click()
      await popup.locator('[data-open-tabs-archive-feedback="true"][data-archive-undo-status="conflict-protected"]').waitFor({
        state: 'visible',
        timeout: 5_000
      })
      assert.equal(
        await popup.locator('[data-archive-feedback-message="true"]').textContent(),
        '已安全撤销 1 条新建书签；另有 1 条书签已被手动修改或移动、1 个文件夹包含其他内容，为防误删已自动保留。'
      )
      const afterConflict = await popup.evaluate(
        async (id) => (await chrome.bookmarks.getChildren(id)).map((c) => c.id).sort(),
        createdSnapshot.folderId
      )
      assert.deepEqual(afterConflict, [createdSnapshot.children[0].id, userAddedBmId].sort())

      // 4. Blocker #5 + To-Fix #2: duplicate-name nested target full path, rename-before-confirm refresh, active-search 「查看结果」 jump, and delete-before-confirm block
      await popup.locator('[data-open-tab-select="603"]').click()
      await popup.locator('#popup-open-tabs-archive-trigger').click()
      await popup.locator('#popup-open-tabs-folder-popover button', { hasText: '技术研究' }).first().click()
      await popup.locator('#popup-open-tabs-archive-preview').waitFor({ state: 'visible', timeout: 5_000 })
      // Uncheck close-after-archive so tab 603 remains open for subsequent scenarios
      const closeCheckbox4 = popup.getByRole('checkbox', { name: '归档后关闭原标签页' })
      if ((await closeCheckbox4.getAttribute('aria-checked')) === 'true') {
        await closeCheckbox4.click()
      }
      assert.equal(
        await popup.locator('[data-archive-preview-target="true"]').textContent(),
        `目标位置：${barTitle} > 研究部 > 技术研究`
      )
      assert.equal(
        await popup.locator('[data-archive-preview-structure="true"]').textContent(),
        `将直接把 1 条书签存入「${barTitle} > 研究部 > 技术研究」，不额外新建子文件夹。`
      )

      // Rename target folder while preview is open -> 1st confirm MUST NOT write, must refresh path & show T18A_PREVIEW_TARGET_CHANGED_HINT
      const createCountBeforeRenameConfirm = await popup.evaluate(() => window.__t18a.calls.bookmarksCreate)
      await popup.evaluate(async (id) => {
        await chrome.bookmarks.update(id, { title: '核心技术研究' })
      }, seeded.techAId)
      await popup.locator('#popup-open-tabs-preview-confirm').click()
      await popup.locator('[data-archive-preview-target-changed="true"]').waitFor({ state: 'visible', timeout: 5_000 })
      assert.equal(
        await popup.evaluate(() => window.__t18a.calls.bookmarksCreate),
        createCountBeforeRenameConfirm,
        'Renamed target must abort first confirm with 0 writes'
      )
      assert.equal(
        await popup.locator('[data-archive-preview-target="true"]').textContent(),
        `目标位置：${barTitle} > 研究部 > 核心技术研究`
      )
      assert.equal(
        await popup.locator('[data-archive-preview-target-changed="true"]').textContent(),
        `目标文件夹名称或路径已更新为「${barTitle} > 研究部 > 核心技术研究」，已刷新预览，请确认无误后再次点击「确认归档」。`
      )

      // 2nd confirm writes cleanly with updated full path
      await popup.locator('#popup-open-tabs-preview-confirm').click()
      await popup.locator('[data-open-tabs-archive-feedback="true"][data-archive-undo-status="archived"]').waitFor({
        state: 'visible',
        timeout: 5_000
      })
      assert.equal(
        await popup.locator('[data-archive-feedback-message="true"]').textContent(),
        `已归档 1 个标签页到「${barTitle} > 研究部 > 核心技术研究」`
      )
      const existingBeforeUndo = await popup.evaluate(
        async (id) => (await chrome.bookmarks.getChildren(id)).map((c) => c.title),
        seeded.techAId
      )
      assert.deepEqual(existingBeforeUndo, ['既有参考资料', '性能分析笔记'])

      // Set an active search query in popup chrome, reopen panel, click 「查看结果」 -> clears search, expands ancestor, selects exact target folder ID
      await popup.locator('#popup-open-tabs-close').click()
      await popup.locator('#popup-open-tabs-panel').waitFor({ state: 'hidden', timeout: 5_000 })
      await popup.locator('#search-input').fill('产品部既有项')
      await popup.waitForFunction(
        () => (document.getElementById('search-input')?.value || '') === '产品部既有项',
        undefined,
        { timeout: 3_000 }
      )
      await popup.locator('#popup-open-tabs-toggle').click()
      await popup.locator('#popup-open-tabs-archive-view-result').waitFor({ state: 'visible', timeout: 5_000 })
      await popup.locator('#popup-open-tabs-archive-view-result').click()
      await popup.locator('#popup-open-tabs-panel').waitFor({ state: 'hidden', timeout: 5_000 })
      await popup.waitForFunction(
        ({ deptId, targetId }) => {
          const searchVal = document.getElementById('search-input')?.value || ''
          const text = document.body.innerText || ''
          const deptExpanded =
            document
              .querySelector(`[data-folder-row-id="${deptId}"] [role="treeitem"]`)
              ?.getAttribute('aria-expanded') === 'true'
          const targetActive =
            document
              .querySelector(`[data-folder-row-id="${targetId}"] [role="treeitem"]`)
              ?.getAttribute('aria-current') === 'page'
          return (
            searchVal === '' &&
            deptExpanded &&
            targetActive &&
            text.includes('性能分析笔记') &&
            text.includes('既有参考资料') &&
            !text.includes('产品部既有项')
          )
        },
        { deptId: seeded.deptAId, targetId: seeded.techAId },
        { timeout: 5_000 }
      )

      // Reopen and undo existing-folder archive -> done-bookmarks-only
      await popup.locator('#popup-open-tabs-toggle').click()
      await popup.locator('#popup-open-tabs-archive-undo').click()
      await popup.locator('[data-open-tabs-archive-feedback="true"][data-archive-undo-status="done-bookmarks-only"]').waitFor({
        state: 'visible',
        timeout: 5_000
      })
      assert.equal(
        await popup.locator('[data-archive-feedback-message="true"]').textContent(),
        '已撤销本次归档，移除了 1 条新建书签，原有目标文件夹保持不变。'
      )
      const existingAfterUndo = await popup.evaluate(
        async (id) => (await chrome.bookmarks.getChildren(id)).map((c) => ({ id: c.id, title: c.title })),
        seeded.techAId
      )
      assert.deepEqual(existingAfterUndo, [{ id: seeded.preExistingBmId, title: '既有参考资料' }])

      // Deleted target before confirm -> 0 writes, shows T18A_PREVIEW_TARGET_MISSING_ERROR
      await popup.locator('[data-open-tab-select="603"]').click()
      await popup.locator('#popup-open-tabs-archive-trigger').click()
      await popup.locator('#popup-open-tabs-folder-popover button', { hasText: /^技术研究$/ }).first().click()
      await popup.locator('#popup-open-tabs-archive-preview').waitFor({ state: 'visible', timeout: 5_000 })
      assert.equal(
        await popup.locator('[data-archive-preview-target="true"]').textContent(),
        `目标位置：${barTitle} > 产品部 > 技术研究`
      )
      const createCountBeforeDeleteConfirm = await popup.evaluate(() => window.__t18a.calls.bookmarksCreate)
      await popup.evaluate(async (id) => {
        await chrome.bookmarks.removeTree(id)
      }, seeded.techBId)
      await popup.locator('#popup-open-tabs-preview-confirm').click()
      await popup.locator('#popup-open-tabs-archive-preview').waitFor({ state: 'hidden', timeout: 5_000 })
      assert.equal(await popup.evaluate(() => window.__t18a.calls.bookmarksCreate), createCountBeforeDeleteConfirm)
      assert.match(
        (await popup.locator('#popup-open-tabs-panel').textContent()) || '',
        /所选目标文件夹已被删除，未能开始归档；请重新选择目标文件夹后再试。/
      )

      // 5. Grouped snapshot folder + 800px zero-overflow + real group subfolder count & clean bottom-up undo
      await popup.locator('#popup-open-tabs-archive-trigger').click()
      await popup.locator('#popup-open-tabs-snapshot-folder-btn').click()
      await popup.locator('#popup-open-tabs-archive-preview[data-archive-structure-mode="grouped"]').waitFor({
        state: 'visible',
        timeout: 5_000
      })
      assert.match(
        (await popup.locator('[data-archive-preview-structure="true"]').textContent()) || '',
        /^将在「标签页快照」下新建文件夹「标签页快照 .+」，并按浏览器标签页组创建 1 个子文件夹（共 1 条书签）。$/
      )
      assert.equal(await popup.locator('[data-archive-preview-group="性能专项"]').isVisible(), true)
      assert.equal(await popup.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1), false)
      await popup.locator('#popup-open-tabs-preview-confirm').click()
      await popup.locator('[data-open-tabs-archive-feedback="true"][data-archive-undo-status="archived"]').waitFor({
        state: 'visible',
        timeout: 5_000
      })
      assert.equal(await popup.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1), false)
      const countPerfSubfolders = () =>
        popup.evaluate(async () => {
          const tree = await chrome.bookmarks.getTree()
          let count = 0
          const walk = (nodes) => {
            for (const node of nodes) {
              if (!node.url && node.title === '性能专项') count += 1
              if (node.children?.length) walk(node.children)
            }
          }
          walk(tree)
          return count
        })
      assert.equal(await countPerfSubfolders(), 1)
      await popup.locator('#popup-open-tabs-archive-undo').click()
      await popup.locator('[data-open-tabs-archive-feedback="true"][data-archive-undo-status="done-with-folders"]').waitFor({
        state: 'visible',
        timeout: 5_000
      })
      assert.equal(
        await popup.locator('[data-archive-feedback-message="true"]').textContent(),
        '已撤销本次归档，移除了 1 条新建书签与 2 个空文件夹。'
      )
      assert.equal(await countPerfSubfolders(), 0)
      await popup.close()

      // 6. Sidepanel 360px narrow-width zero-overflow audit
      const sidepanel = await session.context.newPage()
      attachPageListeners(sidepanel)
      await installT18aPopupMocks(sidepanel, {
        tabs: [
          { id: 701, windowId: 10, title: '移动端布局验证文档标题非常长用于测试省略截断与防溢出', url: 'https://mobile.example.test/layout', active: true, pinned: false, groupId: 88 }
        ],
        groups: [{ id: 88, title: '窄屏测试分组名称' }]
      })
      await sidepanel.setViewportSize({ width: 360, height: 760 })
      await sidepanel.goto(`chrome-extension://${extensionId}/src/sidepanel/sidepanel.html`, {
        waitUntil: 'domcontentloaded'
      })
      await sidepanel.locator('#popup-open-tabs-toggle').waitFor({ state: 'visible', timeout: 10_000 })
      await sidepanel.locator('#popup-open-tabs-toggle').click()
      await sidepanel.locator('[data-open-tab-select="701"]').waitFor({ state: 'visible', timeout: 5_000 })
      await sidepanel.locator('[data-open-tab-select="701"]').click()
      await sidepanel.locator('#popup-open-tabs-archive-trigger').click()
      await sidepanel.locator('#popup-open-tabs-snapshot-folder-btn').click()
      await sidepanel.locator('#popup-open-tabs-archive-preview').waitFor({ state: 'visible', timeout: 5_000 })
      assert.equal(await sidepanel.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1), false)
      await sidepanel.close()
    }
  })
})

test('T18a browser negative E2E: cross-panel undo mutex, mid-write tab drift skip-close, and partial write failure rollback without raw English leaks', async () => {
  await runT18aIsolatedAudit({
    runScenario: async ({ session, attachPageListeners }) => {
      const extensionId = session.extensionId
      const popup = await session.context.newPage()
      attachPageListeners(popup)
      await installT18aPopupMocks(popup, {
        tabs: [
          { id: 801, windowId: 12, title: '安全验证一', url: 'https://neg1.example.test/one', active: true, pinned: false, groupId: -1 },
          { id: 802, windowId: 12, title: '安全验证二', url: 'https://neg2.example.test/two', active: false, pinned: false, groupId: -1 },
          { id: 803, windowId: 12, title: '安全验证三', url: 'https://neg3.example.test/three', active: false, pinned: false, groupId: -1 }
        ]
      })

      await popup.setViewportSize({ width: 800, height: 640 })
      await popup.goto(`chrome-extension://${extensionId}/src/popup/popup.html`, {
        waitUntil: 'domcontentloaded'
      })
      await popup.evaluate(async () => {
        await chrome.storage.local.set({ curatorBookmarkOnboardingState: { completed: true } })
      })
      await popup.reload({ waitUntil: 'domcontentloaded' })
      await popup.locator('#popup-open-tabs-toggle').waitFor({ state: 'visible', timeout: 10_000 })
      await popup.locator('#popup-open-tabs-toggle').click()
      await popup.locator('[data-open-tab-row="801"]').waitFor({ state: 'visible', timeout: 5_000 })

      // Negative A (Blocker #2): Cross-panel close + reopen while undo is in-flight keeps undo locked at 撤销中…
      await popup.locator('[data-open-tab-select="801"]').click()
      await popup.locator('#popup-open-tabs-archive-trigger').click()
      await popup.locator('#popup-open-tabs-snapshot-folder-btn').click()
      await popup.locator('#popup-open-tabs-preview-confirm').click()
      await popup.locator('#popup-open-tabs-archive-undo').waitFor({ state: 'visible', timeout: 5_000 })

      await popup.evaluate(() => {
        window.__t18a.faults.deferRemoveOnce = true
        window.__t18a.calls.bookmarksRemove = 0
      })
      await popup.locator('#popup-open-tabs-archive-undo').click()
      await popup.waitForFunction(() => window.__t18a.faults.deferredRemoveStarted === true, undefined, {
        timeout: 5_000
      })
      // Unmount panel completely and remount while undo is still running
      await popup.locator('#popup-open-tabs-close').click()
      await popup.locator('#popup-open-tabs-panel').waitFor({ state: 'hidden', timeout: 5_000 })
      await popup.locator('#popup-open-tabs-toggle').click()
      await popup.locator('#popup-open-tabs-archive-undo').waitFor({ state: 'visible', timeout: 5_000 })
      assert.equal(await popup.locator('#popup-open-tabs-archive-undo').isDisabled(), true)
      assert.match((await popup.locator('#popup-open-tabs-archive-undo').textContent()) || '', /撤销中…/)
      assert.equal(await popup.evaluate(() => window.__t18a.calls.bookmarksRemove), 1)
      // Release deferred undo -> freshly remounted panel finishes cleanly
      await popup.evaluate(() => window.__t18a.faults.releaseDeferredRemove?.())
      await popup.locator('[data-open-tabs-archive-feedback="true"][data-archive-undo-status="done-with-folders"]').waitFor({
        state: 'visible',
        timeout: 5_000
      })
      await popup.locator('#popup-open-tabs-archive-dismiss').click()
      await popup.locator('#popup-open-tabs-archive-feedback').waitFor({ state: 'hidden', timeout: 5_000 })

      // Negative B (Blocker #6 + Logged #1): 2nd bookmark create fails with TEST_INTERNAL_WRITE_FAILED -> clean auto-rollback, 0 raw English, 0 closed tabs, retry works cleanly
      await popup.locator('[data-open-tab-select="801"]').click()
      await popup.locator('[data-open-tab-select="803"]').click()
      await popup.locator('#popup-open-tabs-archive-trigger').click()
      await popup.locator('#popup-open-tabs-snapshot-folder-btn').click()
      await popup.locator('#popup-open-tabs-archive-preview').waitFor({ state: 'visible', timeout: 5_000 })
      await popup.getByRole('checkbox', { name: '归档后关闭原标签页' }).click()
      await popup.evaluate(() => {
        window.__t18a.faults.bookmarkCreateCounter = 0
        window.__t18a.faults.failNthBookmarkCreate = 2
        window.__t18a.calls.removedTabIds.length = 0
      })
      await popup.locator('#popup-open-tabs-preview-confirm').click()
      await popup.waitForFunction(
        () => (document.getElementById('popup-open-tabs-panel')?.innerText || '').includes('归档写入中途失败，已自动回滚本次新建的书签与空文件夹'),
        undefined,
        { timeout: 5_000 }
      )
      const panelTextOnFail = (await popup.locator('#popup-open-tabs-panel').innerText()) || ''
      assert.equal(panelTextOnFail.includes('TEST_INTERNAL_WRITE_FAILED'), false, 'Raw English error must NEVER appear in UI')
      assert.deepEqual(await popup.evaluate(() => window.__t18a.calls.removedTabIds), [], '0 tabs may close on write failure')
      const inspectResiduals = () =>
        popup.evaluate(async () => {
          const tree = await chrome.bookmarks.getTree()
          const urls = []
          const snapshotFolders = []
          const walk = (nodes) => {
            for (const n of nodes) {
              if (n.url) urls.push(n.url)
              else if (/^标签页快照 \d{4}-/.test(n.title || '') || n.title === '回滚分组') {
                snapshotFolders.push(n.title)
              }
              if (n.children?.length) walk(n.children)
            }
          }
          walk(tree)
          return { urls, snapshotFolders }
        })
      assert.deepEqual(await inspectResiduals(), { urls: [], snapshotFolders: [] }, 'Auto-rollback must leave 0 residual bookmarks and 0 residual folders')

      // Negative B2 (R2 Blocker #4): 1st tab ungrouped + 2nd tab grouped fails -> inner cleans group folder -> strictly rolled-back with 0 residual bookmarks/folders
      await popup.locator('#popup-open-tabs-preview-cancel').click()
      await popup.locator('#popup-open-tabs-archive-preview').waitFor({ state: 'hidden', timeout: 5_000 })
      await popup.evaluate(() => {
        const t803 = window.__t18a.liveTabs.find((t) => t.id === 803)
        if (t803) t803.groupId = 91
        window.__t18a.liveGroups.push({ id: 91, title: '回滚分组' })
        window.__t18a.faults.bookmarkCreateCounter = 0
        window.__t18a.faults.failNthBookmarkCreate = 2
      })
      await popup.locator('#popup-open-tabs-close').click()
      await popup.locator('#popup-open-tabs-panel').waitFor({ state: 'hidden', timeout: 5_000 })
      await popup.locator('#popup-open-tabs-toggle').click()
      await popup.locator('[data-open-tab-select="801"]').waitFor({ state: 'visible', timeout: 5_000 })
      await popup.locator('[data-open-tab-select="801"]').click()
      await popup.locator('[data-open-tab-select="803"]').click()
      await popup.locator('#popup-open-tabs-archive-trigger').click()
      await popup.locator('#popup-open-tabs-snapshot-folder-btn').click()
      await popup.locator('#popup-open-tabs-archive-preview[data-archive-structure-mode="grouped"]').waitFor({
        state: 'visible',
        timeout: 5_000
      })
      await popup.locator('#popup-open-tabs-preview-confirm').click()
      await popup.waitForFunction(
        () => (document.getElementById('popup-open-tabs-panel')?.innerText || '').includes('归档写入中途失败，已自动回滚本次新建的书签与空文件夹'),
        undefined,
        { timeout: 5_000 }
      )
      assert.equal(await popup.locator('#popup-open-tabs-archive-feedback').isVisible(), false, 'Inner-cleaned group folder must NOT produce a retained feedback banner')
      assert.deepEqual(await inspectResiduals(), { urls: [], snapshotFolders: [] })

      // Negative B3 (R2 Blocker #3): 1st bookmark fails AND folder remove fails -> T18A_ARCHIVE_PARTIAL_FAIL_RETAINED_FOLDERS + Undo cleans folder with T18A_UNDO_DONE_FOLDERS_ONLY
      await popup.evaluate(() => {
        const t803 = window.__t18a.liveTabs.find((t) => t.id === 803)
        if (t803) t803.groupId = -1
        window.__t18a.liveGroups.length = 0
        window.__t18a.faults.bookmarkCreateCounter = 0
        window.__t18a.faults.failNthBookmarkCreate = 1
        window.__t18a.faults.blockFolderRemove = true
        window.__t18a.calls.removedTabIds.length = 0
      })
      await popup.locator('#popup-open-tabs-preview-cancel').click()
      await popup.locator('#popup-open-tabs-archive-preview').waitFor({ state: 'hidden', timeout: 5_000 })
      await popup.locator('#popup-open-tabs-archive-trigger').click()
      await popup.locator('#popup-open-tabs-snapshot-folder-btn').click()
      await popup.locator('#popup-open-tabs-archive-preview').waitFor({ state: 'visible', timeout: 5_000 })
      await popup.locator('#popup-open-tabs-preview-confirm').click()
      await popup.locator('[data-open-tabs-archive-feedback="true"][data-archive-undo-status="archived"]').waitFor({
        state: 'visible',
        timeout: 5_000
      })
      const retainedFoldersMsg = (await popup.locator('[data-archive-feedback-message="true"]').textContent()) || ''
      assert.equal(
        retainedFoldersMsg,
        '归档写入中途失败，新建书签已清理且未关闭原标签页，但仍有 1 个本次新建的文件夹未能自动删除；可点击「撤销归档」清理或点「查看结果」核对。'
      )
      assert.equal(retainedFoldersMsg.includes('FOLDER_REMOVE_ERROR'), false)
      assert.equal(await popup.locator('#popup-open-tabs-archive-undo').isVisible(), true)
      assert.equal(await popup.locator('#popup-open-tabs-archive-view-result').isVisible(), true)
      assert.equal((await inspectResiduals()).snapshotFolders.length, 1)

      await popup.evaluate(() => {
        window.__t18a.faults.failNthBookmarkCreate = 0
        window.__t18a.faults.bookmarkCreateCounter = 0
        window.__t18a.faults.blockFolderRemove = false
      })
      await popup.locator('#popup-open-tabs-archive-undo').click()
      await popup.locator('[data-open-tabs-archive-feedback="true"][data-archive-undo-status="done-folders-only"]').waitFor({
        state: 'visible',
        timeout: 5_000
      })
      assert.equal(
        await popup.locator('[data-archive-feedback-message="true"]').textContent(),
        '已撤销本次归档，移除了 1 个新建空文件夹。'
      )
      assert.deepEqual(await inspectResiduals(), { urls: [], snapshotFolders: [] })

      // Negative B4 (R2 Blocker #3 second-bookmark fail + folder remove fail): 1st bookmark cleaned, 1 folder retained -> Undo cleans folder
      await popup.locator('#popup-open-tabs-archive-dismiss').click()
      await popup.locator('#popup-open-tabs-archive-feedback').waitFor({ state: 'hidden', timeout: 5_000 })
      await popup.locator('[data-open-tab-select="801"]').click()
      await popup.locator('[data-open-tab-select="803"]').click()
      await popup.locator('#popup-open-tabs-archive-trigger').click()
      await popup.locator('#popup-open-tabs-snapshot-folder-btn').click()
      await popup.locator('#popup-open-tabs-archive-preview').waitFor({ state: 'visible', timeout: 5_000 })
      await popup.evaluate(() => {
        window.__t18a.faults.bookmarkCreateCounter = 0
        window.__t18a.faults.failNthBookmarkCreate = 2
        window.__t18a.faults.blockFolderRemove = true
        window.__t18a.calls.removedTabIds.length = 0
      })
      await popup.locator('#popup-open-tabs-preview-confirm').click()
      await popup.locator('[data-open-tabs-archive-feedback="true"][data-archive-undo-status="archived"]').waitFor({
        state: 'visible',
        timeout: 5_000
      })
      assert.equal(
        await popup.locator('[data-archive-feedback-message="true"]').textContent(),
        '归档写入中途失败，新建书签已清理且未关闭原标签页，但仍有 1 个本次新建的文件夹未能自动删除；可点击「撤销归档」清理或点「查看结果」核对。'
      )
      const residualsB4 = await inspectResiduals()
      assert.deepEqual(residualsB4.urls, [])
      assert.equal(residualsB4.snapshotFolders.length, 1)
      await popup.evaluate(() => {
        window.__t18a.faults.failNthBookmarkCreate = 0
        window.__t18a.faults.bookmarkCreateCounter = 0
        window.__t18a.faults.blockFolderRemove = false
      })
      await popup.locator('#popup-open-tabs-archive-undo').click()
      await popup.locator('[data-open-tabs-archive-feedback="true"][data-archive-undo-status="done-folders-only"]').waitFor({
        state: 'visible',
        timeout: 5_000
      })
      assert.equal(
        await popup.locator('[data-archive-feedback-message="true"]').textContent(),
        '已撤销本次归档，移除了 1 个新建空文件夹。'
      )
      assert.deepEqual(await inspectResiduals(), { urls: [], snapshotFolders: [] })

      // Negative C (R2 Blocker #2): Tab 801 receives a different pendingUrl while keeping old committed url -> skipped close while unchanged tab 802 closes cleanly
      await popup.locator('#popup-open-tabs-archive-dismiss').click()
      await popup.locator('#popup-open-tabs-archive-feedback').waitFor({ state: 'hidden', timeout: 5_000 })
      await popup.locator('[data-open-tab-select="801"]').click()
      await popup.locator('[data-open-tab-select="802"]').click()
      await popup.locator('#popup-open-tabs-archive-trigger').click()
      await popup.locator('#popup-open-tabs-snapshot-folder-btn').click()
      await popup.locator('#popup-open-tabs-archive-preview').waitFor({ state: 'visible', timeout: 5_000 })
      const closeCheckboxNegC = popup.getByRole('checkbox', { name: '归档后关闭原标签页' })
      if ((await closeCheckboxNegC.getAttribute('aria-checked')) !== 'true') {
        await closeCheckboxNegC.click()
      }
      await popup.evaluate(() => {
        window.__t18a.calls.removedTabIds.length = 0
        window.__t18a.faults.bookmarkCreateCounter = 0
        window.__t18a.faults.setPendingUrlOnFirstBookmarkCreate = {
          tabId: 801,
          pendingUrl: 'https://pending-nav.example.test/next-article'
        }
      })
      await popup.locator('#popup-open-tabs-preview-confirm').click()
      await popup.locator('[data-open-tabs-archive-feedback="true"][data-archive-undo-status="archived"]').waitFor({
        state: 'visible',
        timeout: 5_000
      })
      assert.deepEqual(
        await popup.evaluate(() => window.__t18a.calls.removedTabIds),
        [802],
        'Tab 801 navigating via pendingUrl MUST NOT be closed; only unchanged tab 802 may close'
      )
      assert.match(
        (await popup.locator('[data-archive-feedback-message="true"]').textContent()) || '',
        /但有 1 个原标签页未能关闭，请手动处理。$/
      )
      await popup.close()
    }
  })
})

test('T18a R4 browser E2E: latest target wins over late reads, unreadable target keeps its full path, retry, committed-url drift, and folder-only conflict', async () => {
  await runT18aIsolatedAudit({
    runScenario: async ({ session, attachPageListeners }) => {
      const popup = await session.context.newPage()
      attachPageListeners(popup)
      await installT18aPopupMocks(popup, {
        tabs: [901, 902, 903].map((id) => ({
          id, windowId: 14, title: `目标验证${id}`, url: `https://target${id}.example.test/doc`, active: id === 901, pinned: false, groupId: -1
        }))
      })
      await popup.setViewportSize({ width: 800, height: 640 })
      await popup.goto(`chrome-extension://${session.extensionId}/src/popup/popup.html`, { waitUntil: 'domcontentloaded' })
      const seeded = await popup.evaluate(async () => {
        const make = (parentId, title) => chrome.bookmarks.create({ parentId, title }).then((node) => node.id)
        const [bar] = await chrome.bookmarks.getChildren('0')
        const research = await make(await make(bar.id, '研究部'), '技术研究')
        const product = await make(await make(bar.id, '产品部'), '技术研究')
        await chrome.storage.local.set({ curatorBookmarkOnboardingState: { completed: true } })
        return { bar: bar.title, research, product }
      })
      await popup.reload({ waitUntil: 'domcontentloaded' })

      const preview = popup.locator('#popup-open-tabs-archive-preview')
      const target = popup.locator('[data-archive-preview-target="true"]')
      const message = popup.locator('[data-archive-feedback-message="true"]')
      const setFaults = (patch) => popup.evaluate((next) => Object.assign(window.__t18a.faults, next), patch)
      const openPanel = async () => {
        await popup.locator('#popup-open-tabs-toggle').click()
        await popup.locator('[data-open-tab-row="901"]').waitFor({ state: 'visible', timeout: 10_000 })
      }
      const chooseFolder = async (index) => {
        await popup.locator('#popup-open-tabs-archive-trigger').click()
        await popup.locator('#popup-open-tabs-folder-popover button', { hasText: /^技术研究$/ }).nth(index).click()
      }
      const chooseHeldResearch = async () => {
        await setFaults({ deferGetTreeOnce: true })
        await chooseFolder(0)
        await popup.waitForFunction(() => Boolean(window.__t18a.faults.releaseDeferredGetTree), undefined, { timeout: 5_000 })
      }
      const releaseHeldRead = () => popup.evaluate(async () => {
        window.__t18a.faults.releaseDeferredGetTree()
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      })
      const titlesIn = (id) => popup.evaluate(async (folderId) => (await chrome.bookmarks.getChildren(folderId)).map((node) => node.title), id)
      const waitUndoStatus = (status) =>
        popup.locator(`[data-open-tabs-archive-feedback="true"][data-archive-undo-status="${status}"]`).waitFor({ state: 'visible', timeout: 5_000 })
      const cancelPreview = async () => {
        await popup.locator('#popup-open-tabs-preview-cancel').click()
        await preview.waitFor({ state: 'hidden', timeout: 5_000 })
      }
      await openPanel()
      await popup.locator('[data-open-tab-select="901"]').click()

      // 1. An unreadable target still names its whole path, and confirming re-verifies it before any write.
      await setFaults({ failGetTreeOnce: true })
      await chooseFolder(0)
      await preview.waitFor({ state: 'visible', timeout: 5_000 })
      const fallbackTarget = (await target.textContent()) || ''
      assert.deepEqual(fallbackTarget.replace('目标位置：', '').split(/ [>/] /), [seeded.bar, '研究部', '技术研究'])
      const writesBefore = await popup.evaluate(() => window.__t18a.calls.bookmarksCreate)
      await popup.locator('#popup-open-tabs-preview-confirm').click()
      await popup.locator('[data-archive-preview-target-changed="true"]').waitFor({ state: 'visible', timeout: 5_000 })
      assert.equal(await target.textContent(), `目标位置：${seeded.bar} > 研究部 > 技术研究`)
      assert.equal(await popup.evaluate(() => window.__t18a.calls.bookmarksCreate), writesBefore)
      await cancelPreview()

      // 2. A read held for the first choice must not reopen after cancel, after closing the panel, or once the picker is open again.
      await chooseHeldResearch()
      await chooseFolder(1)
      await preview.waitFor({ state: 'visible', timeout: 5_000 })
      await cancelPreview()
      await releaseHeldRead()
      assert.equal(await preview.count(), 0, 'a cancelled preview must stay closed')

      await chooseHeldResearch()
      await popup.locator('#popup-open-tabs-archive-trigger').click()
      await popup.locator('#popup-open-tabs-folder-popover').waitFor({ state: 'visible', timeout: 5_000 })
      await releaseHeldRead()
      assert.equal(await preview.count(), 0, 'choosing again must discard the earlier choice')
      await popup.keyboard.press('Escape')
      await popup.locator('#popup-open-tabs-folder-popover').waitFor({ state: 'hidden', timeout: 5_000 })

      const filter = popup.locator('#popup-open-tabs-filter')
      await filter.fill('目标验证')
      await chooseHeldResearch()
      await popup.locator('#popup-open-tabs-folder-popover').waitFor({ state: 'hidden', timeout: 5_000 })
      await filter.press('Escape')
      await popup.waitForFunction(() => document.getElementById('popup-open-tabs-filter')?.value === '', undefined, { timeout: 5_000 })
      await releaseHeldRead()
      assert.equal(await preview.count(), 0, 'clearing the filter with Escape must discard the pending choice')

      await chooseHeldResearch()
      await popup.locator('#popup-open-tabs-close').click()
      await releaseHeldRead()
      await popup.locator('#popup-open-tabs-panel').waitFor({ state: 'hidden', timeout: 5_000 })
      await openPanel()
      assert.equal(await preview.count(), 0, 'closing the panel must discard the pending choice')

      // 3. The last chosen folder stays the confirmed target when the earlier read answers late.
      await popup.locator('[data-open-tab-select="901"]').click()
      await chooseHeldResearch()
      await chooseFolder(1)
      await preview.waitFor({ state: 'visible', timeout: 5_000 })
      const productTarget = `目标位置：${seeded.bar} > 产品部 > 技术研究`
      assert.equal(await target.textContent(), productTarget)
      await releaseHeldRead()
      assert.equal(await target.textContent(), productTarget)
      await popup.locator('#popup-open-tabs-preview-confirm').click()
      await waitUndoStatus('archived')
      assert.deepEqual([await titlesIn(seeded.research), await titlesIn(seeded.product)], [[], ['目标验证901']])
      await popup.locator('#popup-open-tabs-archive-undo').click()
      await waitUndoStatus('done-bookmarks-only')
      assert.deepEqual(await titlesIn(seeded.product), [])
      await popup.locator('#popup-open-tabs-archive-dismiss').click()

      // 4. A rolled back archive can be retried from the same preview.
      await popup.locator('[data-open-tab-select="901"]').click()
      await popup.locator('[data-open-tab-select="903"]').click()
      await setFaults({ bookmarkCreateCounter: 0, failNthBookmarkCreate: 2 })
      await chooseFolder(1)
      await popup.locator('#popup-open-tabs-preview-confirm').click()
      await popup.locator('#popup-open-tabs-panel').getByText('归档写入中途失败，已自动回滚本次新建的书签与空文件夹，且未关闭任何原标签页；请稍后重试。', { exact: true }).waitFor({ state: 'visible', timeout: 5_000 })
      assert.deepEqual(await titlesIn(seeded.product), [])
      await setFaults({ bookmarkCreateCounter: 0, failNthBookmarkCreate: 0 })
      await popup.locator('#popup-open-tabs-preview-confirm').click()
      await waitUndoStatus('archived')
      assert.deepEqual(await titlesIn(seeded.product), ['目标验证901', '目标验证903'])
      await popup.locator('#popup-open-tabs-archive-dismiss').click()

      // 5. After a folder-only receipt, content the user adds is reported as protected.
      await popup.locator('[data-open-tab-select="901"]').click()
      await setFaults({ bookmarkCreateCounter: 0, failNthBookmarkCreate: 1, blockFolderRemove: true })
      await popup.locator('#popup-open-tabs-archive-trigger').click()
      await popup.locator('#popup-open-tabs-snapshot-folder-btn').click()
      await popup.locator('#popup-open-tabs-preview-confirm').click()
      await waitUndoStatus('archived')
      await popup.evaluate(async () => {
        const [folder] = (await chrome.bookmarks.search({})).filter((node) => !node.url && /^标签页快照 \d{4}-/.test(node.title))
        await chrome.bookmarks.create({ parentId: folder.id, title: '用户新增', url: 'https://mine.example.test/' })
      })
      await setFaults({ failNthBookmarkCreate: 0, blockFolderRemove: false })
      await popup.locator('#popup-open-tabs-archive-undo').click()
      await waitUndoStatus('conflict-protected')
      assert.equal(await message.textContent(), '已安全撤销 0 条新建书签；另有 0 条书签已被手动修改或移动、1 个文件夹包含其他内容，为防误删已自动保留。')
      assert.equal(await popup.evaluate(async () => (await chrome.bookmarks.search({ url: 'https://mine.example.test/' })).length), 1)
      await popup.locator('#popup-open-tabs-archive-dismiss').click()

      // 6. A tab whose committed url changes during the write stays open; the unchanged one closes.
      await popup.locator('[data-open-tab-select="901"]').click()
      await popup.locator('[data-open-tab-select="902"]').click()
      await chooseFolder(0)
      await popup.getByRole('checkbox', { name: '归档后关闭原标签页' }).click()
      await setFaults({ bookmarkCreateCounter: 0, navigateTabOnFirstBookmarkCreate: { tabId: 901, newUrl: 'https://drifted.example.test/changed-mid-write' } })
      await popup.locator('#popup-open-tabs-preview-confirm').click()
      await waitUndoStatus('archived')
      assert.deepEqual(await popup.evaluate(() => window.__t18a.calls.removedTabIds), [902])
      assert.match((await message.textContent()) || '', /但有 1 个原标签页未能关闭，请手动处理。$/)
      await popup.close()
    }
  })
})
