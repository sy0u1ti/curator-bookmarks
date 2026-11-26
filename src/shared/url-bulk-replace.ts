import { withSuppressedAutoBookmarkMutations } from './auto-mutation-suppression.js'
import {
  formatBookmarkUrlSyncWarning,
  rollbackBookmarkUrlSync,
  syncBookmarkUrlChanges,
  type BookmarkUrlSyncRollback
} from './bookmark-url-sync.js'
import { buildDuplicateKey } from './text.js'

export const MAX_BULK_URL_REGEX_LENGTH = 200
export const MAX_BULK_URL_REGEX_URL_LENGTH = 4096
export const DEFAULT_BULK_URL_REGEX_BUDGET_MS = 120
const MAX_REGEX_REPEAT_BOUND = 100
const MAX_REGEX_UNBOUNDED_QUANTIFIERS = 2
const MAX_NESTED_BOUNDED_REPEAT_PRODUCT = 12
const MAX_CONSECUTIVE_REPEATING_ATOMS = 2
const MAX_BRANCH_BROAD_VARIABLE_QUANTIFIERS = 2
const MAX_BRANCH_BROAD_REPEAT_PRODUCT = 256
const MAX_UNANCHORED_BROAD_UNBOUNDED_QUANTIFIERS = 1
const REGEX_TIME_BUDGET_EXCEEDED_ERROR =
  '正则匹配耗时过长，已自动中止，请收紧匹配规则或添加开头锚点 ^'

export interface UrlBulkReplaceBookmarkInput {
  id: string
  title: string
  url: string
  folderPath?: string
  path?: string
}

export interface UrlBulkReplaceOptions {
  find: string
  replace: string
  useRegex?: boolean
  caseSensitive?: boolean
  folderPathPrefix?: string
  maxRegexScanMs?: number
  now?: () => number
}

export interface UrlBulkReplaceMatch {
  bookmarkId: string
  title: string
  folderPath: string
  originalUrl: string
  nextUrl: string
  duplicateConflict?: string
}

export interface UrlBulkReplaceScanResult {
  matches: UrlBulkReplaceMatch[]
  skippedInvalidCount: number
  skippedTooLongCount: number
  error: string | null
}

export interface UrlBulkReplaceFailure {
  bookmarkId: string
  error: string
}

export interface UrlBulkReplaceExecutionResult {
  updated: UrlBulkReplaceMatch[]
  failed: UrlBulkReplaceFailure[]
  stale: UrlBulkReplaceMatch[]
  skippedDuplicates: UrlBulkReplaceMatch[]
  syncRollback?: BookmarkUrlSyncRollback
  syncWarning?: string
}

interface RegexScopeState {
  hasQuantifier: boolean
  hasUnboundedQuantifier: boolean
  hasAlternation: boolean
  maxNestedQuantifierBound: number
  isLookaround: boolean
  branchStartsWithCaret: boolean
  branchHasNonAssertion: boolean
  allBranchesStartWithCaret: boolean
  branchBroadVariableCount: number
  branchBroadUnboundedCount: number
  branchBroadBoundedProduct: number
  maxBranchBroadVariableCount: number
  maxBranchBroadUnboundedCount: number
  maxBranchBroadBoundedProduct: number
  hasBroadAtom: boolean
  branchHasRequiredAtom: boolean
  branchStartsRepeating: boolean
  branchStartsUnbounded: boolean
  prevAtomRepeating: boolean
  prevAtomUnbounded: boolean
  consecutiveRepeatingCount: number
  anyBranchStartsRepeating: boolean
  anyBranchStartsUnbounded: boolean
  anyBranchEndsRepeating: boolean
  anyBranchEndsUnbounded: boolean
  canMatchEmpty: boolean
  branchCanMatchEmpty: boolean
}

interface RegexAtomShape {
  startsRepeating: boolean
  startsUnbounded: boolean
  endsRepeating: boolean
  endsUnbounded: boolean
  canMatchEmpty: boolean
}

interface QuantifierToken {
  isQuantifier: boolean
  isRepeating: boolean
  isUnbounded: boolean
  isVariableLength: boolean
  isOptional: boolean
  minRepeat: number
  maxRepeat: number
  endIndex: number
  excessiveBound: boolean
}

export function isSafeHttpUrl(candidateUrl: string): boolean {
  if (typeof candidateUrl !== 'string') {
    return false
  }
  const trimmedUrl = candidateUrl.trim()
  if (
    !trimmedUrl ||
    trimmedUrl !== candidateUrl ||
    /[\u0000-\u001F\u007F\s]/.test(trimmedUrl) ||
    !/^https?:\/\/[^/]/i.test(trimmedUrl)
  ) {
    return false
  }
  try {
    const parsedUrl = new URL(trimmedUrl)
    if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
      return false
    }
    return Boolean(parsedUrl.hostname)
  } catch {
    return false
  }
}

