import type { ReactNode } from 'react'
import { Icon } from '../../ui/icons/Icon'

/**
 * The leading slot every popup bookmark row shares.
 *
 * It stays mounted in both modes so multi-select pushes the row's text instead
 * of snapping it: the slot is 0 wide in the popup (no leading icon) and 26px in
 * the settings manager (its favicon), then settles to the 16px checkbox box.
 * The negative margin cancels the row gap while it is empty, so an idle row
 * keeps the exact geometry it had before. The checkbox turns in just after the
 * slot starts moving; a leading favicon shrinks into it. Timing lives in
 * `popup.css` (`.popup-row-select-slot`).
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
