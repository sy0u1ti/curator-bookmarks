import {
  buildMultiPageHtmlBundle,
  buildMultiPageMarkdownBundle,
  getArchiveFilenameForFormat,
  type ArchiveChapterInput,
  type BundleArchiveFormat
} from './archive-formats.js'
import {
  buildBundleResultBanner,
  buildDownloadErrorBanner,
  buildRetryResultBanner,
  sanitizeExtractionFailureReason,
  type BundleDownloadPayload,
  type BundleDraftItem,
  type BundleExtractionResult,
  type BundleGeneratedArtifact,
  type BundleItemExtractionStatus,
  type BundleResultBanner,
  type BundleRunOutcome
} from './archive-bundle-helpers.js'

function serializeBundleArtifact(
  bundleTitle: string,
  format: BundleArchiveFormat,
  chapters: readonly ArchiveChapterInput[],
  successCount: number,
  failedCount: number,
  now: Date
): BundleGeneratedArtifact {
  const content = format === 'bundle-html'
    ? buildMultiPageHtmlBundle(bundleTitle, chapters, now)
    : buildMultiPageMarkdownBundle(bundleTitle, chapters, now)
  const mime = format === 'bundle-html' ? 'text/html;charset=utf-8' : 'text/markdown;charset=utf-8'
  const filename = getArchiveFilenameForFormat(bundleTitle, format, now)
  const bytes = new Blob([content], { type: mime }).size
  return {
    filename,
    content,
    mime,
    bytes,
    chapters: [...chapters],
    totalCount: chapters.length,
    successCount,
    failedCount
  }
}

function buildFallbackLinkOnlyChapter(item: BundleDraftItem): ArchiveChapterInput {
  return {
    id: item.id,
    title: item.title.trim() || item.url,
    url: item.url,
    folderPath: item.folderPath,
    mainText: ''
  }
}

function mergeLatestChapterTitles(
  chapters: ArchiveChapterInput[],
  updatedItems: BundleDraftItem[],
  cachedChapters: Map<string, ArchiveChapterInput>,
  resolveLatestTitle?: (id: string, fallbackTitle: string) => string
): { chapters: ArchiveChapterInput[]; updatedItems: BundleDraftItem[] } {
  if (!resolveLatestTitle) {
    return { chapters, updatedItems }
  }
  const mergedItems = updatedItems.map((item) => {
    const resolved = resolveLatestTitle(item.id, item.title).trim() || item.title
    return resolved !== item.title ? { ...item, title: resolved } : item
  })
  const titleById = new Map(mergedItems.map((item) => [item.id, item.title] as const))
  const mergedChapters = chapters.map((chapter) => {
    const resolved = (chapter.id ? titleById.get(chapter.id) : undefined)?.trim() || chapter.title
    if (chapter.id && cachedChapters.has(chapter.id)) {
      cachedChapters.set(chapter.id, { ...cachedChapters.get(chapter.id)!, title: resolved })
    }
    return resolved !== chapter.title ? { ...chapter, title: resolved } : chapter
  })
  return { chapters: mergedChapters, updatedItems: mergedItems }
}

