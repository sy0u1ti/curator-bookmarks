import Serializer, { IDeserializedFile } from '../interfaces/Serializer'
import { Bookmark, Folder, ItemLocation, TItem } from '../Tree'
import { assignDerivedIds, mustPersistDerivedIds } from './DerivedIds'

class HtmlSerializer implements Serializer {
  serialize(folder) {
    return `<DL><p>\n${this._serializeFolder(folder, '')}</DL><p>\n`
  }

  _htmlentities_encode(string) {
    return string.replace(/[<>&"']/g, char => '&#' + char.charCodeAt(0) + ';')
  }

  _serializeFolder(folder, indent) {
    return folder.children
      .map(child => {
        if (child instanceof Bookmark) {
          return (
            // Netscape's TAGS attribute is comma separated; Nextcloud Bookmarks
            // picks it up on import, so bulk imports don't lose their tags.
            `${indent}<DT><A HREF="${this._htmlentities_encode(child.url)}" TAGS="${this._htmlentities_encode((child.tags || []).join(','))}" ID="${child.id}">${this._htmlentities_encode(child.title)}</A>\n`
          )
        } else if (child instanceof Folder) {
          const nextIndent = indent + '  '
          return (
            `${indent}<DT><H3 ID="${child.id}">${this._htmlentities_encode(child.title)}</H3>\n` +
            `${indent}<DL><p>\n${this._serializeFolder(
              child,
              nextIndent
            )}${indent}</DL><p>\n`
          )
        }
      })
      .join('')
  }

  deserialize(html): Folder<typeof ItemLocation.SERVER> {
    return this.deserializeFile(html).tree
  }

  deserializeFile(html): IDeserializedFile {
    const items: TItem<typeof ItemLocation.SERVER>[] = parseByString(html)
    items.forEach(f => { f.parentId = '0' })
    const root = new Folder({id: '0', title: 'root', children: items, location: ItemLocation.SERVER, isRoot: true})
    const stats = assignDerivedIds(root)
    return { tree: root, persistIds: mustPersistDerivedIds(stats) }
  }
}

export default new HtmlSerializer()

const NAMED_HTML_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: '\u00a0'
}

function decodeHtmlEntities(input: string): string {
  if (!input || !input.includes('&')) return input
  return input.replace(/&(?:#x([0-9a-fA-F]+)|#([0-9]+)|([a-zA-Z]+));/g, (match, hex, dec, named) => {
    if (hex) {
      const code = Number.parseInt(hex, 16)
      return Number.isFinite(code) ? String.fromCodePoint(code) : match
    }
    if (dec) {
      const code = Number.parseInt(dec, 10)
      return Number.isFinite(code) ? String.fromCodePoint(code) : match
    }
    if (named) {
      const decoded = NAMED_HTML_ENTITIES[named.toLowerCase()]
      return decoded !== undefined ? decoded : match
    }
    return match
  })
}

function parseHtmlAttributes(raw: string): Record<string, string> {
  const attrs: Record<string, string> = {}
  if (!raw) return attrs
  const attrPattern = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g
  let match: RegExpExecArray | null
  while ((match = attrPattern.exec(raw)) !== null) {
    const name = match[1].toLowerCase()
    const value = match[2] ?? match[3] ?? match[4] ?? ''
    attrs[name] = decodeHtmlEntities(value)
  }
  return attrs
}

function stripInnerTags(raw: string): string {
  return decodeHtmlEntities(raw.replace(/<[^>]*>/g, ''))
}

export const parseByString = (content: string) => {
  const root: TItem<typeof ItemLocation.SERVER>[] = []
  const stack: Array<{ children: TItem<typeof ItemLocation.SERVER>[]; parentId?: string | number }> = [
    { children: root, parentId: undefined }
  ]
  let pendingFolder: Folder<typeof ItemLocation.SERVER> | null = null

  // Strip HTML comments before scanning tags so commented-out tags never interfere.
  const cleaned = content.replace(/<!--[\s\S]*?-->/g, '')
  const tokenPattern = /<(\/)?(dl|h3|a)\b([^>]*)>/gi
  let match: RegExpExecArray | null

  while ((match = tokenPattern.exec(cleaned)) !== null) {
    const isClosing = Boolean(match[1])
    const tag = match[2].toLowerCase()
    const rawAttrs = match[3] || ''

    if (tag === 'dl') {
      if (isClosing) {
        pendingFolder = null
        if (stack.length > 1) {
          stack.pop()
        }
      } else if (pendingFolder) {
        stack.push({ children: pendingFolder.children, parentId: pendingFolder.id })
        pendingFolder = null
      } else {
        const top = stack[stack.length - 1]
        stack.push({ children: top.children, parentId: top.parentId })
      }
      continue
    }

    if (isClosing) continue

    if (tag === 'h3' || tag === 'a') {
      const contentStart = tokenPattern.lastIndex
      const closeTag = tag === 'h3' ? /<\/h3\s*>/i : /<\/a\s*>/i
      const rest = cleaned.slice(contentStart)
      const closeMatch = closeTag.exec(rest)
      const rawText = closeMatch ? rest.slice(0, closeMatch.index) : ''
      if (closeMatch) {
        tokenPattern.lastIndex = contentStart + closeMatch.index + closeMatch[0].length
      }
      const attrs = parseHtmlAttributes(rawAttrs)
      const id = attrs.id || undefined
      const title = stripInnerTags(rawText)
      const parent = stack[stack.length - 1]

      if (tag === 'h3') {
        const folder = new Folder({
          id,
          title,
          parentId: parent.parentId,
          children: [],
          location: ItemLocation.SERVER
        })
        parent.children.push(folder)
        pendingFolder = folder
      } else {
        pendingFolder = null
        const url = attrs.href || ''
        // A file has nothing to hide: a bookmark without TAGS has no tags, so
        // this is never undefined ("unknown"), or removing the last tag of a
        // bookmark could never reach the other clients
        parent.children.push(
          new Bookmark({
            id,
            title,
            url,
            parentId: parent.parentId,
            tags: (attrs.tags || '').split(','),
            location: ItemLocation.SERVER
          })
        )
      }
    }
  }

  return root
}
