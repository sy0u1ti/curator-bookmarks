import assert from 'node:assert/strict'
import { load as loadHtml } from 'cheerio'
import {
  buildJinaReaderUrl,
  extractJsonLdMetadata,
  extractPageContentFromHtml,
  getElementSemanticWeight,
  sanitizeHtmlForInertParsing
} from './content-extraction.js'

assert.equal(
  buildJinaReaderUrl('https://example.com/path?q=curator'),
  'https://r.jina.ai/https://example.com/path?q=curator',
  'https targets should keep their protocol after the Jina Reader prefix'
)

assert.equal(
  buildJinaReaderUrl('http://example.com/path'),
  'https://r.jina.ai/http://example.com/path',
  'http targets should keep their protocol after the Jina Reader prefix'
)

assert.equal(
  buildJinaReaderUrl('  https://example.com/path  '),
  'https://r.jina.ai/https://example.com/path',
  'reader URLs should trim user-facing URL strings'
)

assert.equal(
  buildJinaReaderUrl('chrome://extensions'),
  '',
  'non-http URLs should not be proxied through Jina Reader'
)

assert.equal(
  buildJinaReaderUrl('not a url'),
  '',
  'invalid URLs should not be proxied through Jina Reader'
)

// Test JSON-LD structured metadata extraction & inert HTML sanitization
const jsonLdHtml = `
  <!doctype html>
  <html>
    <head>
      <script type="application/ld+json">
        {
          "@context": "https://schema.org",
          "@graph": [
            { "@type": "Organization", "name": "Curator Press" },
            {
              "@type": "TechArticle",
              "headline": "Deep Dive into Browser Virtualization",
              "description": "How modern UI engines render 100k rows smoothly.",
              "inLanguage": "en-US",
              "articleBody": "Virtualization keeps the DOM small by rendering only visible rows plus an overscan buffer, dramatically cutting layout and paint costs across desktop and mobile viewports."
            }
          ]
        }
      </script>
      <script>window.__xss = true;</script>
    </head>
    <body><div id="app">Loading...</div></body>
  </html>
`
const jsonLdMeta = extractJsonLdMetadata(jsonLdHtml)
assert.equal(jsonLdMeta.title, 'Deep Dive into Browser Virtualization')
assert.equal(jsonLdMeta.description, 'How modern UI engines render 100k rows smoothly.')
assert.equal(jsonLdMeta.ogType, 'documentation')
assert.equal(jsonLdMeta.lang, 'en-US')
assert.ok(jsonLdMeta.articleBody.includes('Virtualization keeps the DOM small'))
assert.ok(!sanitizeHtmlForInertParsing(jsonLdHtml).includes('<script'), 'sanitizeHtmlForInertParsing must strip all script tags including JSON-LD')

// Test semantic weight scoring
assert.ok(getElementSemanticWeight('article', 'post-content') > getElementSemanticWeight('div', 'sidebar related-posts'))
assert.ok(getElementSemanticWeight('aside', 'comments') < 0)

// Test full Readability-style DOM scoring, boilerplate pruning, and nested block deduplication
function withFullCheerioDomParser<T>(run: () => T): T {
  const previous = (globalThis as { DOMParser?: unknown }).DOMParser
  class FullCheerioDomParser {
    parseFromString(html: string) {
      const $ = loadHtml(html)
      const cache = new WeakMap<object, unknown>()
      const wrap = (el: ReturnType<typeof $>): unknown => {
        const raw = el.get(0) as unknown as object | undefined
        if (raw && cache.has(raw)) return cache.get(raw)
        const wrapped = {
          get tagName() {
            const node = el.get(0) as { tagName?: string; name?: string } | undefined
            return String(node?.tagName || node?.name || '').toUpperCase()
          },
          get parentNode() {
            const parent = el.parent()
            return parent.length ? wrap(parent) : null
          },
          get parentElement() {
            const parent = el.parent()
            const node = parent.get(0) as { type?: string } | undefined
            return parent.length && node?.type === 'tag' ? wrap(parent) : null
          },
          get textContent() {
            return el.text()
          },
          getAttribute(name: string) {
            const val = el.attr(name)
            return val === undefined ? null : val
          },
          querySelector(selector: string) {
            const found = el.find(selector).first()
            return found.length ? wrap(found) : null
          },
          querySelectorAll(selector: string) {
            const items: unknown[] = []
            el.find(selector).each((_idx, node) => {
              items.push(wrap($(node)))
            })
            return items
          },
          cloneNode() {
            return wrap(el.clone())
          },
          remove() {
            el.remove()
          }
        }
        if (raw) cache.set(raw, wrapped)
        return wrapped
      }
      const root = wrap($.root()) as { querySelector: (s: string) => unknown; querySelectorAll: (s: string) => unknown[] }
      return {
        documentElement: wrap($('html').first().length ? $('html').first() : $.root()),
        body: wrap($('body').first().length ? $('body').first() : $.root()),
        querySelector: (selector: string) => root.querySelector(selector),
        querySelectorAll: (selector: string) => root.querySelectorAll(selector)
      }
    }
  }
  ;(globalThis as { DOMParser?: unknown }).DOMParser = FullCheerioDomParser
  try {
    return run()
  } finally {
    if (previous === undefined) {
      delete (globalThis as { DOMParser?: unknown }).DOMParser
    } else {
      ;(globalThis as { DOMParser?: unknown }).DOMParser = previous
    }
  }
}

