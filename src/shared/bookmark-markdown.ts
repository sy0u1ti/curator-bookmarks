export interface MarkdownBookmarkEntry {
  id?: string
  title?: string
  url: string
  tags?: string[]
  summary?: string
  notes?: string
}

export interface BookmarkMarkdownExportOptions {
  tagsByBookmarkId?: Record<string, { tags?: string[]; manualTags?: string[]; summary?: string; notes?: string }>
  exportedAt?: Date
  includeMetadata?: boolean
}

function collapseSingleLineText(value: unknown): string {
  return String(value ?? '')
    .replace(/[\u0000-\u001F\u007F\u2028\u2029]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function normalizeMultilineNotesLines(value: unknown): string[] {
  const normalized = String(value ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u2028\u2029]/g, '')
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  return normalized ? normalized.split('\n') : []
}

function isValidBookmarkUrl(url: string): boolean {
  if (!url) {
    return false
  }
  try {
    const parsedUrl = new URL(url)
    if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
      return false
    }
    return Boolean(parsedUrl.hostname)
  } catch {
    return false
  }
}

function escapeMarkdownHtmlText(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function escapeMarkdownHeadingText(text: string): string {
  const escapedHtml = escapeMarkdownHtmlText(text)
  return escapedHtml.replace(/(\s)(\\*)(#+)$/, '$1\\$2$3')
}

function escapeMarkdownNoteLine(line: string): string {
  const escapedHtml = escapeMarkdownHtmlText(line)
  return escapedHtml.replace(/^(\\*)\[/, '\\$1[')
}

function formatExportTimestamp(date: Date): string {
  const year = String(date.getFullYear())
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  const hours = String(date.getHours()).padStart(2, '0')
  const minutes = String(date.getMinutes()).padStart(2, '0')
  return `${year}-${month}-${day} ${hours}:${minutes}`
}

function collectUniqueMetadataTags(
  metadata?: { tags?: string[]; manualTags?: string[] }
): string[] {
  if (!metadata) {
    return []
  }
  const combined = [
    ...(Array.isArray(metadata.manualTags) ? metadata.manualTags : []),
    ...(Array.isArray(metadata.tags) ? metadata.tags : [])
  ]
  const seenKeys = new Set<string>()
  const uniqueTags: string[] = []

  for (const rawTag of combined) {
    const cleanedTag = collapseSingleLineText(rawTag)
      .replace(/^#+/, '')
      .replace(/`+/g, '')
      .trim()
    if (!cleanedTag) {
      continue
    }
    const normalizedKey = cleanedTag.toLowerCase()
    if (seenKeys.has(normalizedKey)) {
      continue
    }
    seenKeys.add(normalizedKey)
    uniqueTags.push(cleanedTag)
  }

  return uniqueTags
}

export function escapeMarkdownLinkText(text: string): string {
  return escapeMarkdownHtmlText(
    collapseSingleLineText(text).replace(/([\\[\]])/g, '\\$1')
  )
}

export function escapeMarkdownLinkUrl(url: string): string {
  const trimmedUrl = String(url ?? '').trim()
  if (!trimmedUrl) {
    return ''
  }
  const sanitizedUrl = trimmedUrl
    .replace(/[\u0000-\u001F\u007F]+/g, '')
    .replace(/\\/g, '%5C')
    .replace(/\s/g, '%20')
    .replace(/</g, '%3C')
    .replace(/>/g, '%3E')
  if (sanitizedUrl.includes('(') || sanitizedUrl.includes(')')) {
    return `<${sanitizedUrl}>`
  }
  return sanitizedUrl
}

export function formatBookmarkAsMarkdown(bookmark: { title?: string; url?: string }): string {
  const rawUrl = String(bookmark?.url ?? '').trim()
  if (!isValidBookmarkUrl(rawUrl)) {
    return ''
  }
  const escapedUrl = escapeMarkdownLinkUrl(rawUrl)
  if (!escapedUrl) {
    return ''
  }
  const escapedTitle = escapeMarkdownLinkText(bookmark?.title ?? '') || escapeMarkdownLinkText(rawUrl)
  return `[${escapedTitle}](${escapedUrl})`
}

export function formatBookmarksAsMarkdownList(
  bookmarks: Array<{ title?: string; url?: string }>
): string {
  if (!Array.isArray(bookmarks) || bookmarks.length === 0) {
    return ''
  }
  const lines: string[] = []
  for (const bookmark of bookmarks) {
    const formattedLink = formatBookmarkAsMarkdown(bookmark)
    if (formattedLink) {
      lines.push(`- ${formattedLink}`)
    }
  }
  return lines.join('\n')
}

export function collectFolderBookmarkEntries(
  node: chrome.bookmarks.BookmarkTreeNode,
  options?: { recursive?: boolean }
): Array<{ id: string; title: string; url: string }> {
  if (!node || !Array.isArray(node.children)) {
    return []
  }

  const recursive = options?.recursive ?? true
  const entries: Array<{ id: string; title: string; url: string }> = []
  const stack: chrome.bookmarks.BookmarkTreeNode[] = []

  for (let index = node.children.length - 1; index >= 0; index -= 1) {
    stack.push(node.children[index])
  }

  while (stack.length > 0) {
    const currentNode = stack.pop()
    if (!currentNode) {
      continue
    }

    if (typeof currentNode.url === 'string') {
      const trimmedUrl = currentNode.url.trim()
      if (isValidBookmarkUrl(trimmedUrl)) {
        const cleanedTitle = String(currentNode.title ?? '').trim()
        entries.push({
          id: String(currentNode.id ?? ''),
          title: cleanedTitle || trimmedUrl,
          url: trimmedUrl
        })
      }
      continue
    }

    if (recursive && Array.isArray(currentNode.children)) {
      for (let index = currentNode.children.length - 1; index >= 0; index -= 1) {
        stack.push(currentNode.children[index])
      }
    }
  }

  return entries
}

export function buildBookmarkMarkdownExport(
  tree: chrome.bookmarks.BookmarkTreeNode[],
  options?: BookmarkMarkdownExportOptions
): string {
  const exportedAt = options?.exportedAt instanceof Date && !Number.isNaN(options.exportedAt.getTime())
    ? options.exportedAt
    : new Date()
  const includeMetadata = options?.includeMetadata !== false
  const tagsByBookmarkId = options?.tagsByBookmarkId ?? {}

  const bodyBlocks: Array<{ kind: 'heading' | 'list'; content: string }> = []
  let totalBookmarkCount = 0

  const appendBookmarkLines = (bookmarkNodes: chrome.bookmarks.BookmarkTreeNode[]): void => {
    const listLines: string[] = []

    for (const bookmarkNode of bookmarkNodes) {
      const formattedLink = formatBookmarkAsMarkdown({
        title: bookmarkNode.title,
        url: bookmarkNode.url
      })
      if (!formattedLink) {
        continue
      }

      totalBookmarkCount += 1
      const metadata = includeMetadata && bookmarkNode.id
        ? tagsByBookmarkId[bookmarkNode.id]
        : undefined
      const uniqueTags = collectUniqueMetadataTags(metadata)
      const tagsSuffix = uniqueTags.length > 0
        ? ` ${uniqueTags.map((tag) => `\`#${tag}\``).join(' ')}`
        : ''

      listLines.push(`- ${formattedLink}${tagsSuffix}`)

      if (includeMetadata && metadata?.summary) {
        const cleanedSummary = escapeMarkdownHtmlText(collapseSingleLineText(metadata.summary))
        if (cleanedSummary) {
          listLines.push(`  > AI 摘要：${cleanedSummary}`)
        }
      }

      if (includeMetadata && metadata?.notes) {
        const noteLines = normalizeMultilineNotesLines(metadata.notes)
        if (noteLines.length > 0) {
          listLines.push(`  > 笔记：${escapeMarkdownNoteLine(noteLines[0])}`)
          for (let lineIndex = 1; lineIndex < noteLines.length; lineIndex += 1) {
            const noteLine = noteLines[lineIndex]
            listLines.push(noteLine ? `  > ${escapeMarkdownNoteLine(noteLine)}` : '  >')
          }
        }
      }
    }

    if (listLines.length === 0) {
      return
    }

    const lastBlock = bodyBlocks[bodyBlocks.length - 1]
    if (lastBlock && lastBlock.kind === 'list') {
      lastBlock.content = `${lastBlock.content}\n${listLines.join('\n')}`
    } else {
      bodyBlocks.push({ kind: 'list', content: listLines.join('\n') })
    }
  }

  const roots = Array.isArray(tree) ? tree : []
  const topLevelBookmarks: chrome.bookmarks.BookmarkTreeNode[] = []
  const pendingFolders: Array<{ node: chrome.bookmarks.BookmarkTreeNode; depth: number }> = []

  for (const rootNode of roots) {
    if (!rootNode) {
      continue
    }
    if (typeof rootNode.url === 'string') {
      topLevelBookmarks.push(rootNode)
    } else {
      pendingFolders.push({ node: rootNode, depth: 2 })
    }
  }

  appendBookmarkLines(topLevelBookmarks)
  pendingFolders.reverse()

  while (pendingFolders.length > 0) {
    const currentItem = pendingFolders.pop()
    if (!currentItem) {
      continue
    }

    const { node, depth } = currentItem
    const cleanedHeading = escapeMarkdownHeadingText(collapseSingleLineText(node.title))
    const isInvisibleRoot =
      node.id === '0' || (!node.id && !node.parentId && !cleanedHeading)

    if (!isInvisibleRoot) {
      const headingText = cleanedHeading || '未命名文件夹'
      const headingLevel = Math.min(Math.max(depth, 2), 6)
      bodyBlocks.push({
        kind: 'heading',
        content: `${'#'.repeat(headingLevel)} ${headingText}`
      })
    }

    const children = Array.isArray(node.children) ? node.children : []
    const directBookmarks: chrome.bookmarks.BookmarkTreeNode[] = []
    const childFolders: chrome.bookmarks.BookmarkTreeNode[] = []

    for (const childNode of children) {
      if (!childNode) {
        continue
      }
      if (typeof childNode.url === 'string') {
        directBookmarks.push(childNode)
      } else {
        childFolders.push(childNode)
      }
    }

    appendBookmarkLines(directBookmarks)

    const nextDepth = isInvisibleRoot ? depth : depth + 1
    for (let index = childFolders.length - 1; index >= 0; index -= 1) {
      pendingFolders.push({ node: childFolders[index], depth: nextDepth })
    }
  }

  const documentBlocks = [
    '# Curator 书签导出',
    `> 导出时间：${formatExportTimestamp(exportedAt)} · 共 ${totalBookmarkCount} 条书签`,
    ...bodyBlocks.map((block) => block.content)
  ]

  return `${documentBlocks.join('\n\n')}\n`
}
