import assert from 'node:assert/strict'
import test from 'node:test'
import {
  isDisclosureSettled,
  measureFormLayout,
  runDomainRulesAuditLifecycle,
  waitForDisclosureSettled
} from './domain-rules-semantics-harness.mjs'

const RULES_STORAGE_KEY = 'curatorBookmarkRoutingRules'

async function seedRulesAndBookmarks(page, { rules, bookmarks }) {
  return page.evaluate(
    async ({ storageKey, rulesToSeed, bookmarksToSeed }) => {
      await chrome.storage.local.set({ [storageKey]: rulesToSeed })
      const tree = await chrome.bookmarks.getTree()
      const roots = tree[0]?.children ?? []
      for (const root of roots) {
        for (const child of [...(root.children ?? [])]) {
          if (child.url) await chrome.bookmarks.remove(child.id)
          else await chrome.bookmarks.removeTree(child.id)
        }
      }
      const bar = roots.find((node) => node.id === '1') || roots[0]
      // Auto-routing only moves new bookmarks out of root folders, so a subfolder keeps sample order stable.
      const library = await chrome.bookmarks.create({ parentId: bar.id, title: '样本库' })
      const created = []
      for (const item of bookmarksToSeed) {
        const node = await chrome.bookmarks.create({ parentId: library.id, title: item.title, url: item.url })
        created.push({ id: node.id, title: item.title, url: item.url })
      }
      return { parentId: library.id, created }
    },
    { storageKey: RULES_STORAGE_KEY, rulesToSeed: rules, bookmarksToSeed: bookmarks }
  )
}

async function tabUntilSelectorFocused(page, selector, { maxTabs = 20 } = {}) {
  for (let i = 0; i < maxTabs; i += 1) {
    await page.keyboard.press('Tab')
    const matched = await page.evaluate(
      (sel) => Boolean(document.activeElement && document.activeElement.matches(sel)),
      selector
    )
    if (matched) return true
  }
  return false
}

async function waitForSelectorText(page, selector, expectedText) {
  await page.waitForFunction(
    ({ sel, expected }) => {
      const el = document.querySelector(sel)
      return Boolean(el && el.innerText.trim() === expected)
    },
    { sel: selector, expected: expectedText }
  )
}

async function waitForTooltipText(page, expectedText) {
  await page.waitForFunction(
    (expected) => {
      const tips = [...document.querySelectorAll('.t-tooltip')]
      return tips.some((el) => (el.textContent ?? '').trim() === expected)
    },
    expectedText
  )
}

/** Holds the opening disclosure early in its transition, the moment a slow machine may click in. */
async function holdOpeningDisclosure(page, open) {
  await page.evaluate(() => document.documentElement.style.setProperty('--acc-expand', '60000ms'))
  await open()
  await page.waitForFunction(() => {
    const opening = document.getAnimations().find((item) => item.transitionProperty === 'grid-template-rows' &&
      item.effect.target.querySelector('form[aria-label="新建规则"]'))
    if (!opening) return false
    opening.pause()
    opening.currentTime = 1500
    window.__heldDisclosure = opening
    return true
  })
  await page.evaluate(() => document.documentElement.style.removeProperty('--acc-expand'))
}

/** Ends the menu's exit transition right after a reopen is requested in the same frame, before React can commit it. */
async function reopenAsMenuExitEnds(page, trigger, option) {
  await trigger.click()
  await option.waitFor({ state: 'visible' })
  await page.evaluate(() => {
    const popup = document.querySelector('.base-select-popup')
    window.__menuExit = new Promise((resolve) => {
      const hold = () => {
        if (!popup.isConnected) return void resolve([])
        const exits = popup.hasAttribute('data-ending-style') ? popup.getAnimations() : []
        if (!exits.length) return void requestAnimationFrame(hold)
        exits.forEach((item) => item.pause())
        resolve(exits)
      }
      hold()
    })
  })
  await option.click()
  const held = await trigger.evaluate(async (button) => {
    const exits = await window.__menuExit
    for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) {
      const EventType = type.startsWith('pointer') ? PointerEvent : MouseEvent
      button.dispatchEvent(new EventType(type, { bubbles: true, cancelable: true, button: 0, detail: 1, pointerType: 'mouse' }))
    }
    await new Promise((resolve) => requestAnimationFrame(() => { exits.forEach((item) => item.finish()); resolve() }))
    return exits.length
  })
  assert.ok(held > 0, 'The menu exit must be animated for this check to mean anything')
}

async function readPreviewSamples(form) {
  return form.locator('[data-rule-live-preview-list="true"] > li').evaluateAll((items) =>
    items.map((item) => ({
      title: item.querySelector('span')?.innerText.trim() ?? '',
      badges: [...item.querySelectorAll('[data-shadowed-item-badge="true"]')].map((el) => el.innerText.trim()),
      reasons: [...item.querySelectorAll('[data-shadowed-item-reason="true"]')].map((el) => el.innerText.trim())
    }))
  )
}

function shadowedSamples(titles, ruleName) {
  return titles.map((title) => ({
    title,
    badges: ['被前序规则遮蔽'],
    reasons: [`将被优先级更高的规则「${ruleName}」优先命中，本条规则不会对此书签生效。`]
  }))
}

