export interface SectionSwapTiming {
  ghostFadeOutMs: number
  enterDelayMs: number
  enterFadeInMs: number
  totalMs: number
}

const GHOST_FADE_OUT_RATIO = 0.42

export function computeSectionSwapTiming(totalDurationMs: number): SectionSwapTiming {
  const safeTotal = Math.max(2, Math.round(totalDurationMs))
  const ghostFadeOutMs = Math.max(1, Math.min(safeTotal - 1, Math.round(safeTotal * GHOST_FADE_OUT_RATIO)))
  const enterDelayMs = ghostFadeOutMs
  const enterFadeInMs = Math.max(1, safeTotal - enterDelayMs)
  return {
    ghostFadeOutMs,
    enterDelayMs,
    enterFadeInMs,
    totalMs: enterDelayMs + enterFadeInMs
  }
}

export function shouldUseSectionGhostSwap({
  reducedMotion,
  keyboardInput,
  durationMs
}: {
  reducedMotion: boolean
  keyboardInput: boolean
  durationMs: number
}): boolean {
  return !reducedMotion && !keyboardInput && durationMs > 0
}
