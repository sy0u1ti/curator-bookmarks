import type { ReactNode } from 'react'
import { Icon } from '../../ui/icons/Icon'

/**
 * The leading slot every popup bookmark row shares.
 *
 * The favicon and checkbox share a slot so multi-select moves the row's
 * text continuously. Timing lives in `popup.css` (`.popup-row-select-slot`).
 */
export function PopupRowSelectSlot({
  leading,
  selected,
  selectionMode
}: {
  /** The row's leading icon, kept while selecting so the text glides instead of jumping. */
  leading?: ReactNode
  selected: boolean
  selectionMode: boolean
}) {
  return (
    <span
      className="popup-row-select-slot"
      data-slot-open={selectionMode ? 'true' : undefined}
      data-slot-leading={leading ? 'true' : undefined}
      aria-hidden="true"
    >
      <span className="popup-row-checkbox" data-checked={selected ? 'true' : undefined}>
        <Icon name="Check" size={12} aria-hidden="true" />
      </span>
      {leading ? <span className="popup-row-select-leading">{leading}</span> : null}
    </span>
  )
}
