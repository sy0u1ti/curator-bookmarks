import assert from 'node:assert/strict'
import { cp, copyFile, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { extensionCommand } from './ego-extension-command.mjs'
import { classify, clickChoices, installPermissionProbe, installSiteFixture, isolatedWorkspace } from './smart-classification.fixture.mjs'

const video = ['在线视频压缩、视频剪辑、MP4 转码、格式转换、减小文件大小。', '调整视频码率，转换视频格式，在线压缩 MP4 文件。']
const news = ['订阅今日新闻资讯和体育赛事直播。', '财经日报、报纸杂志、深度报道以及国际新闻。']
const unrelated = ['种植鲜花，修剪盆栽，室内植物。', '厨房炊具、烹饪和餐桌。']
const site = {
  title: '在线压缩视频', url: 'https://video.example/compress',
  text: [
    '本工具用于压缩视频、转换格式、调整视频码率、缩小上传文件。支持 MP4 视频压缩、转码、剪辑和导出。',
    '从设备选择需要处理的素材，拖入编辑区。预览窗口显示片段的时长、画面尺寸、帧率和原始体积。可拖动时间轴设置起点和终点。',
    '选择按目标大小或按画质压缩。前者适合带附件大小限制的邮件，后者适合保存画面细节。可以在预览中切换压缩前后的画面，检查文字和色彩。',
    '将 MOV 或 WebM 转换为 MP4 时，可以保留原来的音轨，也可以去掉声音，并按播放设备选择编码格式。处理前请检查方向和字幕。',
    '对于竖屏视频，可以保留原始宽高比，也可以裁剪为横屏。调整分辨率或帧率时，估计的文件大小会随选项变化，便于比较不同设置。',
    '批量处理时，每个视频可以单独设置参数，也可以复用第一段素材的配置。处理过程在浏览器内完成，页面关闭前请下载需要保留的文件。',
    '导出时会显示进度。完成后请先在播放器中检查声音和画面是否同步，再把处理好的片段添加到剪辑项目或发送给同事。原始文件始终保持不变。',
    '如果输出的文件仍然太大，可以降低码率或缩短片段，再次压缩。请保留原片，避免多次转码导致画面质量逐渐下降。'
  ].join(' ')
}

function restrictRequests(site, origin) {
  const local = globalThis.fetch.bind(globalThis)
  globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input, location.href)
    if (url.href === site.url) {
      const { qaPageReads = 0 } = await chrome.storage.local.get('qaPageReads')
      await chrome.storage.local.set({ qaPageReads: qaPageReads + 1 })
      return new Response('<html><title>' + site.title + '</title><main><p>' + site.text + '</p></main></html>',
        { headers: { 'content-type': 'text/html' } })
    }
    if (url.origin === location.origin) return local(input, init)
    if (url.href !== origin + '/v1/chat/completions') throw Error('Unexpected network request to ' + url.origin)
    const started = performance.now()
    const response = await local(input, { ...init, redirect: 'error' })
    const body = await response.clone().json()
    const request = JSON.parse(init.body)
    const key = typeof document === 'undefined' ? 'qa:auto_bookmark_classification' : 'qa:popup_smart_classification'
    const previous = (await chrome.storage.local.get(key))[key] || []
    await chrome.storage.local.set({ [key]: [...previous, {
      model: request.model, status: response.status, ms: Math.round(performance.now() - started),
      input: body.usage?.prompt_tokens, output: body.usage?.completion_tokens,
      answer: body.choices?.[0]?.message.content || body.error?.message
    }] })
    return response
  }
}

async function prepareExtension(build, root, name, origin) {
  const extension = path.join(root, name)
  await cp(build, extension, { recursive: true })
  const file = path.join(extension, 'manifest.json')
  const manifest = JSON.parse(await readFile(file, 'utf8'))
  manifest.name = 'Curator QA live ' + name
  delete manifest.key
  delete manifest.commands
  delete manifest.chrome_url_overrides
  manifest.permissions = manifest.permissions.filter(permission => permission !== 'bookmarks')
  manifest.host_permissions = ['http://127.0.0.1/*', 'https://video.example/*']
  await writeFile(file, JSON.stringify(manifest))
  await copyFile(new URL('./isolated-extension-bookmarks.js', import.meta.url), path.join(extension, 'qa-bookmarks.js'))
  await copyFile(path.join(root, 'qa-index.js'), path.join(extension, 'qa-index.js'))
  await writeFile(path.join(extension, 'qa-seed.html'), '<!doctype html><script src="qa-bookmarks.js"></script><script src="qa-index.js"></script>')
  const guard = '(' + installPermissionProbe + ')();(' + restrictRequests + ')(' + JSON.stringify(site) + ',' + JSON.stringify(origin) + ');'
  await writeFile(path.join(extension, 'qa-guard.js'), guard)
  const worker = path.join(extension, manifest.background.service_worker)
  await writeFile(worker, "import './qa-bookmarks.js'; import './qa-guard.js';\n" + await readFile(worker, 'utf8'))
  const popup = path.join(extension, manifest.action.default_popup)
  await writeFile(path.join(extension, 'qa-site.js'), '(' + installSiteFixture + ')(' + JSON.stringify({ video: site }) + ',' + JSON.stringify(origin) + ')')
  await writeFile(popup, (await readFile(popup, 'utf8')).replace('<head>',
    '<head><script src="/qa-bookmarks.js"></script><script src="/qa-guard.js"></script><script src="/qa-site.js"></script>'))
  return extension
}

