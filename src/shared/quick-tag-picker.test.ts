import assert from 'node:assert/strict'
import test from 'node:test'
import {
  collectQuickTagOptions,
  formatTagSearchToken,
  isTagFilterActiveInQuery,
  resolveQuickTagCreateCandidate,
  toggleQuickTagValue,
  toggleTagSearchFilterQuery
} from './quick-tag-picker.js'
import type { BookmarkTagIndex, BookmarkTagRecord } from './bookmark-tags.js'

function makeRecord(id: string, manualTags: string[] = [], tags: string[] = []): BookmarkTagRecord {
  return {
    schemaVersion: 1,
    bookmarkId: id,
    url: `https://example.test/${id}`,
    normalizedUrl: `https://example.test/${id}`,
    duplicateKey: `example.test/${id}`,
    title: `Title ${id}`,
    path: '书签栏',
    summary: '',
    contentType: '',
    topics: [],
    tags,
    manualTags: manualTags.length ? manualTags : undefined,
    aliases: [],
    confidence: 0.9,
    source: 'manual',
    model: '',
    extraction: { status: 'ok', source: 'manual', warnings: [] },
    generatedAt: 1,
    updatedAt: 1
  }
}

test('collectQuickTagOptions sorts checked first, then AI suggestions, then library frequency and query prefix', () => {
  const index: BookmarkTagIndex = {
    version: 1,
    updatedAt: 1,
    records: {
      b1: makeRecord('b1', ['React'], ['前端']),
      b2: makeRecord('b2', ['设计', '工具']),
      b3: makeRecord('b3', ['设计'])
    }
  }
  const options = collectQuickTagOptions(index, index.records.b1, ['React'], '')
  assert.deepEqual(
    options.map((o) => [o.tag, o.checked, o.aiSuggested]),
    [
      ['React', true, false],
      ['前端', false, true],
      ['设计', false, false],
      ['工具', false, false]
    ]
  )

  const filtered = collectQuickTagOptions(index, index.records.b1, ['React'], '#re')
  assert.deepEqual(filtered.map((o) => o.tag), ['React'])
})

test('resolveQuickTagCreateCandidate enforces 24-char limit, 12-tag limit, and stopword guard', () => {
  const existing = [{ tag: 'React', checked: true, aiSuggested: false, count: 2 }]
  assert.equal(resolveQuickTagCreateCandidate('react', existing, ['React']), null)
  assert.equal(resolveQuickTagCreateCandidate('#React', existing, ['React']), null)

  const tooLong = resolveQuickTagCreateCandidate('a'.repeat(25), existing, ['React'])
  assert.equal(tooLong?.canCreate, false)
  assert.match(tooLong?.error || '', /24/)

  const generic = resolveQuickTagCreateCandidate('网页', existing, ['React'])
  assert.equal(generic?.canCreate, false)

  const twelve = Array.from({ length: 12 }, (_, idx) => `标签${idx + 1}`)
  const atLimit = resolveQuickTagCreateCandidate('新标签', existing, twelve)
  assert.equal(atLimit?.canCreate, false)
  assert.match(atLimit?.error || '', /12/)

  const valid = resolveQuickTagCreateCandidate('#架构设计', existing, ['React'])
  assert.equal(valid?.canCreate, true)
  assert.equal(valid?.tag, '架构设计')
})

test('toggleQuickTagValue toggles tags cleanly and enforces 12-tag cap', () => {
  const added = toggleQuickTagValue(['React'], '性能')
  assert.equal(added.ok, true)
  if (added.ok) assert.deepEqual(added.nextTags, ['React', '性能'])

  const removed = toggleQuickTagValue(['React', '性能'], 'react')
  assert.equal(removed.ok, true)
  if (removed.ok) assert.deepEqual(removed.nextTags, ['性能'])

  const twelve = Array.from({ length: 12 }, (_, idx) => `T${idx + 1}`)
  const overCap = toggleQuickTagValue(twelve, 'T13')
  assert.equal(overCap.ok, false)
})

test('toggleTagSearchFilterQuery quotes whitespace tags and ignores negated -tag:', () => {
  assert.equal(formatTagSearchToken('design system'), 'tag:"design system"')
  assert.equal(isTagFilterActiveInQuery('-tag:react site:github.com', 'react'), false)

  const on = toggleTagSearchFilterQuery('site:github.com -tag:react', 'react')
  assert.equal(on.active, true)
  assert.equal(on.nextQuery, 'site:github.com -tag:react tag:react')
  assert.equal(isTagFilterActiveInQuery(on.nextQuery, 'react'), true)

  const off = toggleTagSearchFilterQuery(on.nextQuery, 'React')
  assert.equal(off.active, false)
  assert.equal(off.nextQuery, 'site:github.com -tag:react')

  const quotedOn = toggleTagSearchFilterQuery('docs', 'design system')
  assert.equal(quotedOn.nextQuery, 'docs tag:"design system"')
  const quotedOff = toggleTagSearchFilterQuery(quotedOn.nextQuery, 'design system')
  assert.equal(quotedOff.nextQuery, 'docs')
})
