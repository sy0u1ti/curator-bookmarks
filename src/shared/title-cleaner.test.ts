import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  cleanBookmarkTitle,
  parseCustomSuffixLines,
  scanBookmarksForNoisyTitles
} from './title-cleaner.js'

test('cleanBookmarkTitle strips single and repeated unread notification prefixes', () => {
  const cases: Array<[string, string]> = [
    ['(12) React 文档', 'React 文档'],
    ['(99+) Gmail 收件箱', 'Gmail 收件箱'],
    ['(3 条消息) 知乎首页', '知乎首页'],
    ['(99+ 条消息) 私信中心', '私信中心'],
    ['(5条未读) 团队工作台', '团队工作台'],
    ['[12] 告警面板', '告警面板'],
    ['[3] Sprint Board', 'Sprint Board'],
    ['【3条未读】消息中心', '消息中心'],
    ['(3) (12) 架构评审清单', '架构评审清单'],
    ['(2) 【3条未读】 协同空间', '协同空间']
  ]

  for (const [inputTitle, expectedTitle] of cases) {
    const result = cleanBookmarkTitle(inputTitle)
    assert.equal(result.changed, true, `expected change for: ${inputTitle}`)
    assert.equal(result.cleanedTitle, expectedTitle)
    assert.ok(result.appliedRules.includes('unread-prefix'))
  }

  const yearTitle = cleanBookmarkTitle('(2024) 年度技术复盘')
  assert.equal(yearTitle.changed, false)
  assert.equal(yearTitle.cleanedTitle, '(2024) 年度技术复盘')

  const tagTitle = cleanBookmarkTitle('[RFC] Layout Engine Spec')
  assert.equal(tagTitle.changed, false)
  assert.equal(tagTitle.cleanedTitle, '[RFC] Layout Engine Spec')
})

test('cleanBookmarkTitle strips well-known website suffixes and repeated suffix chains', () => {
  const cases: Array<[string, string]> = [
    ['前端工程化实战_哔哩哔哩_bilibili', '前端工程化实战'],
    ['React 19 详解 - 哔哩哔哩_bilibili', 'React 19 详解'],
    ['TypeScript 进阶 - 哔哩哔哩', 'TypeScript 进阶'],
    ['动画教程_bilibili', '动画教程'],
    ['如何系统学习 Rust - 知乎', '如何系统学习 Rust'],
    ['文章标题 - 知乎 - 有问题，就会有答案', '文章标题'],
    ['知乎 - 有问题，就会有答案', '知乎'],
    ['Vite 插件开发-CSDN博客', 'Vite 插件开发'],
    ['Nginx 配置手册 - CSDN', 'Nginx 配置手册'],
    ['前端性能优化 - 掘金', '前端性能优化'],
    ['微前端实践 - 稀土掘金', '微前端实践'],
    ['写作规范 - 简书', '写作规范'],
    ['分布式锁实现 - 博客园', '分布式锁实现'],
    ['开源趋势报告 - 开源中国', '开源趋势报告'],
    ['开源趋势报告 - OSCHINA', '开源趋势报告'],
    ['CSS 布局技巧 - SegmentFault 思否', 'CSS 布局技巧'],
    ['CSS 布局技巧 | 思否', 'CSS 布局技巧'],
    ['深度长文 - 微信公众平台', '深度长文'],
    ['东京旅行清单 - 小红书', '东京旅行清单'],
    ['肖申克的救赎 - 豆瓣', '肖申克的救赎'],
    ['Building a Compiler - YouTube', 'Building a Compiler'],
    ['How to center a div - Stack Overflow', 'How to center a div'],
    ['Array.prototype.map() - MDN Web Docs', 'Array.prototype.map()'],
    ['TypeScript - Wikipedia', 'TypeScript'],
    ['TypeScript - 维基百科', 'TypeScript'],
    ['TypeScript - 维基百科，自由的百科全书', 'TypeScript'],
    ['Design Systems — Medium', 'Design Systems'],
    ['Product Roadmap – Notion', 'Product Roadmap'],
    ['架构设计文档 · 语雀', '架构设计文档'],
    ['季度规划 - 飞书云文档', '季度规划'],
    ['facebook/react - GitHub', 'facebook/react'],
    ['openai/codex · GitHub', 'openai/codex'],
    ['OpenAI on X: "Release notes" / X', 'OpenAI on X: "Release notes"'],
    ['React Team on Twitter: "Update" / Twitter', 'React Team on Twitter: "Update"'],
    ['Breaking News - Twitter', 'Breaking News'],
    ['Ask HN: Local-first apps | Hacker News', 'Ask HN: Local-first apps'],
    ['r/typescript - Reddit', 'r/typescript'],
    ['效率工具清单 - 少数派', '效率工具清单'],
    ['独立开发经验分享 - V2EX', '独立开发经验分享'],
    ['架构演进实践 - InfoQ', '架构演进实践'],
    ['云原生网络实践 - 腾讯云开发者社区', '云原生网络实践'],
    ['Kubernetes 调优 - 阿里云开发者社区', 'Kubernetes 调优'],
    ['量子力学_百度百科', '量子力学'],
    ['季度汇报模板 - 百度文库', '季度汇报模板'],
    ['深入理解 TypeScript - 知乎 - 掘金', '深入理解 TypeScript']
  ]

  for (const [inputTitle, expectedTitle] of cases) {
    const result = cleanBookmarkTitle(inputTitle)
    assert.equal(result.changed, true, `expected change for: ${inputTitle}`)
    assert.equal(result.cleanedTitle, expectedTitle, `mismatch for: ${inputTitle}`)
    assert.ok(result.appliedRules.includes('site-suffix'))
  }

  const preservedTitles = [
    'GitHub',
    'GitHub - openai/codex',
    'Project | GitHub',
    'Project - X',
    'react-youtube',
    'my_medium',
    'awesome-reddit'
  ]

  for (const preservedTitle of preservedTitles) {
    const result = cleanBookmarkTitle(preservedTitle)
    assert.equal(result.changed, false, `expected unchanged for: ${preservedTitle}`)
    assert.equal(result.cleanedTitle, preservedTitle)
  }
})

