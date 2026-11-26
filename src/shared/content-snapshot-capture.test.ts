import assert from 'node:assert/strict'
import test from 'node:test'
import { load as loadHtml } from 'cheerio'
import {
  appendSnapshotSelectionHighlight,
  captureSingleBookmarkSnapshot
} from './content-snapshot-capture.js'
import type { BookmarkTagIndex } from './bookmark-tags.js'
import type { ContentSnapshotRecord } from './content-snapshot-search.js'

function withCheerioDomParser<T>(run: () => Promise<T>): Promise<T> {
  const previous = (globalThis as { DOMParser?: unknown }).DOMParser
  class NodeTestDomParser {
    parseFromString(html: string) {
      const $ = loadHtml(html)
      const wrap = (el: ReturnType<typeof $>) => ({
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
          const items: ReturnType<typeof wrap>[] = []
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
      })
      const root = wrap($.root())
      return {
        documentElement: wrap($('html').first().length ? $('html').first() : $.root()),
        body: wrap($('body').first().length ? $('body').first() : $.root()),
        querySelector: (selector: string) => root.querySelector(selector),
        querySelectorAll: (selector: string) => root.querySelectorAll(selector)
      }
    }
  }
  ;(globalThis as { DOMParser?: unknown }).DOMParser = NodeTestDomParser
  return run().finally(() => {
    if (previous === undefined) {
      delete (globalThis as { DOMParser?: unknown }).DOMParser
    } else {
      ;(globalThis as { DOMParser?: unknown }).DOMParser = previous
    }
  })
}

test('captureSingleBookmarkSnapshot rejects non-HTTP, intranet, and login URLs before requesting permission', async () => {
  let permCalled = false
  let fetchCalled = false
  const permissionsApi = {
    request: async () => {
      permCalled = true
      return true
    }
  }
  const fetchImpl = (async () => {
    fetchCalled = true
    return new Response('')
  }) as typeof fetch

  for (const badUrl of [
    'javascript:alert(1)',
    'chrome://extensions',
    'http://127.0.0.1:8080/internal',
    'https://accounts.example.com/login'
  ]) {
    await assert.rejects(() =>
      captureSingleBookmarkSnapshot({
        bookmarkId: 'bm-1',
        url: badUrl,
        permissionsApi,
        fetchImpl
      })
    )
  }
  assert.equal(permCalled, false)
  assert.equal(fetchCalled, false)
})

test('captureSingleBookmarkSnapshot invokes permissions.request synchronously in user gesture and stops when denied', async () => {
  let requestedOrigins: string[] = []
  let requestedSync = false
  let fetchCalled = false

  const promise = captureSingleBookmarkSnapshot({
    bookmarkId: 'bm-1',
    url: 'https://docs.example.org/article',
    permissionsApi: {
      request: (query) => {
        requestedSync = true
        requestedOrigins = query.origins
        return Promise.resolve(false)
      }
    },
    fetchImpl: (async () => {
      fetchCalled = true
      return new Response('<html><body>ok</body></html>')
    }) as typeof fetch
  })

  assert.equal(requestedSync, true, 'permissions.request must execute synchronously before awaiting')
  await assert.rejects(() => promise, /未授予访问 .*docs\.example\.org 的站点权限/)
  assert.deepEqual(requestedOrigins, ['https://docs.example.org/*'])
  assert.equal(fetchCalled, false)
})

