import { Parser } from 'htmlparser2'
import type { ContentSnapshotSourceContext } from '../shared/content-snapshots.js'

const ignored = new Set('script style noscript template iframe object embed svg canvas form button select textarea nav header footer aside'.split(' '))

export function readFolderHtml(html: string, url: URL): ContentSnapshotSourceContext | null {
  const stack: Array<{ hidden: boolean; main: boolean; title: boolean }> = []
  let title = '', main = '', text = '', description = '', canonicalUrl = '', privatePage = false
  new Parser({
    onopentag(name, attrs) {
      const parent = stack.at(-1)
      if (name === 'input' && (/^password$/i.test(attrs.type) || /current-password/i.test(attrs.autocomplete))) privatePage = true
      if (name === 'link' && /(?:^|\s)canonical(?:\s|$)/i.test(attrs.rel) && attrs.href) {
        try { canonicalUrl = new URL(attrs.href, url).href } catch { privatePage = true }
      }
      if (name === 'meta' && /^(?:og:)?description$/i.test(attrs.name || attrs.property)) description ||= (attrs.content || '').slice(0, 600)
      stack.push({ hidden: Boolean(parent?.hidden || ignored.has(name) || 'hidden' in attrs || attrs['aria-hidden'] === 'true'),
        main: Boolean(parent?.main || name === 'main' || name === 'article' || attrs.role === 'main'), title: name === 'title' })
    },
    ontext(value) {
      const context = stack.at(-1)
      if (context?.hidden) return
      if (context?.title) { title = (title + value).slice(0, 200); return }
      if (text.length < 2048) text += ' ' + value.trim().slice(0, 2048 - text.length)
      if (context?.main && main.length < 2048) main += ' ' + value.trim().slice(0, 2048 - main.length)
    },
    onclosetag() { stack.pop() }
  }).end(html)
  if (privatePage || /^(?:sign\s?in|log\s?in|登录|登入)(?:\s*[|:·–—-]|\s+(?:to|with)\b|$)/i.test(title.trim())) return null
  return { title, mainText: main.trim() || text.trim(), description, canonicalUrl, finalUrl: url.href, source: 'html', extractionStatus: 'ok' }
}
