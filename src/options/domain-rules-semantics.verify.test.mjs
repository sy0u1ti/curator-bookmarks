import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import esbuild from 'esbuild'

const REPO_ROOT = process.cwd()

async function importTsModuleInMemory(relativePath) {
  const entryPoint = path.resolve(REPO_ROOT, relativePath)
  const built = await esbuild.build({
    entryPoints: [entryPoint],
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node20',
    write: false
  })
  const output = built.outputFiles[0]
  assert.ok(output && typeof output.text === 'string', `Expected in-memory bundle for ${relativePath}`)
  const dataUrl = `data:text/javascript;base64,${Buffer.from(output.text, 'utf8').toString('base64')}`
  return import(dataUrl)
}

function makeRule(overrides = {}) {
  return {
    id: overrides.id ?? 'r-1',
    enabled: overrides.enabled ?? true,
    name: overrides.name ?? '测试规则',
    field: overrides.field ?? 'domain',
    operator: overrides.operator ?? 'contains',
    pattern: overrides.pattern ?? 'github.com',
    targetFolderPath: overrides.targetFolderPath ?? '开发',
    addTags: overrides.addTags ?? [],
    createdAt: overrides.createdAt ?? 1700000000000
  }
}

function makeBookmark(id, url, title = `Bookmark ${id}`, domain) {
  return { id, url, title, ...(domain ? { domain } : {}) }
}

