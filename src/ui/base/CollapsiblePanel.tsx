import { connectDisclosureContent } from '../motion/disclosure-flow'
import { Collapsible as BaseCollapsible } from '@base-ui/react/collapsible'
import { forwardRef, useContext, type ComponentPropsWithoutRef, type ReactNode } from 'react'
import { cx } from './utils'
import { CollapsibleMotionContext } from './CollapsibleRoot'

export type CollapsiblePanelProps = Omit<
  ComponentPropsWithoutRef<typeof BaseCollapsible.Panel>,
  'className'
> & {
  className?: string
}

export const CollapsiblePanel = forwardRef<HTMLDivElement, CollapsiblePanelProps & { children?: ReactNode }>(
  function CollapsiblePanel({ children, className, keepMounted = true, ...props }, ref) {
    const changed = useContext(CollapsibleMotionContext)
    return (
      <BaseCollapsible.Panel ref={ref} keepMounted={keepMounted} className="t-acc-panel" data-motion-initial={!changed || undefined} {...props}>
        <div ref={connectDisclosureContent} className="t-acc-panel-inner">
          <div className={cx('t-acc-panel-content pt-2', className)}>
            {children}
          </div>
        </div>
      </BaseCollapsible.Panel>
    )
  }
)