export function hasUnsafeNestedQuantifiers(pattern: string): boolean {
  if (typeof pattern !== 'string') {
    return false
  }
  if (pattern.length > MAX_BULK_URL_REGEX_LENGTH) {
    return true
  }

  const scopeStack: RegexScopeState[] = [createRegexScopeState(false)]
  let totalUnboundedQuantifiers = 0
  let hasAnyQuantifier = false
  let hasBackreference = false

  for (let index = 0; index < pattern.length; index += 1) {
    const currentChar = pattern[index]
    const currentScope = scopeStack[scopeStack.length - 1]

    if (currentChar === '(') {
      const headerInfo = readGroupHeader(pattern, index)
      scopeStack.push(createRegexScopeState(headerInfo.isLookaround))
      index = headerInfo.endIndex
      continue
    }

    if (currentChar === '|') {
      if (scopeStack.length === 1 && isUnanchoredBranchUnsafe(currentScope)) {
        return true
      }
      finishRegexBranch(currentScope)
      currentScope.hasAlternation = true
      continue
    }

    if (currentChar === ')') {
      if (scopeStack.length <= 1) {
        continue
      }
      const closedGroup = scopeStack.pop()
      if (!closedGroup) {
        continue
      }
      finishRegexBranch(closedGroup)
      const trailingQuantifier = readQuantifierToken(pattern, index + 1)
      if (trailingQuantifier.excessiveBound) {
        return true
      }
      if (trailingQuantifier.isQuantifier) {
        hasAnyQuantifier = true
        if (trailingQuantifier.isUnbounded) {
          totalUnboundedQuantifiers += 1
          if (totalUnboundedQuantifiers > MAX_REGEX_UNBOUNDED_QUANTIFIERS) {
            return true
          }
        }
        const nestedUnbounded =
          closedGroup.hasUnboundedQuantifier && trailingQuantifier.isRepeating
        const unboundedOverQuantified =
          closedGroup.hasQuantifier && trailingQuantifier.isUnbounded
        const nestedRepeating =
          closedGroup.hasQuantifier &&
          trailingQuantifier.isRepeating &&
          closedGroup.maxNestedQuantifierBound * trailingQuantifier.maxRepeat >
            MAX_NESTED_BOUNDED_REPEAT_PRODUCT
        const repeatedAlternation =
          closedGroup.hasAlternation && trailingQuantifier.isRepeating
        const unboundedEmptyGroup =
          closedGroup.canMatchEmpty && trailingQuantifier.isUnbounded
        if (
          nestedUnbounded ||
          unboundedOverQuantified ||
          nestedRepeating ||
          repeatedAlternation ||
          unboundedEmptyGroup
        ) {
          return true
        }
        index = trailingQuantifier.endIndex
      }

      const parentGroup = scopeStack[scopeStack.length - 1]
      if (closedGroup.hasQuantifier || trailingQuantifier.isQuantifier) {
        parentGroup.hasQuantifier = true
        const combinedBound = Math.max(
          1,
          closedGroup.maxNestedQuantifierBound *
            (trailingQuantifier.isQuantifier ? trailingQuantifier.maxRepeat : 1)
        )
        parentGroup.maxNestedQuantifierBound = Math.max(
          parentGroup.maxNestedQuantifierBound,
          combinedBound
        )
      }
      if (closedGroup.hasUnboundedQuantifier || trailingQuantifier.isUnbounded) {
        parentGroup.hasUnboundedQuantifier = true
      }
      if (closedGroup.hasAlternation) {
        parentGroup.hasAlternation = true
      }
      if (closedGroup.hasBroadAtom) {
        parentGroup.hasBroadAtom = true
      }

      if (
        !closedGroup.isLookaround &&
        !parentGroup.branchHasNonAssertion &&
        !trailingQuantifier.isOptional &&
        closedGroup.allBranchesStartWithCaret
      ) {
        parentGroup.branchStartsWithCaret = true
      }

      let groupBroadVariableCount = closedGroup.maxBranchBroadVariableCount
      let groupBroadUnboundedCount = closedGroup.maxBranchBroadUnboundedCount
      let groupBroadBoundedProduct = closedGroup.maxBranchBroadBoundedProduct

      if (trailingQuantifier.isRepeating) {
        if (trailingQuantifier.isVariableLength) {
          if (closedGroup.hasBroadAtom && groupBroadVariableCount === 0) {
            groupBroadVariableCount = 1
            if (trailingQuantifier.isUnbounded) {
              groupBroadUnboundedCount = 1
            } else {
              groupBroadBoundedProduct = trailingQuantifier.maxRepeat
            }
          } else if (groupBroadVariableCount > 0) {
            if (trailingQuantifier.isUnbounded) {
              groupBroadUnboundedCount = Math.max(1, groupBroadUnboundedCount)
            } else {
              groupBroadBoundedProduct *= trailingQuantifier.maxRepeat
            }
          }
        } else {
          groupBroadVariableCount *= trailingQuantifier.maxRepeat
          groupBroadUnboundedCount *= trailingQuantifier.maxRepeat
          if (groupBroadBoundedProduct > 1) {
            groupBroadBoundedProduct = Math.pow(
              groupBroadBoundedProduct,
              trailingQuantifier.maxRepeat
            )
          }
        }
      }

      parentGroup.branchBroadVariableCount += groupBroadVariableCount
      parentGroup.branchBroadUnboundedCount += groupBroadUnboundedCount
      parentGroup.branchBroadBoundedProduct *= groupBroadBoundedProduct
      if (
        parentGroup.branchBroadVariableCount > MAX_BRANCH_BROAD_VARIABLE_QUANTIFIERS ||
        parentGroup.branchBroadBoundedProduct > MAX_BRANCH_BROAD_REPEAT_PRODUCT
      ) {
        return true
      }

      if (!closedGroup.isLookaround) {
        parentGroup.branchHasNonAssertion = true
        const groupAtom: RegexAtomShape = {
          startsRepeating:
            trailingQuantifier.isRepeating || closedGroup.anyBranchStartsRepeating,
          startsUnbounded:
            trailingQuantifier.isUnbounded || closedGroup.anyBranchStartsUnbounded,
          endsRepeating:
            trailingQuantifier.isRepeating || closedGroup.anyBranchEndsRepeating,
          endsUnbounded:
            trailingQuantifier.isUnbounded || closedGroup.anyBranchEndsUnbounded,
          canMatchEmpty: trailingQuantifier.isOptional || closedGroup.canMatchEmpty
        }
        if (recordRegexAtom(parentGroup, groupAtom)) {
          return true
        }
      }
      continue
    }

    if (currentChar === '+' || currentChar === '*' || currentChar === '?') {
      return true
    }

    let isAssertion = false
    let isBroadAtom = false
    if (currentChar === '\\') {
      const escapeInfo = readEscapeToken(pattern, index)
      index = escapeInfo.endIndex
      if (escapeInfo.isBackreference) {
        hasBackreference = true
      }
      isAssertion = escapeInfo.isAssertion
      isBroadAtom = escapeInfo.isBroadClass
    } else if (currentChar === '[') {
      const closeBracketIndex = findCharClassEnd(pattern, index)
      isBroadAtom = isBroadCharClass(pattern, index, closeBracketIndex)
      index = closeBracketIndex
    } else if (currentChar === '.') {
      isBroadAtom = true
    } else if (currentChar === '^' || currentChar === '$') {
      isAssertion = true
      if (currentChar === '^' && !currentScope.branchHasNonAssertion) {
        currentScope.branchStartsWithCaret = true
      }
    }

    const trailingToken = readQuantifierToken(pattern, index + 1)
    if (trailingToken.excessiveBound) {
      return true
    }
    if (trailingToken.isQuantifier) {
      hasAnyQuantifier = true
      currentScope.hasQuantifier = true
      currentScope.maxNestedQuantifierBound = Math.max(
        currentScope.maxNestedQuantifierBound,
        trailingToken.maxRepeat
      )
      if (trailingToken.isUnbounded) {
        totalUnboundedQuantifiers += 1
        currentScope.hasUnboundedQuantifier = true
        if (totalUnboundedQuantifiers > MAX_REGEX_UNBOUNDED_QUANTIFIERS) {
          return true
        }
      }
      index = trailingToken.endIndex
    }

    if (!isAssertion) {
      currentScope.branchHasNonAssertion = true
      if (isBroadAtom) {
        currentScope.hasBroadAtom = true
      }
      if (isBroadAtom && trailingToken.isRepeating && trailingToken.isVariableLength) {
        currentScope.branchBroadVariableCount += 1
        if (currentScope.branchBroadVariableCount > MAX_BRANCH_BROAD_VARIABLE_QUANTIFIERS) {
          return true
        }
        if (trailingToken.isUnbounded) {
          currentScope.branchBroadUnboundedCount += 1
        } else {
          currentScope.branchBroadBoundedProduct *= trailingToken.maxRepeat
          if (currentScope.branchBroadBoundedProduct > MAX_BRANCH_BROAD_REPEAT_PRODUCT) {
            return true
          }
        }
      }

      const atomShape: RegexAtomShape = {
        startsRepeating: trailingToken.isRepeating,
        startsUnbounded: trailingToken.isUnbounded,
        endsRepeating: trailingToken.isRepeating,
        endsUnbounded: trailingToken.isUnbounded,
        canMatchEmpty: trailingToken.isOptional
      }
      if (recordRegexAtom(currentScope, atomShape)) {
        return true
      }
    }
  }

  const rootScope = scopeStack[0]
  if (isUnanchoredBranchUnsafe(rootScope)) {
    return true
  }
  finishRegexBranch(rootScope)

  if (hasBackreference && hasAnyQuantifier) {
    return true
  }

  return false
}

