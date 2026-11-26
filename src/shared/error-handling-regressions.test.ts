import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { extractErrorMessage, formatActionError } from './error-utils.js'
import { normalizeNaturalSearchAiError, validateNaturalSearchAiProvider } from '../popup/natural-search-ai.js'
import { validateSmartAiSettings } from '../popup/smart-classifier.js'
import { normalizeSmartError } from '../popup/smart-text.js'

const TARGET_COMPONENTS = [
  'src/newtab/components/NewtabRemindersModule.tsx',
  'src/newtab/components/widgets/SpacesReadLaterTab.tsx',
  'src/newtab/components/widgets/NotesSnippetsTab.tsx',
  'src/options/components/DomainRulesSection.tsx',
  'src/options/components/HighlightsLibraryPanel.tsx',
  'src/ui/components/BookmarkReminderDialog.tsx',
  'src/newtab/components/CustomBangsSection.tsx',
  'src/newtab/components/NewtabRssModule.tsx'
] as const

test('extractErrorMessage extracts meaningful detail from Error, object, and string inputs', () => {
  assert.equal(
    extractErrorMessage(new Error('  QUOTA_BYTES quota exceeded  '), 'fallback'),
    'QUOTA_BYTES quota exceeded'
  )
  assert.equal(extractErrorMessage(new Error('   '), 'fallback'), 'fallback')
  assert.equal(extractErrorMessage({ message: 'Permission denied' }, 'fallback'), 'Permission denied')
  assert.equal(extractErrorMessage({ message: '' }, 'fallback'), 'fallback')
  assert.equal(extractErrorMessage('Storage read failed', 'fallback'), 'Storage read failed')
  assert.equal(extractErrorMessage(null, 'fallback'), 'fallback')
  assert.equal(extractErrorMessage(undefined), '')
})

test('formatActionError preserves prefix without duplicating already-prefixed messages', () => {
  assert.equal(
    formatActionError('保存提醒失败', new Error('QUOTA_BYTES quota exceeded'), '保存提醒失败，请稍后重试'),
    '保存提醒失败：QUOTA_BYTES quota exceeded'
  )
  assert.equal(
    formatActionError('保存提醒失败', new Error('保存提醒失败：磁盘已满'), '保存提醒失败，请稍后重试'),
    '保存提醒失败：磁盘已满'
  )
  assert.equal(
    formatActionError('保存提醒失败', new Error(''), '保存提醒失败，请稍后重试'),
    '保存提醒失败，请稍后重试'
  )
})

