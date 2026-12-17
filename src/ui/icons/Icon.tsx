import { useEffect, useId, useMemo, useRef, type ComponentPropsWithoutRef } from 'react'
import {
  animate,
  badgeStyle,
  lineIconMarkup,
  type KubaiController,
  type KubaiIconData,
  type KubaiLineVariant,
  type KubaiTrigger
} from 'kubai-icons/runtime'
import { prefersReducedMotion } from '../../shared/motion.js'
import { iconMap, type IconName } from './icon-map.js'

export type { IconName }

const DEFAULT_STROKE_WIDTH = 1.8

const INTERACTIVE_HOST_SELECTOR = [
  'button',
  'a[href]',
  'summary',
  'label',
  '[role="button"]',
  '[role="link"]',
  '[role="tab"]',
  '[role="radio"]',
  '[role="menuitem"]',
  '[role="menuitemradio"]',
  '[role="menuitemcheckbox"]',
  '[role="switch"]',
  '[role="option"]',
  '[role="treeitem"]',
  '[role="checkbox"]',
  '.bookmark-menu-trigger',
  '.popup-search-shell',
  '.popup-folder-filter',
  '.options-settings-search-field',
  '.newtab-search'
].join(', ')

const BLOCKED_HOST_SELECTOR = [
  ':disabled',
  '[disabled]',
  '[aria-disabled="true"]',
  '[data-disabled]',
  '[aria-busy="true"]',
  '.dragging',
  '[data-dragging="true"]',
  '.curator-motion-disabled'
].join(', ')

const HIDDEN_SLOT_SELECTOR = [
  '.t-icon[data-visible="false"]',
  '.t-icon-swap[data-state="a"] [data-icon="b"]',
  '.t-icon-swap[data-state="b"] [data-icon="a"]'
].join(', ')

const CSS_CHECK_DRAW_SELECTOR = '.t-check, .popup-row-checkbox'

const FIELD_HOST_SELECTOR = [
  'label',
  '.popup-search-shell',
  '.popup-folder-filter',
  '.options-settings-search-field',
  '.newtab-search'
].join(', ')

const LOOPING_EFFECT_TYPES = new Set(['variable', 'turn'])

function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;')
}

function resolveStrokeWidth(value: number | string | undefined): number {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return value
  if (typeof value === 'string') {
    const parsed = Number.parseFloat(value)
    if (Number.isFinite(parsed) && parsed > 0) return parsed
  }
  return DEFAULT_STROKE_WIDTH
}

function isLoopingLineIcon(icon: KubaiIconData): boolean {
  const fx = icon.line?.fx
  if (!fx) return false
  const list = Array.isArray(fx) ? fx : [fx]
  return list.some((item) => {
    if (!item || typeof item !== 'object') return false
    const type = (item as { t?: unknown }).t
    return typeof type === 'string' && LOOPING_EFFECT_TYPES.has(type)
  })
}

function hasDirectFieldChild(element: Element): boolean {
  for (const child of Array.from(element.children)) {
    const tag = child.tagName
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true
  }
  return false
}

function resolveTriggerHost(svg: SVGSVGElement, trigger: KubaiTrigger): Element | null {
  if (trigger === 'none') return null
  if (trigger === 'hover') return svg
  if (trigger === 'parent') {
    return svg.closest('[data-kubai-trigger]') ?? svg.parentElement ?? svg
  }
  // trigger === 'auto': explicit trigger wins, then nearest interactive control or field wrapper,
  // then a standalone icon badge span, and finally the SVG itself so every icon stays responsive.
  if (svg.closest('[data-kubai-still]')) return null
  const explicit = svg.closest('[data-kubai-trigger]')
  if (explicit) return explicit
  const interactive = svg.closest(INTERACTIVE_HOST_SELECTOR)
  if (interactive) return interactive
  const parent = svg.parentElement
  if (parent) {
    if (hasDirectFieldChild(parent)) return parent
    if (
      parent.tagName === 'SPAN' &&
      parent.children.length === 1 &&
      !parent.textContent?.trim() &&
      getComputedStyle(parent).pointerEvents !== 'none'
    ) {
      return parent
    }
  }
  return svg
}

function matchesSelector(element: Element, selector: string): boolean {
  try {
    return element.matches(selector)
  } catch {
    return false
  }
}

export type IconProps = Omit<ComponentPropsWithoutRef<'svg'>, 'ref' | 'color'> & {
  name: IconName
  size?: number | string
  color?: string
  variant?: KubaiLineVariant
  badgeColor?: string
  trigger?: KubaiTrigger
  hover?: boolean
  title?: string
}

