import type { BookmarkTagIndex } from './bookmark-tags.js'
import type {
  ContentSnapshotIndex,
  ContentSnapshotSettings
} from './content-snapshots.js'
import { computeCatalogFingerprint, extractBookmarkData } from './bookmark-tree.js'
import type {
  BookmarkCatalogVersionFingerprint,
  ExtractedBookmarkData
} from './types.js'

const BOOKMARK_CATALOG_VERSION_PREFIX = 'bookmark-catalog-v2'

export interface BookmarkCatalogSnapshotState {
  settings: ContentSnapshotSettings | null
  index: ContentSnapshotIndex | null
}

export interface BookmarkCatalogSnapshot {
  readonly version: string
  includeFullText: boolean
  extracted: ExtractedBookmarkData
  tagIndex: BookmarkTagIndex | null
  snapshotState: BookmarkCatalogSnapshotState | null
}

export interface BookmarkCatalogSnapshotInput {
  rootNode: chrome.bookmarks.BookmarkTreeNode | null | undefined
  tagIndex?: BookmarkTagIndex | null
  snapshotState?: BookmarkCatalogSnapshotState | null
  includeFullText?: boolean
  extracted?: ExtractedBookmarkData | null
}

export function buildBookmarkCatalogSnapshot({
  rootNode,
  tagIndex = null,
  snapshotState = null,
  includeFullText = false,
  extracted: prebuiltExtracted = null
}: BookmarkCatalogSnapshotInput): BookmarkCatalogSnapshot {
  const extracted = prebuiltExtracted ?? extractBookmarkData(rootNode)
  let cachedVersion = ''
  return {
    get version(): string {
      if (!cachedVersion) {
        cachedVersion = createBookmarkCatalogVersion({
          extracted,
          tagIndex,
          snapshotState,
          includeFullText
        })
      }
      return cachedVersion
    },
    includeFullText,
    extracted,
    tagIndex,
    snapshotState
  }
}

function createBookmarkCatalogVersion({
  extracted,
  tagIndex = null,
  snapshotState = null,
  includeFullText = false
}: {
  extracted: Pick<ExtractedBookmarkData, 'bookmarks' | 'folders'> & {
    catalogVersionFingerprint?: BookmarkCatalogVersionFingerprint | null
  }
  tagIndex?: BookmarkTagIndex | null
  snapshotState?: BookmarkCatalogSnapshotState | null
  includeFullText?: boolean
}): string {
  const tagUpdatedAt = Number(tagIndex?.updatedAt) || 0
  const snapshotUpdatedAt = Number(snapshotState?.index?.updatedAt) || 0
  const snapshotEnabled = snapshotState?.settings?.fullTextSearchEnabled === true
  const fingerprint = getCatalogVersionFingerprint(extracted)

  return [
    BOOKMARK_CATALOG_VERSION_PREFIX,
    includeFullText ? 'full-text' : 'light',
    snapshotEnabled ? 'snapshot-enabled' : 'snapshot-disabled',
    String(extracted.bookmarks.length),
    String(extracted.folders.length),
    String(tagUpdatedAt),
    String(snapshotUpdatedAt),
    fingerprint.bookmarkHash,
    fingerprint.folderHash
  ].join('::')
}

function getCatalogVersionFingerprint(
  extracted: Pick<ExtractedBookmarkData, 'bookmarks' | 'folders'> & {
    catalogVersionFingerprint?: BookmarkCatalogVersionFingerprint | null
  }
): BookmarkCatalogVersionFingerprint {
  const fingerprint = extracted.catalogVersionFingerprint
  if (fingerprint?.bookmarkHash && fingerprint.folderHash) {
    return fingerprint
  }

  return computeCatalogFingerprint(extracted.bookmarks, extracted.folders)
}
