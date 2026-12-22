import { normalizeBookmarkTags } from './bookmark-tags.js'
import {
  getLocalStorage,
  setLocalStorage,
  withLocalStorageTransaction
} from './storage.js'
import { extractDomain, foldSearchDiacritics } from './text.js'

export const BOOKMARK_ROUTING_RULES_STORAGE_KEY = 'curatorBookmarkRoutingRules'
export const BOOKMARK_TAG_GOVERNANCE_EPOCH_STORAGE_KEY = 'curatorTagGovernanceEpoch'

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
  autoCaptureSnapshot?: boolean
  autoAddToReadLater?: boolean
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

export interface RoutingRuleTagUndoEntry {
  ruleId: string
  originalIndex: number
  precedingRuleIds?: string[]
  followingRuleIds?: string[]
  before: BookmarkRoutingRule
  after: BookmarkRoutingRule | null
}

export interface RoutingRuleTagCountItem {
  tag: string
  ruleCount: number
}

export interface RoutingRuleTagUndoPatch {
  entries: RoutingRuleTagUndoEntry[]
}

export interface RoutingRuleTagSyncResult {
  rules: BookmarkRoutingRule[]
  updatedRuleCount: number
  removedRuleCount: number
  affectedRuleCount: number
  updatedRuleIds: string[]
  removedRuleIds: string[]
  undoPatch: RoutingRuleTagUndoPatch
}

