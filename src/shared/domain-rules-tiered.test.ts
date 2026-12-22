import assert from 'node:assert/strict'
import test from 'node:test'
import {
  areAllRoutingRulesEqual,
  createBookmarkRoutingRule,
  normalizeBookmarkRoutingRules
} from './domain-rules.js'
import { applyAutoRoutingForBookmark } from '../service-worker/auto-routing.js'

test('tiered routing rules support snapshot-only and read-later-only rules without breaking legacy serialization', () => {
  const legacyRule = createBookmarkRoutingRule({
    enabled: true,
    name: 'GitHub',
    field: 'domain',
    operator: 'equals',
    pattern: 'github.com',
    targetFolderPath: '开发/GitHub',
    addTags: ['开源']
  })
  assert.equal('autoCaptureSnapshot' in legacyRule, false)
  assert.equal('autoAddToReadLater' in legacyRule, false)

  const tieredOnlyRule = createBookmarkRoutingRule({
    enabled: true,
    name: '长文留底',
    field: 'url',
    operator: 'contains',
    pattern: '/blog/',
    targetFolderPath: '',
    addTags: [],
    autoCaptureSnapshot: true,
    autoAddToReadLater: true
  })
  assert.equal(tieredOnlyRule.autoCaptureSnapshot, true)
  assert.equal(tieredOnlyRule.autoAddToReadLater, true)

  const normalized = normalizeBookmarkRoutingRules([tieredOnlyRule])
  assert.equal(normalized.length, 1)
  assert.equal(normalized[0].autoCaptureSnapshot, true)
  assert.equal(normalized[0].autoAddToReadLater, true)

  const changed = { ...tieredOnlyRule, autoAddToReadLater: false }
  assert.equal(areAllRoutingRulesEqual([tieredOnlyRule], [changed]), false)
})

test('applyAutoRoutingForBookmark propagates tiered snapshot and read-later flags on match', async () => {
  const rule = createBookmarkRoutingRule({
    id: 'rule-tiered-1',
    enabled: true,
    name: '博客长文留底',
    field: 'url',
    operator: 'contains',
    pattern: '/blog/',
    targetFolderPath: '',
    addTags: [],
    autoCaptureSnapshot: true,
    autoAddToReadLater: true
  })

  const result = await applyAutoRoutingForBookmark(
    {
      id: 'bm-blog-1',
      title: 'Architecture Deep Dive',
      url: 'https://engineering.example.org/blog/local-first',
      parentId: '1'
    },
    {
      loadRules: async () => [rule],
      getTree: async () => [{ id: '0', title: '', children: [{ id: '1', title: '书签栏', children: [] }] }],
      createFolder: async () => { throw new Error('Should not create folder') },
      moveBookmark: async () => { throw new Error('Should not move bookmark') },
      addTagsToBookmark: async () => { throw new Error('Should not add tags') }
    }
  )

  assert.equal(result.applied, true)
  assert.equal(result.ruleId, 'rule-tiered-1')
  assert.equal(result.autoCaptureSnapshot, true)
  assert.equal(result.autoAddToReadLater, true)
})
