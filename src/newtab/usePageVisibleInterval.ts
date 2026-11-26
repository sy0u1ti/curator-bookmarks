import { useEffect, useRef } from 'react'

export interface UsePageVisibleIntervalOptions {
  enabled?: boolean
  runOnVisible?: boolean
}

export function usePageVisibleInterval(
  callback: () => void,
  intervalMs: number | null,
  options: UsePageVisibleIntervalOptions = {}
): void {
  const { enabled = true, runOnVisible = true } = options
  const callbackRef = useRef(callback)
  callbackRef.current = callback

  useEffect(() => {
    if (!enabled || intervalMs === null || intervalMs <= 0) {
      return
    }

    let timerId: number | null = null

    const clearTimer = () => {
      if (timerId !== null) {
        window.clearInterval(timerId)
        timerId = null
      }
    }

    const startTimer = () => {
      clearTimer()
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        return
      }
      timerId = window.setInterval(() => {
        callbackRef.current()
      }, intervalMs)
    }

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        clearTimer()
        return
      }
      if (runOnVisible) {
        callbackRef.current()
      }
      startTimer()
    }

    startTimer()
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibilityChange)
    }

    return () => {
      clearTimer()
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibilityChange)
      }
    }
  }, [enabled, intervalMs, runOnVisible])
}
