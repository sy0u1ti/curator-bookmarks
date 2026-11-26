export const MAX_FRECENCY_BOOST = 180
export const FRECENCY_HALF_LIFE_DAYS = 14
const FRECENCY_HALF_LIFE_MS = FRECENCY_HALF_LIFE_DAYS * 24 * 60 * 60 * 1000
const FRECENCY_SCORE_SCALE = 36
const OMNIBOX_FRECENCY_DIVISOR = 12
export const FRECENCY_BADGE_MIN_OPEN_COUNT = 3

export interface BookmarkActivityMetrics {
  openCount?: number | null
  lastOpenedAt?: number | null
  frecencyBoost?: number | null
}

export function clampFrecencyBoost(value: unknown): number {
  const numeric = Number(value)
  if (!Number.isFinite(numeric) || numeric <= 0) {
    return 0
  }
  return Math.min(MAX_FRECENCY_BOOST, Math.round(numeric))
}

export function computeBookmarkFrecencyBoost(
  metrics: BookmarkActivityMetrics | null | undefined,
  now = Date.now()
): number {
  const openCount = Number(metrics?.openCount || 0)
  if (!Number.isFinite(openCount) || openCount <= 0) {
    return 0
  }
  const frequencyScore = Math.log2(openCount + 1)
  const lastOpenedAt = Number(metrics?.lastOpenedAt || 0)
  const decay = Number.isFinite(lastOpenedAt) && lastOpenedAt > 0
    ? Math.pow(0.5, Math.max(0, now - lastOpenedAt) / FRECENCY_HALF_LIFE_MS)
    : 0.1
  return clampFrecencyBoost(frequencyScore * decay * FRECENCY_SCORE_SCALE)
}

export function resolveBookmarkFrecencyBoost(
  metrics: BookmarkActivityMetrics | null | undefined,
  now = Date.now()
): number {
  if (typeof metrics?.frecencyBoost === 'number' && Number.isFinite(metrics.frecencyBoost)) {
    return clampFrecencyBoost(metrics.frecencyBoost)
  }
  return computeBookmarkFrecencyBoost(metrics, now)
}

export function computeOmniboxFrecencyBoost(
  metrics: BookmarkActivityMetrics | null | undefined,
  now = Date.now()
): number {
  const base = resolveBookmarkFrecencyBoost(metrics, now)
  if (base <= 0) return 0
  return Math.round(base / OMNIBOX_FRECENCY_DIVISOR)
}

export function compareByFrecency(
  left: BookmarkActivityMetrics | null | undefined,
  right: BookmarkActivityMetrics | null | undefined,
  now = Date.now()
): number {
  const boostDelta = resolveBookmarkFrecencyBoost(right, now) - resolveBookmarkFrecencyBoost(left, now)
  if (boostDelta !== 0) return boostDelta
  const countDelta = Number(right?.openCount || 0) - Number(left?.openCount || 0)
  if (countDelta !== 0) return countDelta
  const openedDelta = Number(right?.lastOpenedAt || 0) - Number(left?.lastOpenedAt || 0)
  if (openedDelta !== 0) return openedDelta
  return 0
}

export function formatOpenCountBadge(openCount: unknown): string {
  const count = Math.floor(Number(openCount || 0))
  if (!Number.isFinite(count) || count < FRECENCY_BADGE_MIN_OPEN_COUNT) {
    return ''
  }
  return `×${count}`
}
