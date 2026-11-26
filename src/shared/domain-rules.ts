import { normalizeBookmarkTags } from './bookmark-tags.js'
import {
  getLocalStorage,
  setLocalStorage,
  withLocalStorageTransaction
} from './storage.js'
import { extractDomain } from './text.js'

export const BOOKMARK_ROUTING_RULES_STORAGE_KEY = 'curatorBookmarkRoutingRules'

export type RoutingRuleField = 'domain' | 'url' | 'title'
export type RoutingRuleOperator = 'contains' | 'equals' | 'startsWith' | 'endsWith'

export interface BookmarkRoutingRule {
  id: string
  enabled: boolean
  name: string
  field: RoutingRuleField
  operator: RoutingRuleOperator
  pattern: string
  targetFolderPath: string
  addTags: string[]
  createdAt: number
}

export interface RoutingRuleMatch {
  rule: BookmarkRoutingRule
  bookmarkId: string
  title: string
  url: string
  currentPath: string
  targetFolderPath: string
  addTags: string[]
  needsMove: boolean
  needsTags: boolean
}

const VALID_RULE_FIELDS: ReadonlySet<RoutingRuleField> = new Set(['domain', 'url', 'title'])
const VALID_RULE_OPERATORS: ReadonlySet<RoutingRuleOperator> = new Set([
  'contains',
  'equals',
  'startsWith',
  'endsWith'
])

let generatedRuleCounter = 0

function isValidRuleField(value: unknown): value is RoutingRuleField {
  return typeof value === 'string' && VALID_RULE_FIELDS.has(value as RoutingRuleField)
}

function isValidRuleOperator(value: unknown): value is RoutingRuleOperator {
  return typeof value === 'string' && VALID_RULE_OPERATORS.has(value as RoutingRuleOperator)
}

function normalizeTagList(rawTags: unknown): string[] {
  if (!Array.isArray(rawTags)) {
    return []
  }

  const stringTags = rawTags.filter(
    (candidateTag): candidateTag is string => typeof candidateTag === 'string'
  )
  return normalizeBookmarkTags(stringTags)
}

