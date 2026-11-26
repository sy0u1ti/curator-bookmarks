export interface SourceFilterSectionLike {
  id: string
  bookmarks?: ReadonlyArray<{ id?: string; url?: string }>
}

export function resolveNextSourceFilterFolderId(
  currentActiveId: string | null,
  clickedFolderId: string | null
): string | null {
  const normalizedClick = clickedFolderId ? String(clickedFolderId).trim() : ''
  if (!normalizedClick) {
    return null
  }
  return currentActiveId === normalizedClick ? null : normalizedClick
}

export function reconcileActiveSourceFolderId(
  activeFolderId: string | null,
  availableFolderIds: readonly string[]
): string | null {
  if (!activeFolderId) {
    return null
  }
  return availableFolderIds.includes(activeFolderId) ? activeFolderId : null
}

export function filterExpandedSectionsBySource<T extends { id: string }>(
  sections: readonly T[],
  activeFolderId: string | null
): T[] {
  if (!activeFolderId) {
    return [...sections]
  }
  const matched = sections.filter((section) => section.id === activeFolderId)
  return matched.length ? matched : [...sections]
}

export function resolveSourceFilterRailNextIndex(
  currentIndex: number,
  key: string,
  count: number
): number | null {
  if (!Number.isFinite(count) || count <= 0) {
    return null
  }
  const safeIndex = Math.max(0, Math.min(count - 1, Math.floor(currentIndex)))
  if (key === 'ArrowRight') {
    return (safeIndex + 1) % count
  }
  if (key === 'ArrowLeft') {
    return (safeIndex - 1 + count) % count
  }
  if (key === 'Home') {
    return 0
  }
  if (key === 'End') {
    return count - 1
  }
  return null
}

export function collectExpandedQuickSlotBookmarks<TBookmark extends { url?: string }>(
  sections: ReadonlyArray<{ id: string; bookmarks: readonly TBookmark[] }>,
  activeFolderId: string | null
): TBookmark[] {
  const visibleSections = filterExpandedSectionsBySource(sections, activeFolderId)
  const result: TBookmark[] = []
  for (const section of visibleSections) {
    for (const bookmark of section.bookmarks) {
      if (String(bookmark?.url || '').trim()) {
        result.push(bookmark)
      }
    }
  }
  return result
}