function createDeferred() {
  let resolve
  let reject
  const promise = new Promise((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

test('T12b copy constants match all 36 approved verbatim Chinese strings in docs/.dispatch-copy/T12b.md', async () => {
  const copy = await importTsModuleInMemory('src/options/components/domain-rules-copy.ts')
  const semantics = await importTsModuleInMemory('src/options/components/domain-rules-semantics.ts')

  const expectedCopy = {
    T12B_PLACEHOLDER_DOMAIN: '例如 github.com',
    T12B_PLACEHOLDER_URL: '例如 /docs/ 或 */blog/*',
    T12B_PLACEHOLDER_TITLE: '例如 教程',
    T12B_SEMANTIC_DOMAIN_CONTAINS:
      '按域名边界匹配：如填 github.com 会命中自身及 docs.github.com 等子域名，不会误匹配 mygithub.com；粘贴完整网址会自动提取域名。',
    T12B_SEMANTIC_DOMAIN_EQUALS: '仅精确匹配该主域名（自动忽略 www.），不包含其他子域名。',
    T12B_SEMANTIC_DOMAIN_STARTS_WITH:
      '按点号分段匹配开头：如填 docs 会命中 docs.github.com，不会误匹配 docsite.com。',
    T12B_SEMANTIC_DOMAIN_ENDS_WITH:
      '按域名边界匹配结尾：如填 github.com 会命中自身及各级子域名，不会误匹配 fakegithub.com。',
    T12B_SEMANTIC_URL:
      '匹配完整网址中的路径或参数片段（不区分大小写，支持 * 通配符），例如 /docs/ 或 */blog/*。',
    T12B_SEMANTIC_TITLE:
      '匹配书签标题中的关键词（不区分大小写，支持 * 通配符），例如 教程 或 周报。',
    T12B_PRIORITY_RULE_HINT:
      '规则按从上到下的优先级顺序匹配，每条书签仅套用第一条命中的已启用规则；可上移或下移调整优先级。',
    T12B_REORDER_HINT: '通过规则右侧的上移、下移按钮调整顺序，排在前面的规则优先命中。',
    T12B_REORDER_MOVED_LIVE: '已将规则「{ruleName}」移至第 {position} 位。',
    T12B_SHADOWED_BADGE: '被前序规则遮蔽',
    T12B_SHADOWED_PARTIAL_BADGE: '部分被遮蔽（{count}）',
    T12B_SHADOWED_FULL_BADGE: '已全部被遮蔽',
    T12B_SHADOWED_ITEM_REASON: '将被优先级更高的规则「{ruleName}」优先命中，本条规则不会对此书签生效。',
    T12B_SHADOWED_RULE_TOOLTIP:
      '全库匹配中有 {count} 条符合本规则的书签会被更靠前的规则「{ruleName}」优先命中；如需让本规则生效，请将其上移。',
    T12B_SHADOWED_FULL_HINT:
      '符合本规则的 {count} 条书签均会被更靠前的规则「{ruleName}」优先命中，可将本规则上移以提高优先级。',
    T12B_LIVE_PREVIEW_TITLE: '全库实时匹配预览',
    T12B_LIVE_PREVIEW_ARIA: '当前规则的全库实时匹配预览',
    T12B_LIVE_PREVIEW_LOADING: '正在匹配书签库…',
    T12B_LIVE_PREVIEW_EMPTY_PATTERN: '输入匹配内容后，将实时预览书签库中的命中情况。',
    T12B_LIVE_PREVIEW_SUMMARY_HITS: '预计生效 {hitCount} 条书签（共扫描 {scannedCount} 条）。',
    T12B_LIVE_PREVIEW_SUMMARY_WITH_SHADOWED:
      '预计生效 {hitCount} 条，另有 {shadowedCount} 条会被前序规则遮蔽（共匹配 {totalCount} 条）。',
    T12B_LIVE_PREVIEW_SUMMARY_ALL_SHADOWED:
      '匹配到 {shadowedCount} 条书签，但均会被前序规则遮蔽；保存后需上移本规则才会生效。',
    T12B_LIVE_PREVIEW_SUMMARY_NONE:
      '当前书签库中暂无匹配此条件的书签，保存后仍会对新收藏书签生效。',
    T12B_LIVE_PREVIEW_TRUNCATED: '仅展示前 {shownCount} 条示例，共匹配 {totalCount} 条。',
    T12B_LIVE_PREVIEW_KEYBOARD_HINT:
      '按 Enter 保存规则，按 Esc 取消编辑；修改条件时会自动更新下方预览。',
    T12B_INVALID_DOMAIN_PATTERN:
      '请输入有效的域名或完整网址（例如 github.com），不能包含账号密码或无效端口。',
    T12B_LIVE_PREVIEW_LOAD_ERROR:
      '暂时无法读取书签库，未能生成实时匹配预览；请稍后重试或刷新页面。',
    T12B_SHADOWED_RULE_TOOLTIP_MULTI:
      '全库匹配中有 {count} 条符合本规则的书签会被多条更靠前的规则优先命中（{breakdown}）；如需让本规则生效，请将其上移。',
    T12B_SHADOWED_FULL_HINT_MULTI:
      '符合本规则的 {count} 条书签均会被多条更靠前的规则优先命中（{breakdown}），可将本规则上移以提高优先级。',
    T12B_LIVE_PREVIEW_DISABLED_HITS:
      '当前规则已停用，保存后不会生效；启用后预计可生效 {hitCount} 条书签（共扫描 {scannedCount} 条）。',
    T12B_LIVE_PREVIEW_DISABLED_WITH_SHADOWED:
      '当前规则已停用，保存后不会生效；启用后预计可生效 {hitCount} 条，另有 {shadowedCount} 条会被前序规则遮蔽（共匹配 {totalCount} 条）。',
    T12B_LIVE_PREVIEW_DISABLED_ALL_SHADOWED:
      '当前规则已停用，保存后不会生效；匹配到的 {shadowedCount} 条书签也均会被前序规则遮蔽，需启用并上移本规则后才会生效。',
    T12B_LIVE_PREVIEW_DISABLED_NONE:
      '当前规则已停用，保存后不会生效；当前书签库中暂无匹配此条件的书签，启用后才会对新收藏书签生效。'
  }

  assert.equal(Object.keys(expectedCopy).length, 36)
  assert.deepEqual(Object.keys(copy).sort(), Object.keys(expectedCopy).sort())
  for (const [key, value] of Object.entries(expectedCopy)) {
    assert.equal(copy[key], value, `Mismatch for ${key}`)
  }

  assert.equal(semantics.getRoutingRulePatternPlaceholder('domain'), expectedCopy.T12B_PLACEHOLDER_DOMAIN)
  assert.equal(semantics.getRoutingRulePatternPlaceholder('url'), expectedCopy.T12B_PLACEHOLDER_URL)
  assert.equal(semantics.getRoutingRulePatternPlaceholder('title'), expectedCopy.T12B_PLACEHOLDER_TITLE)
  assert.equal(semantics.getRoutingRuleSemanticDescription('domain', 'contains'), expectedCopy.T12B_SEMANTIC_DOMAIN_CONTAINS)
  assert.equal(semantics.getRoutingRuleSemanticDescription('domain', 'equals'), expectedCopy.T12B_SEMANTIC_DOMAIN_EQUALS)
  assert.equal(semantics.getRoutingRuleSemanticDescription('domain', 'startsWith'), expectedCopy.T12B_SEMANTIC_DOMAIN_STARTS_WITH)
  assert.equal(semantics.getRoutingRuleSemanticDescription('domain', 'endsWith'), expectedCopy.T12B_SEMANTIC_DOMAIN_ENDS_WITH)
  for (const operator of ['contains', 'equals', 'startsWith', 'endsWith']) {
    assert.equal(semantics.getRoutingRuleSemanticDescription('url', operator), expectedCopy.T12B_SEMANTIC_URL)
    assert.equal(semantics.getRoutingRuleSemanticDescription('title', operator), expectedCopy.T12B_SEMANTIC_TITLE)
  }
  assert.equal(
    semantics.formatReorderMovedAnnouncement('GitHub 文档', 2),
    '已将规则「GitHub 文档」移至第 2 位。'
  )
  assert.equal(
    semantics.formatShadowedItemReason('GitHub 全局'),
    '将被优先级更高的规则「GitHub 全局」优先命中，本条规则不会对此书签生效。'
  )
})

test('R2 Blocker #1 & R3 Blocker #2: rejects credentials/invalid ports while preserving bare numeric segments (123, 2024, 08)', async () => {
  const patternMod = await importTsModuleInMemory('src/shared/domain-rule-pattern.ts')
  const domainRules = await importTsModuleInMemory('src/shared/domain-rules.ts')
  const powerToolbox = await importTsModuleInMemory('src/options/sections/power-toolbox.ts')
  const semantics = await importTsModuleInMemory('src/options/components/domain-rules-semantics.ts')

  const invalidInputs = [
    'https://demo:dummy@docs.github.com:65536/ex',
    'https://user:pass@docs.github.com:8443/en',
    'user:pass@docs.github.com',
    'https://@docs.github.com/en',
    'https://docs.github.com:65536/en',
    'docs.github.com:99999',
    'docs.github.com:abc',
    'docs.github.com:0',
    'https://',
    '///docs/',
    '/docs/',
    'github..com',
    'foo bar.com',
    'javascript:alert(1)',
    'www.',
    'www.www.'
  ]

  const docsBookmark = makeBookmark('b-docs', 'https://docs.github.com/en/actions', 'GitHub Docs')
  for (const bad of invalidInputs) {
    assert.deepEqual(
      patternMod.parseDomainRulePattern(bad),
      { valid: false, normalized: '' },
      `Expected invalid domain pattern: ${bad}`
    )
    assert.equal(
      domainRules.matchesBookmarkRoutingRule(makeRule({ field: 'domain', operator: 'contains', pattern: bad }), docsBookmark),
      false,
      `Matcher must never match invalid domain pattern: ${bad}`
    )
    const preview = semantics.evaluateDraftLivePreview({
      draft: { field: 'domain', operator: 'contains', pattern: bad },
      draftEnabled: true,
      rules: [],
      editingRuleId: null,
      bookmarks: [docsBookmark]
    })
    assert.equal(preview.invalidDomainPattern, true, `Preview must mark invalid domain: ${bad}`)
    assert.equal(preview.totalMatchCount, 0)
    assert.equal(preview.samples.length, 0)
  }

  // R3 Blocker #2: bare numeric domain segments stay literal (never turned into IPv4 0.0.0.123 / rejected as octal).
  for (const seg of ['123', '2024', '08', '08.2024', '12.34']) {
    assert.deepEqual(patternMod.parseDomainRulePattern(seg), { valid: true, normalized: seg })
    assert.equal(powerToolbox.normalizeRoutingRulePatternInput('domain', seg), seg)
  }
  const numStart123 = makeRule({ field: 'domain', operator: 'startsWith', pattern: '123' })
  assert.equal(domainRules.matchesBookmarkRoutingRule(numStart123, makeBookmark('n1', 'https://123.example.org/')), true)
  assert.equal(domainRules.matchesBookmarkRoutingRule(numStart123, makeBookmark('n2', 'https://1234.example.org/')), false)
  assert.equal(domainRules.matchesBookmarkRoutingRule(numStart123, makeBookmark('n3', 'https://0.0.0.123/')), false)

  const numContains2024 = makeRule({ field: 'domain', operator: 'contains', pattern: '2024' })
  assert.equal(domainRules.matchesBookmarkRoutingRule(numContains2024, makeBookmark('n4', 'https://conf.2024.example.org/')), true)
  assert.equal(domainRules.matchesBookmarkRoutingRule(numContains2024, makeBookmark('n5', 'https://20240.example.org/')), false)

  const numStart08 = makeRule({ field: 'domain', operator: 'startsWith', pattern: '08' })
  assert.equal(domainRules.matchesBookmarkRoutingRule(numStart08, makeBookmark('n6', 'https://08.archive.org/')), true)
  assert.equal(domainRules.matchesBookmarkRoutingRule(numStart08, makeBookmark('n7', 'https://080.archive.org/')), false)
  const numContains08 = makeRule({ field: 'domain', operator: 'contains', pattern: '08' })
  assert.equal(domainRules.matchesBookmarkRoutingRule(numContains08, makeBookmark('n8', 'https://v2.08.archive.org/')), true)

  // Query containing '@' (not in authority) and valid schemes/ports/wildcards remain accepted.
  assert.deepEqual(patternMod.parseDomainRulePattern('https://docs.github.com:443/path?email=a@b.com'), {
    valid: true,
    normalized: 'docs.github.com'
  })
  assert.deepEqual(patternMod.parseDomainRulePattern('https://www.docs.github.com.:443/en?a=1#top'), {
    valid: true,
    normalized: 'docs.github.com'
  })
  assert.deepEqual(patternMod.parseDomainRulePattern('//www.docs.github.com:443/guide'), {
    valid: true,
    normalized: 'docs.github.com'
  })
  assert.deepEqual(patternMod.parseDomainRulePattern('ftp://files.github.com:21/pub'), {
    valid: true,
    normalized: 'files.github.com'
  })
  assert.equal(powerToolbox.normalizeRoutingRulePatternInput('domain', 'https://www.GitHub.com:443/features'), 'github.com')
  assert.equal(powerToolbox.normalizeRoutingRulePatternInput('domain', '*.Example.org.'), 'example.org')
  assert.equal(powerToolbox.normalizeRoutingRulePatternInput('domain', 'localhost:3000'), 'localhost')
  assert.equal(powerToolbox.normalizeRoutingRulePatternInput('domain', 'github'), 'github')
})

test('R2 Blocker #2 & R3 Blocker #3: percent-encoding, IDN, and multi-www inputs are strictly idempotent through real save path', async () => {
  const patternMod = await importTsModuleInMemory('src/shared/domain-rule-pattern.ts')
  const domainRules = await importTsModuleInMemory('src/shared/domain-rules.ts')
  const powerToolbox = await importTsModuleInMemory('src/options/sections/power-toolbox.ts')
  const semantics = await importTsModuleInMemory('src/options/components/domain-rules-semantics.ts')

  const bookmarks = [
    makeBookmark('b-gh-1', 'https://github.com/openai/codex', 'Codex'),
    makeBookmark('b-gh-2', 'https://docs.github.com/en/actions', 'Actions'),
    makeBookmark('b-idn-de', 'https://münchen.de/docs/guide', 'Muenchen Docs'),
    makeBookmark('b-idn-zh', 'https://例子.测试/handbook', 'IDN Zh')
  ]

  const cases = [
    { pasted: 'https://%67ithub.com/intro', expectedHost: 'github.com', expectedIds: ['b-gh-1', 'b-gh-2'] },
    { pasted: 'https://www.www.%67ithub.com/a', expectedHost: 'github.com', expectedIds: ['b-gh-1', 'b-gh-2'] },
    { pasted: 'https://www.www.www.%67ithub.com/a', expectedHost: 'github.com', expectedIds: ['b-gh-1', 'b-gh-2'] },
    { pasted: 'https://münchen.de/docs', expectedHost: 'xn--mnchen-3ya.de', expectedIds: ['b-idn-de'] },
    { pasted: 'https://www.www.www.münchen.de/docs', expectedHost: 'xn--mnchen-3ya.de', expectedIds: ['b-idn-de'] },
    { pasted: 'münchen.de', expectedHost: 'xn--mnchen-3ya.de', expectedIds: ['b-idn-de'] },
    { pasted: 'https://例子.测试/path', expectedHost: 'xn--fsqu00a.xn--0zwm56d', expectedIds: ['b-idn-zh'] }
  ]

  for (const item of cases) {
    const parsedOnce = patternMod.parseDomainRulePattern(item.pasted)
    assert.deepEqual(parsedOnce, { valid: true, normalized: item.expectedHost })
    const parsedTwice = patternMod.parseDomainRulePattern(parsedOnce.normalized)
    assert.deepEqual(parsedTwice, parsedOnce, `parseDomainRulePattern must be strictly idempotent for ${item.pasted}`)

    const blurred = powerToolbox.normalizeRoutingRulePatternInput('domain', item.pasted)
    assert.equal(blurred, item.expectedHost)
    assert.equal(
      powerToolbox.normalizeRoutingRulePatternInput('domain', blurred),
      blurred,
      `normalizeRoutingRulePatternInput must be strictly idempotent for ${item.pasted}`
    )

    // Real save normalization path (normalizeRoutingRulePatternInput -> createBookmarkRoutingRule -> normalizeBookmarkRoutingRules).
    const created = domainRules.createBookmarkRoutingRule({
      enabled: true,
      name: blurred,
      field: 'domain',
      operator: 'contains',
      pattern: blurred,
      targetFolderPath: '开发',
      addTags: []
    })
    const [persisted] = domainRules.normalizeBookmarkRoutingRules([created])
    assert.equal(persisted.pattern, item.expectedHost)
    assert.equal(persisted.name, item.expectedHost)

    const previewBeforeBlur = semantics.evaluateDraftLivePreview({
      draft: { field: 'domain', operator: 'contains', pattern: item.pasted },
      draftEnabled: true,
      rules: [],
      editingRuleId: null,
      bookmarks
    })
    const previewAfterBlur = semantics.evaluateDraftLivePreview({
      draft: { field: 'domain', operator: 'contains', pattern: blurred },
      draftEnabled: true,
      rules: [],
      editingRuleId: null,
      bookmarks
    })
    const matchedByRawRule = bookmarks
      .filter((b) => domainRules.matchesBookmarkRoutingRule(makeRule({ field: 'domain', operator: 'contains', pattern: item.pasted }), b))
      .map((b) => b.id)
    const matchedBySavedRule = bookmarks
      .filter((b) => domainRules.matchesBookmarkRoutingRule(persisted, b))
      .map((b) => b.id)

    assert.deepEqual(previewBeforeBlur.samples.map((s) => s.bookmarkId), item.expectedIds)
    assert.deepEqual(previewAfterBlur.samples.map((s) => s.bookmarkId), item.expectedIds)
    assert.deepEqual(matchedByRawRule, item.expectedIds)
    assert.deepEqual(matchedBySavedRule, item.expectedIds)
  }
})

test('R1 full domain boundary semantics (ports, trailing dots, lookalikes) and URL/title query wildcards stay exact', async () => {
  const domainRules = await importTsModuleInMemory('src/shared/domain-rules.ts')
  const powerToolbox = await importTsModuleInMemory('src/options/sections/power-toolbox.ts')
  const { matchesBookmarkRoutingRule } = domainRules

  const containsRule = makeRule({ field: 'domain', operator: 'contains', pattern: 'github.com' })
  assert.equal(matchesBookmarkRoutingRule(containsRule, makeBookmark('1', 'https://github.com/openai')), true)
  assert.equal(matchesBookmarkRoutingRule(containsRule, makeBookmark('2', 'https://www.github.com/openai')), true)
  assert.equal(matchesBookmarkRoutingRule(containsRule, makeBookmark('3', 'https://docs.github.com/en/get-started')), true)
  assert.equal(matchesBookmarkRoutingRule(containsRule, makeBookmark('4', 'https://a.b.github.com:8443/path')), true)
  assert.equal(matchesBookmarkRoutingRule(containsRule, makeBookmark('5', 'https://github.com.:443/repo')), true)
  assert.equal(matchesBookmarkRoutingRule(containsRule, makeBookmark('6', 'https://mygithub.com/repo')), false)
  assert.equal(matchesBookmarkRoutingRule(containsRule, makeBookmark('7', 'https://github.com.evil.example/repo')), false)

  const equalsRule = makeRule({ field: 'domain', operator: 'equals', pattern: 'WWW.GitHub.COM' })
  assert.equal(matchesBookmarkRoutingRule(equalsRule, makeBookmark('8', 'https://github.com/repo')), true)
  assert.equal(matchesBookmarkRoutingRule(equalsRule, makeBookmark('9', 'https://WWW.github.com:443/repo')), true)
  assert.equal(matchesBookmarkRoutingRule(equalsRule, makeBookmark('10', 'https://github.com./repo')), true)
  assert.equal(matchesBookmarkRoutingRule(equalsRule, makeBookmark('11', 'https://docs.github.com/en')), false)
  assert.equal(matchesBookmarkRoutingRule(equalsRule, makeBookmark('12', 'https://mygithub.com/repo')), false)

  const startsWithRule = makeRule({ field: 'domain', operator: 'startsWith', pattern: 'docs' })
  assert.equal(matchesBookmarkRoutingRule(startsWithRule, makeBookmark('13', 'https://docs.github.com/en')), true)
  assert.equal(matchesBookmarkRoutingRule(startsWithRule, makeBookmark('14', 'https://www.docs.github.com/en')), true)
  assert.equal(matchesBookmarkRoutingRule(startsWithRule, makeBookmark('15', 'https://docsite.com/guide')), false)
  assert.equal(matchesBookmarkRoutingRule(startsWithRule, makeBookmark('16', 'https://api.docs.github.com/v1')), false)

  const endsWithRule = makeRule({ field: 'domain', operator: 'endsWith', pattern: 'github.com' })
  assert.equal(matchesBookmarkRoutingRule(endsWithRule, makeBookmark('17', 'https://github.com/')), true)
  assert.equal(matchesBookmarkRoutingRule(endsWithRule, makeBookmark('18', 'https://docs.github.com/')), true)
  assert.equal(matchesBookmarkRoutingRule(endsWithRule, makeBookmark('19', 'https://a.b.github.com/')), true)
  assert.equal(matchesBookmarkRoutingRule(endsWithRule, makeBookmark('20', 'https://fakegithub.com/')), false)

  for (const [rawPattern, expectedHost] of [
    ['HTTPS://WWW.GitHub.COM:8443/openai/codex?tab=1#top', 'github.com'],
    ['ftp://files.github.com:21/pub/release.zip', 'files.github.com'],
    ['//www.docs.github.com:443/guide', 'docs.github.com'],
    ['*.docs.github.com.', 'docs.github.com']
  ]) {
    assert.equal(powerToolbox.normalizeRoutingRulePatternInput('domain', rawPattern), expectedHost)
    const rule = makeRule({ field: 'domain', operator: 'equals', pattern: rawPattern })
    assert.equal(matchesBookmarkRoutingRule(rule, makeBookmark('p1', `https://${expectedHost}/page`)), true)
    assert.equal(matchesBookmarkRoutingRule(rule, makeBookmark('p2', `https://evil-${expectedHost}/page`)), false)
  }

  const urlContains = makeRule({ field: 'url', operator: 'contains', pattern: '/docs/' })
  assert.equal(matchesBookmarkRoutingRule(urlContains, makeBookmark('u1', 'https://example.com/DOCS/start')), true)
  assert.equal(matchesBookmarkRoutingRule(urlContains, makeBookmark('u2', 'https://example.com/blog/start')), false)

  const urlWildcard = makeRule({ field: 'url', operator: 'contains', pattern: '*/Blog/*' })
  assert.equal(matchesBookmarkRoutingRule(urlWildcard, makeBookmark('u3', 'https://example.com/zh/BLOG/post-1?ref=top')), true)
  assert.equal(matchesBookmarkRoutingRule(urlWildcard, makeBookmark('u4', 'https://example.com/docs/post-1')), false)

  const urlQuery = makeRule({ field: 'url', operator: 'contains', pattern: '?lang=zh*' })
  assert.equal(matchesBookmarkRoutingRule(urlQuery, makeBookmark('u5', 'https://example.com/guide?LANG=ZH-CN')), true)
  assert.equal(matchesBookmarkRoutingRule(urlQuery, makeBookmark('u6', 'https://example.com/guide?lang=en')), false)

  const titleContains = makeRule({ field: 'title', operator: 'contains', pattern: '教程' })
  assert.equal(matchesBookmarkRoutingRule(titleContains, makeBookmark('t1', 'https://a.test', 'TypeScript 入门教程')), true)
  assert.equal(matchesBookmarkRoutingRule(titleContains, makeBookmark('t2', 'https://a.test', '发布说明')), false)

  const titleWildcard = makeRule({ field: 'title', operator: 'contains', pattern: 'React*指南' })
  assert.equal(matchesBookmarkRoutingRule(titleWildcard, makeBookmark('t3', 'https://a.test', 'REACT 19 进阶指南')), true)
  assert.equal(matchesBookmarkRoutingRule(titleWildcard, makeBookmark('t4', 'https://a.test', 'Vue 进阶指南')), false)
})

test('R1 shadowing summaries keep every field exact for none/full/partial and re-attribute a former winner after reorder', async () => {
  const { computeRuleShadowingSummaries } = await importTsModuleInMemory('src/options/components/domain-rules-semantics.ts')

  const bookmarks = [
    makeBookmark('b1', 'https://github.com/org/repo', 'GitHub 首页'),
    makeBookmark('b2', 'https://docs.github.com/en/actions', 'GitHub 文档'),
    makeBookmark('b3', 'https://docs.github.com/en/tutorial', 'GitHub 文档教程'),
    makeBookmark('b4', 'https://react.dev/docs/tutorial', 'React 教程'),
    makeBookmark('b5', 'https://developer.mozilla.org/docs/web', 'MDN 指南')
  ]
  const disabledTop = makeRule({ id: 'r-disabled', enabled: false, name: '已停用兜底', field: 'url', operator: 'contains', pattern: 'https://' })
  const githubAll = makeRule({ id: 'r-github', name: 'GitHub 全局', field: 'domain', operator: 'contains', pattern: 'github.com' })
  const githubDocs = makeRule({ id: 'r-docs-full', name: 'GitHub 文档', field: 'domain', operator: 'equals', pattern: 'docs.github.com' })
  const tutorial = makeRule({ id: 'r-tutorial-partial', name: '教程聚合', field: 'title', operator: 'contains', pattern: '教程' })

  const summaries = computeRuleShadowingSummaries([disabledTop, githubAll, githubDocs, tutorial], bookmarks)
  assert.equal(summaries.has('r-disabled'), false)
  assert.deepEqual([...summaries.keys()], ['r-github', 'r-docs-full', 'r-tutorial-partial'])
  assert.deepEqual(summaries.get('r-github'), {
    ruleId: 'r-github',
    totalMatchCount: 3,
    effectiveCount: 3,
    shadowedCount: 0,
    status: 'none',
    primaryShadowingRuleId: null,
    primaryShadowingRuleName: '',
    shadowedBy: []
  })
  assert.deepEqual(summaries.get('r-docs-full'), {
    ruleId: 'r-docs-full',
    totalMatchCount: 2,
    effectiveCount: 0,
    shadowedCount: 2,
    status: 'full',
    primaryShadowingRuleId: 'r-github',
    primaryShadowingRuleName: 'GitHub 全局',
    shadowedBy: [{ ruleId: 'r-github', ruleName: 'GitHub 全局', count: 2 }]
  })
  assert.deepEqual(summaries.get('r-tutorial-partial'), {
    ruleId: 'r-tutorial-partial',
    totalMatchCount: 2,
    effectiveCount: 1,
    shadowedCount: 1,
    status: 'partial',
    primaryShadowingRuleId: 'r-github',
    primaryShadowingRuleName: 'GitHub 全局',
    shadowedBy: [{ ruleId: 'r-github', ruleName: 'GitHub 全局', count: 1 }]
  })

  // The narrow rule moves above the broad former winner, which must drop to partial with exact attribution.
  const afterReorder = computeRuleShadowingSummaries([disabledTop, githubDocs, githubAll, tutorial], bookmarks)
  assert.equal(afterReorder.has('r-disabled'), false)
  assert.deepEqual(afterReorder.get('r-docs-full'), {
    ruleId: 'r-docs-full',
    totalMatchCount: 2,
    effectiveCount: 2,
    shadowedCount: 0,
    status: 'none',
    primaryShadowingRuleId: null,
    primaryShadowingRuleName: '',
    shadowedBy: []
  })
  assert.deepEqual(afterReorder.get('r-github'), {
    ruleId: 'r-github',
    totalMatchCount: 3,
    effectiveCount: 1,
    shadowedCount: 2,
    status: 'partial',
    primaryShadowingRuleId: 'r-docs-full',
    primaryShadowingRuleName: 'GitHub 文档',
    shadowedBy: [{ ruleId: 'r-docs-full', ruleName: 'GitHub 文档', count: 2 }]
  })
  assert.deepEqual(afterReorder.get('r-tutorial-partial'), {
    ruleId: 'r-tutorial-partial',
    totalMatchCount: 2,
    effectiveCount: 1,
    shadowedCount: 1,
    status: 'partial',
    primaryShadowingRuleId: 'r-docs-full',
    primaryShadowingRuleName: 'GitHub 文档',
    shadowedBy: [{ ruleId: 'r-docs-full', ruleName: 'GitHub 文档', count: 1 }]
  })
})

test('R1 reorder unshadowing, R2 Blocker #5 multi-winner attribution, and R3 Blocker #4 literal template formatting', async () => {
  const semantics = await importTsModuleInMemory('src/options/components/domain-rules-semantics.ts')

  const rules = [
    makeRule({ id: 'r-disabled', enabled: false, name: '停用前序', field: 'domain', operator: 'contains', pattern: 'github.com' }),
    makeRule({ id: 'r-a', enabled: true, name: '规则A', field: 'url', operator: 'contains', pattern: '/docs/' }),
    makeRule({ id: 'r-b', enabled: true, name: '规则B', field: 'url', operator: 'contains', pattern: '/blog/' }),
    makeRule({ id: 'r-target', enabled: true, name: '目标规则', field: 'domain', operator: 'contains', pattern: 'github.com' })
  ]

  const bookmarks = [
    ...Array.from({ length: 8 }, (_, idx) => makeBookmark(`d-${idx + 1}`, `https://github.com/docs/p-${idx + 1}`, `Docs ${idx + 1}`)),
    ...Array.from({ length: 2 }, (_, idx) => makeBookmark(`b-${idx + 1}`, `https://github.com/blog/p-${idx + 1}`, `Blog ${idx + 1}`))
  ]

  const initialSummaries = semantics.computeRuleShadowingSummaries(rules, bookmarks)
  assert.equal(initialSummaries.has('r-disabled'), false)
  assert.equal(initialSummaries.get('r-a').status, 'none')
  const fullMulti = initialSummaries.get('r-target')
  assert.equal(fullMulti.status, 'full')
  assert.equal(fullMulti.shadowedCount, 10)
  assert.deepEqual(fullMulti.shadowedBy, [
    { ruleId: 'r-a', ruleName: '规则A', count: 8 },
    { ruleId: 'r-b', ruleName: '规则B', count: 2 }
  ])
  assert.equal(
    semantics.formatShadowedRuleTooltip(fullMulti),
    '全库匹配中有 10 条符合本规则的书签会被多条更靠前的规则优先命中（「规则A」8 条、「规则B」2 条）；如需让本规则生效，请将其上移。'
  )
  assert.equal(
    semantics.resolveShadowedFullHint(fullMulti).text,
    '符合本规则的 10 条书签均会被多条更靠前的规则优先命中（「规则A」8 条、「规则B」2 条），可将本规则上移以提高优先级。'
  )

  // R1 reorder unshadowing: moving r-target to top immediately unshadows r-target and shadows r-a & r-b.
  const afterReorder = semantics.computeRuleShadowingSummaries(
    [rules[0], rules[3], rules[1], rules[2]],
    bookmarks
  )
  assert.equal(afterReorder.get('r-target').status, 'none')
  assert.equal(afterReorder.get('r-target').effectiveCount, 10)
  assert.equal(afterReorder.get('r-a').status, 'full')
  assert.equal(afterReorder.get('r-a').primaryShadowingRuleName, '目标规则')
  assert.equal(afterReorder.get('r-b').status, 'full')
  assert.equal(afterReorder.get('r-b').primaryShadowingRuleName, '目标规则')

  // Partial multi-winner and switch back to single-winner when 规则B is disabled.
  const withEffective = [
    ...bookmarks,
    makeBookmark('u-1', 'https://github.com/issues/1', 'Issue 1'),
    makeBookmark('u-2', 'https://github.com/issues/2', 'Issue 2'),
    makeBookmark('u-3', 'https://github.com/issues/3', 'Issue 3')
  ]
  const partialMulti = semantics.computeRuleShadowingSummaries(rules, withEffective).get('r-target')
  assert.equal(partialMulti.status, 'partial')
  assert.equal(partialMulti.effectiveCount, 3)
  assert.equal(partialMulti.shadowedCount, 10)
  const singleWinnerRules = rules.map((r) => (r.id === 'r-b' ? { ...r, enabled: false } : r))
  const singleSummary = semantics.computeRuleShadowingSummaries(singleWinnerRules, bookmarks).get('r-target')
  assert.equal(singleSummary.status, 'partial')
  assert.equal(singleSummary.shadowedCount, 8)
  assert.deepEqual(singleSummary.shadowedBy, [{ ruleId: 'r-a', ruleName: '规则A', count: 8 }])
  assert.equal(
    semantics.formatShadowedRuleTooltip(singleSummary),
    '全库匹配中有 8 条符合本规则的书签会被更靠前的规则「规则A」优先命中；如需让本规则生效，请将其上移。'
  )

  // R3 Blocker #4: single-pass callback replacement never expands $&, $', $`, or {placeholder} in rule names.
  const specialRules = [
    makeRule({ id: 's-a', enabled: true, name: 'A$&', field: 'url', operator: 'contains', pattern: '/docs/' }),
    makeRule({ id: 's-b', enabled: true, name: "B$'$`{count}", field: 'url', operator: 'contains', pattern: '/blog/' }),
    makeRule({ id: 's-t', enabled: true, name: 'rate$&{position}', field: 'domain', operator: 'contains', pattern: 'github.com' })
  ]
  const specialMulti = semantics.computeRuleShadowingSummaries(specialRules, [bookmarks[0], bookmarks[8]]).get('s-t')
  assert.equal(
    semantics.formatShadowedRuleTooltip(specialMulti),
    "全库匹配中有 2 条符合本规则的书签会被多条更靠前的规则优先命中（「A$&」1 条、「B$'$`{count}」1 条）；如需让本规则生效，请将其上移。"
  )
  assert.equal(
    semantics.resolveShadowedFullHint(specialMulti).text,
    "符合本规则的 2 条书签均会被多条更靠前的规则优先命中（「A$&」1 条、「B$'$`{count}」1 条），可将本规则上移以提高优先级。"
  )
  assert.equal(
    semantics.formatReorderMovedAnnouncement('rate$&{position}', 5),
    '已将规则「rate$&{position}」移至第 5 位。'
  )
  assert.equal(
    semantics.formatShadowedItemReason('A$&{ruleName}'),
    '将被优先级更高的规则「A$&{ruleName}」优先命中，本条规则不会对此书签生效。'
  )
})

test('R1 live preview edit/new position, truncation, sample attribution & R3 Blocker #1 disabled-none summary', async () => {
  const semantics = await importTsModuleInMemory('src/options/components/domain-rules-semantics.ts')

  const bookmarks = Array.from({ length: 10 }, (_, idx) =>
    makeBookmark(
      `b-${idx + 1}`,
      idx < 2 ? `https://docs.github.com/p/${idx + 1}` : `https://github.com/org/repo-${idx + 1}`,
      idx < 2 ? `Docs ${idx + 1}` : `Repo ${idx + 1}`
    )
  )
  const rules = [
    makeRule({ id: 'r-first', name: 'GitHub 文档', field: 'domain', operator: 'equals', pattern: 'docs.github.com' }),
    makeRule({ id: 'r-second', name: 'GitHub 全局', field: 'domain', operator: 'contains', pattern: 'github.com' }),
    makeRule({ id: 'r-third', name: '全部网址', field: 'url', operator: 'contains', pattern: 'github.com' })
  ]

  // R1: editing r-first excludes following rules (r-second, r-third).
  const editFirst = semantics.evaluateDraftLivePreview({
    draft: { field: 'domain', operator: 'equals', pattern: 'docs.github.com' },
    draftEnabled: true,
    rules,
    editingRuleId: 'r-first',
    bookmarks
  })
  assert.equal(editFirst.effectiveCount, 2)
  assert.equal(editFirst.shadowedCount, 0)
  assert.equal(editFirst.totalMatchCount, 2)
  assert.equal(semantics.resolveLivePreviewSummary(editFirst).text, '预计生效 2 条书签（共扫描 10 条）。')

  // R1: editing r-second includes only r-first, truncates at 8 of 10, and attributes sample winners.
  const editSecond = semantics.evaluateDraftLivePreview({
    draft: { field: 'domain', operator: 'contains', pattern: 'github.com' },
    draftEnabled: true,
    rules,
    editingRuleId: 'r-second',
    bookmarks,
    sampleLimit: 8
  })
  assert.equal(editSecond.effectiveCount, 8)
  assert.equal(editSecond.shadowedCount, 2)
  assert.equal(editSecond.totalMatchCount, 10)
  assert.equal(editSecond.samples.length, 8)
  assert.equal(editSecond.truncated, true)
  assert.equal(editSecond.samples[0].shadowed, true)
  assert.equal(editSecond.samples[0].shadowedByRuleName, 'GitHub 文档')
  assert.equal(editSecond.samples[2].shadowed, false)
  assert.equal(
    semantics.resolveLivePreviewSummary(editSecond).text,
    '预计生效 8 条，另有 2 条会被前序规则遮蔽（共匹配 10 条）。'
  )

  // R1: new rule (appended to end) -> all shadowed; enabled zero-hit -> active none copy.
  const newAllShadowed = semantics.evaluateDraftLivePreview({
    draft: { field: 'domain', operator: 'equals', pattern: 'docs.github.com' },
    draftEnabled: true,
    rules,
    editingRuleId: null,
    bookmarks
  })
  assert.equal(newAllShadowed.effectiveCount, 0)
  assert.equal(newAllShadowed.shadowedCount, 2)
  assert.equal(
    semantics.resolveLivePreviewSummary(newAllShadowed).text,
    '匹配到 2 条书签，但均会被前序规则遮蔽；保存后需上移本规则才会生效。'
  )
  const enabledNone = semantics.evaluateDraftLivePreview({
    draft: { field: 'domain', operator: 'equals', pattern: 'unmatched.example' },
    draftEnabled: true,
    rules,
    editingRuleId: null,
    bookmarks
  })
  assert.equal(enabledNone.totalMatchCount, 0)
  assert.equal(
    semantics.resolveLivePreviewSummary(enabledNone).text,
    '当前书签库中暂无匹配此条件的书签，保存后仍会对新收藏书签生效。'
  )

  // R2 Blocker #6 + R3 Blocker #1: all 4 disabled-rule summary variants (hits / partial / all-shadowed / none).
  const disabledHits = semantics.evaluateDraftLivePreview({
    draft: { field: 'domain', operator: 'contains', pattern: 'github.com' },
    draftEnabled: false,
    rules: [],
    editingRuleId: 'r-disabled',
    bookmarks: bookmarks.slice(0, 4)
  })
  assert.equal(
    semantics.resolveLivePreviewSummary(disabledHits).text,
    '当前规则已停用，保存后不会生效；启用后预计可生效 4 条书签（共扫描 4 条）。'
  )
  const disabledPartial = semantics.evaluateDraftLivePreview({
    draft: { field: 'domain', operator: 'contains', pattern: 'github.com' },
    draftEnabled: false,
    rules: [rules[0], makeRule({ id: 'r-disabled', enabled: false, field: 'domain', operator: 'contains', pattern: 'github.com' })],
    editingRuleId: 'r-disabled',
    bookmarks: bookmarks.slice(0, 4)
  })
  assert.equal(
    semantics.resolveLivePreviewSummary(disabledPartial).text,
    '当前规则已停用，保存后不会生效；启用后预计可生效 2 条，另有 2 条会被前序规则遮蔽（共匹配 4 条）。'
  )
  const disabledAll = semantics.evaluateDraftLivePreview({
    draft: { field: 'domain', operator: 'equals', pattern: 'docs.github.com' },
    draftEnabled: false,
    rules: [rules[1], makeRule({ id: 'r-disabled', enabled: false, field: 'domain', operator: 'equals', pattern: 'docs.github.com' })],
    editingRuleId: 'r-disabled',
    bookmarks: bookmarks.slice(0, 4)
  })
  assert.equal(
    semantics.resolveLivePreviewSummary(disabledAll).text,
    '当前规则已停用，保存后不会生效；匹配到的 2 条书签也均会被前序规则遮蔽，需启用并上移本规则后才会生效。'
  )
  const disabledNone = semantics.evaluateDraftLivePreview({
    draft: { field: 'domain', operator: 'contains', pattern: 'missing.invalid' },
    draftEnabled: false,
    rules: [],
    editingRuleId: 'r-disabled',
    bookmarks: bookmarks.slice(0, 4)
  })
  assert.equal(
    semantics.resolveLivePreviewSummary(disabledNone).text,
    '当前规则已停用，保存后不会生效；当前书签库中暂无匹配此条件的书签，启用后才会对新收藏书签生效。'
  )
})

test('R2 Blockers #3 & #4: createLibrarySnapshotLoader isolates failures for recovery and strictly drops stale generations', async () => {
  const semantics = await importTsModuleInMemory('src/options/components/domain-rules-semantics.ts')

  const reqA = createDeferred()
  const reqB = createDeferred()
  const reqC = createDeferred()
  const reqD = createDeferred()
  const queue = [reqA, reqB, reqC, reqD]
  const transitions = []
  const errors = []

  const loader = semantics.createLibrarySnapshotLoader({
    fetchSnapshot: () => queue.shift().promise,
    onStateChange: (state) => transitions.push({ status: state.status, generation: state.generation, count: state.bookmarks?.length ?? null }),
    onError: (err) => errors.push(err)
  })

  const pA = loader.refresh()
  assert.equal(loader.getState().status, 'loading')
  assert.equal(loader.getState().generation, 1)

  const pB = loader.refresh()
  assert.equal(loader.getState().status, 'loading')
  assert.equal(loader.getState().generation, 2)

  reqA.resolve({
    folders: [],
    bookmarks: Array.from({ length: 10 }, (_, idx) => makeBookmark(`a-${idx}`, `https://github.com/${idx}`))
  })
  await pA
  assert.equal(loader.getState().status, 'loading')
  assert.equal(loader.getState().generation, 2)
  assert.equal(loader.getState().bookmarks, null)

  reqB.resolve({
    folders: [],
    bookmarks: Array.from({ length: 11 }, (_, idx) => makeBookmark(`b-${idx}`, `https://github.com/${idx}`))
  })
  await pB
  assert.equal(loader.getState().status, 'ready')
  assert.equal(loader.getState().bookmarks.length, 11)

  const pC = loader.refresh()
  reqC.reject(new Error('chrome.bookmarks.getTree temporary failure'))
  await pC
  assert.equal(loader.getState().status, 'error')
  assert.equal(loader.getState().bookmarks, null)
  assert.equal(errors.length, 1)

  const pD = loader.refresh()
  reqD.resolve({
    folders: [],
    bookmarks: Array.from({ length: 12 }, (_, idx) => makeBookmark(`d-${idx}`, `https://github.com/${idx}`))
  })
  await pD
  assert.equal(loader.getState().status, 'ready')
  assert.equal(loader.getState().bookmarks.length, 12)
  assert.equal(transitions.some((entry) => entry.status === 'ready' && entry.count === 10), false)
})