withFullCheerioDomParser(() => {
  const messyBlogHtml = `
    <html lang="zh-CN">
      <head><title>现代前端架构指南</title></head>
      <body>
        <div class="cookie-banner">请接受全部 Cookie 设置以继续浏览。</div>
        <div class="sidebar">
          <a href="/a">相关推荐文章一：不要抓取导航链接列表</a>
          <a href="/b">相关推荐文章二：这些全是高链接密度的侧栏噪音</a>
          <a href="/c">相关推荐文章三：热门标签与广告推广位</a>
        </div>
        <div class="shell-layout">
          <div class="story-column">
            <h1>现代前端架构指南</h1>
            <p>第一段正文：现代浏览器扩展在处理上万条书签时，需要结合增量索引、窗口化渲染与按需预加载，才能让首屏交互保持在毫秒级别。</p>
            <blockquote><p>引用段落：这条嵌套在 blockquote 里的段落应当只出现一次，绝不能被重复抽取两遍。</p></blockquote>
            <ul>
              <li><p>列表要点一：用祖先冒泡算法定位真正的高密度正文容器，避开侧栏和评论区噪音。</p></li>
              <li>列表要点二：直接写在列表项里的普通文本也要完整保留下来，不能被误删。</li>
            </ul>
            <div style="display:none">隐藏的防爬虫陷阱文字不应该出现在正文里。</div>
            <div class="comments">
              <p>评论区留言：写得不错，沙发占楼，欢迎关注我的个人推广主页！</p>
            </div>
            <div class="related-posts">
              <p>猜你喜欢：点击查看更多推荐内容。</p>
            </div>
          </div>
        </div>
      </body>
    </html>
  `
  const extracted = extractPageContentFromHtml(messyBlogHtml, { url: 'https://blog.example.com/frontend-arch' })
  assert.ok(extracted.mainText.includes('现代浏览器扩展在处理上万条书签时'), 'should extract main prose from non-semantic div layout')
  assert.ok(extracted.mainText.includes('直接写在列表项里的普通文本也要完整保留下来'), 'should keep plain li items')
  assert.ok(!extracted.mainText.includes('请接受全部 Cookie'), 'should prune cookie banner')
  assert.ok(!extracted.mainText.includes('侧栏噪音'), 'should reject high-link-density sidebar')
  assert.ok(!extracted.mainText.includes('评论区留言'), 'should prune comments subtree')
  assert.ok(!extracted.mainText.includes('猜你喜欢'), 'should prune related-posts subtree')
  assert.ok(!extracted.mainText.includes('防爬虫陷阱文字'), 'should prune display:none hidden content')

  const quoteMatches = extracted.mainText.match(/应当只出现一次/g) || []
  assert.equal(quoteMatches.length, 1, 'nested blockquote > p must not be duplicated')
  const liMatches = extracted.mainText.match(/祖先冒泡算法/g) || []
  assert.equal(liMatches.length, 1, 'nested li > p must not be duplicated')

  // SPA fallback to JSON-LD articleBody when DOM body is a thin placeholder
  const spaExtracted = extractPageContentFromHtml(jsonLdHtml, { url: 'https://docs.example.com/virtualization' })
  assert.equal(spaExtracted.title, 'Deep Dive into Browser Virtualization')
  assert.equal(spaExtracted.contentType, 'documentation')
  assert.ok(spaExtracted.mainText.includes('Virtualization keeps the DOM small'), 'thin SPA DOM should fall back to JSON-LD articleBody')
})

console.log('Content extraction tests passed.')
