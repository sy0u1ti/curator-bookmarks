import { shouldSkipMotion } from '../../shared/motion'

const maxGrains = 1400
const lifetime = 250
const sweep = 78
const jitter = 52

const textSelector = [
  '.popup-page-copy > p',
  '.popup-page-copy > div > .truncate',
  '.popup-page-copy [data-current-page-action="filter-site"] > span',
  '.popup-activity-title',
  '.popup-activity-meta > .truncate',
  '.popup-search-island [data-search-chip-key] > span:first-child',
  '.popup-search-island span[data-search-chip-key]'
].join(',')

// Sample the visible strokes once. The actual labels stay in the DOM, so
// truncation, focus and screen reader output are independent of the effect.
function sampleText(page: HTMLElement, canvas: HTMLCanvasElement, context: CanvasRenderingContext2D) {
  const bounds = page.getBoundingClientRect()
  const rail = page.querySelector('.popup-search-island-rail')?.getBoundingClientRect()
  canvas.width = Math.min(960, Math.ceil(bounds.width))
  canvas.height = Math.ceil(bounds.height) + 16
  context.textBaseline = 'middle'
  let right = 0
  for (const line of page.querySelectorAll<HTMLElement>(textSelector)) {
    const box = line.getBoundingClientRect()
    const left = Math.max(box.left, rail?.left ?? bounds.left)
    const end = Math.min(box.right, rail?.right ?? bounds.right, bounds.left + canvas.width)
    if (left >= end || !box.height) continue
    const style = getComputedStyle(line)
    const text = line.textContent?.trim().slice(0, 256)
    if (!text || style.visibility === 'hidden') continue
    context.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`
    context.fillStyle = style.color
    context.save()
    context.beginPath()
    context.rect(left - bounds.left, box.top - bounds.top, end - left, box.height)
    context.clip()
    context.fillText(text, box.left - bounds.left, box.top - bounds.top + box.height / 2)
    context.restore()
    right = Math.max(right, Math.min(end, box.left + context.measureText(text).width) - bounds.left)
  }
  if (!right) return []

  const width = Math.ceil(right)
  const pixels = context.getImageData(0, 0, width, canvas.height).data
  const strokes = []
  for (let i = 0; i < pixels.length; i += 4) {
    if (pixels[i + 3] > 45) strokes.push(i)
  }

  // Distribute the budget across the whole title, including its last word.
  const stride = Math.max(2, Math.ceil(strokes.length / maxGrains))
  const grains = []
  for (let start = 0; start < strokes.length; start += stride) {
    const count = Math.min(stride, strokes.length - start)
    const i = strokes[start + Math.floor(Math.random() * count)]
    const x = (i / 4) % width
    grains.push({
      x,
      y: Math.floor(i / 4 / width),
      color: `rgb(${pixels[i]} ${pixels[i + 1]} ${pixels[i + 2]})`,
      alpha: pixels[i + 3] / 255,
      delay: (1 - x / width) * sweep + Math.random() * jitter,
      dx: (Math.random() - .5) * 18,
      dy: Math.random() * 28 - 10,
      size: .8 + Math.random() * .9
    })
  }
  return grains
}

export function dissolveSyncText(stage: HTMLElement) {
  if (shouldSkipMotion() || document.hidden) return
  const page = stage.querySelector<HTMLElement>('.popup-sync-page')
  const heading = stage.querySelector<HTMLElement>('.popup-sync-header-copy')
  if (!page || !heading || !page.parentElement || Number(getComputedStyle(page).opacity) < .8) return

  const canvas = document.createElement('canvas')
  const context = canvas.getContext('2d', { willReadFrequently: true })
  if (!context) return
  const grains = sampleText(page, canvas, context)
  if (!grains.length) return
  const { width, height } = canvas
  const scale = Math.min(window.devicePixelRatio, 2)
  canvas.width = Math.ceil(width * scale)
  canvas.height = Math.ceil(height * scale)
  canvas.style.width = `${width}px`
  canvas.style.height = `${height}px`
  context.scale(scale, scale)
  canvas.className = 'popup-sync-dissolve'
  canvas.setAttribute('aria-hidden', 'true')
  page.parentElement.append(canvas)

  // The incoming title is the clock. Reversing or finishing the panel also
  // retires the particles, without a timer racing the next click.
  const reveal = heading.animate([
    { opacity: 0 }, { opacity: 0, offset: .4, easing: 'ease-out' }, { opacity: 1 }
  ], { duration: sweep + jitter + lifetime })
  let frame = 0
  function stop() {
    cancelAnimationFrame(frame)
    reveal.cancel()
    canvas.remove()
    canvas.width = 0
    grains.length = 0
    window.removeEventListener('resize', stop)
    document.removeEventListener('visibilitychange', stop)
  }
  const draw = () => {
    if (shouldSkipMotion() || reveal.playState === 'finished' || reveal.playState === 'idle') return stop()
    const elapsed = Number(reveal.currentTime)
    const opacity = Math.min(1, elapsed / 95)
    context.clearRect(0, 0, width, height)
    for (const grain of grains) {
      const age = Math.max(0, (elapsed - grain.delay) / lifetime)
      if (age >= 1) continue
      const spread = age * (2 - age)
      const size = grain.size * (1 - age * .65)
      context.globalAlpha = grain.alpha * opacity * (1 - age)
      context.fillStyle = grain.color
      context.fillRect(grain.x + grain.dx * spread, grain.y + grain.dy * spread, size, size)
    }
    frame = requestAnimationFrame(draw)
  }
  window.addEventListener('resize', stop)
  document.addEventListener('visibilitychange', stop)
  frame = requestAnimationFrame(draw)
  return stop
}
