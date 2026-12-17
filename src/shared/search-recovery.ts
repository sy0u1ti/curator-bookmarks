import { parseSearchQuery, removeSearchChipFromQuery } from './search-query.js'

export interface SearchRecovery {
  query: string
  clearFolder: boolean
  actionLabel: string
  description: string
}

interface RecoveryOptions {
  query: string
  inFolder?: boolean
  limit: number
  isCurrent: () => boolean
  search: (query: string, clearFolder: boolean) => Promise<readonly unknown[]>
}

// Only check a few single edits after typing pauses. Keep phrases, exclusions
// and sorting intact, and never run an empty search to manufacture a match.
export const SEARCH_RECOVERY_DELAY_MS = 160
const MAX_FILTER_CHECKS = 3

export async function findSearchRecovery({
  query, inFolder, limit, isCurrent, search
}: RecoveryOptions): Promise<SearchRecovery | null> {
  function countLabel(count: number) {
    return `${count >= limit ? '至少 ' : ''}${count} 条`
  }

  if (!isCurrent()) return null
  if (inFolder) {
    const matches = await search(query, true)
    if (!isCurrent()) return null
    if (matches.length) {
      return {
        query,
        clearFolder: true,
        actionLabel: '在全部书签中查看',
        description: `其他文件夹有 ${countLabel(matches.length)}匹配的书签。`
      }
    }
  }

  const now = Date.now()
  const { chips } = parseSearchQuery(query, now)
  let checked = 0
  for (const [index, chip] of chips.entries()) {
    if (chip.kind === 'sort' || chip.kind === 'exclude') continue
    if (checked >= MAX_FILTER_CHECKS) break
    const next = removeSearchChipFromQuery(query, index, now)
    if (!next || next === query) continue
    const parsed = parseSearchQuery(next, now)
    if (!parsed.textTerms.length && !parsed.literalTerms.length &&
        !parsed.chips.some(item => item.kind !== 'sort' && item.kind !== 'exclude')) continue
    checked++
    const matches = await search(next, false)
    if (!isCurrent()) return null
    if (matches.length) {
      const label = [...chip.label]
      const filterName = label.length > 36
        ? `${label.slice(0, 22).join('')}…${label.slice(-12).join('')}`
        : chip.label
      return {
        query: next,
        clearFolder: false,
        actionLabel: '移除筛选并查看',
        description: `移除「${filterName}」后可找到 ${countLabel(matches.length)}书签。`
      }
    }
  }
  return null
}