export function scanBookmarksForBulkUrlReplace(
  bookmarks: readonly UrlBulkReplaceBookmarkInput[],
  options: UrlBulkReplaceOptions
): UrlBulkReplaceScanResult {
  const findText = typeof options?.find === 'string' ? options.find : ''
  const replaceText = typeof options?.replace === 'string' ? options.replace : ''
  const useRegex = Boolean(options?.useRegex)
  const caseSensitive = Boolean(options?.caseSensitive)
  const normalizedFolderPrefix = normalizeFolderPath(options?.folderPathPrefix ?? '')

  if (!findText || !findText.trim()) {
    return {
      matches: [],
      skippedInvalidCount: 0,
      skippedTooLongCount: 0,
      error: '请输入要查找的内容。'
    }
  }

  let compiledMatcher: RegExp | null = null
  if (useRegex) {
    if (findText.length > MAX_BULK_URL_REGEX_LENGTH) {
      return {
        matches: [],
        skippedInvalidCount: 0,
        skippedTooLongCount: 0,
        error: `正则表达式长度不能超过 ${MAX_BULK_URL_REGEX_LENGTH} 个字符。`
      }
    }
    if (hasUnsafeNestedQuantifiers(findText)) {
      return {
        matches: [],
        skippedInvalidCount: 0,
        skippedTooLongCount: 0,
        error: '检测到存在回溯风险的正则表达式（如嵌套量词、连续或过多无限量词、反向引用），请简化表达式后再试。'
      }
    }
    try {
      compiledMatcher = new RegExp(findText, caseSensitive ? 'g' : 'gi')
    } catch {
      return {
        matches: [],
        skippedInvalidCount: 0,
        skippedTooLongCount: 0,
        error: '正则表达式语法无效，请检查后重试。'
      }
    }
  } else if (!caseSensitive) {
    compiledMatcher = new RegExp(escapeRegExpLiteral(findText), 'gi')
  }

  const bookmarkList = Array.isArray(bookmarks) ? bookmarks : []
  const existingUrlKeyToIds = new Map<string, Set<string>>()
  for (const bookmark of bookmarkList) {
    const bookmarkId = String(bookmark?.id ?? '').trim()
    const rawUrl = typeof bookmark?.url === 'string' ? bookmark.url : ''
    if (!bookmarkId || !rawUrl) {
      continue
    }
    const existingKey = buildDuplicateKey(rawUrl)
    if (!existingKey) {
      continue
    }
    let idSet = existingUrlKeyToIds.get(existingKey)
    if (!idSet) {
      idSet = new Set<string>()
      existingUrlKeyToIds.set(existingKey, idSet)
    }
    idSet.add(bookmarkId)
  }

  const claimedTargetKeys = new Map<string, string>()
  const matches: UrlBulkReplaceMatch[] = []
  let skippedInvalidCount = 0
  let skippedTooLongCount = 0
  const nowFn = typeof options?.now === 'function' ? options.now : getMonotonicNow
  const regexTimeBudgetMs =
    typeof options?.maxRegexScanMs === 'number' &&
    Number.isFinite(options.maxRegexScanMs) &&
    options.maxRegexScanMs > 0
      ? options.maxRegexScanMs
      : DEFAULT_BULK_URL_REGEX_BUDGET_MS
  const scanStartedAt = useRegex ? nowFn() : 0

  for (const bookmark of bookmarkList) {
    if (useRegex && nowFn() - scanStartedAt > regexTimeBudgetMs) {
      return {
        matches: [],
        skippedInvalidCount,
        skippedTooLongCount,
        error: REGEX_TIME_BUDGET_EXCEEDED_ERROR
      }
    }

    const bookmarkId = String(bookmark?.id ?? '').trim()
    const originalUrl = typeof bookmark?.url === 'string' ? bookmark.url : ''
    if (!bookmarkId || !originalUrl) {
      continue
    }
    if (!isSafeHttpUrl(originalUrl)) {
      continue
    }

    const rawFolderPath = String(bookmark.folderPath ?? bookmark.path ?? '').trim()
    if (normalizedFolderPrefix && !matchesFolderPrefix(rawFolderPath, normalizedFolderPrefix)) {
      continue
    }

    if (useRegex && originalUrl.length > MAX_BULK_URL_REGEX_URL_LENGTH) {
      skippedTooLongCount += 1
      continue
    }

    const nextUrl = computeReplacedUrl(
      originalUrl,
      findText,
      replaceText,
      useRegex,
      caseSensitive,
      compiledMatcher
    )

    if (useRegex && nowFn() - scanStartedAt > regexTimeBudgetMs) {
      return {
        matches: [],
        skippedInvalidCount,
        skippedTooLongCount,
        error: REGEX_TIME_BUDGET_EXCEEDED_ERROR
      }
    }

    if (nextUrl === originalUrl) {
      continue
    }

    if (!isSafeHttpUrl(nextUrl)) {
      skippedInvalidCount += 1
      continue
    }

    const nextKey = buildDuplicateKey(nextUrl)
    let duplicateConflict: string | undefined
    if (nextKey) {
      const existingIdsForTarget = existingUrlKeyToIds.get(nextKey)
      const conflictsWithExisting = Boolean(
        existingIdsForTarget &&
          (existingIdsForTarget.size > 1 || !existingIdsForTarget.has(bookmarkId))
      )
      if (conflictsWithExisting) {
        duplicateConflict = '替换后的网址与书签库中现有书签重复'
      } else {
        const claimedById = claimedTargetKeys.get(nextKey)
        if (claimedById && claimedById !== bookmarkId) {
          duplicateConflict = '与本次另一条待替换书签的目标网址重复'
        } else {
          claimedTargetKeys.set(nextKey, bookmarkId)
        }
      }
    }

    const matchEntry: UrlBulkReplaceMatch = {
      bookmarkId,
      title: String(bookmark.title ?? '').trim() || originalUrl,
      folderPath: rawFolderPath,
      originalUrl,
      nextUrl
    }
    if (duplicateConflict) {
      matchEntry.duplicateConflict = duplicateConflict
    }
    matches.push(matchEntry)
  }

  return {
    matches,
    skippedInvalidCount,
    skippedTooLongCount,
    error: null
  }
}

