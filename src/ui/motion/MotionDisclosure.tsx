import { connectDisclosureContent } from './disclosure-flow'
import { Collapsible } from '@base-ui/react/collapsible'
import { useState, type ReactNode } from 'react'
import { cx } from '../base/utils'

export function MotionDisclosure({ open, children, className }: {
  open: boolean
  children: ReactNode
  className?: string
}) {
  const [initialOpen] = useState(open)
  const [changed, setChanged] = useState(false)
  if (!changed && open !== initialOpen) setChanged(true)

  return (
    <Collapsible.Root open={open} className="contents">
      <Collapsible.Panel
        className={cx('t-acc-panel', className)}
        data-motion-initial={!changed || undefined}
        inert={!open}
        aria-hidden={!open || undefined}
      >
        <div ref={connectDisclosureContent} className="t-acc-panel-inner">{children}</div>
      </Collapsible.Panel>
    </Collapsible.Root>
  )
}