export async function executeBundleBuild(options: {
  runId: number
  isRunActive: (runId: number) => boolean
  items: readonly BundleDraftItem[]
  bundleTitle: string
  format: BundleArchiveFormat
  cachedChapters: Map<string, ArchiveChapterInput>
  extractItem: (item: BundleDraftItem, index: number, total: number) => Promise<BundleExtractionResult>
  triggerDownload: (payload: BundleDownloadPayload) => void | Promise<void>
  resolveLatestTitle?: (id: string, fallbackTitle: string) => string
  onItemState?: (id: string, status: BundleItemExtractionStatus, failureReason: string) => void
  now?: Date
}): Promise<BundleRunOutcome> {
  const { runId, isRunActive, items, bundleTitle, format, cachedChapters, extractItem, triggerDownload, onItemState } = options
  const chapters: ArchiveChapterInput[] = []
  const updatedItems: BundleDraftItem[] = []
  let successCount = 0
  let failedCount = 0

  for (let i = 0; i < items.length; i += 1) {
    if (!isRunActive(runId)) return { stale: true }
    const item = items[i]
    onItemState?.(item.id, 'extracting', '')
    let extracted: BundleExtractionResult
    try {
      extracted = await extractItem(item, i, items.length)
    } catch (error) {
      extracted = {
        status: 'link-only',
        reason: sanitizeExtractionFailureReason(error),
        chapter: buildFallbackLinkOnlyChapter(item)
      }
    }
    if (!isRunActive(runId)) return { stale: true }

    if (extracted.status === 'full-text') {
      const normalizedChapter: ArchiveChapterInput = {
        ...extracted.chapter,
        title: item.title.trim() || extracted.chapter.title || item.url
      }
      cachedChapters.set(item.id, normalizedChapter)
      chapters.push(normalizedChapter)
      successCount += 1
      updatedItems.push({ ...item, extractionStatus: 'full-text', failureReason: '' })
      onItemState?.(item.id, 'full-text', '')
    } else {
      cachedChapters.delete(item.id)
      const cleanReason = sanitizeExtractionFailureReason(extracted.reason)
      chapters.push({
        ...extracted.chapter,
        title: item.title.trim() || extracted.chapter.title || item.url
      })
      failedCount += 1
      updatedItems.push({ ...item, extractionStatus: 'link-only', failureReason: cleanReason })
      onItemState?.(item.id, 'link-only', cleanReason)
    }
  }

  if (!isRunActive(runId)) return { stale: true }
  const merged = mergeLatestChapterTitles(chapters, updatedItems, cachedChapters, options.resolveLatestTitle)
  const generatedPayload = serializeBundleArtifact(
    bundleTitle,
    format,
    merged.chapters,
    successCount,
    failedCount,
    options.now ?? new Date()
  )

  try {
    await triggerDownload(generatedPayload)
  } catch (error) {
    if (!isRunActive(runId)) return { stale: true }
    return {
      stale: false,
      banner: buildDownloadErrorBanner({
        fileName: generatedPayload.filename,
        error,
        totalCount: generatedPayload.totalCount,
        successCount,
        failedCount,
        hasGeneratedPayload: true
      }),
      updatedItems: merged.updatedItems,
      chapters: merged.chapters,
      generatedPayload
    }
  }

  if (!isRunActive(runId)) return { stale: true }
  return {
    stale: false,
    banner: buildBundleResultBanner({
      fileName: generatedPayload.filename,
      bytes: generatedPayload.bytes,
      totalCount: generatedPayload.totalCount,
      successCount,
      failedCount,
      downloadState: 'started'
    }),
    updatedItems: merged.updatedItems,
    chapters: merged.chapters,
    generatedPayload
  }
}