export async function applyBulkUrlReplace(
  matches: readonly UrlBulkReplaceMatch[]
): Promise<UrlBulkReplaceExecutionResult> {
  const items = Array.isArray(matches) ? matches : []
  if (items.length === 0) {
    return { updated: [], failed: [], stale: [], skippedDuplicates: [] }
  }

  return withSuppressedAutoBookmarkMutations(
    async () => {
      const updated: UrlBulkReplaceMatch[] = []
      const failed: UrlBulkReplaceFailure[] = []
      const stale: UrlBulkReplaceMatch[] = []
      const skippedDuplicates: UrlBulkReplaceMatch[] = []
      const liveKeyToIds = await loadLiveBookmarkUrlKeyMap()
      const batchClaimedKeys = new Map<string, string>()

      for (const item of items) {
        if (!isSafeHttpUrl(item.nextUrl)) {
          failed.push({
            bookmarkId: item.bookmarkId,
            error: '目标网址格式无效或协议不受支持，已拒绝写入。'
          })
          continue
        }
        try {
          const liveBookmark = await getChromeBookmarkById(item.bookmarkId)
          if (!liveBookmark || liveBookmark.url !== item.originalUrl) {
            stale.push(item)
            continue
          }

          const originalKey = buildDuplicateKey(item.originalUrl)
          const nextKey = buildDuplicateKey(item.nextUrl)
          if (nextKey) {
            const existingIds = liveKeyToIds?.get(nextKey)
            const hasLiveDuplicate = Boolean(
              existingIds && (existingIds.size > 1 || !existingIds.has(item.bookmarkId))
            )
            const claimedById = batchClaimedKeys.get(nextKey)
            const hasBatchDuplicate = Boolean(claimedById && claimedById !== item.bookmarkId)
            if (hasLiveDuplicate || hasBatchDuplicate) {
              skippedDuplicates.push(item)
              continue
            }
          }

          await updateChromeBookmarkUrl(item.bookmarkId, item.nextUrl)
          if (liveKeyToIds) {
            if (originalKey) {
              const previousIdSet = liveKeyToIds.get(originalKey)
              if (previousIdSet) {
                previousIdSet.delete(item.bookmarkId)
                if (previousIdSet.size === 0) {
                  liveKeyToIds.delete(originalKey)
                }
              }
            }
            if (nextKey) {
              let nextIdSet = liveKeyToIds.get(nextKey)
              if (!nextIdSet) {
                nextIdSet = new Set<string>()
                liveKeyToIds.set(nextKey, nextIdSet)
              }
              nextIdSet.add(item.bookmarkId)
            }
          }
          if (nextKey) {
            batchClaimedKeys.set(nextKey, item.bookmarkId)
          }
          updated.push(item)
        } catch (error) {
          failed.push({
            bookmarkId: item.bookmarkId,
            error: error instanceof Error ? error.message : '更新书签网址失败。'
          })
        }
      }

      let syncRollback: BookmarkUrlSyncRollback | undefined
      let syncWarning: string | undefined
      if (updated.length > 0) {
        try {
          const syncResult = await syncBookmarkUrlChanges(
            updated.map((item) => ({
              bookmarkId: item.bookmarkId,
              previousUrl: item.originalUrl,
              nextUrl: item.nextUrl,
              title: item.title,
              path: item.folderPath
            })),
            { mode: 'preserve-snapshot' }
          )
          syncRollback = syncResult.rollback
        } catch (syncError) {
          console.warn('[Curator] 批量网址替换后同步关联存储失败', syncError)
          syncWarning = formatBookmarkUrlSyncWarning(syncError, '标签/快照/提醒/稍后阅读同步失败')
        }
      }

      return { updated, failed, stale, skippedDuplicates, syncRollback, syncWarning }
    },
    { reason: 'bulk-url-replace' }
  )
}

