import { useEffect, useState } from 'react'

/**
 * Delays displaying loading skeletons for fast local reads (< delayMs) so
 * instant IndexedDB / chrome.storage loads never flash placeholder bars.
 * Clears immediately when loading finishes so real content is never stalled.
 */
export function useDelayedLoading(loading: boolean, delayMs = 180): boolean {
  const [visible, setVisible] = useState(delayMs <= 0 && loading)

  useEffect(() => {
    if (!loading) {
      setVisible(false)
      return
    }
    if (delayMs <= 0) {
      setVisible(true)
      return
    }
    const timer = window.setTimeout(() => {
      setVisible(true)
    }, delayMs)
    return () => {
      window.clearTimeout(timer)
    }
  }, [loading, delayMs])

  return loading && visible
}