export async function executeRetryFailedBundle(options: {
  runId: number
  isRunActive: (runId: number) => boolean
  bundleItems: readonly BundleDraftItem[]
  bundleTitle: string
  format: BundleArchiveFormat
  cachedChapters: Map<string, ArchiveChapterInput>
  extractItem: (item: BundleDraftItem, index: number, total: number) => Promise<BundleExtractionResult>
  triggerDownload: (payload: BundleDownloadPayload) => void | Promise<void>
  resolveLatestTitle?: (id: string, fallbackTitle: string) => string
  onItemState?: (id: string, status: BundleItemExtractionStatus, failureReason: string) => void
  previousBanner?: BundleResultBanner | null
  previousGeneratedPayload?: BundleGeneratedArtifact | null
  previousFileName?: string
  previousBytes?: number
  now?: Date
}): Promise<BundleRunOutcome> {
  const { runId, isRunActive, bundleItems, bundleTitle, format, cachedChapters, extractItem, triggerDownload, onItemState } = options
  const failedTargets = bundleItems.filter((item) => item.extractionStatus === 'link-only')
  const chapters: ArchiveChapterInput[] = []
  const updatedItems: BundleDraftItem[] = []
  let successCount = 0
  let recoveredCount = 0
  let remainingCount = 0
  let retryCursor = 0

  for (const item of bundleItems) {
    if (!isRunActive(runId)) return { stale: true }
    const cached = cachedChapters.get(item.id)
    if (item.extractionStatus === 'full-text' && cached) {
      const mergedChapter: ArchiveChapterInput = {
        ...cached,
        title: item.title.trim() || cached.title || item.url
      }
      cachedChapters.set(item.id, mergedChapter)
      chapters.push(mergedChapter)
      updatedItems.push({ ...item, extractionStatus: 'full-text', failureReason: '' })
      successCount += 1
      continue
    }

    onItemState?.(item.id, 'extracting', '')
    let extracted: BundleExtractionResult
    try {
      extracted = await extractItem(item, retryCursor, failedTargets.length)
    } catch (error) {
      extracted = {
        status: 'link-only',
        reason: sanitizeExtractionFailureReason(error),
        chapter: buildFallbackLinkOnlyChapter(item)
      }
    }
    retryCursor += 1
    if (!isRunActive(runId)) return { stale: true }

    if (extracted.status === 'full-text') {
      const normalizedChapter: ArchiveChapterInput = {
        ...extracted.chapter,
        title: item.title.trim() || extracted.chapter.title || item.url
      }
      cachedChapters.set(item.id, normalizedChapter)
      chapters.push(normalizedChapter)
      updatedItems.push({ ...item, extractionStatus: 'full-text', failureReason: '' })
      successCount += 1
      recoveredCount += 1
      onItemState?.(item.id, 'full-text', '')
    } else {
      const cleanReason = sanitizeExtractionFailureReason(extracted.reason)
      chapters.push({
        ...extracted.chapter,
        title: item.title.trim() || extracted.chapter.title || item.url
      })
      updatedItems.push({ ...item, extractionStatus: 'link-only', failureReason: cleanReason })
      remainingCount += 1
      onItemState?.(item.id, 'link-only', cleanReason)
    }
  }

  if (!isRunActive(runId)) return { stale: true }
  const merged = mergeLatestChapterTitles(chapters, updatedItems, cachedChapters, options.resolveLatestTitle)

  if (recoveredCount === 0) {
    const prevBanner = options.previousBanner
    const prevPayload = options.previousGeneratedPayload ?? null
    if (prevBanner && (prevBanner.downloadState === 'failed' || prevBanner.downloadState === 'cancelled')) {
      return {
        stale: false,
        banner: {
          ...prevBanner,
          totalCount: merged.chapters.length,
          successCount,
          failedCount: remainingCount,
          recoveredCount: 0,
          remainingCount,
          canRetryFailed: remainingCount > 0,
          canRedownload: Boolean(prevPayload),
          downloadTriggered: false
        },
        updatedItems: merged.updatedItems,
        chapters: merged.chapters,
        generatedPayload: prevPayload
      }
    }
    return {
      stale: false,
      banner: buildRetryResultBanner({
        fileName: options.previousFileName || prevBanner?.fileName || '',
        bytes: options.previousBytes || prevBanner?.bytes || 0,
        totalCount: merged.chapters.length,
        successCount,
        recoveredCount: 0,
        remainingCount
      }),
      updatedItems: merged.updatedItems,
      chapters: merged.chapters,
      generatedPayload: prevPayload
    }
  }

  const generatedPayload = serializeBundleArtifact(
    bundleTitle,
    format,
    merged.chapters,
    successCount,
    remainingCount,
    options.now ?? new Date()
  )
  try {
    await triggerDownload(generatedPayload)
  } catch (error) {
    if (!isRunActive(runId)) return { stale: true }
    return {
      stale: false,
      banner: buildDownloadErrorBanner({
        fileName: generatedPayload.filename,
        error,
        totalCount: generatedPayload.totalCount,
        successCount,
        failedCount: remainingCount,
        hasGeneratedPayload: true
      }),
      updatedItems: merged.updatedItems,
      chapters: merged.chapters,
      generatedPayload
    }
  }

  if (!isRunActive(runId)) return { stale: true }
  return {
    stale: false,
    banner: buildRetryResultBanner({
      fileName: generatedPayload.filename,
      bytes: generatedPayload.bytes,
      totalCount: generatedPayload.totalCount,
      successCount,
      recoveredCount,
      remainingCount
    }),
    updatedItems: merged.updatedItems,
    chapters: merged.chapters,
    generatedPayload
  }
}

export async function executeRedownloadBundle(options: {
  generatedPayload: BundleGeneratedArtifact
  triggerDownload: (payload: BundleDownloadPayload) => void | Promise<void>
}): Promise<{ banner: BundleResultBanner; generatedPayload: BundleGeneratedArtifact }> {
  const { generatedPayload, triggerDownload } = options
  try {
    await triggerDownload(generatedPayload)
    return {
      banner: buildBundleResultBanner({
        fileName: generatedPayload.filename,
        bytes: generatedPayload.bytes,
        totalCount: generatedPayload.totalCount,
        successCount: generatedPayload.successCount,
        failedCount: generatedPayload.failedCount,
        downloadState: 'started'
      }),
      generatedPayload
    }
  } catch (error) {
    return {
      banner: buildDownloadErrorBanner({
        fileName: generatedPayload.filename,
        error,
        totalCount: generatedPayload.totalCount,
        successCount: generatedPayload.successCount,
        failedCount: generatedPayload.failedCount,
        hasGeneratedPayload: true
      }),
      generatedPayload
    }
  }
}
