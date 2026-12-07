import { Fragment, useMemo } from 'react'
import { splitParagraphWithHighlights } from '../../shared/content-snapshot-reader'
import { Button } from '../base/Button'
import { StableLabel } from '../base/StatusMessage'
import { Icon } from '../icons/Icon'

export interface SelectionPillState {
  text: string
  top: number
  left: number
  scrollTop: number
  placement: 'top' | 'bottom'
  anchorCenterX: number
  anchorTop: number
  anchorBottom: number
}

const SEARCH_MARK_CLASS = 'inline box-decoration-clone rounded-[0.12em] bg-ds-text-primary/[0.18] p-0 align-baseline text-ds-text-primary shadow-none [font:inherit]'
const SAVED_HIGHLIGHT_CLASS = 'inline box-decoration-clone rounded-[0.15em] bg-ds-accent-soft px-0.5 align-baseline text-ds-text-primary shadow-none [font:inherit]'
const BOTH_HIGHLIGHT_CLASS = 'inline box-decoration-clone rounded-[0.15em] bg-ds-accent-soft px-0.5 align-baseline text-ds-text-primary underline decoration-ds-accent-line decoration-2 underline-offset-2 shadow-none [font:inherit]'

export function computeSelectionPillPlacement(
  panel: HTMLElement,
  body: HTMLElement | null,
  anchorCenterX: number,
  anchorTop: number,
  anchorBottom: number,
  pillWidth: number,
  pillHeight: number
): { left: number; top: number; placement: 'top' | 'bottom' } {
  const panelRect = panel.getBoundingClientRect()
  const bodyRect = body?.getBoundingClientRect() ?? panelRect
  const minTop = Math.max(8, bodyRect.top - panelRect.top + 6)
  const maxBottom = Math.min(panelRect.height - 8, bodyRect.bottom - panelRect.top - 6)
  const minLeft = Math.max(12, bodyRect.left - panelRect.left + 8)
  const maxRight = Math.min(panelRect.width - 12, bodyRect.right - panelRect.left - 8)

  const maxLeft = Math.max(minLeft, maxRight - pillWidth)
  const left = Math.round(Math.max(minLeft, Math.min(anchorCenterX - pillWidth / 2, maxLeft)))

  const gap = 8
  const maxTop = Math.max(minTop, maxBottom - pillHeight)
  const preferredTop = anchorTop - pillHeight - gap
  if (preferredTop >= minTop) {
    return {
      left,
      top: Math.round(Math.min(preferredTop, maxTop)),
      placement: 'top'
    }
  }
  return {
    left,
    top: Math.round(Math.max(minTop, Math.min(anchorBottom + gap, maxTop))),
    placement: 'bottom'
  }
}

export function SnapshotParagraphContent({ text, savedHighlights, searchTerms }: {
  text: string
  savedHighlights: readonly string[]
  searchTerms: readonly string[]
}) {
  const segments = useMemo(
    () => splitParagraphWithHighlights(text, savedHighlights, searchTerms),
    [savedHighlights, searchTerms, text]
  )
  return (
    <>
      {segments.map((segment, index) => {
        const key = `${index}:${segment.kind}`
        if (segment.kind === 'both') {
          return <mark key={key} data-snapshot-saved-highlight="true" data-snapshot-search-match="true" className={BOTH_HIGHLIGHT_CLASS}>{segment.text}</mark>
        }
        if (segment.kind === 'search') {
          return <mark key={key} data-snapshot-search-match="true" className={SEARCH_MARK_CLASS}>{segment.text}</mark>
        }
        if (segment.kind === 'saved') {
          return <mark key={key} data-snapshot-saved-highlight="true" className={SAVED_HIGHLIGHT_CLASS}>{segment.text}</mark>
        }
        return <Fragment key={key}>{segment.text}</Fragment>
      })}
    </>
  )
}

export function CaptureActionButton({ capturing, label, busyLabel, onClick }: {
  capturing: boolean
  label: string
  busyLabel: string
  onClick: () => void
}) {
  return (
    <Button id="snapshot-reader-capture-btn" type="button" size="sm" variant="primary" disabled={capturing} onClick={onClick}>
      <Icon name={capturing ? 'LoaderCircle' : 'RefreshCw'} size={13} className={capturing ? 'animate-spin motion-reduce:animate-none' : undefined} aria-hidden="true" />
      <StableLabel text={capturing ? busyLabel : label} reserve={[label, busyLabel]} />
    </Button>
  )
}
