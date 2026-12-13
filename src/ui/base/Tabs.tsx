import { Tabs as BaseTabs } from '@base-ui/react/tabs'
import { useLayoutEffect, useRef, type ComponentPropsWithoutRef, type ReactNode, type RefObject } from 'react'
import { usePillMotion } from '../motion/pill-motion'
import { cxState } from './utils'

export interface TabItem {
  value: string
  label: ReactNode
  panel: ReactNode
}

export interface TabsProps {
  value?: string
  defaultValue?: string
  onValueChange?: (value: string) => void
  items: TabItem[]
  className?: string
}

export type TabsRootProps = ComponentPropsWithoutRef<typeof BaseTabs.Root>
export type TabsListProps = ComponentPropsWithoutRef<typeof BaseTabs.List>
export type TabsTabProps = ComponentPropsWithoutRef<typeof BaseTabs.Tab>
export type TabsPanelProps = ComponentPropsWithoutRef<typeof BaseTabs.Panel>
export type TabsIndicatorProps = ComponentPropsWithoutRef<typeof BaseTabs.Indicator>

export function TabsRoot(props: TabsRootProps) {
  return <BaseTabs.Root {...props} />
}

export function TabsList(props: TabsListProps) {
  return <BaseTabs.List {...props} />
}

export function TabsTab({ className, ...props }: TabsTabProps) {
  return <BaseTabs.Tab className={cxState('curator-control', className)} {...props} />
}

export function TabsPanel({ className, ...props }: TabsPanelProps) {
  return <BaseTabs.Panel className={cxState('t-tabs-panel outline-none', className)} {...props} />
}

function TabPill({ element, position, size, children }: {
  element: RefObject<HTMLSpanElement | null>
  position: BaseTabs.Indicator.State['activeTabPosition']
  size: BaseTabs.Indicator.State['activeTabSize']
  children: ReactNode
}) {
  const move = usePillMotion()
  useLayoutEffect(() => {
    const node = element.current
    const tab = node?.parentElement?.querySelector('[role="tab"][aria-selected="true"]')
    move(node, tab, position && size ? { ...position, ...size } : null)
  }, [element, move, position, size])
  return children
}

export function TabsIndicator(props: TabsIndicatorProps) {
  const element = useRef<HTMLSpanElement | null>(null)
  return <BaseTabs.Indicator
    ref={element}
    render={(attributes, state) => (
      <TabPill element={element} position={state.activeTabPosition} size={state.activeTabSize}>
        <span {...attributes} />
      </TabPill>
    )}
    {...props}
  />
}