test('cleanBookmarkTitle removes zero-width characters and normalizes whitespace', () => {
  const rawTitle = '\uFEFF  \u200B前端\t工程\u200D指南\r\n\u00A0进阶\u200E  '
  const result = cleanBookmarkTitle(rawTitle)
  assert.equal(result.changed, true)
  assert.equal(result.cleanedTitle, '前端 工程指南 进阶')
  assert.deepEqual(result.appliedRules, ['whitespace'])

  const combined = cleanBookmarkTitle('\uFEFF  (99+ 条消息)\tReact\u200B 19\n指南 - 稀土掘金  ')
  assert.equal(combined.changed, true)
  assert.equal(combined.cleanedTitle, 'React 19 指南')
  assert.deepEqual(combined.appliedRules, ['whitespace', 'unread-prefix', 'site-suffix'])
})

test('parseCustomSuffixLines and customSuffixes match case-insensitively with or without separators', () => {
  const parsed = parseCustomSuffixLines(' 公司内网，\nInternal Wiki, internal wiki\r\n（内部）\n  ')
  assert.deepEqual(parsed, ['公司内网', 'Internal Wiki', '（内部）'])

  const withSeparator = cleanBookmarkTitle('架构评审 - 公司内网', {
    customSuffixes: parsed
  })
  assert.equal(withSeparator.changed, true)
  assert.equal(withSeparator.cleanedTitle, '架构评审')
  assert.deepEqual(withSeparator.appliedRules, ['custom-suffix'])

  const caseInsensitivePipe = cleanBookmarkTitle('Onboarding Guide | internal wiki', {
    customSuffixes: parsed
  })
  assert.equal(caseInsensitivePipe.changed, true)
  assert.equal(caseInsensitivePipe.cleanedTitle, 'Onboarding Guide')
  assert.deepEqual(caseInsensitivePipe.appliedRules, ['custom-suffix'])

  const directSuffix = cleanBookmarkTitle('研发规范（内部）', {
    customSuffixes: parsed
  })
  assert.equal(directSuffix.changed, true)
  assert.equal(directSuffix.cleanedTitle, '研发规范')
  assert.deepEqual(directSuffix.appliedRules, ['custom-suffix'])

  const chainedWithBuiltin = cleanBookmarkTitle('状态管理方案 - 知乎 - 公司内网', {
    customSuffixes: parsed
  })
  assert.equal(chainedWithBuiltin.changed, true)
  assert.equal(chainedWithBuiltin.cleanedTitle, '状态管理方案')
  assert.ok(chainedWithBuiltin.appliedRules.includes('custom-suffix'))
  assert.ok(chainedWithBuiltin.appliedRules.includes('site-suffix'))
})