export async function undoBulkUrlReplace(
  applied: readonly UrlBulkReplaceMatch[],
  options: { syncRollback?: BookmarkUrlSyncRollback | null } = {}
): Promise<UrlBulkReplaceExecutionResult> {
  const items = Array.isArray(applied) ? applied : []
  if (items.length === 0) {
    return { updated: [], failed: [], stale: [], skippedDuplicates: [] }
  }

  return withSuppressedAutoBookmarkMutations(
    async () => {
      const updated: UrlBulkReplaceMatch[] = []
      const failed: UrlBulkReplaceFailure[] = []
      const stale: UrlBulkReplaceMatch[] = []

      for (const item of items) {
        if (!isSafeHttpUrl(item.originalUrl)) {
          failed.push({
            bookmarkId: item.bookmarkId,
            error: '原网址格式无效或协议不受支持，无法恢复。'
          })
          continue
        }
        try {
          const liveBookmark = await getChromeBookmarkById(item.bookmarkId)
          if (!liveBookmark || liveBookmark.url !== item.nextUrl) {
            stale.push(item)
            continue
          }
          await updateChromeBookmarkUrl(item.bookmarkId, item.originalUrl)
          updated.push(item)
        } catch (error) {
          failed.push({
            bookmarkId: item.bookmarkId,
            error: error instanceof Error ? error.message : '撤销书签网址失败。'
          })
        }
      }

      let syncWarning: string | undefined
      if (updated.length > 0) {
        try {
          if (options.syncRollback) {
            await rollbackBookmarkUrlSync(options.syncRollback, {
              bookmarkIds: updated.map((item) => item.bookmarkId)
            })
          } else {
            await syncBookmarkUrlChanges(
              updated.map((item) => ({
                bookmarkId: item.bookmarkId,
                previousUrl: item.nextUrl,
                nextUrl: item.originalUrl,
                title: item.title,
                path: item.folderPath
              })),
              { mode: 'preserve-snapshot' }
            )
          }
        } catch (syncError) {
          console.warn('[Curator] 撤销批量网址替换后回退关联存储失败', syncError)
          syncWarning = formatBookmarkUrlSyncWarning(syncError, '标签/快照/提醒/稍后阅读回退失败')
        }
      }

      return { updated, failed, stale, skippedDuplicates: [], syncWarning }
    },
    { reason: 'bulk-url-replace-undo' }
  )
}

function computeReplacedUrl(
  originalUrl: string,
  findText: string,
  replaceText: string,
  useRegex: boolean,
  caseSensitive: boolean,
  compiledMatcher: RegExp | null
): string {
  if (useRegex && compiledMatcher) {
    compiledMatcher.lastIndex = 0
    return originalUrl.replace(compiledMatcher, replaceText)
  }

  if (caseSensitive) {
    return originalUrl.split(findText).join(replaceText)
  }

  if (compiledMatcher) {
    compiledMatcher.lastIndex = 0
    return originalUrl.replace(compiledMatcher, () => replaceText)
  }

  return originalUrl
}

function normalizeFolderPath(rawPath: string): string {
  return rawPath
    .split('/')
    .map((segment) => segment.trim())
    .filter(Boolean)
    .join(' / ')
    .toLowerCase()
}

function matchesFolderPrefix(rawFolderPath: string, normalizedPrefix: string): boolean {
  const normalizedPath = normalizeFolderPath(rawFolderPath)
  if (!normalizedPath) {
    return false
  }
  return (
    normalizedPath === normalizedPrefix ||
    normalizedPath.startsWith(`${normalizedPrefix} / `)
  )
}

function escapeRegExpLiteral(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function createRegexScopeState(isLookaround: boolean): RegexScopeState {
  return {
    hasQuantifier: false,
    hasUnboundedQuantifier: false,
    hasAlternation: false,
    maxNestedQuantifierBound: 1,
    isLookaround,
    branchStartsWithCaret: false,
    branchHasNonAssertion: false,
    allBranchesStartWithCaret: true,
    branchBroadVariableCount: 0,
    branchBroadUnboundedCount: 0,
    branchBroadBoundedProduct: 1,
    maxBranchBroadVariableCount: 0,
    maxBranchBroadUnboundedCount: 0,
    maxBranchBroadBoundedProduct: 1,
    hasBroadAtom: false,
    branchHasRequiredAtom: false,
    branchStartsRepeating: false,
    branchStartsUnbounded: false,
    prevAtomRepeating: false,
    prevAtomUnbounded: false,
    consecutiveRepeatingCount: 0,
    anyBranchStartsRepeating: false,
    anyBranchStartsUnbounded: false,
    anyBranchEndsRepeating: false,
    anyBranchEndsUnbounded: false,
    canMatchEmpty: false,
    branchCanMatchEmpty: true
  }
}

function finishRegexBranch(scope: RegexScopeState): void {
  if (scope.branchStartsRepeating) {
    scope.anyBranchStartsRepeating = true
  }
  if (scope.branchStartsUnbounded) {
    scope.anyBranchStartsUnbounded = true
  }
  if (scope.prevAtomRepeating) {
    scope.anyBranchEndsRepeating = true
  }
  if (scope.prevAtomUnbounded) {
    scope.anyBranchEndsUnbounded = true
  }
  if (scope.branchCanMatchEmpty) {
    scope.canMatchEmpty = true
  }
  if (!scope.branchStartsWithCaret) {
    scope.allBranchesStartWithCaret = false
  }
  if (scope.branchBroadVariableCount > scope.maxBranchBroadVariableCount) {
    scope.maxBranchBroadVariableCount = scope.branchBroadVariableCount
  }
  if (scope.branchBroadUnboundedCount > scope.maxBranchBroadUnboundedCount) {
    scope.maxBranchBroadUnboundedCount = scope.branchBroadUnboundedCount
  }
  if (scope.branchBroadBoundedProduct > scope.maxBranchBroadBoundedProduct) {
    scope.maxBranchBroadBoundedProduct = scope.branchBroadBoundedProduct
  }
  scope.branchStartsWithCaret = false
  scope.branchHasNonAssertion = false
  scope.branchBroadVariableCount = 0
  scope.branchBroadUnboundedCount = 0
  scope.branchBroadBoundedProduct = 1
  scope.branchHasRequiredAtom = false
  scope.branchStartsRepeating = false
  scope.branchStartsUnbounded = false
  scope.prevAtomRepeating = false
  scope.prevAtomUnbounded = false
  scope.consecutiveRepeatingCount = 0
  scope.branchCanMatchEmpty = true
}

function isUnanchoredBranchUnsafe(scope: RegexScopeState): boolean {
  if (scope.branchStartsWithCaret) {
    return false
  }
  return (
    scope.branchBroadUnboundedCount > MAX_UNANCHORED_BROAD_UNBOUNDED_QUANTIFIERS ||
    (scope.branchBroadUnboundedCount >= 1 && scope.branchBroadVariableCount > 1)
  )
}

function getMonotonicNow(): number {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return performance.now()
  }
  return Date.now()
}