function normalizeFolderPathForComparison(pathValue: string): string {
  return pathValue
    .split(/\s*(?:\/|>|›|»|\\)\s*/g)
    .map((segment) => segment.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .join(' / ')
}

function normalizeDomainValue(domainOrUrl: string): string {
  const trimmedValue = domainOrUrl.trim()
  if (!trimmedValue) {
    return ''
  }

  const candidateWithScheme = /^https?:\/\//i.test(trimmedValue)
    ? trimmedValue
    : `https://${trimmedValue}`
  const parsedDomain = extractDomain(candidateWithScheme)
  if (parsedDomain) {
    return parsedDomain
  }

  return trimmedValue.replace(/^www\./i, '').toLowerCase()
}

function extractBookmarkDomain(bookmark: { url?: string; domain?: string }): string {
  const explicitDomain = String(bookmark.domain ?? '').trim()
  if (explicitDomain) {
    return normalizeDomainValue(explicitDomain)
  }

  return extractDomain(bookmark.url ?? '')
}

function generateRoutingRuleId(): string {
  generatedRuleCounter += 1
  const randomPart =
    typeof globalThis.crypto?.randomUUID === 'function'
      ? globalThis.crypto.randomUUID().slice(0, 8)
      : Math.random().toString(36).slice(2, 10)
  return `rule-${Date.now().toString(36)}-${generatedRuleCounter}-${randomPart}`
}

export function normalizeBookmarkRoutingRules(raw: unknown): BookmarkRoutingRule[] {
  if (!Array.isArray(raw)) {
    return []
  }

  const normalizedRules: BookmarkRoutingRule[] = []
  const seenIds = new Set<string>()

  for (const item of raw) {
    if (!item || typeof item !== 'object') {
      continue
    }

    const candidate = item as Record<string, unknown>
    if (!isValidRuleField(candidate.field) || !isValidRuleOperator(candidate.operator)) {
      continue
    }

    const pattern = typeof candidate.pattern === 'string' ? candidate.pattern.trim() : ''
    if (!pattern) {
      continue
    }

    const targetFolderPath =
      typeof candidate.targetFolderPath === 'string' ? candidate.targetFolderPath.trim() : ''
    const addTags = normalizeTagList(candidate.addTags)

    if (!targetFolderPath && addTags.length === 0) {
      continue
    }

    const rawId = typeof candidate.id === 'string' ? candidate.id.trim() : ''
    let ruleId = rawId || generateRoutingRuleId()
    while (seenIds.has(ruleId)) {
      ruleId = generateRoutingRuleId()
    }
    seenIds.add(ruleId)

    const rawName = typeof candidate.name === 'string' ? candidate.name.trim() : ''
    const enabled = typeof candidate.enabled === 'boolean' ? candidate.enabled : true
    const createdAt =
      typeof candidate.createdAt === 'number' && Number.isFinite(candidate.createdAt)
        ? candidate.createdAt
        : 0

    normalizedRules.push({
      id: ruleId,
      enabled,
      name: rawName || pattern,
      field: candidate.field,
      operator: candidate.operator,
      pattern,
      targetFolderPath,
      addTags,
      createdAt
    })
  }

  return normalizedRules
}

export function createBookmarkRoutingRule(
  input: Omit<BookmarkRoutingRule, 'id' | 'createdAt'> & { id?: string; createdAt?: number }
): BookmarkRoutingRule {
  if (!isValidRuleField(input.field)) {
    throw new Error(`Invalid routing rule field: ${String(input.field)}`)
  }

  if (!isValidRuleOperator(input.operator)) {
    throw new Error(`Invalid routing rule operator: ${String(input.operator)}`)
  }

  const pattern = typeof input.pattern === 'string' ? input.pattern.trim() : ''
  if (!pattern) {
    throw new Error('Routing rule pattern must be a non-empty string')
  }

  const targetFolderPath =
    typeof input.targetFolderPath === 'string' ? input.targetFolderPath.trim() : ''
  const addTags = normalizeTagList(input.addTags)

  if (!targetFolderPath && addTags.length === 0) {
    throw new Error('Routing rule must specify a targetFolderPath or at least one tag')
  }

  const explicitId = typeof input.id === 'string' ? input.id.trim() : ''
  const explicitName = typeof input.name === 'string' ? input.name.trim() : ''
  const createdAt =
    typeof input.createdAt === 'number' && Number.isFinite(input.createdAt)
      ? input.createdAt
      : Date.now()

  return {
    id: explicitId || generateRoutingRuleId(),
    enabled: Boolean(input.enabled),
    name: explicitName || pattern,
    field: input.field,
    operator: input.operator,
    pattern,
    targetFolderPath,
    addTags,
    createdAt
  }
}

function normalizeDomainRulePattern(rawPattern: string): string {
  return rawPattern
    .trim()
    .toLowerCase()
    .replace(/^(?:\*\.)+/, '')
    .replace(/^\.+/, '')
    .replace(/^www\./, '')
    .replace(/\.+$/, '')
}

function matchesDomainBoundary(
  host: string,
  normalizedPattern: string,
  operator: RoutingRuleOperator
): boolean {
  if (operator === 'equals') {
    return host === normalizedPattern
  }

  if (operator === 'endsWith') {
    return host === normalizedPattern || host.endsWith(`.${normalizedPattern}`)
  }

  if (operator === 'startsWith') {
    return host === normalizedPattern || host.startsWith(`${normalizedPattern}.`)
  }

  if (operator === 'contains') {
    if (normalizedPattern.includes('.')) {
      return host === normalizedPattern || host.endsWith(`.${normalizedPattern}`)
    }
    return host.split('.').includes(normalizedPattern)
  }

  return false
}

export function matchesBookmarkRoutingRule(
  rule: BookmarkRoutingRule,
  bookmark: { title?: string; url?: string; domain?: string }
): boolean {
  if (!rule.enabled) {
    return false
  }

  const rawPattern = String(rule.pattern ?? '').trim()
  if (!rawPattern) {
    return false
  }

  let fieldValue = ''
  let patternLower = rawPattern.toLowerCase()

  if (rule.field === 'domain') {
    fieldValue = extractBookmarkDomain(bookmark)
    patternLower = normalizeDomainRulePattern(rawPattern)
    if (!fieldValue || !patternLower) {
      return false
    }
    return matchesDomainBoundary(fieldValue, patternLower, rule.operator)
  } else if (rule.field === 'url') {
    fieldValue = String(bookmark.url ?? '').trim().toLowerCase()
  } else if (rule.field === 'title') {
    fieldValue = String(bookmark.title ?? '').trim().toLowerCase()
  }

  if (!fieldValue || !patternLower) {
    return false
  }

  if (rule.operator === 'contains') {
    return fieldValue.includes(patternLower)
  }

  if (rule.operator === 'equals') {
    return fieldValue === patternLower
  }

  if (rule.operator === 'startsWith') {
    return fieldValue.startsWith(patternLower)
  }

  if (rule.operator === 'endsWith') {
    return fieldValue.endsWith(patternLower)
  }

  return false
}

export function matchFirstBookmarkRoutingRule(
  rules: BookmarkRoutingRule[],
  bookmark: { title?: string; url?: string; domain?: string }
): BookmarkRoutingRule | null {
  for (const rule of rules) {
    if (rule.enabled && matchesBookmarkRoutingRule(rule, bookmark)) {
      return rule
    }
  }

  return null
}

export function planBookmarkRoutingMatches(
  rules: BookmarkRoutingRule[],
  bookmarks: Array<{ id: string; title: string; url: string; domain?: string; path?: string }>,
  existingTagsByBookmarkId?: Record<string, string[]>
): RoutingRuleMatch[] {
  const matches: RoutingRuleMatch[] = []

  for (const bookmark of bookmarks) {
    const matchedRule = matchFirstBookmarkRoutingRule(rules, bookmark)
    if (!matchedRule) {
      continue
    }

    const currentPath = String(bookmark.path ?? '').trim()
    const targetFolderPath = matchedRule.targetFolderPath.trim()
    const needsMove =
      targetFolderPath.length > 0 &&
      normalizeFolderPathForComparison(currentPath) !==
        normalizeFolderPathForComparison(targetFolderPath)

    const existingTags = existingTagsByBookmarkId?.[bookmark.id] ?? []
    const existingTagSet = new Set(
      existingTags
        .filter((tag): tag is string => typeof tag === 'string')
        .map((tag) => tag.trim().toLowerCase())
        .filter(Boolean)
    )

    const missingTags = matchedRule.addTags.filter(
      (tag) => !existingTagSet.has(tag.trim().toLowerCase())
    )
    const needsTags = missingTags.length > 0

    if (!needsMove && !needsTags) {
      continue
    }

    matches.push({
      rule: matchedRule,
      bookmarkId: bookmark.id,
      title: bookmark.title,
      url: bookmark.url,
      currentPath,
      targetFolderPath,
      addTags: missingTags,
      needsMove,
      needsTags
    })
  }

  return matches
}

function hasChromeLocalStorage(): boolean {
  const chromeApi = (globalThis as { chrome?: typeof chrome }).chrome
  return Boolean(
    chromeApi?.storage?.local &&
      typeof chromeApi.storage.local.get === 'function' &&
      typeof chromeApi.storage.local.set === 'function'
  )
}

export async function loadBookmarkRoutingRules(): Promise<BookmarkRoutingRule[]> {
  if (!hasChromeLocalStorage()) {
    return []
  }

  const stored = await getLocalStorage<Record<string, unknown>>(
    BOOKMARK_ROUTING_RULES_STORAGE_KEY
  )
  return normalizeBookmarkRoutingRules(stored[BOOKMARK_ROUTING_RULES_STORAGE_KEY])
}

export async function saveBookmarkRoutingRules(
  rules: BookmarkRoutingRule[]
): Promise<BookmarkRoutingRule[]> {
  const normalizedRules = normalizeBookmarkRoutingRules(rules)
  if (hasChromeLocalStorage()) {
    await withLocalStorageTransaction(async (transaction) => {
      await setLocalStorage(
        {
          [BOOKMARK_ROUTING_RULES_STORAGE_KEY]: normalizedRules
        },
        { transaction }
      )
    })
  }
  return normalizedRules
}

export async function mutateBookmarkRoutingRules(
  updater: (current: BookmarkRoutingRule[]) => BookmarkRoutingRule[]
): Promise<BookmarkRoutingRule[]> {
  return withLocalStorageTransaction(async (transaction) => {
    const currentRules = hasChromeLocalStorage()
      ? normalizeBookmarkRoutingRules(
          (
            await getLocalStorage<Record<string, unknown>>(
              BOOKMARK_ROUTING_RULES_STORAGE_KEY
            )
          )?.[BOOKMARK_ROUTING_RULES_STORAGE_KEY]
        )
      : []

    const clonedCurrent = currentRules.map((rule) => ({
      ...rule,
      addTags: [...rule.addTags]
    }))
    const nextRules = normalizeBookmarkRoutingRules(updater(clonedCurrent))

    if (hasChromeLocalStorage()) {
      await setLocalStorage(
        {
          [BOOKMARK_ROUTING_RULES_STORAGE_KEY]: nextRules
        },
        { transaction }
      )
    }

    return nextRules
  })
}
