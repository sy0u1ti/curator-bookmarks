import { useEffect, useRef, useState, type RefObject } from 'react'
import type { SnapshotHeadingAnchor } from '../../shared/content-snapshot-reader.js'
import { getMotionAwareScrollBehavior } from '../../shared/motion.js'

export const SNAPSHOT_SECTION_VIEWPORT_BUFFER_PX = 16

export interface SnapshotParagraphBox { id: string; top: number; bottom: number }
export interface SnapshotSectionRange { index: number; start: number; end: number }
export interface SnapshotVisibleSectionsState { visibleIndices: number[]; primaryIndex: number | null }

export function buildSnapshotSectionRanges(
  anchors: readonly SnapshotHeadingAnchor[],
  paragraphs: readonly SnapshotParagraphBox[]
): SnapshotSectionRange[] {
  if (!anchors.length || !paragraphs.length) return []
  const paragraphById = new Map<string, { order: number; top: number; bottom: number }>()
  let lastBottom = 0
  paragraphs.forEach((box, order) => {
    paragraphById.set(box.id, { order, top: box.top, bottom: box.bottom })
    if (box.bottom > lastBottom) lastBottom = box.bottom
  })
  const anchored = anchors
    .map((anchor) => {
      const matched = anchor.paragraphId ? paragraphById.get(anchor.paragraphId) : undefined
      return matched ? { anchorIndex: anchor.index, ...matched } : null
    })
    .filter((entry): entry is { anchorIndex: number; order: number; top: number; bottom: number } => Boolean(entry))
    .sort((left, right) => left.order - right.order || left.anchorIndex - right.anchorIndex)

  return anchored.map((current, idx) => {
    const nextSection = anchored.slice(idx + 1).find((candidate) => candidate.order > current.order)
    const end = nextSection ? Math.max(current.bottom, nextSection.top) : Math.max(current.bottom, lastBottom)
    return { index: current.anchorIndex, start: current.top, end }
  })
}

export function computeVisibleSnapshotSections(
  ranges: readonly SnapshotSectionRange[],
  viewportTop: number,
  viewportHeight: number,
  bufferPx: number = SNAPSHOT_SECTION_VIEWPORT_BUFFER_PX
): SnapshotVisibleSectionsState {
  if (!ranges.length || viewportHeight <= 0) return { visibleIndices: [], primaryIndex: null }
  const effectiveBuffer = Math.max(0, Math.min(bufferPx, Math.floor(viewportHeight / 4)))
  const collect = (low: number, high: number): number[] => {
    const out: number[] = []
    for (const range of ranges) {
      if (range.end > low && range.start < high && !out.includes(range.index)) out.push(range.index)
    }
    return out
  }
  let visibleIndices = collect(viewportTop + effectiveBuffer, viewportTop + viewportHeight - effectiveBuffer)
  if (!visibleIndices.length && effectiveBuffer > 0) {
    visibleIndices = collect(viewportTop, viewportTop + viewportHeight)
  }
  return { visibleIndices, primaryIndex: visibleIndices[0] ?? null }
}

export function computeTocFollowScrollLeft(
  navScrollLeft: number,
  navClientWidth: number,
  navScrollWidth: number,
  pillStart: number,
  pillEnd: number,
  edgePadding: number = SNAPSHOT_SECTION_VIEWPORT_BUFFER_PX
): number | null {
  const maxScrollLeft = Math.max(0, navScrollWidth - navClientWidth)
  if (maxScrollLeft <= 1 || navClientWidth <= 0) return null
  const pad = Math.max(0, Math.min(edgePadding, Math.floor(navClientWidth / 4)))
  const pillWidth = Math.max(0, pillEnd - pillStart)
  let target: number | null = null
  if (pillWidth > navClientWidth - pad * 2 || pillStart < navScrollLeft + pad) {
    target = Math.max(0, Math.min(maxScrollLeft, pillStart - pad))
  } else if (pillEnd > navScrollLeft + navClientWidth - pad) {
    target = Math.max(0, Math.min(maxScrollLeft, pillEnd - navClientWidth + pad))
  }
  return target === null || Math.abs(target - navScrollLeft) <= 1 ? null : target
}