function recordRegexAtom(scope: RegexScopeState, atomShape: RegexAtomShape): boolean {
  if (
    (scope.prevAtomUnbounded && atomShape.startsRepeating) ||
    (scope.prevAtomRepeating && atomShape.startsUnbounded)
  ) {
    return true
  }

  if (atomShape.startsRepeating) {
    scope.consecutiveRepeatingCount = scope.prevAtomRepeating
      ? scope.consecutiveRepeatingCount + 1
      : 1
    if (scope.consecutiveRepeatingCount > MAX_CONSECUTIVE_REPEATING_ATOMS) {
      return true
    }
  } else if (!atomShape.canMatchEmpty) {
    scope.consecutiveRepeatingCount = 0
  }

  if (!scope.branchHasRequiredAtom) {
    if (atomShape.startsRepeating) {
      scope.branchStartsRepeating = true
    }
    if (atomShape.startsUnbounded) {
      scope.branchStartsUnbounded = true
    }
  }

  if (!atomShape.canMatchEmpty) {
    scope.branchCanMatchEmpty = false
    scope.branchHasRequiredAtom = true
    scope.prevAtomRepeating = atomShape.endsRepeating
    scope.prevAtomUnbounded = atomShape.endsUnbounded
  } else {
    scope.prevAtomRepeating = scope.prevAtomRepeating || atomShape.endsRepeating
    scope.prevAtomUnbounded = scope.prevAtomUnbounded || atomShape.endsUnbounded
  }

  return false
}

function readGroupHeader(
  pattern: string,
  openParenIndex: number
): { endIndex: number; isLookaround: boolean } {
  if (pattern[openParenIndex + 1] !== '?') {
    return { endIndex: openParenIndex, isLookaround: false }
  }
  const nextTwo = pattern.slice(openParenIndex + 1, openParenIndex + 3)
  if (nextTwo === '?:') {
    return { endIndex: openParenIndex + 2, isLookaround: false }
  }
  if (nextTwo === '?=' || nextTwo === '?!') {
    return { endIndex: openParenIndex + 2, isLookaround: true }
  }
  const nextThree = pattern.slice(openParenIndex + 1, openParenIndex + 4)
  if (nextThree === '?<=' || nextThree === '?<!') {
    return { endIndex: openParenIndex + 3, isLookaround: true }
  }
  if (pattern[openParenIndex + 2] === '<') {
    const closeAngleIndex = pattern.indexOf('>', openParenIndex + 3)
    if (closeAngleIndex > openParenIndex + 2) {
      return { endIndex: closeAngleIndex, isLookaround: false }
    }
  }
  return { endIndex: openParenIndex + 1, isLookaround: false }
}

function readEscapeToken(
  pattern: string,
  backslashIndex: number
): { endIndex: number; isBackreference: boolean; isAssertion: boolean; isBroadClass: boolean } {
  const nextChar = pattern[backslashIndex + 1]
  if (!nextChar) {
    return {
      endIndex: backslashIndex,
      isBackreference: false,
      isAssertion: false,
      isBroadClass: false
    }
  }
  if (nextChar >= '1' && nextChar <= '9') {
    return {
      endIndex: backslashIndex + 1,
      isBackreference: true,
      isAssertion: false,
      isBroadClass: false
    }
  }
  if (nextChar === 'b' || nextChar === 'B') {
    return {
      endIndex: backslashIndex + 1,
      isBackreference: false,
      isAssertion: true,
      isBroadClass: false
    }
  }
  if (
    nextChar === 's' ||
    nextChar === 'S' ||
    nextChar === 'w' ||
    nextChar === 'W' ||
    nextChar === 'D'
  ) {
    return {
      endIndex: backslashIndex + 1,
      isBackreference: false,
      isAssertion: false,
      isBroadClass: true
    }
  }
  if (nextChar === 'k' && pattern[backslashIndex + 2] === '<') {
    const closeAngleIndex = pattern.indexOf('>', backslashIndex + 3)
    if (closeAngleIndex > backslashIndex + 2) {
      return {
        endIndex: closeAngleIndex,
        isBackreference: true,
        isAssertion: false,
        isBroadClass: false
      }
    }
  }
  if ((nextChar === 'p' || nextChar === 'P' || nextChar === 'u') && pattern[backslashIndex + 2] === '{') {
    const closeBraceIndex = pattern.indexOf('}', backslashIndex + 3)
    if (closeBraceIndex > backslashIndex + 2) {
      return {
        endIndex: closeBraceIndex,
        isBackreference: false,
        isAssertion: false,
        isBroadClass: nextChar === 'p' || nextChar === 'P'
      }
    }
  }
  return {
    endIndex: backslashIndex + 1,
    isBackreference: false,
    isAssertion: false,
    isBroadClass: false
  }
}