export function Icon({
  name,
  size = 16,
  strokeWidth = DEFAULT_STROKE_WIDTH,
  color,
  variant = 'outline',
  badgeColor,
  trigger = 'auto',
  hover,
  title,
  className,
  style,
  ...props
}: IconProps) {
  const icon = iconMap[name]
  const rawId = useId()
  const safeId = 'k' + rawId.replace(/[^a-zA-Z0-9_-]/g, '')
  const resolvedStrokeWidth = resolveStrokeWidth(strokeWidth)

  // Memoize the innerHTML wrapper object so unrelated parent re-renders never wipe
  // a running SVG animation on this node.
  const inner = useMemo(() => {
    const markup = lineIconMarkup(icon, { strokeWidth: resolvedStrokeWidth, variant })
    const titleMarkup = title ? `<title>${escapeHtml(title)}</title>` : ''
    return { __html: titleMarkup + markup.replace(/__K__/g, safeId) }
  }, [icon, resolvedStrokeWidth, variant, safeId, title])

  const svgRef = useRef<SVGSVGElement | null>(null)
  const controllerRef = useRef<KubaiController | null>(null)
  const previousNameRef = useRef<IconName>(name)

  useEffect(() => {
    const svg = svgRef.current
    if (!svg) return undefined

    const controller = animate(svg, icon, { variant })
    controllerRef.current = controller

    const loops = isLoopingLineIcon(icon)
    const host = resolveTriggerHost(svg, trigger)
    let hovered = false

    const canPlay = (): boolean => {
      if (prefersReducedMotion()) return false
      if (document.documentElement.hasAttribute('data-motion-paused')) return false
      if (svg.classList.contains('animate-spin') || svg.classList.contains('curator-action-spinner')) {
        return false
      }
      if (svg.closest(HIDDEN_SLOT_SELECTOR)) return false
      if (svg.closest(CSS_CHECK_DRAW_SELECTOR)) return false
      if (host && host !== svg && matchesSelector(host, BLOCKED_HOST_SELECTOR)) return false
      return true
    }

    const playHover = () => {
      if (!canPlay()) return
      hovered = true
      if (loops && controller.hovered) return
      controller.hover(false)
      controller.hover(true)
    }

    const endHover = () => {
      hovered = false
      controller.hover(false)
    }

    const playOnce = () => {
      if (!canPlay()) return
      if (loops && hovered) return
      controller.hover(false)
      controller.hover(true)
      if (!hovered) controller.hover(false)
    }

    if (hover !== undefined && !prefersReducedMotion()) {
      controller.hover(hover, true)
    } else if (previousNameRef.current !== name) {
      playOnce()
    }
    previousNameRef.current = name

    if (!host) {
      return () => {
        controller.destroy()
        controllerRef.current = null
      }
    }

    const onPointerEnter = (event: Event) => {
      const pointerType = (event as PointerEvent).pointerType
      if (pointerType === 'touch') return
      playHover()
    }

    const onPointerLeave = (event: Event) => {
      const pointerType = (event as PointerEvent).pointerType
      if (pointerType === 'touch') return
      endHover()
    }

    const onClick = () => {
      playOnce()
    }

    const onFocusIn = (event: Event) => {
      const target = event.target instanceof Element ? event.target : null
      if (!target) return
      const isFieldFocus =
        (matchesSelector(host, FIELD_HOST_SELECTOR) || hasDirectFieldChild(host)) &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT') &&
        !matchesSelector(host, '[data-focus-handoff="true"]')
      if (isFieldFocus || matchesSelector(target, ':focus-visible')) {
        playOnce()
      }
    }

    const onFocusOut = () => {
      if (!hovered) controller.hover(false)
    }

    const onKeyDown = (event: Event) => {
      const keyEvent = event as KeyboardEvent
      if (keyEvent.repeat) return
      if (keyEvent.key !== 'Enter' && keyEvent.key !== ' ') return
      const target = keyEvent.target instanceof Element ? keyEvent.target : null
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return
      playOnce()
    }

    const reducedMotionQuery =
      typeof window !== 'undefined' && typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-reduced-motion: reduce)')
        : null
    const onReducedMotionChange = () => {
      if (reducedMotionQuery?.matches) {
        hovered = false
        controller.hover(false)
      }
    }

    host.addEventListener('pointerenter', onPointerEnter)
    host.addEventListener('pointerleave', onPointerLeave)
    host.addEventListener('click', onClick)
    host.addEventListener('focusin', onFocusIn)
    host.addEventListener('focusout', onFocusOut)
    host.addEventListener('keydown', onKeyDown)
    reducedMotionQuery?.addEventListener('change', onReducedMotionChange)

    return () => {
      host.removeEventListener('pointerenter', onPointerEnter)
      host.removeEventListener('pointerleave', onPointerLeave)
      host.removeEventListener('click', onClick)
      host.removeEventListener('focusin', onFocusIn)
      host.removeEventListener('focusout', onFocusOut)
      host.removeEventListener('keydown', onKeyDown)
      reducedMotionQuery?.removeEventListener('change', onReducedMotionChange)
      controller.destroy()
      controllerRef.current = null
    }
    // Re-attach only when the SVG markup, icon, variant, or trigger mode changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inner, icon, variant, trigger, name])

  useEffect(() => {
    if (hover === undefined) return
    if (prefersReducedMotion()) {
      controllerRef.current?.hover(false)
      return
    }
    controllerRef.current?.hover(hover)
  }, [hover])

  const hasAccessibleName = Boolean(title || props['aria-label'] || props['aria-labelledby'])
  const composedClassName = ['kubai-icon', 'kubai-line', `kubai-icon-${icon.name}`, className]
    .filter(Boolean)
    .join(' ')
  const composedStyle = {
    ...(color ? { color } : null),
    ...badgeStyle(icon, badgeColor),
    ...style
  }

  return (
    <svg
      ref={svgRef}
      xmlns="http://www.w3.org/2000/svg"
      viewBox={icon.viewBox || '0 0 24 24'}
      width={size}
      height={size}
      fill="none"
      overflow="visible"
      data-glyph={name}
      data-variant={variant}
      role={title ? 'img' : props.role}
      aria-hidden={hasAccessibleName ? undefined : true}
      className={composedClassName}
      style={composedStyle}
      dangerouslySetInnerHTML={inner}
      {...props}
    />
  )
}