test('T12b E2E: full R1+R2+R3 semantics, strict validation, idempotence, literal templates, disabled-none, smooth collapse, IME/Tab a11y, error recovery & generation isolation', async () => {
  const result = await runDomainRulesAuditLifecycle({
    runScenario: async ({ session, fixture, attachPageListeners }) => {
      const optionsUrl = `chrome-extension://${session.extensionId}/src/options/options.html#rules`

      // Probe local fixture first so NetLog proves real HTTP observation.
      const probePage = await session.context.newPage()
      attachPageListeners(probePage)
      await probePage.goto(fixture.url, { waitUntil: 'domcontentloaded' })
      await probePage.close()
      assert.equal(fixture.wasPageServed(), true, 'local NetLog fixture probe page must be served')

      const page = await session.context.newPage()
      attachPageListeners(page)
      await page.setViewportSize({ width: 1280, height: 900 })
      await page.goto(optionsUrl, { waitUntil: 'domcontentloaded' })

      const seedRules = [
        {
          id: 'r-disabled-top',
          enabled: false,
          name: '停用前序',
          field: 'domain',
          operator: 'contains',
          pattern: 'github.com',
          targetFolderPath: '停用',
          addTags: [],
          createdAt: 1700000000001
        },
        {
          id: 'r-win-a',
          enabled: true,
          name: 'A$&',
          field: 'url',
          operator: 'contains',
          pattern: '/docs/',
          targetFolderPath: '文档',
          addTags: [],
          createdAt: 1700000000002
        },
        {
          id: 'r-win-b',
          enabled: true,
          name: '规则B',
          field: 'url',
          operator: 'contains',
          pattern: '/blog/',
          targetFolderPath: '博客',
          addTags: [],
          createdAt: 1700000000003
        },
        {
          id: 'r-target',
          enabled: true,
          name: 'rate$&{position}',
          field: 'domain',
          operator: 'contains',
          pattern: 'github.com',
          targetFolderPath: '开发',
          addTags: [],
          createdAt: 1700000000004
        },
        {
          id: 'r-tutorial',
          enabled: true,
          name: '教程合集',
          field: 'title',
          operator: 'contains',
          pattern: '教程',
          targetFolderPath: '',
          addTags: ['教程'],
          createdAt: 1700000000005
        },
        {
          id: 'r-disabled-bottom',
          enabled: false,
          name: '停用全遮蔽',
          field: 'domain',
          operator: 'contains',
          pattern: 'github.com',
          targetFolderPath: '备选',
          addTags: [],
          createdAt: 1700000000006
        }
      ]
      const seedBookmarks = [
        ...Array.from({ length: 7 }, (_, idx) => ({
          title: `GitHub Docs ${idx + 1}`,
          url: `https://docs.github.com/docs/guide-${idx + 1}`
        })),
        { title: 'GitHub 教程指南', url: 'https://docs.github.com/docs/guide-8' },
        ...Array.from({ length: 2 }, (_, idx) => ({
          title: `GitHub Blog ${idx + 1}`,
          url: `https://github.com/blog/post-${idx + 1}`
        })),
        { title: 'React 进阶教程', url: 'https://example.com/en/article/2026-guide?lang=zh' },
        { title: 'MyGitHub Lookalike', url: 'https://mygithub.com/home' },
        { title: 'Docsite Lookalike', url: 'https://docsite.com/guide' },
        { title: 'FakeGitHub Lookalike', url: 'https://fakegithub.com/news' },
        { title: 'Muenchen IDN Guide', url: 'https://münchen.de/guide' },
        { title: 'Codex Intro', url: 'https://codex.dev/intro' }
      ]
      await seedRulesAndBookmarks(page, { rules: seedRules, bookmarks: seedBookmarks })
      await page.reload({ waitUntil: 'domcontentloaded' })
      await page.locator('[data-rule-row-id="r-target"]').waitFor({ state: 'visible' })

      // 1. Top hints verbatim + disabled/winner rows have zero shadow badges + partial shadow on r-tutorial.
      assert.equal(
        (await page.locator('[data-rules-priority-hint="true"]').innerText()).trim(),
        '规则按从上到下的优先级顺序匹配，每条书签仅套用第一条命中的已启用规则；可上移或下移调整优先级。'
      )
      assert.equal(
        (await page.locator('[data-rules-reorder-hint="true"]').innerText()).trim(),
        '通过规则右侧的上移、下移按钮调整顺序，排在前面的规则优先命中。'
      )
      for (const noBadgeId of ['r-disabled-top', 'r-win-a', 'r-win-b', 'r-disabled-bottom']) {
        assert.equal(
          await page.locator(`[data-rule-row-id="${noBadgeId}"] [data-rule-shadow-badge]`).count(),
          0,
          `${noBadgeId} must not show shadow badge`
        )
      }
      const tutorialBadge = page.locator('[data-rule-row-id="r-tutorial"] [data-rule-shadow-badge="partial"]')
      await tutorialBadge.waitFor({ state: 'visible' })
      assert.equal((await tutorialBadge.innerText()).trim(), '部分被遮蔽（1）')

      // 2. Multi-winner shadowing (8+2) + R3 Blocker #4 literal A$& + RollingNumber + real Tab tooltip.
      const targetRow = page.locator('[data-rule-row-id="r-target"]')
      const fullBadge = targetRow.locator('[data-rule-shadow-badge="full"]')
      await fullBadge.waitFor({ state: 'visible' })
      assert.equal((await fullBadge.innerText()).trim(), '已全部被遮蔽')
      const fullHint = targetRow.locator('[data-rule-shadow-full-hint="true"]')
      assert.equal(
        (await fullHint.innerText()).trim(),
        '符合本规则的 10 条书签均会被多条更靠前的规则优先命中（「A$&」8 条、「规则B」2 条），可将本规则上移以提高优先级。'
      )
      assert.ok((await fullHint.locator('.t-rolling-number').count()) >= 3, 'Full hint must use RollingNumber')

      await targetRow.locator('[data-rule-edit="r-target"]').focus()
      assert.equal(
        await tabUntilSelectorFocused(page, '[data-rule-row-id="r-target"] [data-rule-shadow-badge="full"]', { maxTabs: 6 }),
        true,
        'Must reach shadowed badge via real Tab navigation'
      )
      await waitForTooltipText(
        page,
        '全库匹配中有 10 条符合本规则的书签会被多条更靠前的规则优先命中（「A$&」8 条、「规则B」2 条）；如需让本规则生效，请将其上移。'
      )

      // Toggle r-win-b OFF -> r-target switches to partial (8) + single-winner literal A$& tooltip + RollingNumber.
      await page.locator('[data-rule-row-id="r-win-b"] [role="switch"]').click()
      const partialBadge = targetRow.locator('[data-rule-shadow-badge="partial"]')
      await partialBadge.waitFor({ state: 'visible' })
      assert.equal((await partialBadge.innerText()).trim(), '部分被遮蔽（8）')
      assert.ok((await partialBadge.locator('.t-rolling-number').count()) >= 1, 'Partial badge must use RollingNumber')
      await targetRow.locator('[data-rule-edit="r-target"]').focus()
      assert.equal(
        await tabUntilSelectorFocused(page, '[data-rule-row-id="r-target"] [data-rule-shadow-badge="partial"]', { maxTabs: 6 }),
        true
      )
      await waitForTooltipText(
        page,
        '全库匹配中有 8 条符合本规则的书签会被更靠前的规则「A$&」优先命中；如需让本规则生效，请将其上移。'
      )

      // 3. R2 Blocker #6 + R3 Blocker #1: all 4 disabled-rule preview states (hits / all-shadowed / partial / 0-hit + save enabled:false).
      await page.locator('[data-rule-edit="r-disabled-top"]').click()
      await waitForSelectorText(
        page,
        '[data-rule-row-id="r-disabled-top"] [data-rule-live-preview-summary="true"]',
        '当前规则已停用，保存后不会生效；启用后预计可生效 10 条书签（共扫描 16 条）。'
      )
      assert.ok(
        (await page.locator('[data-rule-row-id="r-disabled-top"] [data-rule-live-preview-summary="true"] .t-rolling-number').count()) >= 2
      )

      await page.locator('[data-rule-edit="r-disabled-bottom"]').click()
      await waitForSelectorText(
        page,
        '[data-rule-row-id="r-disabled-bottom"] [data-rule-live-preview-summary="true"]',
        '当前规则已停用，保存后不会生效；匹配到的 10 条书签也均会被前序规则遮蔽，需启用并上移本规则后才会生效。'
      )

      await page.locator('[data-rule-row-id="r-target"] [role="switch"]').click()
      await waitForSelectorText(
        page,
        '[data-rule-row-id="r-disabled-bottom"] [data-rule-live-preview-summary="true"]',
        '当前规则已停用，保存后不会生效；启用后预计可生效 2 条，另有 8 条会被前序规则遮蔽（共匹配 10 条）。'
      )

      // R3 Blocker #1: disabled rule with 0 hits renders T12B_LIVE_PREVIEW_DISABLED_NONE and saves with enabled: false!
      const disabledBottomInput = page.locator('#rules-edit-r-disabled-bottom-pattern')
      await disabledBottomInput.fill('missing.invalid')
      await waitForSelectorText(
        page,
        '[data-rule-row-id="r-disabled-bottom"] [data-rule-live-preview-summary="true"]',
        '当前规则已停用，保存后不会生效；当前书签库中暂无匹配此条件的书签，启用后才会对新收藏书签生效。'
      )
      await disabledBottomInput.focus()
      await page.keyboard.press('Enter')
      await disabledBottomInput.waitFor({ state: 'hidden' })
      const savedDisabledRule = await page.evaluate(async (storageKey) => {
        const stored = await chrome.storage.local.get(storageKey)
        return (stored[storageKey] || []).find((r) => r.id === 'r-disabled-bottom') || null
      }, RULES_STORAGE_KEY)
      assert.equal(savedDisabledRule?.enabled, false, 'Saved disabled rule must remain enabled: false')
      assert.equal(savedDisabledRule?.pattern, 'missing.invalid')

      await page.locator('[data-rule-row-id="r-target"] [role="switch"]').click()
      await page.locator('[data-rule-row-id="r-win-b"] [role="switch"]').click()

      // 4. R1 empty preview + 6-way semantic stability + normal Esc cancel + IME Enter/Esc guard.
      const newForm = page.locator('form[aria-label="新建规则"]')
      await holdOpeningDisclosure(page, () => page.locator('#rules-new-rule').click())
      const patternInput = newForm.locator('#rules-new-pattern')
      const semanticHint = newForm.locator('[data-rule-semantic-hint="true"]')
      const keyboardHint = newForm.locator('[data-rule-keyboard-hint="true"]')

      assert.equal(
        (await newForm.locator('[data-rule-live-preview-summary="true"]').innerText()).trim(),
        '输入匹配内容后，将实时预览书签库中的命中情况。'
      )
      assert.equal(
        (await keyboardHint.innerText()).trim(),
        '按 Enter 保存规则，按 Esc 取消编辑；修改条件时会自动更新下方预览。'
      )

      const folderControl = newForm.locator('#rules-new-folder')
      assert.ok(
        (await semanticHint.boundingBox()) && (await keyboardHint.boundingBox()) && (await folderControl.boundingBox()),
        'Semantic hint, keyboard hint and folder control must be laid out'
      )
      const measure = () => measureFormLayout(newForm, {
        hint: '[data-rule-semantic-hint="true"]',
        key: '[data-rule-keyboard-hint="true"]',
        folder: '#rules-new-folder'
      })
      const clickField = (label) => newForm.locator('button', { hasText: label }).first().click()

      // Clicking into a half-open disclosure scrolls it: the viewport moves, the layout does not.
      assert.equal(await isDisclosureSettled(newForm), false, 'A held disclosure must not count as settled')
      const heldBase = await measure()
      await clickField('域名')
      const heldNext = await measure()
      assert.ok(
        Math.abs(heldNext.key.viewportY - heldBase.key.viewportY) > 1,
        `The click must reproduce the scroll inside the half-open disclosure (${heldBase.key.viewportY} -> ${heldNext.key.viewportY})`
      )
      assert.ok(Math.abs(heldNext.key.y - heldBase.key.y) <= 1, `Layout moved in the half-open disclosure from ${heldBase.key.y} to ${heldNext.key.y}`)
      await page.evaluate(() => window.__heldDisclosure.finish())
      await waitForDisclosureSettled(newForm)

      const selectOp = async (label) => {
        const trigger = newForm.locator('button[aria-label="匹配方式"]')
        if ((await trigger.innerText()).trim() === label) return
        await trigger.click()
        await page.locator('[role="option"]', { hasText: label }).click()
      }
      const fieldModes = [
        { field: '域名', op: '包含', placeholder: '例如 github.com', desc: '按域名边界匹配：如填 github.com 会命中自身及 docs.github.com 等子域名，不会误匹配 mygithub.com；粘贴完整网址会自动提取域名。' },
        { field: '域名', op: '等于', placeholder: '例如 github.com', desc: '仅精确匹配该主域名（自动忽略 www.），不包含其他子域名。' },
        { field: '域名', op: '开头是', placeholder: '例如 github.com', desc: '按点号分段匹配开头：如填 docs 会命中 docs.github.com，不会误匹配 docsite.com。' },
        { field: '域名', op: '结尾是', placeholder: '例如 github.com', desc: '按域名边界匹配结尾：如填 github.com 会命中自身及各级子域名，不会误匹配 fakegithub.com。' },
        { field: '网址', op: '包含', placeholder: '例如 /docs/ 或 */blog/*', desc: '匹配完整网址中的路径或参数片段（不区分大小写，支持 * 通配符），例如 /docs/ 或 */blog/*。' },
        { field: '标题', op: '包含', placeholder: '例如 教程', desc: '匹配书签标题中的关键词（不区分大小写，支持 * 通配符），例如 教程 或 周报。' }
      ]
      // A menu reopened while its exit ends must show its options, not stay expanded and empty.
      const operatorTrigger = newForm.locator('button[aria-label="匹配方式"]')
      const equalsOption = page.locator('[role="option"]', { hasText: '等于' })
      const currentOption = page.locator('[role="option"]', { hasText: '包含' })
      await reopenAsMenuExitEnds(page, operatorTrigger, currentOption)
      await page.waitForFunction((button) => button.getAttribute('aria-expanded') === 'true', await operatorTrigger.elementHandle())
      await equalsOption.waitFor({ state: 'visible' })
      await page.keyboard.press('Escape')
      await page.locator('[role="listbox"]').waitFor({ state: 'detached' })

      // At 1280px every hint fits one line; at 390px they wrap differently and only the reserve keeps the rows still.
      for (const width of [1280, 390]) {
        await page.setViewportSize({ width, height: 900 })
        await waitForDisclosureSettled(newForm)
        const base = await measure()
        for (const mode of fieldModes) {
          await clickField(mode.field)
          await selectOp(mode.op)
          assert.equal(await patternInput.getAttribute('placeholder'), mode.placeholder)
          assert.equal((await semanticHint.innerText()).trim(), mode.desc)
          const next = await measure()
          const at = `on ${mode.field}/${mode.op} at ${width}px`
          assert.ok(Math.abs(next.hint.height - base.hint.height) <= 1, `Semantic hint jumped from ${base.hint.height} to ${next.hint.height} ${at}`)
          assert.ok(next.hint.clipped <= 1, `Semantic hint hides ${next.hint.clipped}px ${at}`)
          for (const [row, label] of [['key', 'Row below semantic hint'], ['folder', 'Folder control']]) {
            for (const axis of ['y', 'inForm']) {
              assert.ok(Math.abs(next[row][axis] - base[row][axis]) <= 1, `${label} shifted (${axis}) from ${base[row][axis]} to ${next[row][axis]} ${at}`)
            }
          }
        }
      }
      await page.setViewportSize({ width: 1280, height: 900 })

      // R1: normal Esc closes New Rule editor cleanly.
      await patternInput.focus()
      await page.keyboard.press('Escape')
      await newForm.waitFor({ state: 'hidden' })

      // Re-open New Rule editor and install storage write spy for strict zero-write delta verification.
      await page.locator('#rules-new-rule').click()
      await newForm.waitFor({ state: 'visible' })
      await page.evaluate((storageKey) => {
        window.__t12bRuleStorageWrites = 0
        const origSet = chrome.storage.local.set.bind(chrome.storage.local)
        chrome.storage.local.set = (items, ...rest) => {
          if (items && Object.prototype.hasOwnProperty.call(items, storageKey)) {
            window.__t12bRuleStorageWrites += 1
          }
          return origSet(items, ...rest)
        }
      }, RULES_STORAGE_KEY)

      // IME composition Enter/Esc must neither submit nor cancel and must produce 0 storage writes.
      await patternInput.fill('example.org')
      await newForm.locator('#rules-new-tags').fill('ime-tag')
      await patternInput.focus()
      await patternInput.evaluate((el) => {
        el.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: 'zhong' }))
      })
      await page.keyboard.press('Enter')
      await page.keyboard.press('Escape')
      assert.equal(await newForm.isVisible(), true, 'Editor must stay open during IME composition Enter/Esc')
      assert.equal(await page.evaluate(() => window.__t12bRuleStorageWrites), 0, 'IME Enter must produce 0 storage writes')
      await patternInput.evaluate((el) => {
        el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '中' }))
      })

      // 5. R2 Blocker #1 + R3 Pending Fix #1: all 3 invalid domain inputs blocked with strict 0 storage write delta!
      const invalidCases = [
        'https://demo:dummy@docs.github.com:65536/ex',
        'https://docs.github.com:65536/ex',
        'docs.github.com:0'
      ]
      const writesBeforeInvalid = await page.evaluate(() => window.__t12bRuleStorageWrites)
      for (const badInput of invalidCases) {
        await patternInput.fill(badInput)
        await page.waitForFunction(
          () => document.querySelector('form[aria-label="新建规则"] [data-rule-live-preview="true"]')?.getAttribute('data-live-preview-phase') === 'invalid'
        )
        assert.equal(
          (await newForm.locator('[data-rule-live-preview-summary="true"]').innerText()).trim(),
          '请输入有效的域名或完整网址（例如 github.com），不能包含账号密码或无效端口。'
        )
        assert.equal(await newForm.locator('[data-live-preview-item]').count(), 0)
        await patternInput.focus()
        await page.keyboard.press('Enter')
        await waitForSelectorText(
          page,
          'form[aria-label="新建规则"] #rules-new-error',
          '请输入有效的域名或完整网址（例如 github.com），不能包含账号密码或无效端口。'
        )
        assert.equal(await newForm.isVisible(), true)
      }
      assert.equal(
        await page.evaluate(() => window.__t12bRuleStorageWrites) - writesBeforeInvalid,
        0,
        'All 3 invalid domain submissions must write 0 times to chrome.storage.local'
      )

      // Credentials with a valid port must be refused on their own, not because of a bad port.
      const writesBeforeCredentials = await page.evaluate(() => window.__t12bRuleStorageWrites)
      await patternInput.fill('https://demo:dummy@docs.github.com:443/ex')
      await waitForSelectorText(page, 'form[aria-label="新建规则"] #rules-new-error', '')
      await patternInput.focus()
      await page.keyboard.press('Enter')
      await waitForSelectorText(
        page,
        'form[aria-label="新建规则"] #rules-new-error',
        '请输入有效的域名或完整网址（例如 github.com），不能包含账号密码或无效端口。'
      )
      assert.equal(await newForm.isVisible(), true)
      assert.equal(
        await page.evaluate(() => window.__t12bRuleStorageWrites) - writesBeforeCredentials,
        0,
        'Credentials with a valid port must write 0 times to chrome.storage.local'
      )
      const storedAfterInvalid = await page.evaluate(
        async (storageKey) => JSON.stringify(await chrome.storage.local.get(storageKey)),
        RULES_STORAGE_KEY
      )
      assert.equal(storedAfterInvalid.includes('demo:dummy'), false)
      assert.equal(storedAfterInvalid.includes('65536'), false)
      assert.equal(storedAfterInvalid.includes('docs.github.com:0'), false)

      // 6. R3 Blocker #3 idempotence (www.www / www.www.www + %67) + R1 8-item samples/badge/reason + Tab focus to <ul> + Blocker #7 smooth collapse.
      for (const multiWwwInput of ['https://www.www.%67ithub.com/a', 'https://www.www.www.%67ithub.com/a']) {
        await patternInput.fill(multiWwwInput)
        await waitForSelectorText(
          page,
          'form[aria-label="新建规则"] [data-rule-live-preview-summary="true"]',
          '匹配到 10 条书签，但均会被前序规则遮蔽；保存后需上移本规则才会生效。'
        )
        await patternInput.blur()
        assert.equal(await patternInput.inputValue(), 'github.com')
        assert.equal(
          (await newForm.locator('[data-rule-live-preview-summary="true"]').innerText()).trim(),
          '匹配到 10 条书签，但均会被前序规则遮蔽；保存后需上移本规则才会生效。'
        )
      }

      const truncatedEl = newForm.locator('[data-rule-live-preview-truncated="true"]')
      assert.equal((await truncatedEl.innerText()).trim(), '仅展示前 8 条示例，共匹配 10 条。')
      assert.ok((await truncatedEl.locator('.t-rolling-number').count()) >= 2, 'Truncated notice must use RollingNumber')
      assert.equal(await newForm.locator('[data-live-preview-item]').count(), 8)
      assert.deepEqual(
        await readPreviewSamples(newForm),
        shadowedSamples([...Array.from({ length: 7 }, (_, idx) => `GitHub Docs ${idx + 1}`), 'GitHub 教程指南'], 'A$&'),
        'Every one of the 8 samples must carry its own badge and reason'
      )
      assert.equal((await newForm.locator('[data-shadowed-item-badge="true"]').first().innerText()).trim(), '被前序规则遮蔽')
      assert.equal(
        (await newForm.locator('[data-shadowed-item-reason="true"]').first().innerText()).trim(),
        '将被优先级更高的规则「A$&」优先命中，本条规则不会对此书签生效。'
      )

      const previewList = newForm.locator('ul[data-rule-live-preview-list="true"]')
      assert.equal(await previewList.getAttribute('aria-label'), '当前规则的全库实时匹配预览')
      assert.equal(await previewList.getAttribute('tabindex'), '0')
      await newForm.locator('button[type="submit"]').focus()
      assert.equal(await tabUntilSelectorFocused(page, 'ul[data-rule-live-preview-list="true"]', { maxTabs: 6 }), true)

      // Blocker #7 smooth collapse + R1 enabled 0-hit summary (no catch(() => 0)!).
      await page.emulateMedia({ reducedMotion: 'no-preference' })
      await patternInput.click()
      const openHeight = await newForm.locator('[data-rule-live-preview="true"] .t-acc-panel').evaluate((el) => el.getBoundingClientRect().height)
      assert.ok(openHeight >= 150, `Expected open preview list height >= 150px, got ${openHeight}`)
      await page.evaluate(() => {
        window.__t12bCollapseFrames = []
        const panel = document.querySelector('form[aria-label="新建规则"] [data-rule-live-preview="true"] .t-acc-panel')
        if (!panel) throw new Error('Expected .t-acc-panel before collapse starts')
        const start = performance.now()
        const sample = () => {
          if (!panel.isConnected) return
          window.__t12bCollapseFrames.push(Math.round(panel.getBoundingClientRect().height * 10) / 10)
          if (performance.now() - start < 320) requestAnimationFrame(sample)
        }
        requestAnimationFrame(sample)
      })
      await patternInput.fill('missing.invalid')
      await waitForSelectorText(
        page,
        'form[aria-label="新建规则"] [data-rule-live-preview-summary="true"]',
        '当前书签库中暂无匹配此条件的书签，保存后仍会对新收藏书签生效。'
      )
      await page.waitForFunction(() => {
        const preview = document.querySelector('form[aria-label="新建规则"] [data-rule-live-preview="true"]')
        if (!preview) throw new Error('Expected live preview section to remain mounted')
        const panel = preview.querySelector('.t-acc-panel')
        return !panel || panel.getBoundingClientRect().height <= 2
      })
      const collapseFrames = await page.evaluate(() => window.__t12bCollapseFrames)
      const intermediateFrames = collapseFrames.filter((h) => h > 15 && h < openHeight - 15)
      assert.ok(
        intermediateFrames.length >= 1,
        `Expected smooth intermediate collapse frames between 15px and ${openHeight - 15}px, got ${JSON.stringify(collapseFrames)}`
      )

      // 7. R3 Pending Fix #1 + Blocker #3: dedicated real-submit & storage readback for percent-encoded AND IDN with triple-www!
      await patternInput.fill('https://www.www.www.%63odex.dev/intro')
      await waitForSelectorText(
        page,
        'form[aria-label="新建规则"] [data-rule-live-preview-summary="true"]',
        '预计生效 1 条书签（共扫描 16 条）。'
      )
      await patternInput.blur()
      assert.equal(await patternInput.inputValue(), 'codex.dev')
      assert.equal(
        (await newForm.locator('[data-rule-live-preview-summary="true"]').innerText()).trim(),
        '预计生效 1 条书签（共扫描 16 条）。'
      )
      await newForm.locator('#rules-new-tags').fill('编码域名')
      const writesBeforeLegitSave = await page.evaluate(() => window.__t12bRuleStorageWrites)
      await newForm.locator('button[type="submit"]').click()
      await newForm.waitFor({ state: 'hidden' })
      const afterCodexSave = await page.evaluate(async (storageKey) => {
        const stored = await chrome.storage.local.get(storageKey)
        const rules = stored[storageKey] || []
        const domIds = [...document.querySelectorAll('#rules-rules-panel [data-rule-row-id]')].map((el) => el.getAttribute('data-rule-row-id'))
        return { lastRule: rules.at(-1) || null, lastDomId: domIds.at(-1) || '' }
      }, RULES_STORAGE_KEY)
      assert.equal(
        await page.evaluate(() => window.__t12bRuleStorageWrites) - writesBeforeLegitSave,
        1,
        'A legitimate save must be counted by the storage write spy'
      )
      assert.equal(afterCodexSave.lastRule?.pattern, 'codex.dev')
      assert.equal(afterCodexSave.lastRule?.name, 'codex.dev')
      assert.equal(afterCodexSave.lastDomId, afterCodexSave.lastRule?.id, 'New rule must be appended at end')

      await page.locator('#rules-new-rule').click()
      await newForm.waitFor({ state: 'visible' })
      await patternInput.fill('https://www.www.www.münchen.de/guide')
      await waitForSelectorText(
        page,
        'form[aria-label="新建规则"] [data-rule-live-preview-summary="true"]',
        '预计生效 1 条书签（共扫描 16 条）。'
      )
      await patternInput.blur()
      assert.equal(await patternInput.inputValue(), 'xn--mnchen-3ya.de')
      assert.equal(
        (await newForm.locator('[data-rule-live-preview-summary="true"]').innerText()).trim(),
        '预计生效 1 条书签（共扫描 16 条）。'
      )
      await newForm.locator('#rules-new-tags').fill('国际域名')
      await newForm.locator('button[type="submit"]').click()
      await newForm.waitFor({ state: 'hidden' })
      const afterIdnSave = await page.evaluate(async (storageKey) => {
        const stored = await chrome.storage.local.get(storageKey)
        const rules = stored[storageKey] || []
        const domIds = [...document.querySelectorAll('#rules-rules-panel [data-rule-row-id]')].map((el) => el.getAttribute('data-rule-row-id'))
        return { lastRule: rules.at(-1) || null, lastDomId: domIds.at(-1) || '' }
      }, RULES_STORAGE_KEY)
      assert.equal(afterIdnSave.lastRule?.pattern, 'xn--mnchen-3ya.de')
      assert.equal(afterIdnSave.lastRule?.name, 'xn--mnchen-3ya.de')
      assert.equal(afterIdnSave.lastDomId, afterIdnSave.lastRule?.id, 'New IDN rule must be appended at end')

      // 8. R1 continuous move-up convergence + aria-live="polite" + R3 Blocker #4 literal rate$&{position} + edit scope & enabled partial shadow!
      const moveUpTarget = page.locator('[data-rule-move="r-target:up"]')
      await moveUpTarget.click()
      await page.waitForFunction(() => {
        const el = document.querySelector('[data-rules-reorder-live="true"]')
        return el?.getAttribute('aria-live') === 'polite' && el.textContent?.trim() === '已将规则「rate$&{position}」移至第 3 位。'
      })
      assert.equal(
        await page.evaluate(() => Boolean(document.querySelector('[data-rule-row-id="r-target"]')?.contains(document.activeElement))),
        true,
        'Focus must stay in moved row after 1st move-up'
      )
      await page.waitForFunction(
        () =>
          document.querySelector('[data-rule-row-id="r-target"] [data-rule-shadow-badge="partial"]')?.innerText?.trim() === '部分被遮蔽（8）' &&
          document.querySelector('[data-rule-row-id="r-win-b"] [data-rule-shadow-badge="full"]')?.innerText?.trim() === '已全部被遮蔽'
      )

      // Edit r-target at position 3 (between r-win-a and r-win-b): enabled partial shadowing + truncation!
      await page.locator('[data-rule-edit="r-target"]').click()
      await waitForSelectorText(
        page,
        '[data-rule-row-id="r-target"] [data-rule-live-preview-summary="true"]',
        '预计生效 2 条，另有 8 条会被前序规则遮蔽（共匹配 10 条）。'
      )
      assert.equal(
        (await page.locator('[data-rule-row-id="r-target"] [data-rule-live-preview-truncated="true"]').innerText()).trim(),
        '仅展示前 8 条示例，共匹配 10 条。'
      )
      await page.locator('#rules-edit-r-target-pattern').press('Escape')
      await page.locator('#rules-edit-r-target-pattern').waitFor({ state: 'hidden' })

      // Move r-target up a 2nd time (pos 3 -> pos 2, above r-win-a): both rows converge!
      await moveUpTarget.click()
      await page.waitForFunction(() => {
        const el = document.querySelector('[data-rules-reorder-live="true"]')
        return el?.getAttribute('aria-live') === 'polite' && el.textContent?.trim() === '已将规则「rate$&{position}」移至第 2 位。'
      })
      await page.waitForFunction(
        () =>
          document.querySelectorAll('[data-rule-row-id="r-target"] [data-rule-shadow-badge]').length === 0 &&
          document.querySelector('[data-rule-row-id="r-win-a"] [data-rule-shadow-badge="full"]')?.innerText?.trim() === '已全部被遮蔽'
      )
      assert.equal(
        await page.evaluate(() => Boolean(document.querySelector('[data-rule-row-id="r-target"]')?.contains(document.activeElement))),
        true,
        'Focus must stay in moved row after 2nd move-up'
      )

      // Edit r-target at position 2: excludes following rules (r-win-a, r-win-b) -> 10 effective hits!
      await page.locator('[data-rule-edit="r-target"]').click()
      await waitForSelectorText(
        page,
        '[data-rule-row-id="r-target"] [data-rule-live-preview-summary="true"]',
        '预计生效 10 条书签（共扫描 16 条）。'
      )
      await page.locator('#rules-edit-r-target-pattern').press('Escape')
      await page.locator('#rules-edit-r-target-pattern').waitFor({ state: 'hidden' })

      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)
      assert.equal(overflow, false, 'Options rules page must have zero horizontal overflow')
      await page.close()

      // 9. R2 Blocker #3: bookmark tree failure renders T12B_LIVE_PREVIEW_LOAD_ERROR without raw leak and auto-recovers on edit.
      const errPage = await session.context.newPage()
      attachPageListeners(errPage)
      await errPage.addInitScript(() => {
        window.__t12bFailGetTree = true
        const originalGetTree = chrome.bookmarks.getTree.bind(chrome.bookmarks)
        chrome.bookmarks.getTree = (...args) => {
          if (window.__t12bFailGetTree) {
            return Promise.reject(new Error('RAW_INTERNAL_TREE_BOOM'))
          }
          return originalGetTree(...args)
        }
      })
      await errPage.goto(optionsUrl, { waitUntil: 'domcontentloaded' })
      await errPage.locator('#rules-new-rule').waitFor({ state: 'visible' })
      await errPage.locator('#rules-new-rule').click()
      const errForm = errPage.locator('form[aria-label="新建规则"]')
      await errForm.locator('#rules-new-pattern').fill('github.com')
      await errPage.waitForFunction(
        () => document.querySelector('form[aria-label="新建规则"] [data-rule-live-preview="true"]')?.getAttribute('data-live-preview-phase') === 'error'
      )
      const errSummary = (await errForm.locator('[data-rule-live-preview-summary="true"]').innerText()).trim()
      assert.equal(errSummary, '暂时无法读取书签库，未能生成实时匹配预览；请稍后重试或刷新页面。')
      assert.equal(errSummary.includes('RAW_INTERNAL_TREE_BOOM'), false)

      await errPage.evaluate(() => {
        window.__t12bFailGetTree = false
      })
      await errForm.locator('#rules-new-pattern').fill('docsite.com')
      await waitForSelectorText(
        errPage,
        'form[aria-label="新建规则"] [data-rule-live-preview-summary="true"]',
        '预计生效 1 条书签（共扫描 16 条）。'
      )
      await errPage.close()

      // 10. R2 Blocker #4: strict monotonic generation guard (hold A -> add 17th bookmark -> release A stays loading -> release B shows 11).
      const genPage = await session.context.newPage()
      attachPageListeners(genPage)
      await genPage.addInitScript(() => {
        const originalGetTree = chrome.bookmarks.getTree.bind(chrome.bookmarks)
        window.__t12bHeldCalls = []
        chrome.bookmarks.getTree = (callback) => {
          const snapshotPromise = originalGetTree()
          let release
          const gate = new Promise((resolve) => {
            release = resolve
          })
          window.__t12bHeldCalls.push({ release })
          const gated = gate.then(() => snapshotPromise)
          if (typeof callback === 'function') {
            gated.then((tree) => callback(tree))
            return undefined
          }
          return gated
        }
      })
      await genPage.goto(optionsUrl, { waitUntil: 'domcontentloaded' })
      await genPage.waitForFunction(() => window.__t12bHeldCalls.length >= 1)
      await genPage.locator('#rules-new-rule').click()
      const genForm = genPage.locator('form[aria-label="新建规则"]')
      await genForm.locator('#rules-new-pattern').fill('github.com')
      assert.equal(
        await genForm.locator('[data-rule-live-preview="true"]').getAttribute('data-live-preview-phase'),
        'loading'
      )
      assert.equal(
        (await genForm.locator('[data-rule-live-preview-summary="true"]').innerText()).trim(),
        '正在匹配书签库…'
      )

      const beforeCreateCount = await genPage.evaluate(() => window.__t12bHeldCalls.length)
      await genPage.evaluate(async () => {
        await chrome.bookmarks.create({
          parentId: '1',
          title: 'GitHub Fresh 11th',
          url: 'https://github.com/issues/fresh-11'
        })
      })
      await genPage.waitForFunction((prev) => window.__t12bHeldCalls.length > prev, beforeCreateCount)

      await genPage.evaluate((staleCount) => {
        for (let i = 0; i < staleCount; i += 1) window.__t12bHeldCalls[i].release()
      }, beforeCreateCount)
      await genPage.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))
      assert.equal(
        await genForm.locator('[data-rule-live-preview="true"]').getAttribute('data-live-preview-phase'),
        'loading',
        'Releasing stale generation A must NOT end loading state'
      )
      assert.equal(
        (await genForm.locator('[data-rule-live-preview-summary="true"]').innerText()).trim(),
        '正在匹配书签库…'
      )

      await genPage.evaluate((staleCount) => {
        for (let i = staleCount; i < window.__t12bHeldCalls.length; i += 1) window.__t12bHeldCalls[i].release()
      }, beforeCreateCount)
      await waitForSelectorText(
        genPage,
        'form[aria-label="新建规则"] [data-rule-live-preview-summary="true"]',
        '匹配到 11 条书签，但均会被前序规则遮蔽；保存后需上移本规则才会生效。'
      )
      await genPage.close()
    }
  })

  assert.deepEqual(result.blockedOutbound, [], `Blocked outbound requests: ${JSON.stringify(result.blockedOutbound)}`)
  assert.deepEqual(result.netLogViolations, [], `NetLog outbound violations: ${JSON.stringify(result.netLogViolations)}`)
  assert.deepEqual(result.runtimeErrors, [], `Runtime / SW / probe errors: ${JSON.stringify(result.runtimeErrors)}`)
})

