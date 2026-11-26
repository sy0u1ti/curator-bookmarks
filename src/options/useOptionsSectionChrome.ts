import { useCallback, useEffect, useState } from 'react'
import { SECTION_META } from './shared-options/constants.js'
import {
  navigateToOptionsSectionHash,
  readOptionsSectionAnchor,
  readOptionsSectionKey,
  subscribeToOptionsSectionChanges,
  type OptionsSectionNavigationOptions,
  type OptionsSectionKey
} from './options-section-store.js'

export function useOptionsSectionChrome({
  onSectionChange
}: {
  onSectionChange?: () => void
} = {}): {
  sectionKey: OptionsSectionKey
  sectionAnchor: string
  sectionRevision: number
  shouldRevealTarget: boolean
  navigateToSectionHash: (hash: string, options?: OptionsSectionNavigationOptions) => void
} {
  const [sectionState, setSectionState] = useState(() => ({
    sectionKey: readOptionsSectionKey(),
    sectionAnchor: readOptionsSectionAnchor(),
    sectionRevision: 0,
    revealTarget: true
  }))
  useEffect(() => {
    const syncSection = (revealTarget: boolean) => {
      setSectionState((current) => ({
        sectionKey: readOptionsSectionKey(),
        sectionAnchor: readOptionsSectionAnchor(),
        sectionRevision: current.sectionRevision + 1,
        revealTarget
      }))
      onSectionChange?.()
    }
    const syncHistorySection = () => syncSection(false)
    const syncStoreSection = ({ revealTarget }: { revealTarget: boolean }) => syncSection(revealTarget)

    window.addEventListener('hashchange', syncHistorySection)
    window.addEventListener('popstate', syncHistorySection)
    const unsubscribeFromSectionChanges = subscribeToOptionsSectionChanges(syncStoreSection)
    return () => {
      window.removeEventListener('hashchange', syncHistorySection)
      window.removeEventListener('popstate', syncHistorySection)
      unsubscribeFromSectionChanges()
    }
  }, [onSectionChange])

  useEffect(() => {
    document.title = `${SECTION_META[sectionState.sectionKey].title} - Curator`
  }, [sectionState.sectionKey])

  const navigateToSectionHash = useCallback((hash: string, options?: OptionsSectionNavigationOptions) => {
    navigateToOptionsSectionHash(hash, options)
  }, [])

  return {
    sectionKey: sectionState.sectionKey,
    sectionAnchor: sectionState.sectionAnchor,
    sectionRevision: sectionState.sectionRevision,
    shouldRevealTarget: sectionState.revealTarget,
    navigateToSectionHash
  }
}
