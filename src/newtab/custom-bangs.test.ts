import test from 'node:test'
import assert from 'node:assert/strict'
import {
  normalizeCustomSearchBangRecords,
  toNewtabSearchBangs
} from './custom-bangs.js'
import { resolveNewtabInstantSearch } from './search-instant.js'

test('normalizeCustomSearchBangRecords validates URLs, deduplicates keys, and appends {q}', () => {
  const records = normalizeCustomSearchBangRecords([
    { key: '!Docs', label: '内部文档', urlTemplate: 'https://docs.example.com/search?text={q}' },
    { key: 'docs', label: '重复键', urlTemplate: 'https://dup.example.com/?q={q}' },
    { key: 'jira', label: 'Jira', urlTemplate: 'https://jira.example.com/browse' },
    { key: 'bad', label: 'XSS', urlTemplate: 'javascript:alert(1)' },
    { key: 'invalid key!', label: 'Bad Key', urlTemplate: 'https://example.com/?q={q}' }
  ])

  assert.equal(records.length, 2)
  assert.equal(records[0]?.key, 'docs')
  assert.equal(records[0]?.urlTemplate, 'https://docs.example.com/search?text={q}')
  assert.equal(records[1]?.key, 'jira')
  assert.equal(records[1]?.urlTemplate, 'https://jira.example.com/browse?q={q}')
})

test('resolveNewtabInstantSearch integrates custom bangs and overrides built-in keys cleanly', () => {
  const customBangs = toNewtabSearchBangs([
    { key: 'docs', label: '团队文档', urlTemplate: 'https://docs.example.com/search?q={q}' },
    { key: 'gh', label: '内网 Git', urlTemplate: 'https://git.internal.local/search?q={q}' }
  ])

  const customMatch = resolveNewtabInstantSearch('!docs release notes', customBangs)
  assert.equal(customMatch.length, 1)
  assert.equal(customMatch[0]?.kind, 'bang')
  if (customMatch[0]?.kind === 'bang') {
    assert.equal(customMatch[0].url, 'https://docs.example.com/search?q=release%20notes')
    assert.equal(customMatch[0].title, '在 团队文档 搜索 “release notes”')
  }

  const overrideMatch = resolveNewtabInstantSearch('!gh curator', customBangs)
  assert.equal(overrideMatch.length, 1)
  if (overrideMatch[0]?.kind === 'bang') {
    assert.equal(overrideMatch[0].url, 'https://git.internal.local/search?q=curator')
  }
})
