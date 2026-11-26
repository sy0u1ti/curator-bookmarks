import assert from 'node:assert/strict'
import test from 'node:test'
import {
  addCustomNewtabQuote,
  createDefaultNewtabQuoteState,
  CURATED_NEWTAB_QUOTES,
  MAX_CUSTOM_NEWTAB_QUOTES,
  normalizeNewtabQuoteState,
  pickNextShuffledQuote,
  removeCustomNewtabQuote,
  resolveActiveNewtabQuote,
  setNewtabQuoteCategory,
  togglePinNewtabQuote
} from './newtab-quote.js'

test('resolveActiveNewtabQuote deterministically picks daily quote and respects pinning', () => {
  const state = createDefaultNewtabQuoteState(100)
  const dayOne = new Date(2026, 10, 24, 9, 0, 0)
  const first = resolveActiveNewtabQuote(state, dayOne)
  const second = resolveActiveNewtabQuote(state, dayOne)
  assert.equal(first.quote.id, second.quote.id)
  assert.equal(first.isPinned, false)

  const pinned = togglePinNewtabQuote(state, CURATED_NEWTAB_QUOTES[2].id, 200)
  const resolvedPinned = resolveActiveNewtabQuote(pinned, new Date(2026, 11, 1))
  assert.equal(resolvedPinned.isPinned, true)
  assert.equal(resolvedPinned.quote.id, CURATED_NEWTAB_QUOTES[2].id)

  const unpinned = togglePinNewtabQuote(pinned, CURATED_NEWTAB_QUOTES[2].id, 300)
  assert.equal(unpinned.pinnedQuoteId, null)
})

test('pickNextShuffledQuote avoids repeating current quote and clears pin', () => {
  const state = togglePinNewtabQuote(createDefaultNewtabQuoteState(100), CURATED_NEWTAB_QUOTES[0].id, 100)
  const next = pickNextShuffledQuote(state, CURATED_NEWTAB_QUOTES[0].id, 200, 0)
  assert.equal(next.pinnedQuoteId, null)
  assert.notEqual(next.manualQuoteId, CURATED_NEWTAB_QUOTES[0].id)
})

test('custom quote add/remove/normalize respects limits and cleans control chars', () => {
  let state = createDefaultNewtabQuoteState(100)
  const emptyResult = addCustomNewtabQuote(state, { text: '   \u200B  ' }, 100)
  assert.equal(emptyResult.ok, false)

  const added = addCustomNewtabQuote(state, { text: '保持热爱\u0000，奔赴山海', author: '自己' }, 100)
  assert.equal(added.ok, true)
  if (!added.ok) return
  assert.equal(added.record.text, '保持热爱 ，奔赴山海')
  assert.equal(added.state.pinnedQuoteId, added.record.id)
  state = added.state

  const removed = removeCustomNewtabQuote(state, added.record.id, 500)
  assert.equal(removed.customQuotes.length, 0)
  assert.equal(removed.pinnedQuoteId, null)
  assert.equal(removed.manualQuoteId, null)

  let capped = createDefaultNewtabQuoteState(1)
  for (let index = 0; index < MAX_CUSTOM_NEWTAB_QUOTES; index += 1) {
    const res = addCustomNewtabQuote(capped, { text: `Quote ${index}` }, 10 + index)
    assert.equal(res.ok, true)
    if (res.ok) capped = res.state
  }
  const overflow = addCustomNewtabQuote(capped, { text: 'One too many' }, 999)
  assert.equal(overflow.ok, false)
  assert.equal(normalizeNewtabQuoteState(capped).customQuotes.length, MAX_CUSTOM_NEWTAB_QUOTES)
})

test('setNewtabQuoteCategory switches pool and resets stale pin/manual selection', () => {
  const initial = togglePinNewtabQuote(createDefaultNewtabQuoteState(10), 'focus-01', 20)
  const switched = setNewtabQuoteCategory(initial, 'calm', 30)
  assert.equal(switched.category, 'calm')
  assert.equal(switched.pinnedQuoteId, null)
  const active = resolveActiveNewtabQuote(switched, new Date(2026, 10, 24))
  assert.equal(active.quote.category, 'calm')
})

test('pickNextShuffledQuote only overrides the current day and resumes daily rotation tomorrow', () => {
  const today = new Date(2026, 10, 24, 10, 0, 0)
  const tomorrow = new Date(2026, 10, 25, 10, 0, 0)
  const base = createDefaultNewtabQuoteState(10)
  const todayDaily = resolveActiveNewtabQuote(base, today)
  const tomorrowDaily = resolveActiveNewtabQuote(base, tomorrow)

  const shuffled = pickNextShuffledQuote(base, todayDaily.quote.id, today.getTime(), 0.25)
  assert.equal(shuffled.manualDateKey, '2026-11-24')
  assert.equal(resolveActiveNewtabQuote(shuffled, today).quote.id, shuffled.manualQuoteId)
  assert.equal(resolveActiveNewtabQuote(shuffled, tomorrow).quote.id, tomorrowDaily.quote.id)
})

test('adding a custom quote and then unpinning it restores daily rotation cleanly', () => {
  const dayOne = new Date(2026, 10, 24, 9, 0, 0)
  const base = createDefaultNewtabQuoteState(10)
  const added = addCustomNewtabQuote(base, { text: '保持节奏，持续精进', author: '自己' }, dayOne.getTime())
  assert.equal(added.ok, true)
  if (!added.ok) return

  assert.equal(added.state.pinnedQuoteId, added.record.id)
  assert.equal(added.state.manualQuoteId, null)
  assert.equal(added.state.manualDateKey, null)
  assert.equal(resolveActiveNewtabQuote(added.state, dayOne).quote.id, added.record.id)

  const unpinned = togglePinNewtabQuote(added.state, added.record.id, dayOne.getTime() + 1000)
  assert.equal(unpinned.pinnedQuoteId, null)
  assert.equal(unpinned.manualQuoteId, null)
  assert.equal(unpinned.manualDateKey, null)
  assert.equal(resolveActiveNewtabQuote(unpinned, dayOne).isPinned, false)
})