async function seed({ rows, origin, model, autoCapture }) {
  const tree = await chrome.bookmarks.getTree()
  const bar = tree[0].children[0]
  if (bar.title !== 'QA Bookmarks Bar' || bar.children.length) throw Error('Refusing to seed a nonempty or non-QA profile')
  const records = {}
  bar.children = ['工具', '媒体'].map((title, index) => {
    const id = String(index + 3)
    const children = rows[index].map((summary, position) => {
      const memberId = String(10 + index * 2 + position)
      const member = { id: memberId, parentId: id, index: position, title: summary.slice(0, 7), url: 'https://member' + index + position + '.example/' }
      records[memberId] = { bookmarkId: memberId, title: member.title, url: member.url, summary, updatedAt: Date.now() }
      return member
    })
    return { id, parentId: bar.id, title, children, index }
  })
  await chrome.storage.local.set({
    'curatorQa:bookmarkTree': { tree, next: 20 },
    curatorBookmarkTagIndex: { version: 1, updatedAt: Date.now(), records },
    curatorBookmarkOnboardingState: { completed: true, dismissed: true },
    curatorBookmarkAiNamingSettings: { model, baseUrl: origin + '/v1', apiStyle: 'chat_completions', timeoutMs: 30000, allowRemoteParsing: false, autoAnalyzeBookmarks: true },
    curatorBookmarkContentSnapshotSettings: { enabled: true, autoCaptureOnBookmarkCreate: autoCapture, localOnlyNoAiUpload: false }
  })
}

async function runCase(task, page, { root, build, model, port }, name, rows, expected) {
  const origin = 'http://127.0.0.1:' + port
  const extension = await prepareExtension(build, root, name, origin)
  await page.goto('chrome://extensions/')
  const { id } = await extensionCommand(task, page, 'Extensions.loadUnpacked', { path: extension })
  const base = 'chrome-extension://' + id
  await page.goto(base + '/qa-seed.html')
  await page.evaluate(seed, { rows, origin, model, autoCapture: name === 'tools' || name === 'both' })
  await page.waitForFunction(async () => (await qaIndex.readFolderIndexStatus()).state === 'ready', undefined, { timeout: 12000 })
  const counts = await page.evaluate(async () => (await qaIndex.readFolderIndexStatus()).counts)
  assert.equal(counts.withContent, 4)
  let preselected
  if (expected) {
    const ui = await classify(page, base + '/src/popup/popup.html?fixture=video', 35000)
    preselected = ui.selected
    assert.ok(!ui.selected.length || ui.selected[0] === 'folder:' + expected, 'Incorrect popup default')
    const option = ui.recommendations.find(item => item.id === 'folder:' + expected)
    assert.ok(option, 'The personalized choice must remain selectable')
    await clickChoices(page, [option])
    assert.ok(!ui.memberScans.some(scan => scan.startsWith('members.')), 'Unbounded member scan')
    await page.goto(base + '/qa-seed.html')
  }
  const bookmark = await page.evaluate(({ title, url }) => chrome.bookmarks.create({ title, url, parentId: '1' }), site)
  await page.waitForFunction(async id => {
    const { curatorBookmarkAutoAnalyzeStatus: status } = await chrome.storage.local.get('curatorBookmarkAutoAnalyzeStatus')
    return status?.bookmarkId === id && ['completed', 'failed'].includes(status.status)
  }, bookmark.id, { timeout: 38000 })
  const result = await page.evaluate(async id => {
    const data = await chrome.storage.local.get(['qaPageReads', 'curatorBookmarkAutoAnalyzeStatus', 'qa:auto_bookmark_classification', 'qa:popup_smart_classification'])
    const [actual] = await chrome.bookmarks.get(id)
    const record = (await qaIndex.loadBookmarkTagIndexReadOnly()).records[id]
    return {
      actual, tags: record?.tags, source: record?.source, pageReads: data.qaPageReads,
      status: data.curatorBookmarkAutoAnalyzeStatus,
      automatic: data['qa:auto_bookmark_classification'], manual: data['qa:popup_smart_classification']
    }
  }, bookmark.id)
  const { actual, status, automatic, manual } = result
  console.log(JSON.stringify({ model, name, expected, preselected, ...result }))
  assert.equal(status.status, 'completed', status.error)
  assert.ok(automatic?.length && automatic.at(-1).model === model)
  if (expected) assert.ok(manual?.length && manual.at(-1).model === model)
  assert.ok(actual.parentId === '1' || actual.parentId === expected, 'Wrong automatic destination')
  if (actual.parentId === '1') assert.equal(actual.title, site.title)
  assert.ok(!rows.flat().some(text => text.slice(0, 7) === actual.title), 'A member title was copied')
  assert.equal(actual.url, site.url)
  assert.equal(result.pageReads, 1, 'Duplicate background page read')
}

/** @dynamic-entry */
export async function runChecks(config) {
  const { task, page } = await isolatedWorkspace(config.root, config.profile)
  await page.cdp('Emulation.setDeviceMetricsOverride', { width: 800, height: 700, deviceScaleFactor: 1, mobile: false })
  for (const [name, rows, expected] of [['tools', [video, news], '3'], ['media', [news, video], '4'], ['both', [video, video]], ['neither', [news, unrelated]]]) {
    try { await runCase(task, page, config, name, rows, expected) }
    catch (error) {
      console.error(name, await page.evaluate(async () => ({ status: await globalThis.qaIndex?.readFolderIndexStatus(),
        saved: JSON.stringify(await chrome.storage?.local.get(['curatorBookmarkAutoAnalyzeStatus', 'curatorBookmarkAutoAnalyzeQueue', 'qa:popup_smart_classification', 'qa:auto_bookmark_classification'])), text: document.body?.innerText.slice(0, 400) })))
      throw error
    }
  }
}
