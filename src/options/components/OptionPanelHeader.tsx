import { useLayoutEffect, useRef } from 'react'
import { prefersReducedMotion } from '../../shared/motion'
import {
  animateElementFlip,
  CONTINUITY_EASE_SETTLE,
  isKeyboardMotionInput,
  REDUCED_MOTION_FADE_MS
} from '../../ui/motion/continuity'
import { consumeOptionsNavigationSource } from '../options-title-continuity'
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
  const headerRef = useRef<HTMLElement | null>(null)

  useLayoutEffect(() => {
    const sourceRect = consumeOptionsNavigationSource()
    const heading = headingRef.current
    if (!sourceRect || !heading || typeof heading.animate !== 'function') {
      return
    }

    const isNarrow = typeof window !== 'undefined' && window.innerWidth <= 920
    const duration = isNarrow ? 420 : 280
    const reduced = prefersReducedMotion()
    const keyboard = isKeyboardMotionInput()

    if (reduced) {
      heading.animate([{ opacity: 0.01 }, { opacity: 1 }], {
        duration: REDUCED_MOTION_FADE_MS,
        easing: 'linear'
      })
      return
    }

    const previousZ = heading.style.zIndex
    heading.style.zIndex = '20'
    animateElementFlip(heading, sourceRect, {
      duration,
      keyboardDuration: 160,
      scaleMode: 'both',
      onFinish: () => {
        heading.style.zIndex = previousZ
      }
    })

    const header = headerRef.current
    const section = header?.parentElement
    if (!keyboard && section) {
      for (const child of Array.from(section.children)) {
        if (child !== header && child instanceof HTMLElement && typeof child.animate === 'function') {
          child.animate(
            [
              { opacity: 0, transform: 'translate3d(0, 8px, 0)' },
              { opacity: 1, transform: 'translate3d(0, 0, 0)' }
            ],
            {
              duration: Math.round(duration * 0.6),
              delay: Math.round(duration * 0.42),
              easing: CONTINUITY_EASE_SETTLE,
              fill: 'backwards'
            }
          )
        }
      }
    }
  }, [titleId])

  return (
    <header ref={headerRef} className={OPTION_PANEL_HEADER_CLASS}>
      <h1 ref={headingRef} id={titleId} className={OPTION_PANEL_TITLE_CLASS}>{title}</h1>
      {description ? <p className={OPTION_PANEL_DESCRIPTION_CLASS}>{description}</p> : null}
    </header>
  )
}
