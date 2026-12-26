import { useEffect, useState } from 'react'
import { loadInboxSettings, loadInboxState } from '../../shared/inbox.js'
import type { BookmarkRecord, FolderRecord } from '../../shared/types.js'
import { StatusMessage } from '../../ui/base/StatusMessage'
import { ToggleGroup } from '../../ui/base/ToggleGroup'
import { RollingNumber } from '../../ui/motion/RollingNumber'
import { collectPendingInboxBookmarkIds } from '../sections/power-toolbox.js'
import {
  DOMAIN_RULES_SCOPE_DESC_RESERVE,
  DOMAIN_RULES_SCOPE_ITEMS,
  loadDomainRulesScopeSnapshot,
  resolveDomainRulesScopeDescription,
  T12A_SCOPE_GROUP_ARIA,
  type DomainRulesScopeCounts
} from './domain-rules-scope-helpers.js'
import type { LibrarySnapshotState } from './domain-rules-semantics.js'

const SCOPE_DESCRIPTION_ID = 'rules-scope-desc'

/** Keeps the last known counts while the library reloads; a failed read clears them. */
export function useDomainRulesScopeCounts(
  library: LibrarySnapshotState<FolderRecord>,
  inboxRevision: number
): DomainRulesScopeCounts | null {
  const [counts, setCounts] = useState<DomainRulesScopeCounts | null>(null)

  useEffect(() => {
    if (library.status === 'error') setCounts(null)
    // The section's loader only ever supplies full bookmark records.
    const bookmarks = library.bookmarks as BookmarkRecord[] | null
    if (!bookmarks || !library.folders) return
    const extracted = { bookmarks, folders: library.folders }
    let cancelled = false
    void loadDomainRulesScopeSnapshot({
      loadBookmarksSnapshot: async () => ({ extracted }),
      loadInboxState,
      loadInboxSettings,
      collectPendingInboxBookmarkIds
    }).then((snapshot) => {
      if (!cancelled) setCounts(snapshot.counts)
    })
    return () => {
      cancelled = true
    }
  }, [library, inboxRevision])

  return counts
}

export function DomainRulesScopeToggle({ announcement, disabled, onChange, onlyInbox }: {
  announcement: string
  disabled: boolean
  onChange: (onlyInbox: boolean) => void
  onlyInbox: boolean
}) {
  return (
    <>
      <ToggleGroup
        aria-label={T12A_SCOPE_GROUP_ARIA}
        aria-describedby={SCOPE_DESCRIPTION_ID}
        slidingIndicator
        value={onlyInbox ? 'inbox' : 'all'}
        disabled={disabled}
        className="grid h-8 grid-cols-2"
        itemClassName="px-3 text-xs"
        items={DOMAIN_RULES_SCOPE_ITEMS}
        onValueChange={(values) => {
          const nextScope = values[0]
          if (nextScope === 'all' || nextScope === 'inbox') {
            onChange(nextScope === 'inbox')
          }
        }}
      />
      <span className="sr-only" role="status" aria-live="polite" aria-atomic="true" data-rules-scope-live="true">
        {announcement}
      </span>
    </>
  )
}

export function DomainRulesScopeDescription({ counts, onlyInbox }: {
  counts: DomainRulesScopeCounts | null
  onlyInbox: boolean
}) {
  const description = resolveDomainRulesScopeDescription(onlyInbox, counts)
  return (
    <StatusMessage
      id={SCOPE_DESCRIPTION_ID}
      className="m-0 min-w-0 text-xs leading-[1.5] text-ds-text-muted tabular-nums [overflow-wrap:anywhere]"
      reserve={DOMAIN_RULES_SCOPE_DESC_RESERVE}
    >
      {description?.kind === 'count' ? (
        <>
          {description.prefix}
          <RollingNumber text={description.count} />
          {description.suffix}
        </>
      ) : description?.text}
    </StatusMessage>
  )
}