function areVisibleStatesEqual(left: SnapshotVisibleSectionsState, right: SnapshotVisibleSectionsState): boolean {
  return left.primaryIndex === right.primaryIndex &&
    left.visibleIndices.length === right.visibleIndices.length &&
    left.visibleIndices.every((value, idx) => value === right.visibleIndices[idx])
}

export interface UseSnapshotVisibleSectionsOptions {
  enabled: boolean
  bodyRef: RefObject<HTMLElement | null>
  tocNavRef: RefObject<HTMLElement | null>
  anchors: readonly SnapshotHeadingAnchor[]
  layoutKey?: unknown
}

export function useSnapshotVisibleSections({
  enabled,
  bodyRef,
  tocNavRef,
  anchors,
  layoutKey
}: UseSnapshotVisibleSectionsOptions): SnapshotVisibleSectionsState {
  const [state, setState] = useState<SnapshotVisibleSectionsState>({ visibleIndices: [], primaryIndex: null })
  const rafIdRef = useRef<number | null>(null)
  const anchorsRef = useRef(anchors)
  anchorsRef.current = anchors

  useEffect(() => {
    const cancelRaf = () => {
      if (rafIdRef.current !== null) {
        window.cancelAnimationFrame(rafIdRef.current)
        rafIdRef.current = null
      }
    }
    if (!enabled || !anchors.length) {
      cancelRaf()
      setState((prev) => (prev.visibleIndices.length === 0 && prev.primaryIndex === null ? prev : { visibleIndices: [], primaryIndex: null }))
      return
    }
    const computeNow = () => {
      const body = bodyRef.current
      if (!body) return
      const bodyRect = body.getBoundingClientRect()
      const scrollTop = body.scrollTop
      const boxes: SnapshotParagraphBox[] = []
      for (const node of body.querySelectorAll<HTMLElement>('[data-snapshot-paragraph]')) {
        const id = node.dataset.snapshotParagraph
        if (!id) continue
        const rect = node.getBoundingClientRect()
        boxes.push({ id, top: rect.top - bodyRect.top + scrollTop, bottom: rect.bottom - bodyRect.top + scrollTop })
      }
      const next = computeVisibleSnapshotSections(buildSnapshotSectionRanges(anchorsRef.current, boxes), scrollTop, body.clientHeight)
      setState((prev) => (areVisibleStatesEqual(prev, next) ? prev : next))
    }
    const scheduleCompute = () => {
      if (rafIdRef.current !== null) return
      rafIdRef.current = window.requestAnimationFrame(() => { rafIdRef.current = null; computeNow() })
    }
    let attachedBody: HTMLElement | null = null
    let resizeObserver: ResizeObserver | null = null
    let attachRetryFrame: number | null = null
    const attach = () => {
      const body = bodyRef.current
      if (!body) { attachRetryFrame = window.requestAnimationFrame(attach); return }
      attachedBody = body
      body.addEventListener('scroll', scheduleCompute, { passive: true })
      if (typeof ResizeObserver !== 'undefined') {
        resizeObserver = new ResizeObserver(scheduleCompute)
        resizeObserver.observe(body)
        if (body.firstElementChild) resizeObserver.observe(body.firstElementChild)
      }
      scheduleCompute()
    }
    attach()
    return () => {
      if (attachRetryFrame !== null) window.cancelAnimationFrame(attachRetryFrame)
      cancelRaf()
      attachedBody?.removeEventListener('scroll', scheduleCompute)
      resizeObserver?.disconnect()
    }
  }, [enabled, bodyRef, anchors, layoutKey])

  useEffect(() => {
    if (!enabled || state.primaryIndex === null) return
    const nav = tocNavRef.current
    const pill = nav?.querySelector<HTMLElement>(`[data-snapshot-toc-index="${state.primaryIndex}"]`)
    if (!nav || !pill) return
    const navRect = nav.getBoundingClientRect()
    const pillRect = pill.getBoundingClientRect()
    const pillStart = nav.scrollLeft + (pillRect.left - navRect.left)
    const nextLeft = computeTocFollowScrollLeft(nav.scrollLeft, nav.clientWidth, nav.scrollWidth, pillStart, pillStart + pillRect.width)
    if (nextLeft !== null) nav.scrollTo({ left: nextLeft, behavior: getMotionAwareScrollBehavior('smooth') })
  }, [enabled, state.primaryIndex, tocNavRef])

  return state
}
