import Serializer, { IDeserializedFile } from '../interfaces/Serializer'
import { Bookmark, Folder, ItemLocation, normalizeTags } from '../Tree'
import { Parser } from 'htmlparser2'
import { XbelParseError } from '../../errors/Error'
import { assignDerivedIds, mustPersistDerivedIds } from './DerivedIds'

/**
 * XBEL has no notion of tags. Its extension point is
 * `<info><metadata owner="URI">`, whose content readers that don't know the
 * owner ignore, so a bookmark's tags go there:
 *
 *   <bookmark href="..."><title>...</title>
 *     <info><metadata owner="https://floccus.org"><tag>a</tag><tag>b</tag></metadata></info>
 *   </bookmark>
 */
export const FLOCCUS_METADATA_OWNER = 'https://floccus.org'

type ServerFolder = Folder<typeof ItemLocation.SERVER>
type ServerBookmark = Bookmark<typeof ItemLocation.SERVER>
type Frame =
  | { kind: 'xbel' | 'folder'; item: ServerFolder }
  | { kind: 'bookmark' | 'info' | 'metadata'; item: ServerBookmark }
  | { kind: 'title'; item: ServerFolder | ServerBookmark; text: string }
  | { kind: 'tag'; item: ServerBookmark; text: string }
  | { kind: 'ignored' }

function openChild(parent: Frame, name: string, attributes: Record<string, string>): Frame {
  if (name === 'title' && (parent.kind === 'folder' || parent.kind === 'bookmark')) {
    return { kind: 'title', item: parent.item, text: '' }
  }
  if (parent.kind === 'folder' || parent.kind === 'xbel') {
    const fields = { id: parseInt(attributes.id), title: '', parentId: parent.item.id, location: ItemLocation.SERVER }
    if (name === 'folder') {
      const item = new Folder(fields)
      parent.item.children.push(item)
      return { kind: name, item }
    }
    if (name === 'bookmark') {
      if (!attributes.href) throw new XbelParseError()
      const item = new Bookmark({ ...fields, url: attributes.href, tags: [] })
      parent.item.children.push(item)
      return { kind: name, item }
    }
  }
  if (parent.kind === 'bookmark' && name === 'info') return { kind: name, item: parent.item }
  if (parent.kind === 'info' && name === 'metadata' && attributes.owner === FLOCCUS_METADATA_OWNER) {
    return { kind: name, item: parent.item }
  }
  if (parent.kind === 'metadata' && name === 'tag') return { kind: name, item: parent.item, text: '' }
  return { kind: 'ignored' }
}

function readXbel(xml: string): ServerFolder {
  const stack: Frame[] = []
  let root: ServerFolder | undefined
  const parser = new Parser({
    onopentag(name, attributes) {
      const parent = stack.at(-1)
      if (parent) {
        stack.push(openChild(parent, name, attributes))
      } else {
        if (root || name !== 'xbel') throw new XbelParseError()
        root = new Folder({ id: 0, title: 'root', location: ItemLocation.SERVER })
        stack.push({ kind: 'xbel', item: root })
      }
    },
    ontext(text) {
      const frame = stack.at(-1)
      if (!frame && text.trim()) throw new XbelParseError()
      if (frame?.kind === 'title' || frame?.kind === 'tag') frame.text += text
    },
    onclosetag(name, implied) {
      if (implied && (parser.startIndex >= parser.endIndex || !xml.endsWith('/>', parser.endIndex + 1))) {
        throw new XbelParseError()
      }
      const frame = stack.pop()
      if (!frame || (frame.kind !== 'ignored' && frame.kind !== name)) throw new XbelParseError()
      if (frame.kind === 'title') frame.item.title = frame.text.trim()
      if (frame.kind === 'tag') frame.item.tags.push(frame.text)
      if (frame.kind === 'bookmark') frame.item.tags = normalizeTags(frame.item.tags)
    },
  }, { xmlMode: true })
  parser.end(xml)
  if (!root || stack.length) throw new XbelParseError()
  return root
}

const escapes: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }

function escapeXml(value: string | number): string {
  return String(value ?? '').replace(/[&<>"']/g, character => escapes[character])
}

function writeFolder(folder: ServerFolder, indent: string, lines: string[]) {
  for (const child of folder.children) {
    const id = escapeXml(child.id)
    const title = indent + '  <title>' + escapeXml(child.title) + '</title>'
    if (child instanceof Folder) {
      lines.push(indent + '<folder id="' + id + '">', title)
      writeFolder(child, indent + '  ', lines)
      lines.push(indent + '</folder>')
    } else {
      lines.push(indent + '<bookmark href="' + escapeXml(child.url) + '" id="' + id + '">', title)
      if (child.tags?.length) {
        lines.push(indent + '  <info>', indent + '    <metadata owner="' + FLOCCUS_METADATA_OWNER + '">')
        for (const tag of child.tags) lines.push(indent + '      <tag>' + escapeXml(tag) + '</tag>')
        lines.push(indent + '    </metadata>', indent + '  </info>')
      }
      lines.push(indent + '</bookmark>')
    }
  }
}

class XbelSerializer implements Serializer {
  serialize(folder: ServerFolder) {
    const lines = ['']
    writeFolder(folder, '', lines)
    return lines.join('\n')
  }

  deserialize(xbel: string): ServerFolder {
    return this.deserializeFile(xbel).tree
  }

  deserializeFile(xbel: string): IDeserializedFile {
    const tree = readXbel(xbel)
    return { tree, persistIds: mustPersistDerivedIds(assignDerivedIds(tree)) }
  }
}

export default new XbelSerializer()