export interface RoutingRuleTagUndoResult {
  rules: BookmarkRoutingRule[]
  restoredRuleCount: number
  skippedRuleCount: number
  restoredRuleIds: string[]
  skippedRuleIds: string[]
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

export function normalizeFolderPathForComparison(pathValue: string): string {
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
    const autoCaptureSnapshot = candidate.autoCaptureSnapshot === true
    const autoAddToReadLater = candidate.autoAddToReadLater === true

    if (!targetFolderPath && addTags.length === 0 && !autoCaptureSnapshot && !autoAddToReadLater) {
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
      ...(autoCaptureSnapshot ? { autoCaptureSnapshot: true } : null),
      ...(autoAddToReadLater ? { autoAddToReadLater: true } : null),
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
  const autoCaptureSnapshot = input.autoCaptureSnapshot === true
  const autoAddToReadLater = input.autoAddToReadLater === true

  if (!targetFolderPath && addTags.length === 0 && !autoCaptureSnapshot && !autoAddToReadLater) {
    throw new Error('Routing rule must specify a targetFolderPath, at least one tag, or a tiered archive action')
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
    ...(autoCaptureSnapshot ? { autoCaptureSnapshot: true } : null),
    ...(autoAddToReadLater ? { autoAddToReadLater: true } : null),
    createdAt
  }
}

function normalizeDomainRulePattern(rawPattern: string): string {
  return rawPattern
    .trim()
    .toLowerCase()
    .replace(/^(?:https?:\/\/|\/\/)/, '')
    .replace(/[/?#].*$/, '')
    .replace(/:\d+$/, '')
    .replace(/^(?:\*\.)+/, '')
    .replace(/^\.+/, '')
    .replace(/^www\./, '')
    .replace(/\.+$/, '')
}

// Linear backtrack-free glob matcher supporting '*' (Russ Cox two-pointer algorithm).
function matchWildcardFull(text: string, pattern: string): boolean {
  let ti = 0
  let pi = 0
  let star = -1
  let match = 0
  while (ti < text.length) {
    if (pi < pattern.length && pattern[pi] === text[ti]) {
      ti += 1
      pi += 1
    } else if (pi < pattern.length && pattern[pi] === '*') {
      star = pi
      pi += 1
      match = ti
    } else if (star !== -1) {
      pi = star + 1
      match += 1
      ti = match
    } else {
      return false
    }
  }
  while (pi < pattern.length && pattern[pi] === '*') {
    pi += 1
  }
  return pi === pattern.length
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
    fieldValue = foldSearchDiacritics(String(bookmark.title ?? '').trim()).toLowerCase()
    patternLower = foldSearchDiacritics(rawPattern).toLowerCase()
  }

  if (!fieldValue || !patternLower) {
    return false
  }

  if (patternLower.includes('*')) {
    if (rule.operator === 'equals') {
      return matchWildcardFull(fieldValue, patternLower)
    }
    if (rule.operator === 'startsWith') {
      return matchWildcardFull(fieldValue, `${patternLower}*`)
    }
    if (rule.operator === 'endsWith') {
      return matchWildcardFull(fieldValue, `*${patternLower}`)
    }
    if (rule.operator === 'contains') {
      return matchWildcardFull(fieldValue, `*${patternLower}*`)
    }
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

function hasChromeLocalStorageRead(): boolean {
  const chromeApi = (globalThis as { chrome?: typeof chrome }).chrome
  return typeof chromeApi?.storage?.local?.get === 'function'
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
  if (!hasChromeLocalStorageRead()) {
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

function cloneRoutingRule(rule: BookmarkRoutingRule): BookmarkRoutingRule {
  return {
    ...rule,
    addTags: [...rule.addTags]
  }
}

function areStringListsEqual(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) {
    return false
  }
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) {
      return false
    }
  }
  return true
}

function areRoutingRulesEqual(left: BookmarkRoutingRule, right: BookmarkRoutingRule): boolean {
  return (
    left.id === right.id &&
    left.enabled === right.enabled &&
    left.name === right.name &&
    left.field === right.field &&
    left.operator === right.operator &&
    left.pattern === right.pattern &&
    left.targetFolderPath === right.targetFolderPath &&
    left.createdAt === right.createdAt &&
    Boolean(left.autoCaptureSnapshot) === Boolean(right.autoCaptureSnapshot) &&
    Boolean(left.autoAddToReadLater) === Boolean(right.autoAddToReadLater) &&
    areStringListsEqual(left.addTags, right.addTags)
  )
}

export function areAllRoutingRulesEqual(
  left: readonly BookmarkRoutingRule[],
  right: readonly BookmarkRoutingRule[]
): boolean {
  const normLeft = normalizeBookmarkRoutingRules(left)
  const normRight = normalizeBookmarkRoutingRules(right)
  if (normLeft.length !== normRight.length) return false
  for (let index = 0; index < normLeft.length; index += 1) {
    if (!areRoutingRulesEqual(normLeft[index], normRight[index])) return false
  }
  return true
}

export function areEnabledRoutingRulesEqual(
  left: readonly BookmarkRoutingRule[],
  right: readonly BookmarkRoutingRule[]
): boolean {
  const enabledLeft = normalizeBookmarkRoutingRules(left).filter((rule) => rule.enabled)
  const enabledRight = normalizeBookmarkRoutingRules(right).filter((rule) => rule.enabled)
  if (enabledLeft.length !== enabledRight.length) return false
  for (let index = 0; index < enabledLeft.length; index += 1) {
    if (!areRoutingRulesEqual(enabledLeft[index], enabledRight[index])) return false
  }
  return true
}

function normalizeSingleRoutingRule(raw: unknown, expectedId: string): BookmarkRoutingRule | null {
  const normalized = normalizeBookmarkRoutingRules([raw])[0]
  if (!normalized || normalized.id !== expectedId) {
    return null
  }
  return normalized
}

function normalizeRuleTagKey(rawTag: unknown): string {
  return typeof rawTag === 'string' ? rawTag.trim().replace(/\s+/g, ' ').toLowerCase() : ''
}

function normalizeRuleTargetTag(rawTag: unknown): string {
  if (typeof rawTag !== 'string') {
    return ''
  }
  const cleaned = rawTag.trim().replace(/\s+/g, ' ')
  if (!cleaned) {
    return ''
  }
  return normalizeBookmarkTags([cleaned])[0] ?? ''
}

function dedupeRuleTagsWithTargetCasing(
  items: readonly string[],
  normalizedTarget: string,
  targetKey: string
): string[] {
  const seenKeys = new Set<string>()
  const output: string[] = []

  for (const item of items) {
    const lowerKey = item.toLowerCase()
    if (seenKeys.has(lowerKey)) {
      continue
    }
    seenKeys.add(lowerKey)
    output.push(lowerKey === targetKey ? normalizedTarget : item)
  }

  return output
}

function replaceRuleTags(
  addTags: readonly string[],
  sourceKeySet: ReadonlySet<string>,
  normalizedTarget: string
): { nextTags: string[]; changed: boolean } {
  let matchedAny = false
  const mapped: string[] = []

  for (const tag of addTags) {
    if (sourceKeySet.has(tag.toLowerCase())) {
      matchedAny = true
      mapped.push(normalizedTarget)
    } else {
      mapped.push(tag)
    }
  }

  if (!matchedAny) {
    return { nextTags: [...addTags], changed: false }
  }

  const targetKey = normalizedTarget.toLowerCase()
  const deduped = dedupeRuleTagsWithTargetCasing(mapped, normalizedTarget, targetKey)
  const normalizedTags = normalizeBookmarkTags(deduped)
  return {
    nextTags: normalizedTags,
    changed: !areStringListsEqual(addTags, normalizedTags)
  }
}

function createEmptyRoutingRuleTagSyncResult(rules: BookmarkRoutingRule[]): RoutingRuleTagSyncResult {
  return {
    rules: rules.map(cloneRoutingRule),
    updatedRuleCount: 0, removedRuleCount: 0, affectedRuleCount: 0,
    updatedRuleIds: [], removedRuleIds: [], undoPatch: { entries: [] }
  }
}

function planBookmarkRoutingRulesTagReplace(
  rules: readonly BookmarkRoutingRule[],
  sourceTags: readonly string[],
  targetTag: string
): RoutingRuleTagSyncResult {
  const normalizedRules = normalizeBookmarkRoutingRules(rules)
  const normalizedTarget = normalizeRuleTargetTag(targetTag)
  const sourceKeySet = new Set<string>()
  for (const rawSource of sourceTags) {
    const key = normalizeRuleTagKey(rawSource)
    if (key) sourceKeySet.add(key)
  }
  if (!normalizedTarget || sourceKeySet.size === 0) return createEmptyRoutingRuleTagSyncResult(normalizedRules)

  const nextRules: BookmarkRoutingRule[] = []
  const updatedRuleIds: string[] = []
  const entries: RoutingRuleTagUndoEntry[] = []
  for (let index = 0; index < normalizedRules.length; index += 1) {
    const rule = normalizedRules[index]
    const replaced = replaceRuleTags(rule.addTags, sourceKeySet, normalizedTarget)
    if (!replaced.changed) {
      nextRules.push(cloneRoutingRule(rule))
      continue
    }
    const updatedRule: BookmarkRoutingRule = { ...cloneRoutingRule(rule), addTags: replaced.nextTags }
    nextRules.push(updatedRule)
    updatedRuleIds.push(rule.id)
    entries.push({ ruleId: rule.id, originalIndex: index, before: cloneRoutingRule(rule), after: cloneRoutingRule(updatedRule) })
  }
  return {
    rules: nextRules, updatedRuleCount: updatedRuleIds.length, removedRuleCount: 0,
    affectedRuleCount: updatedRuleIds.length, updatedRuleIds, removedRuleIds: [], undoPatch: { entries }
  }
}

export function planBookmarkRoutingRulesTagRename(
  rules: readonly BookmarkRoutingRule[], sourceTag: string, targetTag: string
): RoutingRuleTagSyncResult {
  return planBookmarkRoutingRulesTagReplace(rules, [sourceTag], targetTag)
}

export function planBookmarkRoutingRulesTagMerge(
  rules: readonly BookmarkRoutingRule[], sourceTags: readonly string[], targetTag: string
): RoutingRuleTagSyncResult {
  return planBookmarkRoutingRulesTagReplace(rules, Array.isArray(sourceTags) ? sourceTags : [], targetTag)
}

export function planBookmarkRoutingRulesTagDelete(
  rules: readonly BookmarkRoutingRule[],
  tagToDelete: string
): RoutingRuleTagSyncResult {
  const normalizedRules = normalizeBookmarkRoutingRules(rules)
  const deleteKey = normalizeRuleTagKey(tagToDelete)
  if (!deleteKey) return createEmptyRoutingRuleTagSyncResult(normalizedRules)

  const nextRules: BookmarkRoutingRule[] = []
  const updatedRuleIds: string[] = []
  const removedRuleIds: string[] = []
  const entries: RoutingRuleTagUndoEntry[] = []
  for (let index = 0; index < normalizedRules.length; index += 1) {
    const rule = normalizedRules[index]
    const filteredTags = rule.addTags.filter((tag) => tag.toLowerCase() !== deleteKey)
    if (filteredTags.length === rule.addTags.length) {
      nextRules.push(cloneRoutingRule(rule))
      continue
    }
    // Drop pure-tag rules that have no remaining action and record neighbor anchors for undo.
    if (!rule.targetFolderPath.trim() && filteredTags.length === 0) {
      removedRuleIds.push(rule.id)
      entries.push({
        ruleId: rule.id, originalIndex: index,
        precedingRuleIds: normalizedRules.slice(0, index).map((candidate) => candidate.id),
        followingRuleIds: normalizedRules.slice(index + 1).map((candidate) => candidate.id),
        before: cloneRoutingRule(rule), after: null
      })
      continue
    }
    const updatedRule: BookmarkRoutingRule = { ...cloneRoutingRule(rule), addTags: filteredTags }
    nextRules.push(updatedRule)
    updatedRuleIds.push(rule.id)
    entries.push({ ruleId: rule.id, originalIndex: index, before: cloneRoutingRule(rule), after: cloneRoutingRule(updatedRule) })
  }
  return {
    rules: nextRules, updatedRuleCount: updatedRuleIds.length, removedRuleCount: removedRuleIds.length,
    affectedRuleCount: updatedRuleIds.length + removedRuleIds.length, updatedRuleIds, removedRuleIds, undoPatch: { entries }
  }
}

const TAG_GOVERNANCE_LOCK_NAME = 'curator:tag-governance-transaction'
const TAG_GOVERNANCE_QUEUE_SYMBOL = Symbol.for('curator:tag-governance-lock-queue')
const TAG_GOVERNANCE_EPOCH_CHANNEL_NAME = 'curator:tag-governance-epoch'
const TAG_GOVERNANCE_EPOCH_STATE_SYMBOL = Symbol.for('curator:tag-governance-epoch-state')

interface TagGovernanceEpochState {
  value: number
  channel: BroadcastChannel | null | undefined
}

function parseTagGovernanceEpoch(raw: unknown): number {
  return typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? Math.trunc(raw) : 0
}

function getTagGovernanceEpochState(): TagGovernanceEpochState {
  const host = globalThis as unknown as Record<symbol, TagGovernanceEpochState | undefined>
  if (!host[TAG_GOVERNANCE_EPOCH_STATE_SYMBOL]) {
    host[TAG_GOVERNANCE_EPOCH_STATE_SYMBOL] = { value: 0, channel: undefined }
  }
  const state = host[TAG_GOVERNANCE_EPOCH_STATE_SYMBOL]!
  if (state.channel === undefined) {
    state.channel = null
    if (typeof BroadcastChannel === 'function') {
      try {
        const channel = new BroadcastChannel(TAG_GOVERNANCE_EPOCH_CHANNEL_NAME)
        channel.onmessage = (event) => {
          const incoming = parseTagGovernanceEpoch(event?.data)
          if (incoming > state.value) state.value = incoming
        }
        ;(channel as unknown as { unref?: () => void }).unref?.()
        state.channel = channel
      } catch {
        state.channel = null
      }
    }
  }
  return state
}

function publishTagGovernanceEpoch(nextEpoch: number): void {
  const state = getTagGovernanceEpochState()
  if (nextEpoch > state.value) state.value = nextEpoch
  try { state.channel?.postMessage(state.value) } catch { /* ignore broadcast failure */ }
}

export async function readTagGovernanceEpoch(): Promise<number> {
  const state = getTagGovernanceEpochState()
  let storedEpoch = 0
  if (hasChromeLocalStorage()) {
    try {
      const stored = await getLocalStorage<Record<string, unknown>>(BOOKMARK_TAG_GOVERNANCE_EPOCH_STORAGE_KEY)
      storedEpoch = parseTagGovernanceEpoch(stored?.[BOOKMARK_TAG_GOVERNANCE_EPOCH_STORAGE_KEY])
    } catch { storedEpoch = 0 }
  }
  if (storedEpoch > state.value) state.value = storedEpoch
  return state.value
}

export async function bumpTagGovernanceEpoch(): Promise<number> {
  const nextEpoch = (await readTagGovernanceEpoch()) + 1
  publishTagGovernanceEpoch(nextEpoch)
  if (hasChromeLocalStorage()) {
    try {
      await setLocalStorage({ [BOOKMARK_TAG_GOVERNANCE_EPOCH_STORAGE_KEY]: nextEpoch })
    } catch (error) {
      console.warn('[Curator] 更新标签治理代次失败', error)
    }
  }
  return nextEpoch
}

export function withTagGovernanceLock<T>(task: () => Promise<T>): Promise<T> {
  const lockManager = globalThis.navigator?.locks
  if (lockManager && typeof lockManager.request === 'function') {
    return lockManager.request(TAG_GOVERNANCE_LOCK_NAME, { mode: 'exclusive' }, () => task())
  }
  const host = globalThis as unknown as Record<symbol, Promise<unknown> | undefined>
  const previous = host[TAG_GOVERNANCE_QUEUE_SYMBOL] ?? Promise.resolve()
  const current = previous.catch(() => {}).then(() => task())
  host[TAG_GOVERNANCE_QUEUE_SYMBOL] = current.then(() => undefined, () => undefined)
  return current
}

export function collectRoutingRuleTagCounts(
  rules: readonly BookmarkRoutingRule[]
): RoutingRuleTagCountItem[] {
  const normalizedRules = normalizeBookmarkRoutingRules(rules)
  const byKey = new Map<string, RoutingRuleTagCountItem>()
  for (const rule of normalizedRules) {
    const seenInRule = new Set<string>()
    for (const tag of rule.addTags) {
      const key = normalizeRuleTagKey(tag)
      if (!key || seenInRule.has(key)) continue
      seenInRule.add(key)
      const existing = byKey.get(key)
      if (existing) {
        existing.ruleCount += 1
      } else {
        byKey.set(key, { tag, ruleCount: 1 })
      }
    }
  }
  return [...byKey.values()]
}

async function applyRoutingRuleTagSyncInStorage(
  planner: (current: BookmarkRoutingRule[]) => RoutingRuleTagSyncResult
): Promise<RoutingRuleTagSyncResult> {
  if (!hasChromeLocalStorage()) {
    throw new Error('无法访问扩展本地存储，自动归类规则未同步。')
  }

  return withLocalStorageTransaction(async (transaction) => {
    const stored = await getLocalStorage<Record<string, unknown>>([
      BOOKMARK_ROUTING_RULES_STORAGE_KEY,
      BOOKMARK_TAG_GOVERNANCE_EPOCH_STORAGE_KEY
    ])
    const currentRules = normalizeBookmarkRoutingRules(stored?.[BOOKMARK_ROUTING_RULES_STORAGE_KEY])
    const planned = planner(currentRules)
    if (planned.affectedRuleCount > 0) {
      const nextEpoch = Math.max(
        getTagGovernanceEpochState().value,
        parseTagGovernanceEpoch(stored?.[BOOKMARK_TAG_GOVERNANCE_EPOCH_STORAGE_KEY])
      ) + 1
      await setLocalStorage(
        { [BOOKMARK_ROUTING_RULES_STORAGE_KEY]: planned.rules, [BOOKMARK_TAG_GOVERNANCE_EPOCH_STORAGE_KEY]: nextEpoch },
        { transaction }
      )
      publishTagGovernanceEpoch(nextEpoch)
    }
    return planned
  })
}

export async function syncBookmarkRoutingRulesForTagRename(
  sourceTag: string,
  targetTag: string
): Promise<RoutingRuleTagSyncResult> {
  return applyRoutingRuleTagSyncInStorage((currentRules) =>
    planBookmarkRoutingRulesTagRename(currentRules, sourceTag, targetTag)
  )
}

export async function syncBookmarkRoutingRulesForTagMerge(
  sourceTags: readonly string[],
  targetTag: string
): Promise<RoutingRuleTagSyncResult> {
  return applyRoutingRuleTagSyncInStorage((currentRules) =>
    planBookmarkRoutingRulesTagMerge(currentRules, sourceTags, targetTag)
  )
}

export async function syncBookmarkRoutingRulesForTagDelete(
  tagToDelete: string
): Promise<RoutingRuleTagSyncResult> {
  return applyRoutingRuleTagSyncInStorage((currentRules) =>
    planBookmarkRoutingRulesTagDelete(currentRules, tagToDelete)
  )
}

export async function undoBookmarkRoutingRulesTagPatch(
  patch: RoutingRuleTagUndoPatch | null | undefined
): Promise<RoutingRuleTagUndoResult> {
  const rawEntries = Array.isArray(patch?.entries) ? patch.entries : []
  if (rawEntries.length === 0) {
    const rules = hasChromeLocalStorage() ? await loadBookmarkRoutingRules() : []
    return {
      rules,
      restoredRuleCount: 0,
      skippedRuleCount: 0,
      restoredRuleIds: [],
      skippedRuleIds: []
    }
  }
  if (!hasChromeLocalStorage()) {
    throw new Error('无法访问扩展本地存储，自动归类规则未还原。')
  }

  return withLocalStorageTransaction(async (transaction) => {
    const stored = await getLocalStorage<Record<string, unknown>>([
      BOOKMARK_ROUTING_RULES_STORAGE_KEY,
      BOOKMARK_TAG_GOVERNANCE_EPOCH_STORAGE_KEY
    ])
    const currentRules = normalizeBookmarkRoutingRules(stored?.[BOOKMARK_ROUTING_RULES_STORAGE_KEY])

    const nextRules = currentRules.map(cloneRoutingRule)
    const seenRuleIds = new Set<string>()
    const updatedEntries: Array<RoutingRuleTagUndoEntry & { ruleId: string }> = []
    const removedEntries: Array<RoutingRuleTagUndoEntry & { ruleId: string }> = []

    for (const entry of rawEntries) {
      const ruleId = typeof entry?.ruleId === 'string' ? entry.ruleId.trim() : ''
      if (!ruleId || seenRuleIds.has(ruleId)) {
        continue
      }
      seenRuleIds.add(ruleId)
      const normalizedEntry = { ...entry, ruleId }
      if (entry.after === null) {
        removedEntries.push(normalizedEntry)
      } else {
        updatedEntries.push(normalizedEntry)
      }
    }

    const restoredRuleIds: string[] = []
    const skippedRuleIds: string[] = []

    for (const entry of updatedEntries) {
      const liveIndex = nextRules.findIndex((rule) => rule.id === entry.ruleId)
      const beforeRule = normalizeSingleRoutingRule(entry.before, entry.ruleId)
      const afterRule = normalizeSingleRoutingRule(entry.after, entry.ruleId)

      if (
        liveIndex === -1 ||
        !beforeRule ||
        !afterRule ||
        !areRoutingRulesEqual(nextRules[liveIndex], afterRule)
      ) {
        skippedRuleIds.push(entry.ruleId)
        continue
      }

      nextRules[liveIndex] = cloneRoutingRule(beforeRule)
      restoredRuleIds.push(entry.ruleId)
    }

    removedEntries.sort((left, right) => left.originalIndex - right.originalIndex)
    for (const entry of removedEntries) {
      const beforeRule = normalizeSingleRoutingRule(entry.before, entry.ruleId)
      if (!beforeRule || nextRules.some((rule) => rule.id === entry.ruleId)) {
        skippedRuleIds.push(entry.ruleId)
        continue
      }

      // Preserve priority relative to surviving neighbors even when new rules were prepended.
      let maxPredIndex = -1
      for (const predId of entry.precedingRuleIds || []) {
        const predIndex = nextRules.findIndex((rule) => rule.id === predId)
        if (predIndex > maxPredIndex) maxPredIndex = predIndex
      }
      let minSuccIndex = -1
      for (const succId of entry.followingRuleIds || []) {
        const succIndex = nextRules.findIndex((rule) => rule.id === succId)
        if (succIndex !== -1 && (minSuccIndex === -1 || succIndex < minSuccIndex)) {
          minSuccIndex = succIndex
        }
      }
      let insertIndex: number
      if (maxPredIndex !== -1) {
        insertIndex = maxPredIndex + 1
      } else if (minSuccIndex !== -1) {
        insertIndex = minSuccIndex
      } else if (entry.precedingRuleIds !== undefined || entry.followingRuleIds !== undefined) {
        insertIndex = nextRules.length
      } else {
        insertIndex = Number.isFinite(entry.originalIndex)
          ? Math.max(0, Math.min(Math.trunc(entry.originalIndex), nextRules.length))
          : nextRules.length
      }
      nextRules.splice(insertIndex, 0, cloneRoutingRule(beforeRule))
      restoredRuleIds.push(entry.ruleId)
    }

    if (restoredRuleIds.length > 0) {
      const nextEpoch = Math.max(
        getTagGovernanceEpochState().value,
        parseTagGovernanceEpoch(stored?.[BOOKMARK_TAG_GOVERNANCE_EPOCH_STORAGE_KEY])
      ) + 1
      await setLocalStorage(
        { [BOOKMARK_ROUTING_RULES_STORAGE_KEY]: nextRules, [BOOKMARK_TAG_GOVERNANCE_EPOCH_STORAGE_KEY]: nextEpoch },
        { transaction }
      )
      publishTagGovernanceEpoch(nextEpoch)
    }
    return {
      rules: nextRules, restoredRuleCount: restoredRuleIds.length,
      skippedRuleCount: skippedRuleIds.length, restoredRuleIds, skippedRuleIds
    }
  })
}
