import { Tabs as BaseTabs } from '@base-ui/react/tabs'
import { useEffect, useRef, type ComponentPropsWithoutRef, type CSSProperties, type ReactNode } from 'react'
import { prefersReducedMotion } from '../../shared/motion'
import { CONTINUITY_EASE_SETTLE, isKeyboardMotionInput } from '../motion/continuity'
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

const indicatorBaseWidth = 64

export function TabsIndicator({ style, ...props }: TabsIndicatorProps) {
  const indicatorRef = useRef<HTMLSpanElement | null>(null)
  const lastLeftRef = useRef<number | null>(null)
  const squishAnimRef = useRef<Animation | null>(null)

  useEffect(() => () => {
    squishAnimRef.current?.cancel()
    squishAnimRef.current = null
  }, [])

  return <BaseTabs.Indicator {...props} ref={indicatorRef} style={state => {
    const nextLeft = state.activeTabPosition?.left
    if (
      typeof nextLeft === 'number' &&
      lastLeftRef.current !== null &&
      Math.abs(nextLeft - lastLeftRef.current) > 1 &&
      !prefersReducedMotion() &&
      !isKeyboardMotionInput()
    ) {
      const node = indicatorRef.current
      if (node && typeof node.animate === 'function') {
        squishAnimRef.current?.cancel()
        const isNarrow = typeof window !== 'undefined' && window.innerWidth <= 640
        squishAnimRef.current = node.animate(
          [
            { offset: 0, scale: '1 1' },
            { offset: 0.38, scale: '1 0.85' },
            { offset: 1, scale: '1 1' }
          ],
          {
            duration: isNarrow ? 400 : 280,
            easing: CONTINUITY_EASE_SETTLE
          }
        )
      }
    }
    if (typeof nextLeft === 'number') {
      lastLeftRef.current = nextLeft
    }
    return ({
      '--tab-indicator-base': indicatorBaseWidth + 'px',
      '--tab-indicator-scale': (state.activeTabSize?.width || indicatorBaseWidth) / indicatorBaseWidth,
      ...(typeof style === 'function' ? style(state) : style)
    }) as CSSProperties
  }} />
}
