import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { extractErrorMessage, formatActionError } from './error-utils.js'

const TARGET_COMPONENTS = [
  'src/newtab/components/NewtabRemindersModule.tsx',
  'src/newtab/components/widgets/SpacesReadLaterTab.tsx',
  'src/newtab/components/widgets/NotesSnippetsTab.tsx',
  'src/options/components/DomainRulesSection.tsx',
  'src/options/components/HighlightsLibraryPanel.tsx',
  'src/ui/components/BookmarkReminderDialog.tsx',
  'src/newtab/components/CustomBangsSection.tsx'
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