function findCharClassEnd(pattern: string, openBracketIndex: number): number {
  for (let cursor = openBracketIndex + 1; cursor < pattern.length; cursor += 1) {
    if (pattern[cursor] === '\\') {
      cursor += 1
      continue
    }
    if (pattern[cursor] === ']') {
      return cursor
    }
  }
  return pattern.length - 1
}

function readCharClassAtom(
  body: string,
  startIndex: number
): { endIndex: number; codePoint: number | null; isBroadEscape: boolean } {
  const currentChar = body[startIndex]
  if (currentChar !== '\\') {
    return {
      endIndex: startIndex,
      codePoint: body.charCodeAt(startIndex),
      isBroadEscape: false
    }
  }
  const escapedChar = body[startIndex + 1]
  if (!escapedChar) {
    return { endIndex: startIndex, codePoint: null, isBroadEscape: false }
  }
  if (
    escapedChar === 's' ||
    escapedChar === 'S' ||
    escapedChar === 'w' ||
    escapedChar === 'W' ||
    escapedChar === 'D'
  ) {
    return { endIndex: startIndex + 1, codePoint: null, isBroadEscape: true }
  }
  if ((escapedChar === 'p' || escapedChar === 'P') && body[startIndex + 2] === '{') {
    const closeBrace = body.indexOf('}', startIndex + 3)
    return {
      endIndex: closeBrace > startIndex + 2 ? closeBrace : startIndex + 1,
      codePoint: null,
      isBroadEscape: true
    }
  }
  if (escapedChar === 'x' && /^[0-9a-fA-F]{2}/.test(body.slice(startIndex + 2, startIndex + 4))) {
    return {
      endIndex: startIndex + 3,
      codePoint: Number.parseInt(body.slice(startIndex + 2, startIndex + 4), 16),
      isBroadEscape: false
    }
  }
  if (escapedChar === 'u') {
    if (body[startIndex + 2] === '{') {
      const closeBrace = body.indexOf('}', startIndex + 3)
      if (closeBrace > startIndex + 3) {
        const parsedCode = Number.parseInt(body.slice(startIndex + 3, closeBrace), 16)
        return {
          endIndex: closeBrace,
          codePoint: Number.isFinite(parsedCode) ? parsedCode : null,
          isBroadEscape: false
        }
      }
    } else if (/^[0-9a-fA-F]{4}/.test(body.slice(startIndex + 2, startIndex + 6))) {
      return {
        endIndex: startIndex + 5,
        codePoint: Number.parseInt(body.slice(startIndex + 2, startIndex + 6), 16),
        isBroadEscape: false
      }
    }
  }
  if (escapedChar === 'd') {
    return { endIndex: startIndex + 1, codePoint: null, isBroadEscape: false }
  }
  return {
    endIndex: startIndex + 1,
    codePoint: escapedChar.charCodeAt(0),
    isBroadEscape: false
  }
}

function isBroadCharClass(
  pattern: string,
  openBracketIndex: number,
  closeBracketIndex: number
): boolean {
  const body = pattern.slice(openBracketIndex + 1, closeBracketIndex)
  if (!body) {
    return false
  }
  if (body.startsWith('^')) {
    return true
  }
  for (let cursor = 0; cursor < body.length; cursor += 1) {
    const startAtom = readCharClassAtom(body, cursor)
    if (startAtom.isBroadEscape) {
      return true
    }
    cursor = startAtom.endIndex
    if (
      startAtom.codePoint !== null &&
      cursor + 2 < body.length &&
      body[cursor + 1] === '-'
    ) {
      const endAtom = readCharClassAtom(body, cursor + 2)
      if (endAtom.isBroadEscape) {
        return true
      }
      if (endAtom.codePoint !== null) {
        const isDigitRange = startAtom.codePoint >= 48 && endAtom.codePoint <= 57
        if (!isDigitRange && endAtom.codePoint - startAtom.codePoint >= 10) {
          return true
        }
      }
      cursor = endAtom.endIndex
    }
  }
  return false
}

function readQuantifierToken(pattern: string, startIndex: number): QuantifierToken {
  const emptyToken: QuantifierToken = {
    isQuantifier: false,
    isRepeating: false,
    isUnbounded: false,
    isVariableLength: false,
    isOptional: false,
    minRepeat: 1,
    maxRepeat: 1,
    endIndex: startIndex,
    excessiveBound: false
  }

  if (startIndex >= pattern.length) {
    return emptyToken
  }

  const startChar = pattern[startIndex]
  if (startChar === '+' || startChar === '*') {
    const lazyOffset = pattern[startIndex + 1] === '?' ? 1 : 0
    return {
      isQuantifier: true,
      isRepeating: true,
      isUnbounded: true,
      isVariableLength: true,
      isOptional: startChar === '*',
      minRepeat: startChar === '*' ? 0 : 1,
      maxRepeat: Infinity,
      endIndex: startIndex + lazyOffset,
      excessiveBound: false
    }
  }

  if (startChar === '?') {
    const lazyOffset = pattern[startIndex + 1] === '?' ? 1 : 0
    return {
      isQuantifier: true,
      isRepeating: false,
      isUnbounded: false,
      isVariableLength: true,
      isOptional: true,
      minRepeat: 0,
      maxRepeat: 1,
      endIndex: startIndex + lazyOffset,
      excessiveBound: false
    }
  }

  if (startChar === '{') {
    const braceMatch = /^\{(\d+)(?:,(\d*))?\}/.exec(pattern.slice(startIndex))
    if (!braceMatch) {
      return emptyToken
    }
    const minRepeat = Number(braceMatch[1])
    const hasComma = braceMatch[0].includes(',')
    const maxText = braceMatch[2]
    const isUnbounded = hasComma && maxText === ''
    const maxRepeat = hasComma ? (maxText ? Number(maxText) : Infinity) : minRepeat
    const excessiveBound =
      minRepeat > MAX_REGEX_REPEAT_BOUND ||
      (Number.isFinite(maxRepeat) && maxRepeat > MAX_REGEX_REPEAT_BOUND)
    const rawEndIndex = startIndex + braceMatch[0].length - 1
    const lazyOffset = pattern[rawEndIndex + 1] === '?' ? 1 : 0
    return {
      isQuantifier: true,
      isRepeating: maxRepeat > 1,
      isUnbounded,
      isVariableLength: isUnbounded || maxRepeat > minRepeat,
      isOptional: minRepeat === 0,
      minRepeat,
      maxRepeat: Math.max(1, maxRepeat),
      endIndex: rawEndIndex + lazyOffset,
      excessiveBound
    }
  }

  return emptyToken
}

