import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { test } from 'node:test'
import { withIsolatedT19Session, withManagedPage } from './t19-browser-harness.mjs'

const INVALID_FOLDER = '文件内文件夹需要以“/”开头，且不能以“/”结尾。'
const FOLDER_DESCRIPTION =
  '仅同步书签文件中的这一个文件夹（例如 /工作/文档），不影响文件内的其他内容。不存在的文件夹会自动创建。留空则同步整个文件。'
const BROWSER_SYNC_WARNING =
  '浏览器自带的书签同步也在同步此文件夹。同时使用 Curator 同步可能会导致书签重复，或让已删除的书签重新出现。建议改选仅保存在本设备的文件夹，或在浏览器设置中关闭自带的书签同步。'

async function openSyncSection(page, session) {
  await page.goto(`${session.extensionBaseUrl}/src/options/options.html#backup`, { waitUntil: 'domcontentloaded' })
  await page.locator('#settings-sync button[aria-label="添加同步"]').waitFor({ state: 'visible' })
  // The permission prompt is browser UI, and an isolated profile has no account that syncs bookmarks.
  await page.evaluate(() => {
    window.__permissionRequests = 0
    chrome.permissions.request = async () => {
      window.__permissionRequests += 1
      return true
    }
    const getTree = chrome.bookmarks.getTree.bind(chrome.bookmarks)
    chrome.bookmarks.getTree = async () => {
      const tree = await getTree()
      tree[0].children.find((node) => node.id === '2').syncing = true
      return tree
    }
  })
}

const readProfiles = (page) =>
  page.evaluate(async () => {
    const key = 'curatorSync:accounts'
    return Object.values(JSON.parse((await chrome.storage.local.get(key))[key] || '{}'))
  })

const settleAnimations = (locator) =>
  locator.evaluate(async (node) => {
    const finite = node.getAnimations({ subtree: true }).filter((item) => item.effect?.getComputedTiming().iterations !== Infinity)
    await Promise.allSettled(finite.map((item) => item.finished))
  })

async function chooseFolder(page, dialog, name) {
  await dialog.getByRole('combobox', { name: '要同步的本地文件夹' }).click()
  await page.getByRole('option', { name, exact: true }).click()
}

test('T10g browser: the folder inside the bookmarks file is validated before any prompt, saved, and shown again', async () => {
  await withIsolatedT19Session(async (session) => {
    await withManagedPage(session.context, async (page) => {
      await openSyncSection(page, session)
      await page.locator('#settings-sync button[aria-label="添加同步"]').click()
      const dialog = page.getByRole('dialog', { name: '添加同步' })
      const folderInput = dialog.getByLabel('文件内文件夹', { exact: true })
      await folderInput.waitFor({ state: 'visible' })
      assert.equal(await folderInput.getAttribute('placeholder'), '留空同步整个文件，如 /工作/文档')
      const description = await folderInput.evaluate((input) =>
        document.getElementById(input.getAttribute('aria-describedby'))?.textContent
      )
      assert.equal(description, FOLDER_DESCRIPTION)

      await dialog.getByLabel('WebDAV 地址').fill('http://127.0.0.1:9/dav/')
      await dialog.getByRole('checkbox', { name: '书签变化后同步' }).click()
      await dialog.getByRole('combobox', { name: '定时同步间隔' }).click()
      await page.getByRole('option', { name: '不定时' }).click()

      const footer = dialog.locator('.curator-dialog-footer')
      const footerBefore = await footer.boundingBox()
      await folderInput.fill('工作/')
      await dialog.getByRole('button', { name: '添加', exact: true }).click()
      await dialog.getByRole('alert').filter({ hasText: INVALID_FOLDER }).waitFor({ state: 'visible' })
      assert.deepEqual(await footer.boundingBox(), footerBefore, 'the error must not move the dialog footer')
      assert.equal(await page.evaluate(() => window.__permissionRequests), 0, 'an invalid path must not ask for access')
      assert.deepEqual(await readProfiles(page), [])

      await folderInput.fill('/工作/文档')
      await dialog.getByRole('button', { name: '添加', exact: true }).click()
      await dialog.waitFor({ state: 'hidden' })
      const [profile, ...others] = await readProfiles(page)
      assert.deepEqual(others, [])
      assert.equal(profile.type, 'webdav')
      assert.equal(profile.bookmark_file_folder, '/工作/文档')
      assert.equal(await page.evaluate(() => window.__permissionRequests), 1)

      await page.locator('#settings-sync').getByRole('button', { name: /设置/ }).first().click()
      const editor = page.getByRole('dialog', { name: '同步设置' })
      assert.equal(await editor.getByLabel('文件内文件夹', { exact: true }).inputValue(), '/工作/文档')
      await editor.getByLabel('文件内文件夹', { exact: true }).fill('/')
      await editor.getByRole('button', { name: '保存', exact: true }).click()
      await editor.waitFor({ state: 'hidden' })
      assert.equal((await readProfiles(page))[0].bookmark_file_folder, '/')
    })
  })
})