test('cleanBookmarkTitle safety guard prevents empty or over-truncated titles', () => {
  const guardedCases = [
    '知乎',
    '(3) ',
    '(12)',
    '【3条未读】',
    '(3) A',
    'X - 知乎',
    '- 知乎',
    '  a  ',
    ''
  ]

  for (const guardedTitle of guardedCases) {
    const result = cleanBookmarkTitle(guardedTitle, {
      customSuffixes: ['公司内网']
    })
    assert.equal(result.changed, false, `must not alter guarded title: ${JSON.stringify(guardedTitle)}`)
    assert.equal(result.cleanedTitle, guardedTitle)
    assert.deepEqual(result.appliedRules, [])
  }

  const leadingSpaceOnlySuffix = cleanBookmarkTitle(' - 知乎', { normalizeWhitespace: false })
  assert.equal(leadingSpaceOnlySuffix.changed, false)
  assert.equal(leadingSpaceOnlySuffix.cleanedTitle, ' - 知乎')

  const customOnlyTitle = cleanBookmarkTitle('公司内网', {
    customSuffixes: ['公司内网']
  })
  assert.equal(customOnlyTitle.changed, false)
  assert.equal(customOnlyTitle.cleanedTitle, '公司内网')

  const partialGuard = cleanBookmarkTitle('(12) A - 知乎')
  assert.equal(partialGuard.changed, true)
  assert.equal(partialGuard.cleanedTitle, 'A - 知乎')
  assert.deepEqual(partialGuard.appliedRules, ['unread-prefix'])
})

test('cleanBookmarkTitle respects disabled rule toggles', () => {
  const inputTitle = '\u200B(12)  TypeScript 教程 - 知乎  '

  const withoutUnread = cleanBookmarkTitle(inputTitle, {
    stripUnreadPrefix: false,
    stripSiteSuffix: true,
    normalizeWhitespace: true
  })
  assert.equal(withoutUnread.changed, true)
  assert.equal(withoutUnread.cleanedTitle, '(12) TypeScript 教程')
  assert.equal(withoutUnread.appliedRules.includes('unread-prefix'), false)
  assert.equal(withoutUnread.appliedRules.includes('site-suffix'), true)

  const withoutSiteSuffix = cleanBookmarkTitle(inputTitle, {
    stripUnreadPrefix: true,
    stripSiteSuffix: false,
    normalizeWhitespace: true
  })
  assert.equal(withoutSiteSuffix.changed, true)
  assert.equal(withoutSiteSuffix.cleanedTitle, 'TypeScript 教程 - 知乎')
  assert.equal(withoutSiteSuffix.appliedRules.includes('unread-prefix'), true)
  assert.equal(withoutSiteSuffix.appliedRules.includes('site-suffix'), false)

  const withoutWhitespace = cleanBookmarkTitle('(12)  TypeScript   教程', {
    stripUnreadPrefix: true,
    stripSiteSuffix: false,
    normalizeWhitespace: false
  })
  assert.equal(withoutWhitespace.changed, true)
  assert.equal(withoutWhitespace.cleanedTitle, 'TypeScript   教程')
  assert.deepEqual(withoutWhitespace.appliedRules, ['unread-prefix'])

  const allDisabled = cleanBookmarkTitle(inputTitle, {
    stripUnreadPrefix: false,
    stripSiteSuffix: false,
    normalizeWhitespace: false,
    customSuffixes: []
  })
  assert.equal(allDisabled.changed, false)
  assert.equal(allDisabled.cleanedTitle, inputTitle)
})