test('T12b E2E: Enter in the tag input creates a single-winner fully shadowed rule, which converges after toggling and reordering', async () => {
  const result = await runDomainRulesAuditLifecycle({
    runScenario: async ({ session, fixture, attachPageListeners }) => {
      const probePage = await session.context.newPage()
      attachPageListeners(probePage)
      await probePage.goto(fixture.url, { waitUntil: 'domcontentloaded' })
      await probePage.close()

      const page = await session.context.newPage()
      attachPageListeners(page)
      await page.setViewportSize({ width: 1280, height: 900 })
      await page.goto(`chrome-extension://${session.extensionId}/src/options/options.html#rules`, { waitUntil: 'domcontentloaded' })

      const seedRule = (id, enabled, name, field, pattern, tag, createdAt) => ({
        id, enabled, name, field, operator: 'contains', pattern, targetFolderPath: '', addTags: [tag], createdAt
      })
      const docsBookmarks = [
        { title: 'GitHub Actions 文档', url: 'https://docs.github.com/en/actions' },
        { title: 'GitHub 教程指南', url: 'https://docs.github.com/en/tutorial' },
        ...Array.from({ length: 6 }, (_, idx) => ({
          title: `Docs Guide ${idx + 1}`,
          url: `https://docs.github.com/en/guide-${idx + 1}`
        }))
      ]
      await seedRulesAndBookmarks(page, {
        rules: [
          seedRule('r-disabled', false, '停用兜底', 'url', 'https://', '停用', 100),
          seedRule('r-github-all', true, 'GitHub 全局', 'domain', 'github.com', '开源', 200),
          seedRule('r-tutorial', true, '教程合集', 'title', '教程', '教程', 300)
        ],
        bookmarks: [
          { title: 'GitHub Codex', url: 'https://github.com/openai/codex' },
          { title: 'React 官网', url: 'https://www.github.com/facebook/react' },
          ...docsBookmarks,
          { title: 'MyGitHub 社区', url: 'https://mygithub.com/fake' },
          { title: 'DocSite 入门', url: 'https://docsite.com/start' },
          { title: 'FakeGitHub 新闻', url: 'https://fakegithub.com/news' },
          { title: 'React 进阶教程', url: 'https://example.com/en/blog/2026-guide?lang=zh' },
          { title: '示例文档', url: 'https://example.com/docs/intro' }
        ]
      })
      await page.reload({ waitUntil: 'domcontentloaded' })
      const badgeOf = (id, status) => `[data-rule-row-id="${id}"] [data-rule-shadow-badge="${status}"]`
      await waitForSelectorText(page, badgeOf('r-tutorial', 'partial'), '部分被遮蔽（1）')
      assert.equal(await page.locator('[data-rule-row-id="r-disabled"] [data-rule-shadow-badge]').count(), 0)
      assert.equal(await page.locator('[data-rule-row-id="r-github-all"] [data-rule-shadow-badge]').count(), 0)

      await page.locator('#rules-new-rule').click()
      const form = page.locator('form[aria-label="新建规则"]')
      await form.locator('button[aria-label="匹配方式"]').click()
      await page.locator('[role="option"]', { hasText: '等于' }).click()
      await form.locator('#rules-new-pattern').fill('HTTPS://docs.github.com:443/en')
      await waitForSelectorText(
        page,
        'form[aria-label="新建规则"] [data-rule-live-preview-summary="true"]',
        '匹配到 8 条书签，但均会被前序规则遮蔽；保存后需上移本规则才会生效。'
      )
      assert.deepEqual(
        await readPreviewSamples(form),
        shadowedSamples(docsBookmarks.map((item) => item.title), 'GitHub 全局')
      )

      await form.locator('#rules-new-tags').fill('文档')
      await form.locator('#rules-new-tags').press('Enter')
      await form.waitFor({ state: 'hidden' })

      const created = await page.evaluate(async (storageKey) => {
        const rules = (await chrome.storage.local.get(storageKey))[storageKey] || []
        const rowIds = [...document.querySelectorAll('#rules-rules-panel [data-rule-row-id]')].map((el) => el.getAttribute('data-rule-row-id'))
        return { rules, rowIds }
      }, RULES_STORAGE_KEY)
      const newRule = created.rules.at(-1)
      assert.equal(created.rules.length, 4)
      assert.deepEqual(created.rowIds, ['r-disabled', 'r-github-all', 'r-tutorial', newRule.id])
      assert.equal(newRule.field, 'domain')
      assert.equal(newRule.operator, 'equals')
      assert.equal(newRule.pattern, 'docs.github.com')
      assert.equal(newRule.enabled, true)
      assert.deepEqual(newRule.addTags, ['文档'])

      const fullHint = `[data-rule-row-id="${newRule.id}"] [data-rule-shadow-full-hint="true"]`
      const singleWinnerHint = '符合本规则的 8 条书签均会被更靠前的规则「GitHub 全局」优先命中，可将本规则上移以提高优先级。'
      await waitForSelectorText(page, badgeOf(newRule.id, 'full'), '已全部被遮蔽')
      await waitForSelectorText(page, fullHint, singleWinnerHint)

      // Disabling the broad rule clears one row and leaves the new one partially shadowed by the tutorial rule.
      const githubSwitch = page.locator('[data-rule-row-id="r-github-all"] [role="switch"]')
      await githubSwitch.click()
      await page.locator('[data-rule-row-id="r-tutorial"] [data-rule-shadow-badge]').waitFor({ state: 'detached' })
      await waitForSelectorText(page, badgeOf(newRule.id, 'partial'), '部分被遮蔽（1）')
      await page.locator(fullHint).waitFor({ state: 'detached' })
      await githubSwitch.click()
      await waitForSelectorText(page, badgeOf(newRule.id, 'full'), '已全部被遮蔽')
      await waitForSelectorText(page, fullHint, singleWinnerHint)
      await waitForSelectorText(page, badgeOf('r-tutorial', 'partial'), '部分被遮蔽（1）')

      // Moving the new rule above the former winner turns that winner into partial.
      for (const position of [3, 2]) {
        await page.locator(`[data-rule-move="${newRule.id}:up"]`).click()
        await page.waitForFunction(
          (expected) => {
            const live = document.querySelector('[data-rules-reorder-live="true"]')
            return live?.getAttribute('aria-live') === 'polite' && live.textContent?.trim() === expected
          },
          `已将规则「docs.github.com」移至第 ${position} 位。`
        )
        assert.equal(
          await page.evaluate((id) => Boolean(document.querySelector(`[data-rule-row-id="${id}"]`)?.contains(document.activeElement)), newRule.id),
          true,
          `Focus must stay in the moved row at position ${position}`
        )
      }
      await page.locator(`[data-rule-row-id="${newRule.id}"] [data-rule-shadow-badge]`).waitFor({ state: 'detached' })
      await waitForSelectorText(page, badgeOf('r-github-all', 'partial'), '部分被遮蔽（8）')

      for (const [id, summary] of [
        [newRule.id, '预计生效 8 条书签（共扫描 15 条）。'],
        ['r-github-all', '预计生效 2 条，另有 8 条会被前序规则遮蔽（共匹配 10 条）。']
      ]) {
        await page.locator(`[data-rule-edit="${id}"]`).click()
        await waitForSelectorText(page, `[data-rule-row-id="${id}"] [data-rule-live-preview-summary="true"]`, summary)
        await page.locator(`#rules-edit-${id}-pattern`).press('Escape')
        await page.locator(`#rules-edit-${id}-pattern`).waitFor({ state: 'hidden' })
      }
      await page.close()
    }
  })

  assert.deepEqual(result, { blockedOutbound: [], netLogViolations: [], runtimeErrors: [] })
})
