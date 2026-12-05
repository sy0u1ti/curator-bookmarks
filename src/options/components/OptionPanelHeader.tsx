import { useLayoutEffect, useRef } from 'react'
import { prefersReducedMotion } from '../../shared/motion'
import {
  animateElementFlip,
  REDUCED_MOTION_FADE_MS
} from '../../ui/motion/continuity'
import { consumeOptionsSectionSource } from '../options-section-transition'
import {
  OPTION_PANEL_DESCRIPTION_CLASS,
  OPTION_PANEL_HEADER_CLASS,
  OPTION_PANEL_TITLE_CLASS
} from './option-layout-classes.js'

interface OptionPanelHeaderProps {
  description?: string
  title: string
  titleId: string
}

export function OptionPanelHeader({ description, title, titleId }: OptionPanelHeaderProps) {
  const headingRef = useRef<HTMLHeadingElement | null>(null)

  // Fallback for browsers without the View Transitions API: the heading travels
  // from the sidebar label the user just pressed. When the section swap already
  // ran as a view transition the recorded source is gone, so nothing repeats.
  useLayoutEffect(() => {
    const sourceRect = consumeOptionsSectionSource()
    const heading = headingRef.current
    if (!sourceRect || !heading || typeof heading.animate !== 'function') return

    if (prefersReducedMotion()) {
      heading.animate([{ opacity: 0.01 }, { opacity: 1 }], {
        duration: REDUCED_MOTION_FADE_MS,
        easing: 'linear'
      })
      return
    }

    const isNarrow = typeof window !== 'undefined' && window.innerWidth <= 920
    const previousZIndex = heading.style.zIndex
    heading.style.zIndex = '20'
    animateElementFlip(heading, sourceRect, {
      duration: isNarrow ? 380 : 280,
      keyboardDuration: 160,
      scaleMode: 'both',
      onFinish: () => {
        heading.style.zIndex = previousZIndex
      }
    })
  }, [])

  return (
    <header className={OPTION_PANEL_HEADER_CLASS}>
      <h1 ref={headingRef} id={titleId} className={OPTION_PANEL_TITLE_CLASS}>{title}</h1>
      {description ? <p className={OPTION_PANEL_DESCRIPTION_CLASS}>{description}</p> : null}
    </header>
  )
}