test('R1-3 target components contain zero bare catch blocks or silent promise catches', () => {
  for (const relPath of TARGET_COMPONENTS) {
    const source = readFileSync(relPath, 'utf8')
    assert.doesNotMatch(
      source,
      /\bcatch\s*\{/,
      `${relPath} must not contain bare catch {} blocks`
    )
    assert.doesNotMatch(
      source,
      /\.catch\s*\(\s*\(\s*\)\s*=>/,
      `${relPath} must not contain silent .catch(() => ...) handlers`
    )
    assert.match(
      source,
      /console\.warn\(\[?'\[Curator\]|console\.warn\(`\[Curator\]/,
      `${relPath} must emit structured [Curator] console.warn logs`
    )
  }
})

test('NewtabRemindersModule guards unhydrated writes and surfaces bookmark tree failures', () => {
  const source = readFileSync('src/newtab/components/NewtabRemindersModule.tsx', 'utf8')
  const lineCount = source.split(/\r?\n/).length
  assert.ok(lineCount < 1000, `NewtabRemindersModule.tsx must stay under 1000 lines, got ${lineCount}`)
  assert.match(source, /setHydrated\(false\)/)
  assert.match(source, /setLoadError\(message\)/)
  assert.match(source, /id="newtab-reminders-retry-load"/)
  assert.match(source, /id="newtab-reminders-bookmark-retry"/)
  assert.match(source, /if \(!hydratedRef\.current \|\| Boolean\(loadErrorRef\.current\)\)/)
  assert.match(source, /console\.warn\('\[Curator\] 读取书签提醒失败', error\)/)
  assert.match(source, /console\.warn\('\[Curator\] 读取提醒书签选择器列表失败', error\)/)
  const pickerErrorMatch = source.match(
    /bookmarks === undefined && bookmarksLoadError && !bookmarksErrorDismissed[\s\S]*?newtab-reminders-bookmark-retry/
  )
  assert.ok(pickerErrorMatch, 'Expected floating bookmark picker error overlay with retry button')
  assert.match(pickerErrorMatch[0], /\babsolute\b/, 'Bookmark picker error must be positioned out of document flow to prevent reflow')
  assert.doesNotMatch(pickerErrorMatch[0], /\bpy-1\.5\b/, 'Bookmark picker error must obey 4px spacing grid')
  assert.doesNotMatch(pickerErrorMatch[0], /\bborder-ds-border-subtle\b/, 'Bookmark picker error must not add a nested card border inside popover')
  const promoteStart = source.indexOf('const promoteReminderBookmark = useCallback(')
  const promoteEnd = source.indexOf('const handleOpenSnapshot = useCallback(', promoteStart)
  assert.ok(promoteStart > 0 && promoteEnd > promoteStart, 'Expected promoteReminderBookmark handler')
  const promoteBody = source.slice(promoteStart, promoteEnd)
  assert.match(promoteBody, /const mutationOutcome = await runRemindersMutation\(/)
  assert.match(promoteBody, /if \(!mutationOutcome\) return createdId/)
})

test('SpacesReadLaterTab aborts promotion when live bookmark deduplication fails', () => {
  const source = readFileSync('src/newtab/components/widgets/SpacesReadLaterTab.tsx', 'utf8')
  const lineCount = source.split(/\r?\n/).length
  assert.ok(lineCount < 1000, `SpacesReadLaterTab.tsx must stay under 1000 lines, got ${lineCount}`)
  const dedupStart = source.indexOf('freshLookup = await fetchLiveBookmarkLookup()')
  const createIdx = source.indexOf('createPermanentBookmark(', dedupStart)
  assert.ok(dedupStart > 0 && createIdx > dedupStart, 'Expected live lookup before createPermanentBookmark')
  const dedupSection = source.slice(dedupStart, createIdx)
  assert.match(dedupSection, /console\.warn\('\[Curator\] 稍后阅读转存前书签查重失败', error\)/)
  assert.match(dedupSection, /return null/)
})

test('NotesSnippetsTab preserves error notice when copy-count persistence fails', () => {
  const source = readFileSync('src/newtab/components/widgets/NotesSnippetsTab.tsx', 'utf8')
  const lineCount = source.split(/\r?\n/).length
  assert.ok(lineCount < 1000, `NotesSnippetsTab.tsx must stay under 1000 lines, got ${lineCount}`)
  const copyHandlerMatch = source.match(/const handleCopySnippet = useCallback\(([\s\S]*?)\n  \)/)
  assert.ok(copyHandlerMatch, 'Expected handleCopySnippet callback')
  const body = copyHandlerMatch[1]
  const mutationIdx = body.indexOf('runStorageMutation(')
  const successIdx = body.indexOf('showNotice(`已复制「')
  assert.ok(mutationIdx > 0 && successIdx > mutationIdx, 'Success notice must only run after copy-count persistence succeeds')
  assert.match(body, /if \(!result\) \{\s*return\s*\}/)
  assert.match(body, /console\.warn\('\[Curator\] 更新常用片段使用次数失败', result\.error\)/)
})

test('NewtabRssModule enforces unhydrated write lock, retry UI, and aborts save when bookmark dedup fails', () => {
  const source = readFileSync('src/newtab/components/NewtabRssModule.tsx', 'utf8')
  assert.match(source, /setHydrated\(false\)/)
  assert.match(source, /setLoadError\(message\)/)
  assert.match(source, /id="newtab-rss-retry-load"/)
  assert.match(source, /console\.warn\('\[Curator\] 读取 RSS 订阅设置失败', error\)/)
  assert.match(source, /console\.warn\('\[Curator\] RSS 订阅未完成初始化，已拦截写入', guardMessage\)/)
  assert.match(source, /console\.warn\('\[Curator\] 更新 RSS 订阅源元信息失败', error\)/)
  assert.match(source, /console\.warn\('\[Curator\] 保存 RSS 订阅状态失败', error\)/)
  assert.match(source, /console\.warn\('\[Curator\] RSS 文章加入稍后阅读失败', error\)/)
  assert.match(source, /console\.warn\('\[Curator\] RSS 文章收藏到书签失败'/)

  const dedupStart = source.indexOf('const tree = await getBookmarkTree()')
  const sendIdx = source.indexOf("type: 'inbox:capture'", dedupStart)
  assert.ok(dedupStart > 0 && sendIdx > dedupStart, 'Expected live bookmark dedup check before inbox:capture')
  const dedupSlice = source.slice(dedupStart, sendIdx)
  assert.match(dedupSlice, /console\.warn\('\[Curator\] RSS 收藏前书签查重失败', error\)/)
  assert.match(dedupSlice, /\breturn\b/)
})

test('AI provider guidance copy and hash routes point consistently to AI 服务配置 (#ai-settings)', () => {
  const emptyAiSettings = {
    baseUrl: 'https://api.openai.com/v1',
    apiKey: '',
    model: '',
    apiStyle: 'auto',
    timeoutMs: 30000
  } as never

  assert.throws(
    () => validateNaturalSearchAiProvider(emptyAiSettings),
    (error: unknown) =>
      error instanceof Error &&
      error.message.includes('AI 服务配置') &&
      !error.message.includes('通用设置')
  )
  assert.throws(
    () => validateSmartAiSettings(emptyAiSettings),
    (error: unknown) =>
      error instanceof Error &&
      error.message.includes('AI 服务配置') &&
      !error.message.includes('通用设置')
  )

  const normalizedNaturalError = normalizeNaturalSearchAiError(new Error('请先到“AI 服务配置”配置“自定义 AI 服务”。'))
  assert.ok(normalizedNaturalError.includes('AI 服务配置'))
  assert.ok(!normalizedNaturalError.includes('通用设置'))

  const smartTimeoutMessage = normalizeSmartError({ name: 'AbortError' })
  assert.ok(smartTimeoutMessage.includes('AI 服务配置'))
  assert.ok(!smartTimeoutMessage.includes('通用设置'))

  const swSource = readFileSync('src/service-worker/service-worker.ts', 'utf8')
  assert.match(swSource, /自动分析未开启：请先在“AI 服务配置”中配置并保存 AI 服务。/)
  assert.match(swSource, /自动分析未开启：AI 服务地址无效，请在“AI 服务配置”中检查。/)

  const newtabController = readFileSync('src/newtab/newtab-controller.ts', 'utf8')
  assert.match(newtabController, /function openAiProviderSettings\(\): void \{\s*openOptionsHash\('#ai-settings'\)/)

  const popupController = readFileSync('src/popup/popup-controller.ts', 'utf8')
  assert.match(popupController, /const hash = target === 'ai-provider' \? 'ai-settings' : 'general'/)

  const optionsSectionStore = readFileSync('src/options/options-section-store.ts', 'utf8')
  assert.match(optionsSectionStore, /'configure-ai': '#ai-settings'/)
  assert.match(optionsSectionStore, /if \(hash === '#general:ai-provider'\) return 'ai-settings'/)
})
