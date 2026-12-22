import assert from 'node:assert/strict'
import test from 'node:test'
import { filterSnippets, type NewtabSnippetItem } from './newtab-snippets-core.js'

function makeSnippet(overrides: Partial<NewtabSnippetItem> & { id: string; title: string; content: string }): NewtabSnippetItem {
  return {
    id: overrides.id,
    title: overrides.title,
    content: overrides.content,
    category: overrides.category ?? 'command',
    pinned: overrides.pinned ?? false,
    copyCount: overrides.copyCount ?? 0,
    createdAt: overrides.createdAt ?? 1000,
    updatedAt: overrides.updatedAt ?? 1000,
    lastCopiedAt: overrides.lastCopiedAt ?? null
  }
}

test('filterSnippets supports diacritics, quoted phrases, negation, acronyms, category keywords, and relevance ranking', () => {
  const items: NewtabSnippetItem[] = [
    makeSnippet({ id: 's1', title: 'Deploy notes', content: 'run git rebase main before deploy', category: 'other' }),
    makeSnippet({ id: 's2', title: 'Git Interactive Rebase', content: 'git rebase -i HEAD~5', category: 'command' }),
    makeSnippet({ id: 's3', title: 'Café Review Prompt', content: 'Summarize tasting notes in Chinese', category: 'prompt' }),
    makeSnippet({ id: 's4', title: 'Release Checklist Template', content: 'tag release draft', category: 'template' })
  ]

  // Relevance ranking: title match beats content-only match
  assert.deepEqual(
    filterSnippets(items, 'all', 'git').map((item) => item.id),
    ['s2', 's1']
  )
  // Quoted exact phrase + exclusion
  assert.deepEqual(
    filterSnippets(items, 'all', '"git rebase" -deploy').map((item) => item.id),
    ['s2']
  )
  // Acronym match ("gir" -> Git Interactive Rebase, "rct" -> Release Checklist Template)
  assert.deepEqual(
    filterSnippets(items, 'all', 'gir').map((item) => item.id),
    ['s2']
  )
  assert.deepEqual(
    filterSnippets(items, 'all', 'rct').map((item) => item.id),
    ['s4']
  )
  // Diacritic folding + English category keyword
  assert.deepEqual(
    filterSnippets(items, 'all', 'cafe prompt').map((item) => item.id),
    ['s3']
  )
  // Category filter still applies strictly
  assert.deepEqual(
    filterSnippets(items, 'command', 'git').map((item) => item.id),
    ['s2']
  )
})
