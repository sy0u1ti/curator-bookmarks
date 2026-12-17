import { useEffect, useLayoutEffect, useRef, useState, type RefCallback } from 'react'
import { shouldSkipMotion } from '../../shared/motion'
import { CONTINUITY_EASE_REORDER, CONTINUITY_EASE_SETTLE, readBoxRect, revealSearchResult, type BoxRect } from './continuity'
import { reconcileListExit, type ListExitEntry } from './list-exit-state'

export type { ListExitEntry } from './list-exit-state'

export type MountedListEntry<T> = ListExitEntry<T> & { ref: RefCallback<HTMLDivElement> }
type ExitWork<T> = { entry: ListExitEntry<T>; cancel: () => void }

/** Data changes immediately; the same inert DOM row finishes its current exit. */
export function useListExit<T>(
  items: readonly T[],
  getKey: (item: T) => string,
  scope?: string
): Array<MountedListEntry<T>> {
  const current = items.map(item => ({ item, key: getKey(item), exiting: false }))
  const [state, setState] = useState(() => ({ input: current, entries: current, scope }))
  const nodes = useRef(new Map<string, HTMLDivElement>())
  const callbacks = useRef(new Map<string, RefCallback<HTMLDivElement>>())
  const work = useRef(new Map<string, ExitWork<T>>())
  const layout = useRef(new Map<string, { rect: BoxRect }>())
  const layoutScope = useRef(scope)
  const previousInput = useRef(state.input)
  const resizeGuard = useRef(0)
  const widthRef = useRef(typeof window !== 'undefined' ? window.innerWidth : 0)
  const retain = !shouldSkipMotion()
  const changed = state.input.length !== current.length ||
    state.input.some((entry, index) => entry.key !== current[index].key || entry.item !== current[index].item)

  if (changed || state.scope !== scope || (!retain && state.entries.some(entry => entry.exiting))) {
    setState({ input: current, entries: reconcileListExit(state.entries, current, retain && state.scope === scope), scope })
  }

  useLayoutEffect(() => {
    const keys = new Set(state.entries.map(entry => entry.key))
    const exits = new Set(state.entries.filter(entry => entry.exiting))
    for (const [key, task] of work.current) {
      if (exits.has(task.entry)) continue
      task.cancel()
      work.current.delete(key)
    }
    for (const key of callbacks.current.keys()) {
      if (!keys.has(key)) callbacks.current.delete(key)
    }
    for (const entry of exits) {
      if (work.current.has(entry.key)) continue
      let canceled = false
      let frame = 0
      const finish = () => {
        if (canceled) return
        work.current.delete(entry.key)
        setState(state => state.entries.includes(entry)
          ? { ...state, entries: state.entries.filter(item => item !== entry) }
          : state)
      }
      work.current.set(entry.key, { entry, cancel: () => { canceled = true; cancelAnimationFrame(frame) } })
      const node = nodes.current.get(entry.key)
      const wait = () => {
        if (canceled) return
        const animations = node?.getAnimations().filter(animation =>
          animation.effect?.getTiming().iterations !== Infinity && animation.playState !== 'finished'
        ) ?? []
        if (!animations.length || shouldSkipMotion()) { finish(); return }
        Promise.all(animations.map(animation => animation.finished)).then(finish, () => {
          // Preference changes and retargets can cancel a transition. Recheck
          // its replacement instead of running a stale completion timer.
          if (!canceled) frame = requestAnimationFrame(wait)
        })
      }
      wait()
    }
  }, [state.entries])

  useEffect(() => {
    if (typeof window === 'undefined') return
    // A responsive breakpoint or window resize is not a transition.
    const onResize = () => {
      resizeGuard.current = performance.now() + 220
      widthRef.current = window.innerWidth
    }
    window.addEventListener('resize', onResize, { passive: true })
    return () => window.removeEventListener('resize', onResize)
  }, [])

  // Rows keep their identity: survivors glide from their old anchor to the new
  // one, rows that arrive after the first paint fade in once the move is mostly
  // done, and a row whose box changes shape is handed over without stretching.
  useLayoutEffect(() => {
    const now = performance.now()
    if (typeof window !== 'undefined' && window.innerWidth !== widthRef.current) {
      widthRef.current = window.innerWidth
      resizeGuard.current = now + 220
    }
    const next = new Map<string, { rect: BoxRect }>()
    for (const entry of state.entries) {
      if (entry.exiting) continue
      const node = nodes.current.get(entry.key)
      const rect = node ? readBoxRect(node) : null
      if (rect) next.set(entry.key, { rect })
    }
    const previous = layout.current
    layout.current = next
    // Removing a finished exit only changes the mounted rows. Their CSS grid
    // has already closed the gap, so replaying the old positions would jump back.
    const inputChanged = previousInput.current !== state.input
    previousInput.current = state.input
    if (!inputChanged) return
    const scopeChanged = layoutScope.current !== state.scope
    layoutScope.current = state.scope
    // A new filter has its own positions. Only fresh matches need a reveal.
    if (scopeChanged) {
      const cancelReveals: Array<() => void> = []
      for (const key of next.keys()) {
        if (previous.has(key)) continue
        const cancel = revealSearchResult(nodes.current.get(key) ?? null)
        if (cancel) cancelReveals.push(cancel)
      }
      return () => {
        for (const cancel of cancelReveals) cancel()
      }
    }
    if (!previous.size || now < resizeGuard.current || shouldSkipMotion()) return

    const keyboard = typeof document !== 'undefined' && document.documentElement.dataset.motionInput === 'keyboard'
    const duration = keyboard ? 140 : 220
    for (const [key, entry] of next) {
      const node = nodes.current.get(key)
      if (!node) continue
      const before = previous.get(key)
      if (!before) {
        node.animate(
          [{ opacity: 0 }, { opacity: 1 }],
          {
            duration: Math.round(duration * 0.55),
            delay: Math.round(duration * 0.45),
            easing: CONTINUITY_EASE_SETTLE,
            fill: 'backwards'
          }
        )
        continue
      }
      const dx = before.rect.left - entry.rect.left
      const dy = before.rect.top - entry.rect.top
      if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) continue
      const sizeChanged =
        Math.abs(before.rect.width - entry.rect.width) > 8 ||
        Math.abs(before.rect.height - entry.rect.height) > 8
      if (sizeChanged) continue
      node.animate(
        [
          { transform: `translate3d(${dx.toFixed(2)}px, ${dy.toFixed(2)}px, 0)` },
          { transform: 'translate3d(0, 0, 0)' }
        ],
        { duration, easing: CONTINUITY_EASE_REORDER }
      )
    }
  }, [state.entries, state.input, state.scope])

  useEffect(() => () => {
    for (const task of work.current.values()) task.cancel()
    work.current.clear()
  }, [])

  return state.entries.map(entry => {
    let ref = callbacks.current.get(entry.key)
    if (!ref) {
      ref = node => {
        if (node) nodes.current.set(entry.key, node)
        else nodes.current.delete(entry.key)
      }
      callbacks.current.set(entry.key, ref)
    }
    return { ...entry, ref }
  })
}