async function withCountingWebDavServer(run) {
  const requests = []
  const server = createServer((request, response) => {
    requests.push(request.method)
    response.writeHead(request.method === 'OPTIONS' ? 204 : 207, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'PROPFIND',
      'Access-Control-Allow-Headers': 'authorization, depth',
      'Access-Control-Allow-Private-Network': 'true'
    })
    response.end()
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  try {
    await run({ url: `http://127.0.0.1:${server.address().port}/dav/`, requests })
  } finally {
    server.closeAllConnections()
    await new Promise((resolve) => server.close(resolve))
  }
}

test('T10g browser: testing a connection refuses an invalid folder before asking for access or reaching the server', async () => {
  await withCountingWebDavServer(async ({ url, requests }) => {
    await withIsolatedT19Session(async (session) => {
      await withManagedPage(session.context, async (page) => {
        await openSyncSection(page, session)
        await page.locator('#settings-sync button[aria-label="添加同步"]').click()
        const dialog = page.getByRole('dialog', { name: '添加同步' })
        const folderInput = dialog.getByLabel('文件内文件夹', { exact: true })
        const testButton = dialog.getByRole('button', { name: '测试连接' })
        await dialog.getByLabel('WebDAV 地址').fill(url)
        await folderInput.fill('bad/')
        await testButton.click()
        await dialog.getByRole('alert').filter({ hasText: INVALID_FOLDER }).waitFor({ state: 'visible' })
        assert.equal(await page.evaluate(() => window.__permissionRequests), 0)
        assert.deepEqual(requests, [])

        await folderInput.fill('/good')
        await testButton.click()
        await dialog.getByRole('status').filter({ hasText: '连接成功。' }).waitFor({ state: 'visible' })
        assert.equal(await page.evaluate(() => window.__permissionRequests), 1)
        assert.ok(requests.includes('PROPFIND'), `the valid path must reach the server, got ${requests}`)
      })
    })
  })
})

test('T10g browser: a folder the browser syncs itself shows a smooth, non-blocking warning', async () => {
  await withIsolatedT19Session(async (session) => {
    await withManagedPage(session.context, async (page) => {
      await openSyncSection(page, session)
      await page.locator('#settings-sync button[aria-label="添加同步"]').click()
      const dialog = page.getByRole('dialog', { name: '添加同步' })
      const folderSelect = dialog.getByRole('combobox', { name: '要同步的本地文件夹' })
      const warning = dialog.locator('[data-browser-sync-warning]')
      await page.waitForFunction(() =>
        !document.querySelector('[aria-label="要同步的本地文件夹"]')?.textContent.includes('选择文件夹')
      )
      const initialLabel = (await folderSelect.textContent()).trim()
      const syncedLabel = await page.evaluate(async () => (await chrome.bookmarks.get('2'))[0].title)
      assert.notEqual(initialLabel, syncedLabel)
      assert.equal(await warning.count(), 0)
      await settleAnimations(dialog)

      const service = dialog.locator('section[aria-label="服务器"]')
      const readGap = async () => (await service.boundingBox()).y - (await folderSelect.boundingBox()).y
      const gapBefore = await readGap()
      await page.evaluate(() => {
        window.__warningTransitions = []
        document.addEventListener('transitionrun', (event) => {
          if (event.target.matches?.('.t-acc-panel') && event.target.querySelector('[data-browser-sync-warning]')) {
            window.__warningTransitions.push(event.propertyName)
          }
        }, true)
      })
      await chooseFolder(page, dialog, syncedLabel)
      await warning.waitFor({ state: 'visible' })
      await settleAnimations(dialog)
      assert.equal(await warning.textContent(), BROWSER_SYNC_WARNING)
      const opened = await page.evaluate(() => window.__warningTransitions.splice(0))
      assert.ok(opened.includes('grid-template-rows'), `the warning must expand smoothly, got ${JSON.stringify(opened)}`)
      assert.ok((await readGap()) > gapBefore)
      assert.equal(await dialog.getByRole('button', { name: '添加', exact: true }).isEnabled(), true)
      for (const width of [1280, 360]) {
        await page.setViewportSize({ width, height: 900 })
        const overflow = await dialog.evaluate((node) =>
          [node, ...node.querySelectorAll('.curator-dialog-body, [data-browser-sync-warning]')].map((item) => item.scrollWidth - item.clientWidth)
        )
        assert.ok(overflow.every((excess) => excess <= 0), `horizontal overflow at ${width}px: ${overflow}`)
      }
      await page.setViewportSize({ width: 1280, height: 720 })

      await chooseFolder(page, dialog, initialLabel)
      await warning.waitFor({ state: 'detached' })
      const closed = await page.evaluate(() => window.__warningTransitions.splice(0))
      assert.ok(closed.includes('grid-template-rows'), `the warning must collapse smoothly, got ${JSON.stringify(closed)}`)
      await settleAnimations(dialog)
      assert.equal(await readGap(), gapBefore, 'closing must leave no gap behind')
    })
  })
})