test('captureSingleBookmarkSnapshot extracts HTML and plain text, enforces full-text save, and exposes HTTP/MIME/redirect errors', async () => {
  await withCheerioDomParser(async () => {
    const sampleHtml = `<!doctype html>
    <html><head><title>分布式系统设计</title></head>
    <body><article>
      <h1>核心一致性</h1>
      <p>Raft 算法通过领导者选举和日志复制保证强一致性，适合工程落地。</p>
      <h2>容错机制</h2>
      <p>当多数节点存活时集群可持续提供读写服务，并自动恢复落后副本。</p>
    </article></body></html>`

    let capturedSettings: unknown = null
    const result = await captureSingleBookmarkSnapshot({
      bookmarkId: 'bm-42',
      title: 'Fallback',
      url: 'https://systems.example.org/raft',
      permissionsApi: { request: async () => true },
      fetchImpl: (async () =>
        new Response(sampleHtml, {
          status: 200,
          headers: { 'content-type': 'text/html; charset=utf-8' }
        })) as typeof fetch,
      saveSnapshot: async (input) => {
        capturedSettings = input.settings
        return {
          bookmarkId: input.bookmark.id,
          snapshotId: 'snap-42',
          url: input.bookmark.url,
          finalUrl: input.context.finalUrl || input.bookmark.url,
          title: input.bookmark.title,
          headings: input.context.headings,
          summary: input.context.description,
          fullText: input.context.mainText,
          fullTextStorage: 'idb',
          fullTextRef: 'snap-42',
          hasFullText: true,
          fullTextBytes: input.context.mainText.length,
          extractedAt: Date.now(),
          warnings: []
        } as ContentSnapshotRecord
      }
    })

    assert.equal(result.record.bookmarkId, 'bm-42')
    assert.match(result.context.mainText, /领导者选举/)
    assert.equal((capturedSettings as { saveFullText?: boolean })?.saveFullText, true)

    const plainTextRes = await captureSingleBookmarkSnapshot({
      bookmarkId: 'bm-43',
      title: 'Type Notes',
      url: 'https://systems.example.org/types.txt',
      permissionsApi: { request: async () => true },
      fetchImpl: (async () =>
        new Response('第一段说明泛型 Array<T> 在编译期完成擦除检查。\n\n第二段介绍运行时结构化克隆。', {
          status: 200,
          headers: { 'content-type': 'text/plain; charset=utf-8' }
        })) as typeof fetch,
      saveSnapshot: async (input) =>
        ({
          bookmarkId: input.bookmark.id,
          snapshotId: 'snap-43',
          url: input.bookmark.url,
          finalUrl: input.context.finalUrl || input.bookmark.url,
          title: input.bookmark.title,
          headings: input.context.headings,
          summary: input.context.description,
          fullText: input.context.mainText,
          fullTextStorage: 'idb',
          fullTextRef: 'snap-43',
          hasFullText: true,
          fullTextBytes: input.context.mainText.length,
          extractedAt: Date.now(),
          warnings: []
        }) as ContentSnapshotRecord
    })
    assert.match(plainTextRes.context.mainText, /Array<T>/)

    await assert.rejects(
      () =>
        captureSingleBookmarkSnapshot({
          bookmarkId: 'bm-42',
          url: 'https://systems.example.org/private',
          permissionsApi: { request: async () => true },
          fetchImpl: (async () => new Response('Unauthorized', { status: 401 })) as typeof fetch
        }),
      /HTTP 401/
    )

    await assert.rejects(
      () =>
        captureSingleBookmarkSnapshot({
          bookmarkId: 'bm-42',
          url: 'https://systems.example.org/spec.pdf',
          permissionsApi: { request: async () => true },
          fetchImpl: (async () =>
            new Response('%PDF-1.7', {
              status: 200,
              headers: { 'content-type': 'application/pdf' }
            })) as typeof fetch
        }),
      /不是可读网页正文/
    )

    await assert.rejects(
      () =>
        captureSingleBookmarkSnapshot({
          bookmarkId: 'bm-42',
          url: 'https://systems.example.org/article',
          permissionsApi: { request: async () => true },
          fetchImpl: (async () => {
            const res = new Response('<html><body>Sign in</body></html>', {
              status: 200,
              headers: { 'content-type': 'text/html' }
            })
            Object.defineProperty(res, 'url', { value: 'https://systems.example.org/login' })
            return res
          }) as typeof fetch
        }),
      /直接抓取|登录/
    )
  })
})

test('appendSnapshotSelectionHighlight enforces range, uses atomic appendNotes transaction, and reports notes-full without overwriting', async () => {
  const shortRes = await appendSnapshotSelectionHighlight({
    bookmarkId: 'bm-1',
    title: 'Guide',
    url: 'https://docs.example.org/guide',
    selectionText: '短字'
  })
  assert.equal(shortRes.ok, false)
  if (!shortRes.ok && 'reason' in shortRes) assert.equal(shortRes.reason, 'selection-out-of-range')

  let storedNotes = '初始阅读笔记'
  const okRes = await appendSnapshotSelectionHighlight({
    bookmarkId: 'bm-1',
    title: 'Guide',
    url: 'https://docs.example.org/guide',
    selectionText: '本地优先架构让用户在离线状态下也能高速检索正文。',
    appendNotes: async (_target, buildNextNotes) => {
      const built = buildNextNotes(storedNotes)
      if (built.appended) storedNotes = built.nextNotes
      return { appended: built.appended, index: { version: 1, updatedAt: 1, records: {} } as BookmarkTagIndex, notes: storedNotes }
    }
  })

  assert.equal(okRes.ok, true)
  if (okRes.ok && 'savedHighlights' in okRes) {
    assert.match(storedNotes, /初始阅读笔记/)
    assert.match(storedNotes, /> 本地优先架构让用户在离线状态下也能高速检索正文。/)
    assert.match(storedNotes, /#:~:text=/)
    assert.deepEqual(okRes.savedHighlights, ['本地优先架构让用户在离线状态下也能高速检索正文。'])
  }

  let fullNotes = '满'.repeat(999)
  let committedOnFull = false
  const fullRes = await appendSnapshotSelectionHighlight({
    bookmarkId: 'bm-1',
    title: 'Guide',
    url: 'https://docs.example.org/guide',
    selectionText: '这一句摘录装不进已经写满的备注栏里。',
    appendNotes: async (_target, buildNextNotes) => {
      const built = buildNextNotes(fullNotes)
      if (built.appended) {
        committedOnFull = true
        fullNotes = built.nextNotes
      }
      return { appended: built.appended, index: { version: 1, updatedAt: 1, records: {} } as BookmarkTagIndex, notes: fullNotes }
    }
  })
  assert.equal(fullRes.ok, false)
  if (!fullRes.ok && 'reason' in fullRes) {
    assert.equal(fullRes.reason, 'notes-full')
    assert.match(fullRes.message, /上限/)
  }
  assert.equal(committedOnFull, false)
  assert.equal(fullNotes, '满'.repeat(999))
})
