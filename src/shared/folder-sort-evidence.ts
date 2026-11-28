import type { BookmarkMoveDelivery } from './bookmarks-api.js'

type Outcome = 'before' | 'after' | 'unknown'
type MoveInfo = { oldParentId: string; parentId: string; oldIndex: number; index: number }

export function startFolderSortStep(folder: string, subject: string, from: number, to: number,
  originals: ReadonlySet<string>, before: readonly string[], after: readonly string[]) {
  let outcome: Outcome | null = null
  let delivery: 'in-flight' | 'rejected' | 'uncertain' | 'acknowledged' = 'in-flight'
  let contestedBeforeProof = false
  let retained = false
  let closed = false
  let ambiguous = false
  let exactSeen = false
  let interveningChange = false
  let revision = 0
  let unsubscribe: (() => void) | undefined
  const touched = new Set<string>()
  const anchors = new Set(before.filter(id => !originals.has(id)))
  const touchedAnchors = new Set<string>()

  function change(id: string) {
    revision++
    interveningChange = true
    if (outcome === null) contestedBeforeProof = true
    if (originals.has(id)) touched.add(id)
    else if (anchors.has(id)) touchedAnchors.add(id)
  }
  function moved(id: string, info: MoveInfo) {
    if (closed || (info.oldParentId !== folder && info.parentId !== folder)) return
    if (id === subject && info.oldParentId === folder && info.parentId === folder && info.oldIndex === from && info.index === to) {
      if (!exactSeen && !interveningChange && (delivery === 'in-flight' || outcome === 'after')) { exactSeen = true; revision++; return }
      if (outcome !== 'before') ambiguous = true
    }
    change(id)
  }
  function created(id: string, node: { parentId?: string }) {
    if (!closed && node.parentId === folder) change(id)
  }
  function removed(id: string, info: { parentId: string }) {
    if (closed) return
    if (id === folder) { revision++; ambiguous = true }
    if (info.parentId === folder) change(id)
  }
  function reordered(id: string, info?: { childIds: string[] }) {
    if (closed || id !== folder) return
    revision++
    interveningChange = true
    if (outcome === null) contestedBeforeProof = true
    const live = info?.childIds
    if (!Array.isArray(live)) { ambiguous = true; return }
    const present = new Set(live)
    const known = outcome === 'after' ? after : before
    const expected = known.filter(key => originals.has(key) && present.has(key))
    const observed = live.filter(key => originals.has(key))
    if (expected.length !== observed.length) { ambiguous = true; return }
    if (expected.some((key, index) => observed[index] !== key)) {
      if (outcome === null) ambiguous = true
      else for (const [index, key] of observed.entries()) if (key !== expected[index]) touched.add(key)
      return
    }
    const gaps = new Map<string, number>()
    let position = 0
    for (const key of known) {
      if (!present.has(key)) continue
      if (originals.has(key)) position++
      else gaps.set(key, position)
    }
    position = 0
    for (const key of live) {
      if (originals.has(key)) position++
      else if (anchors.has(key) && gaps.get(key) !== position) touchedAnchors.add(key)
    }
  }
  return {
    moved, created, removed, reordered,
    deliver(receipt: BookmarkMoveDelivery) {
      if (closed || delivery !== 'in-flight') return
      const node = receipt.kind === 'returned' ? receipt.node : undefined
      if (receipt.kind === 'rejected') {
        delivery = 'rejected'; outcome = 'before'
        if (exactSeen) change(subject)
      }
      else if (node && node.id === subject && node.parentId === folder && node.index === to) {
        delivery = 'acknowledged'; outcome = 'after'
      } else delivery = 'uncertain'
    },
    seal(readback: Outcome, observesReorders: boolean): Outcome {
      if (delivery === 'rejected') return 'before'
      if (delivery === 'acknowledged') return 'after'
      if (outcome === null) outcome = closed || ambiguous || contestedBeforeProof || exactSeen || (readback === 'after' && !observesReorders)
        ? 'unknown' : readback
      return outcome
    },
    get delivery() { return delivery },
    get outcome(): Outcome { return closed || ambiguous ? 'unknown' : outcome ?? 'unknown' },
    get revision() { return revision },
    get changedAnchors(): ReadonlySet<string> { return touchedAnchors },
    originalTouched(live: readonly string[]) { return touched.size > 0 && live.some(id => touched.has(id)) },
    retain(api?: typeof chrome.bookmarks) {
      if (closed || retained) return
      retained = true
      api?.onMoved?.addListener(moved)
      api?.onCreated?.addListener(created)
      api?.onRemoved?.addListener(removed)
      api?.onChildrenReordered?.addListener(reordered)
      unsubscribe = () => {
        api?.onMoved?.removeListener(moved)
        api?.onCreated?.removeListener(created)
        api?.onRemoved?.removeListener(removed)
        api?.onChildrenReordered?.removeListener(reordered)
      }
    },
    release() {
      if (closed) return
      closed = true
      revision++
      unsubscribe?.()
      unsubscribe = undefined
      touched.clear()
      touchedAnchors.clear()
    }
  }
}

export type FolderSortStepEvidence = ReturnType<typeof startFolderSortStep>
