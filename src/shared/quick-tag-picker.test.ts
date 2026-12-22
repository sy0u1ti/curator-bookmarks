import assert from 'node:assert/strict'
import test from 'node:test'
import {
  collectQuickTagOptions,
  collectTagInputCandidates,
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

test('collectTagInputCandidates searches full tag library, excludes added chips, and offers creation', () => {
  const records: Record<string, BookmarkTagRecord> = {
    b0: makeRecord('b0', ['设计'], ['前端'])
  }
  for (let i = 1; i <= 30; i++) {
    records[`b${i}`] = makeRecord(`b${i}`, [`分类${i}`])
  }
  records.b31 = makeRecord('b31', ['设计资源', '设计系统'])
  const index: BookmarkTagIndex = { version: 1, updatedAt: 1, records }

  const partial = collectTagInputCandidates(index, records.b0, ['设计'], '设计')
  assert.deepEqual(partial.candidates.map((item) => item.tag), ['设计系统', '设计资源'])
  assert.equal(partial.alreadyAddedTag, '设计')
  assert.equal(partial.createCandidate, null)
  assert.equal(partial.limitReached, false)

  const tailTag = collectTagInputCandidates(index, records.b0, ['设计'], '分类29')
  assert.deepEqual(tailTag.candidates.map((item) => item.tag), ['分类29'])
  assert.equal(tailTag.createCandidate, null)

  const withCreate = collectTagInputCandidates(index, records.b0, ['设计'], '#设')
  assert.deepEqual(withCreate.candidates.map((item) => item.tag), ['设计系统', '设计资源'])
  assert.equal(withCreate.createCandidate?.canCreate, true)
  assert.equal(withCreate.createCandidate?.tag, '设')

  const brandNew = collectTagInputCandidates(index, records.b0, ['设计'], 'Rust')
  assert.deepEqual(brandNew.candidates, [])
  assert.equal(brandNew.createCandidate?.canCreate, true)
  assert.equal(brandNew.createCandidate?.tag, 'Rust')

  const twelve = Array.from({ length: 12 }, (_, idx) => `T${idx + 1}`)
  const capped = collectTagInputCandidates(index, records.b0, twelve, '新标签')
  assert.equal(capped.limitReached, true)
  assert.equal(capped.createCandidate?.canCreate, false)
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

test('collectQuickTagOptions matches Chinese pinyin, Latin diacritics, and multi-word initials', () => {
  const index: BookmarkTagIndex = {
    version: 1,
    updatedAt: 1,
    records: {
      b1: makeRecord('b1', ['前端开发', '设计系统', 'café', 'Design System'])
    }
  }

  assert.deepEqual(
    collectQuickTagOptions(index, index.records.b1, [], 'sjxt').map((o) => o.tag),
    ['设计系统']
  )
  assert.deepEqual(
    collectQuickTagOptions(index, index.records.b1, [], 'qianduan').map((o) => o.tag),
    ['前端开发']
  )
  assert.deepEqual(
    collectQuickTagOptions(index, index.records.b1, [], 'cafe').map((o) => o.tag),
    ['café']
  )
  assert.deepEqual(
    collectQuickTagOptions(index, index.records.b1, [], 'ds').map((o) => o.tag),
    ['Design System']
  )
})
