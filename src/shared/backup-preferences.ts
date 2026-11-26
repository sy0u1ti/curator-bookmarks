import { STORAGE_KEYS } from './constants.js'
import { normalizeRecentTargetFolderIds } from './folder-recommendations.js'

// Additive to schema v1: old backups preserve preferences they never captured.
export const BACKUP_PREFERENCE_FIELDS = {
  inboxSettings: STORAGE_KEYS.inboxSettings,
  contentSnapshotSettings: STORAGE_KEYS.contentSnapshotSettings,
  availabilitySettings: STORAGE_KEYS.availabilitySettings,
  routingRules: 'curatorBookmarkRoutingRules',
  autoCleanUrlOnCreate: 'curatorAutoCleanUrlOnCreate',
  bookmarkBadgeEnabled: 'curatorBookmarkBadgeEnabled',
  bookmarkPeekEnabled: 'curatorBookmarkPeekEnabled',
  recentTargetFolderIds: STORAGE_KEYS.recentTargetFolderIds
} as const

type BackupPreferenceField = keyof typeof BACKUP_PREFERENCE_FIELDS

const DANGEROUS_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
const MAX_SANITIZE_DEPTH = 12
const MAX_INBOX_FOLDER_TITLE_LENGTH = 80
const AVAILABILITY_CONCURRENCY_MAX = 6
const AVAILABILITY_TIMEOUT_MIN_MS = 5000
const AVAILABILITY_TIMEOUT_MAX_MS = 120000
const MAX_ROUTING_RULES = 200
const MAX_ROUTING_RULE_TAGS = 12
const MAX_ROUTING_RULE_TAG_LENGTH = 24

const VALID_ROUTING_FIELDS = new Set(['domain', 'url', 'title'])
const VALID_ROUTING_OPERATORS = new Set(['contains', 'equals', 'startsWith', 'endsWith'])

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

function stripDangerousKeys(value: unknown, depth = 0): unknown {
  if (depth >= MAX_SANITIZE_DEPTH || value === null || typeof value !== 'object') {
    return depth >= MAX_SANITIZE_DEPTH ? undefined : value
  }
  if (Array.isArray(value)) {
    return value.map((item) => stripDangerousKeys(item, depth + 1))
  }
  const cleanObject: Record<string, unknown> = {}
  for (const [key, entryValue] of Object.entries(value as Record<string, unknown>)) {
    if (DANGEROUS_OBJECT_KEYS.has(key)) {
      continue
    }
    cleanObject[key] = stripDangerousKeys(entryValue, depth + 1)
  }
  return cleanObject
}

function readOwn(source: Record<string, unknown>, key: string): unknown {
  return Object.prototype.hasOwnProperty.call(source, key) ? source[key] : undefined
}

function clampInteger(value: unknown, min: number, max: number): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return null
  }
  return Math.min(max, Math.max(min, Math.round(value)))
}

function normalizeInboxSettingsValue(value: unknown): Record<string, unknown> | null {
  if (!isPlainObject(value)) {
    return null
  }
  const normalized: Record<string, unknown> = {}
  if (readOwn(value, 'version') === 1) {
    normalized.version = 1
  }
  for (const booleanKey of [
    'enabled',
    'autoAnalyzeEnabled',
    'autoMoveToRecommendedFolder',
    'tagOnlyNoAutoMove',
    'notifyOnClassified'
  ]) {
    const rawFlag = readOwn(value, booleanKey)
    if (typeof rawFlag === 'boolean') {
      normalized[booleanKey] = rawFlag
    }
  }
  const rawFolderTitle = readOwn(value, 'folderTitle')
  if (typeof rawFolderTitle === 'string') {
    const cleanedTitle = rawFolderTitle.replace(/\s+/g, ' ').trim().slice(0, MAX_INBOX_FOLDER_TITLE_LENGTH)
    if (cleanedTitle) {
      normalized.folderTitle = cleanedTitle
    }
  }
  const rawConfidence = readOwn(value, 'minAutoMoveConfidence')
  if (typeof rawConfidence === 'number' && Number.isFinite(rawConfidence)) {
    normalized.minAutoMoveConfidence = Math.min(1, Math.max(0, rawConfidence))
  }
  if (normalized.tagOnlyNoAutoMove === true && normalized.autoMoveToRecommendedFolder === true) {
    normalized.autoMoveToRecommendedFolder = false
  }
  return Object.keys(normalized).length > 0 ? normalized : null
}

function normalizeContentSnapshotSettingsValue(value: unknown): Record<string, unknown> | null {
  if (!isPlainObject(value)) {
    return null
  }
  const normalized: Record<string, unknown> = {}
  if (readOwn(value, 'version') === 1) {
    normalized.version = 1
  }
  for (const booleanKey of [
    'enabled',
    'autoCaptureOnBookmarkCreate',
    'saveFullText',
    'fullTextSearchEnabled',
    'localOnlyNoAiUpload'
  ]) {
    const rawFlag = readOwn(value, booleanKey)
    if (typeof rawFlag === 'boolean') {
      normalized[booleanKey] = rawFlag
    }
  }
  return Object.keys(normalized).length > 0 ? normalized : null
}

function normalizeAvailabilitySettingsValue(value: unknown): Record<string, unknown> | null {
  if (!isPlainObject(value)) {
    return null
  }
  const normalized: Record<string, unknown> = {}
  const concurrency = clampInteger(readOwn(value, 'concurrency'), 1, AVAILABILITY_CONCURRENCY_MAX)
  if (concurrency !== null) {
    normalized.concurrency = concurrency
  }
  const navigationTimeoutMs = clampInteger(
    readOwn(value, 'navigationTimeoutMs'),
    AVAILABILITY_TIMEOUT_MIN_MS,
    AVAILABILITY_TIMEOUT_MAX_MS
  )
  if (navigationTimeoutMs !== null) {
    normalized.navigationTimeoutMs = navigationTimeoutMs
  }
  return Object.keys(normalized).length > 0 ? normalized : null
}

