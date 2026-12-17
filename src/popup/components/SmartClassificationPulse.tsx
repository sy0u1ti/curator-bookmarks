import { useId, useLayoutEffect, useRef } from 'react'
import { shouldSkipMotion } from '../../shared/motion'
import { getExpansionTiming } from '../../ui/motion/continuity'

// The highlight in popup.css sits at the same fraction of the field radius.
const crest = .62
let displacementMap: string | undefined

// The two channels hold offsets, never a picture of the page. The browser
// samples the current text, progress and animated orb on every frame.
function getDisplacementMap() {
  if (displacementMap) return displacementMap
  const canvas = document.createElement('canvas')
  const size = 224
  canvas.width = canvas.height = size
  const context = canvas.getContext('2d')
  if (!context) return
  const image = context.createImageData(size, size)
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = (2 * x + 1) / size - 1
      const dy = (2 * y + 1) / size - 1
      const distance = Math.sqrt(dx * dx + dy * dy)
      const phase = (distance - crest) / .16
      const force = -2.3 * phase * Math.exp(-phase * phase)
      const offset = (y * size + x) * 4
      image.data[offset] = 127.5 + 126 * force * dx / distance
      // Lift horizontal lines next to the orb. Below it (stacked side panel)
      // the radial displacement already bends them in the direction of travel.
      const directionY = dy / distance
      const vertical = .88 * directionY - .45 * (dx / distance) ** 2
      // Keep the logo within its 5px top clearance as the crest passes it.
      const headroom = 1 + .7 * Math.min(0, directionY)
      image.data[offset + 1] = 127.5 + 126 * force * vertical * headroom
      image.data[offset + 3] = 255
    }
  }
  context.putImageData(image, 0, 0)
  displacementMap = canvas.toDataURL()
  return displacementMap
}

export function SmartClassificationPulse() {
  const filterId = useId()
  const layerRef = useRef<HTMLDivElement>(null)

  // Keep the same pulse across progress updates and a fast switch to results.
  useLayoutEffect(() => {
    if (shouldSkipMotion() || document.hidden) return
    const layer = layerRef.current
    const content = layer?.parentElement?.querySelector<HTMLElement>('.popup-smart-content')
    const orb = content?.querySelector('.popup-smart-orb')?.getBoundingClientRect()
    const light = layer?.querySelector<HTMLElement>('.curator-ai-shockwave')
    const field = layer?.querySelector('feImage')
    const lens = layer?.querySelector('feDisplacementMap')
    if (!content || !orb?.width || !light || !field || !lens) return
    const bounds = content.getBoundingClientRect()
    const cx = orb.left + orb.width / 2 - bounds.left
    const cy = orb.top + orb.height / 2 - bounds.top
    const reach = Math.hypot(Math.max(cx, bounds.width - cx), Math.max(cy, bounds.height - cy))
    const duration = Math.min(1140, 670 + reach * .65)
    const { delay } = getExpansionTiming()
    const lightRadius = light.offsetWidth / 2
    if (!lightRadius) return
    const map = getDisplacementMap()
    if (!map) return
    field.setAttribute('href', map)
    light.style.left = `${cx}px`
    light.style.top = `${cy}px`
    light.style.willChange = 'transform'
    const glow = light.animate([
      { opacity: 0 }, { opacity: 1, offset: .13 },
      { opacity: .8, offset: .52 }, { opacity: .48, offset: .8 }, { opacity: 0 }
    ], { duration, delay })

    let frame = 0
    let started = false
    const stop = () => {
      cancelAnimationFrame(frame)
      glow.cancel()
      content.style.removeProperty('filter')
      light.style.removeProperty('will-change')
      light.style.removeProperty('transform')
      field.removeAttribute('href')
      window.removeEventListener('resize', stop)
      document.removeEventListener('visibilitychange', stop)
    }
    const draw = () => {
      const t = (Number(glow.currentTime) - delay) / duration
      if (t >= 1 || shouldSkipMotion() || glow.playState === 'idle' || glow.playState === 'finished') return stop()
      if (t >= 0) {
        if (!started) {
          content.style.filter = `url(#${filterId})`
          started = true
        }
        // Let the crest pass the farthest corner before the glow fades out.
        const radius = 18 + reach * t * (1.32 - .17 * t)
        const extent = radius / crest
        const strength = Math.min(18, radius * .105) * Math.min(1, (1 - t) * 1.65)
        field.setAttribute('x', String(cx - extent))
        field.setAttribute('y', String(cy - extent))
        field.setAttribute('width', String(extent * 2))
        field.setAttribute('height', String(extent * 2))
        lens.setAttribute('scale', String(strength))
        light.style.transform = `scale(${extent / lightRadius}) rotate(${t * 54 - 14}deg)`
      }
      frame = requestAnimationFrame(draw)
    }
    window.addEventListener('resize', stop)
    document.addEventListener('visibilitychange', stop)
    frame = requestAnimationFrame(draw)
    return stop
  }, [filterId])

  return (
    <div className="popup-smart-pulse" ref={layerRef} aria-hidden="true">
      <svg width="0" height="0">
        <defs>
          <filter id={filterId} x="0" y="0" width="100%" height="100%" colorInterpolationFilters="sRGB">
            <feFlood floodColor="#808000" result="neutral" />
            <feImage preserveAspectRatio="none" result="field" />
            <feComposite in="field" in2="neutral" operator="over" result="offsets" />
            <feDisplacementMap in="SourceGraphic" in2="offsets" xChannelSelector="R" yChannelSelector="G" scale="0" />
          </filter>
        </defs>
      </svg>
      <span className="curator-ai-shockwave" />
    </div>
  )
}
