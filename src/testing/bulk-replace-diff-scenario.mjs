import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'

export async function prepareBulkDiffFixture(extension) {
  const { build } = await import('esbuild')
  const root = process.cwd()
  const html = await readFile(path.join(extension, 'src/options/options.html'), 'utf8')
  const styles = html.match(/<link\b(?=[^>]*\brel="stylesheet")[^>]*>/g)
  assert.ok(styles?.length, 'Missing production options styles')
  await build({
    stdin: {
      resolveDir: root, loader: 'tsx', contents: [
        "import { createRoot } from 'react-dom/client'",
        "import { UrlBulkReplacePanel } from './src/options/components/UrlBulkReplacePanel'",
        "window.__diffCalls = []; createRoot(document.getElementById('root')).render(<UrlBulkReplacePanel />)"
      ].join('\n')
    },
    bundle: true, platform: 'browser', format: 'esm', jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' }, outfile: path.join(extension, 'qa-bulk-diff.js'),
    plugins: [{ name: 'count-result-diffs', setup(builder) {
      builder.onResolve({ filter: /url-diff-segments\.js$/ }, args => args.importer.endsWith('UrlBulkReplacePanel.tsx')
        ? { path: 'result-diffs', namespace: 'qa-spy' } : undefined)
      builder.onLoad({ filter: /.*/, namespace: 'qa-spy' }, () => ({ resolveDir: root, contents: [
        "import { computeStringDiffSegments as actual } from './src/shared/url-diff-segments.ts'",
        "export { evaluateInlineRegexSample } from './src/shared/url-diff-segments.ts'",
        'export function computeStringDiffSegments(before, after) { window.__diffCalls.push([before, after]); return actual(before, after) }'
      ].join('\n') }))
    } }]
  })
  await writeFile(path.join(extension, 'qa-bulk-diff.html'), [
    '<!doctype html><html data-curator-surface="options"><head><meta charset="utf-8">', ...styles,
    '<script src="/qa-bookmarks.js"></script><script src="/qa-page.js"></script></head>',
    '<body><div id="root"></div><script type="module" src="/qa-bulk-diff.js"></script></body></html>'
  ].join(''))
}

export async function checkBulkDiffReuse(page, extensionId) {
  await page.goto('chrome-extension://' + extensionId + '/qa-bulk-diff.html')
  const firstId = await page.evaluate(async () => {
    if (!chrome.runtime.getManifest().name.startsWith('Curator QA ') || (await chrome.bookmarks.getTree())[0].children[0].title !== 'QA Bookmarks Bar') throw Error('Expected isolated QA bookmarks')
    const folder = await chrome.bookmarks.create({ parentId: '1', title: 'Batch QA' })
    const state = 'a'.repeat(2048)
    let firstId
    for (let index = 0; index < 200; index += 1) {
      const node = await chrome.bookmarks.create({ parentId: folder.id, title: 'Batch ' + index, url: 'http://rows.test/' + index + '?state=' + state + '&v=1' })
      if (!index) firstId = node.id
    }
    return firstId
  })
  const section = '[aria-labelledby="bulk-replace-preview-title"]'
  const waitCount = count => page.waitForFunction(({ section, count }) => document.querySelectorAll(section + ' li').length === count, { section, count })
  const calls = () => page.evaluate(() => window.__diffCalls.map(([before, after]) => [new URL(before).pathname, new URL(after).searchParams.get('state').length]))
  await page.waitForFunction(() => document.querySelector('#bulk-replace-regex-toggle')?.disabled === false)
  await page.click('loc=role:switch[name="正则表达式"]')
  await page.fill('#bulk-replace-find', '^http://(rows[.]test/.*)&v=1$')
  await page.fill('#bulk-replace-target', 'https://$1&v=2')
  await page.click('loc=role:button[name="预览替换"]'); await waitCount(100)
  const initial = await calls()
  assert.equal(initial.length, 100); assert.equal(new Set(initial.map(([path]) => path)).size, 100)
  await page.fill('#bulk-replace-regex-sample', 'http://rows.test/sample?state=x&v=1')
  await page.waitForFunction(() => document.querySelector('[data-inline-regex-output]').textContent.includes('https://rows.test/sample?state=x&v=2'))
  await page.click('loc=role:checkbox[name="选择书签 Batch 0"]')
  await page.waitForFunction(() => document.querySelector('[role="checkbox"][aria-label="选择书签 Batch 0"]').getAttribute('aria-checked') === 'false')
  await page.click('loc=role:button[name="取消全选"]')
  await page.waitForFunction(section => document.querySelector(section).textContent.includes('已选择 0 条'), section)
  assert.deepEqual(await calls(), initial)
  await page.click('loc=role:button[name="加载更多（剩余 100 条）"]'); await waitCount(200)
  const all = await calls()
  assert.equal(all.length, 200); assert.equal(new Set(all.map(([path]) => path)).size, 200)
  await page.evaluate(id => chrome.bookmarks.update(id, { url: 'http://rows.test/0?state=changed&v=1' }), firstId)
  await page.waitForFunction(section => [...document.querySelectorAll(section + ' li code')].some(node => node.textContent === 'https://rows.test/0?state=changed&v=2'), section)
  assert.deepEqual((await calls()).slice(200), [['/0', 7]])
  return { initial: 100, sampleAndSelection: 0, nextPage: 100, changedBookmark: 1 }
}