test('scanBookmarksForNoisyTitles walks folders, ignores folder titles, and computes summary counts', () => {
  const bookmarkTree: chrome.bookmarks.BookmarkTreeNode[] = [
    {
      id: '0',
      title: '',
      syncing: false,
      children: [
        {
          id: '1',
          parentId: '0',
          title: '书签栏',
          syncing: false,
          children: [
            {
              id: '10',
              parentId: '1',
              title: '(5) 前端收藏 - 知乎',
              syncing: false,
              children: [
                {
                  id: '101',
                  parentId: '10',
                  title: '(12) React 19 发布日志 - 稀土掘金',
                  url: 'https://juejin.cn/post/1',
                  syncing: false
                },
                {
                  id: '102',
                  parentId: '10',
                  title: '干净标题',
                  url: 'https://example.com/clean',
                  syncing: false
                }
              ]
            },
            {
              id: '20',
              parentId: '1',
              title: '视频教程',
              syncing: false,
              children: [
                {
                  id: '201',
                  parentId: '20',
                  title: '\u200BGo 并发编程_哔哩哔哩_bilibili',
                  url: 'https://www.bilibili.com/video/BV1',
                  syncing: false
                },
                {
                  id: '202',
                  parentId: '20',
                  title: '内部架构手册 - 公司内网',
                  url: 'https://wiki.internal/arch',
                  syncing: false
                }
              ]
            }
          ]
        }
      ]
    }
  ]

  const scanResult = scanBookmarksForNoisyTitles(bookmarkTree, {
    customSuffixes: ['公司内网']
  })

  assert.equal(scanResult.totalScanned, 4)
  assert.equal(scanResult.items.length, 3)
  assert.equal(
    scanResult.items.some((item) => item.bookmarkId === '10'),
    false
  )

  assert.deepEqual(scanResult.items[0], {
    bookmarkId: '101',
    parentId: '10',
    folderPath: '书签栏 / (5) 前端收藏 - 知乎',
    url: 'https://juejin.cn/post/1',
    originalTitle: '(12) React 19 发布日志 - 稀土掘金',
    cleanedTitle: 'React 19 发布日志',
    appliedRules: ['unread-prefix', 'site-suffix']
  })

  assert.equal(scanResult.items[1].bookmarkId, '201')
  assert.equal(scanResult.items[1].folderPath, '书签栏 / 视频教程')
  assert.equal(scanResult.items[1].cleanedTitle, 'Go 并发编程')
  assert.deepEqual(scanResult.items[1].appliedRules, ['whitespace', 'site-suffix'])

  assert.equal(scanResult.items[2].bookmarkId, '202')
  assert.equal(scanResult.items[2].cleanedTitle, '内部架构手册')
  assert.deepEqual(scanResult.items[2].appliedRules, ['custom-suffix'])

  assert.deepEqual(scanResult.ruleCounts, {
    'unread-prefix': 1,
    'site-suffix': 2,
    'custom-suffix': 1,
    whitespace: 1
  })

  assert.deepEqual(scanResult.folders, [
    '书签栏 / (5) 前端收藏 - 知乎',
    '书签栏 / 视频教程'
  ])
})

test('cleanBookmarkTitle stays fast on 15,000 spaces with normalizeWhitespace disabled', () => {
  const trailingSpacesBuiltin = `文章标题${' '.repeat(15_000)}`
  const spacedBuiltinMatch = `文章标题${' '.repeat(15_000)} - 知乎`
  const spacedCustomNoSeparator = `内部文档${' '.repeat(15_000)}公司内网`
  const spacedCustomWithSeparator = `内部文档 -${' '.repeat(15_000)}公司内网`

  const startedAt = performance.now()
  const untouchedResult = cleanBookmarkTitle(trailingSpacesBuiltin, {
    normalizeWhitespace: false,
    customSuffixes: ['公司内网']
  })
  const builtinResult = cleanBookmarkTitle(spacedBuiltinMatch, {
    normalizeWhitespace: false
  })
  const customNoSepResult = cleanBookmarkTitle(spacedCustomNoSeparator, {
    normalizeWhitespace: false,
    customSuffixes: ['公司内网']
  })
  const customWithSepResult = cleanBookmarkTitle(spacedCustomWithSeparator, {
    normalizeWhitespace: false,
    customSuffixes: ['公司内网']
  })
  const elapsedMs = performance.now() - startedAt

  assert.ok(elapsedMs < 100, `expected 15,000-space titles to finish in <100ms, got ${elapsedMs.toFixed(1)}ms`)
  assert.equal(untouchedResult.changed, false)
  assert.equal(builtinResult.changed, true)
  assert.equal(builtinResult.cleanedTitle, '文章标题')
  assert.equal(customNoSepResult.changed, true)
  assert.equal(customNoSepResult.cleanedTitle, '内部文档')
  assert.equal(customWithSepResult.changed, true)
  assert.equal(customWithSepResult.cleanedTitle, '内部文档')
})

test('cleanBookmarkTitle avoids Unicode case-length mis-slicing on dotted capital I', () => {
  const mismatchResult = cleanBookmarkTitle('ABCDİ', {
    customSuffixes: ['i\u0307']
  })
  assert.equal(mismatchResult.changed, false)
  assert.equal(mismatchResult.cleanedTitle, 'ABCDİ')
  assert.deepEqual(mismatchResult.appliedRules, [])

  const exactUnicodeResult = cleanBookmarkTitle('ABCDİ', {
    customSuffixes: ['İ']
  })
  assert.equal(exactUnicodeResult.changed, true)
  assert.equal(exactUnicodeResult.cleanedTitle, 'ABCD')
  assert.deepEqual(exactUnicodeResult.appliedRules, ['custom-suffix'])
})