async function loadLiveBookmarkUrlKeyMap(): Promise<Map<string, Set<string>> | null> {
  const chromeApi = (globalThis as { chrome?: typeof chrome }).chrome
  const bookmarksApi = chromeApi?.bookmarks
  if (!bookmarksApi || typeof bookmarksApi.getTree !== 'function') {
    return null
  }

  try {
    const roots = await new Promise<chrome.bookmarks.BookmarkTreeNode[]>((resolve, reject) => {
      let settled = false
      const resolveOnce = (nodes: chrome.bookmarks.BookmarkTreeNode[]) => {
        if (settled) {
          return
        }
        settled = true
        resolve(Array.isArray(nodes) ? nodes : [])
      }
      const rejectOnce = (error: unknown) => {
        if (settled) {
          return
        }
        settled = true
        reject(error instanceof Error ? error : new Error(String(error)))
      }

      try {
        const maybePromise = bookmarksApi.getTree((tree) => {
          const lastError = chromeApi.runtime?.lastError
          if (lastError) {
            rejectOnce(new Error(lastError.message))
            return
          }
          resolveOnce(tree)
        }) as unknown as Promise<chrome.bookmarks.BookmarkTreeNode[]> | undefined

        if (maybePromise && typeof maybePromise.then === 'function') {
          maybePromise.then(resolveOnce, rejectOnce)
        }
      } catch (error) {
        rejectOnce(error)
      }
    })

    const keyToIds = new Map<string, Set<string>>()
    const stack = [...roots]
    while (stack.length > 0) {
      const currentNode = stack.pop()
      if (!currentNode) {
        continue
      }
      if (typeof currentNode.url === 'string' && currentNode.url) {
        const urlKey = buildDuplicateKey(currentNode.url)
        if (urlKey) {
          let idSet = keyToIds.get(urlKey)
          if (!idSet) {
            idSet = new Set<string>()
            keyToIds.set(urlKey, idSet)
          }
          idSet.add(String(currentNode.id))
        }
      }
      if (Array.isArray(currentNode.children) && currentNode.children.length > 0) {
        for (const childNode of currentNode.children) {
          stack.push(childNode)
        }
      }
    }
    return keyToIds
  } catch {
    return null
  }
}

async function getChromeBookmarkById(
  bookmarkId: string
): Promise<chrome.bookmarks.BookmarkTreeNode | null> {
  const chromeApi = (globalThis as { chrome?: typeof chrome }).chrome
  const bookmarksApi = chromeApi?.bookmarks
  if (!bookmarksApi || typeof bookmarksApi.get !== 'function') {
    throw new Error('浏览器书签读取接口不可用。')
  }

  return new Promise<chrome.bookmarks.BookmarkTreeNode | null>((resolve, reject) => {
    let settled = false
    const resolveOnce = (node: chrome.bookmarks.BookmarkTreeNode | null) => {
      if (settled) {
        return
      }
      settled = true
      resolve(node)
    }
    const rejectOnce = (error: unknown) => {
      if (settled) {
        return
      }
      settled = true
      reject(error instanceof Error ? error : new Error(String(error)))
    }

    try {
      const maybePromise = bookmarksApi.get(bookmarkId, (nodes) => {
        const lastError = chromeApi.runtime?.lastError
        if (lastError) {
          if (isBookmarkNotFoundError(lastError.message)) {
            resolveOnce(null)
            return
          }
          rejectOnce(new Error(lastError.message))
          return
        }
        resolveOnce(Array.isArray(nodes) ? nodes[0] ?? null : null)
      }) as unknown as Promise<chrome.bookmarks.BookmarkTreeNode[]> | undefined

      if (maybePromise && typeof maybePromise.then === 'function') {
        maybePromise.then(
          (nodes) => resolveOnce(Array.isArray(nodes) ? nodes[0] ?? null : null),
          (error) => {
            const message = error instanceof Error ? error.message : String(error)
            if (isBookmarkNotFoundError(message)) {
              resolveOnce(null)
              return
            }
            rejectOnce(error)
          }
        )
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      if (isBookmarkNotFoundError(message)) {
        resolveOnce(null)
        return
      }
      rejectOnce(error)
    }
  })
}

function isBookmarkNotFoundError(message: string): boolean {
  return /can't find bookmark|cannot find bookmark|not found|no bookmark/i.test(message)
}

async function updateChromeBookmarkUrl(bookmarkId: string, nextUrl: string): Promise<void> {
  const chromeApi = (globalThis as { chrome?: typeof chrome }).chrome
  const bookmarksApi = chromeApi?.bookmarks
  if (!bookmarksApi || typeof bookmarksApi.update !== 'function') {
    throw new Error('浏览器书签接口不可用。')
  }

  await new Promise<void>((resolve, reject) => {
    let settled = false
    const resolveOnce = () => {
      if (settled) {
        return
      }
      settled = true
      resolve()
    }
    const rejectOnce = (error: unknown) => {
      if (settled) {
        return
      }
      settled = true
      reject(error instanceof Error ? error : new Error(String(error)))
    }

    try {
      const maybePromise = bookmarksApi.update(bookmarkId, { url: nextUrl }, () => {
        const lastError = chromeApi.runtime?.lastError
        if (lastError) {
          rejectOnce(new Error(lastError.message))
          return
        }
        resolveOnce()
      }) as unknown as Promise<unknown> | undefined

      if (maybePromise && typeof maybePromise.then === 'function') {
        maybePromise.then(() => resolveOnce(), rejectOnce)
      }
    } catch (error) {
      rejectOnce(error)
    }
  })
}