function normalizeRoutingRuleTags(rawTags: unknown): string[] {
  if (!Array.isArray(rawTags)) {
    return []
  }
  const tags: string[] = []
  const seenKeys = new Set<string>()
  for (const rawTag of rawTags) {
    if (typeof rawTag !== 'string') {
      continue
    }
    const cleanedTag = rawTag
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, MAX_ROUTING_RULE_TAG_LENGTH)
      .trim()
    if (!cleanedTag) {
      continue
    }
    const tagKey = cleanedTag.toLowerCase()
    if (seenKeys.has(tagKey)) {
      continue
    }
    seenKeys.add(tagKey)
    tags.push(cleanedTag)
    if (tags.length >= MAX_ROUTING_RULE_TAGS) {
      break
    }
  }
  return tags
}

function normalizeRoutingRulesValue(value: unknown): Array<Record<string, unknown>> | null {
  if (!Array.isArray(value)) {
    return null
  }
  const normalizedRules: Array<Record<string, unknown>> = []
  const seenIds = new Set<string>()
  let fallbackCounter = 1

  for (const rawRule of value) {
    if (!isPlainObject(rawRule)) {
      continue
    }
    const field = readOwn(rawRule, 'field')
    const operator = readOwn(rawRule, 'operator')
    if (
      typeof field !== 'string' ||
      !VALID_ROUTING_FIELDS.has(field) ||
      typeof operator !== 'string' ||
      !VALID_ROUTING_OPERATORS.has(operator)
    ) {
      continue
    }
    const rawPattern = readOwn(rawRule, 'pattern')
    const pattern = typeof rawPattern === 'string' ? rawPattern.trim().slice(0, 256).trim() : ''
    if (!pattern) {
      continue
    }
    const rawTargetFolderPath = readOwn(rawRule, 'targetFolderPath')
    const targetFolderPath = typeof rawTargetFolderPath === 'string'
      ? rawTargetFolderPath.trim().slice(0, 240).trim()
      : ''
    const addTags = normalizeRoutingRuleTags(readOwn(rawRule, 'addTags'))
    if (!targetFolderPath && addTags.length === 0) {
      continue
    }

    const rawId = readOwn(rawRule, 'id')
    let ruleId = typeof rawId === 'string' ? rawId.trim().slice(0, 120) : ''
    while (!ruleId || seenIds.has(ruleId)) {
      ruleId = `rule-${fallbackCounter}`
      fallbackCounter += 1
    }
    seenIds.add(ruleId)

    const rawName = readOwn(rawRule, 'name')
    const name = (typeof rawName === 'string' ? rawName.trim().slice(0, 80).trim() : '') || pattern.slice(0, 80)
    const rawEnabled = readOwn(rawRule, 'enabled')
    const enabled = typeof rawEnabled === 'boolean' ? rawEnabled : true
    const rawCreatedAt = readOwn(rawRule, 'createdAt')
    const createdAt = typeof rawCreatedAt === 'number' && Number.isFinite(rawCreatedAt) && rawCreatedAt >= 0
      ? rawCreatedAt
      : 0

    normalizedRules.push({
      id: ruleId,
      enabled,
      name,
      field,
      operator,
      pattern,
      targetFolderPath,
      addTags,
      createdAt
    })
    if (normalizedRules.length >= MAX_ROUTING_RULES) {
      break
    }
  }

  return normalizedRules
}

function normalizeBackupPreferenceField(field: BackupPreferenceField, value: unknown): unknown {
  switch (field) {
    case 'inboxSettings':
      return normalizeInboxSettingsValue(value)
    case 'contentSnapshotSettings':
      return normalizeContentSnapshotSettingsValue(value)
    case 'availabilitySettings':
      return normalizeAvailabilitySettingsValue(value)
    case 'routingRules':
      return normalizeRoutingRulesValue(value)
    case 'autoCleanUrlOnCreate':
    case 'bookmarkBadgeEnabled':
    case 'bookmarkPeekEnabled':
      return typeof value === 'boolean' ? value : null
    case 'recentTargetFolderIds':
      return Array.isArray(value) ? normalizeRecentTargetFolderIds(value) : null
  }
}

export function normalizeBackupPreferences(value: unknown): Record<string, unknown> {
  const sanitized = stripDangerousKeys(value)
  const source = isPlainObject(sanitized) ? sanitized : {}
  const fields = Object.keys(BACKUP_PREFERENCE_FIELDS) as BackupPreferenceField[]
  const normalized: Record<string, unknown> = {}
  for (const field of fields) {
    if (!Object.prototype.hasOwnProperty.call(source, field)) {
      continue
    }
    const normalizedValue = normalizeBackupPreferenceField(field, source[field])
    if (normalizedValue !== null) {
      normalized[field] = normalizedValue
    }
  }
  return normalized
}

export function buildBackupPreferencesPayload(value: unknown): Record<string, unknown> {
  const preferences = normalizeBackupPreferences(value)
  return Object.fromEntries(
    (Object.entries(BACKUP_PREFERENCE_FIELDS) as Array<[BackupPreferenceField, string]>)
      .filter(([field]) => Object.prototype.hasOwnProperty.call(preferences, field))
      .map(([field, key]) => [key, preferences[field]])
  )
}
