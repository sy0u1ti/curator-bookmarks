import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { runInNewContext } from 'node:vm'
import { transformSync } from 'esbuild'

const source = await readFile(
  new URL('./service-worker.ts', import.meta.url),
  'utf8'
)

function readFunction(name, nextName) {
  const start = source.indexOf(`function ${name}`)
  const next = source.indexOf(`function ${nextName}`, start + 1)
  assert.ok(start >= 0, `${name} must exist`)
  assert.ok(next > start, `${nextName} must follow ${name}`)
  return source.slice(start, next)
}

const retryPolicy = readFunction(
  'isRetryableAutoAnalyzeError',
  'markAutoAnalyzeQueueEntryFailed'
)
assert.match(
  retryPolicy,
  /error instanceof AiRuntimeError[\s\S]*error\.kind === 'configuration' \|\| error\.kind === 'permission'[\s\S]*return false/,
  'configuration and permission errors must be terminal'
)
assert.match(
  retryPolicy,
  /\[401, 403, 404\]\.includes\(status\)[\s\S]*return false/,
  'authentication and missing-endpoint provider errors must be terminal'
)
assert.match(
  retryPolicy,
  /\[400, 415, 422\]\.includes\(status\) && !error\.retryable[\s\S]*return false/,
  'explicitly non-retryable request and media errors must be terminal'
)
assert.match(
  retryPolicy,
  /error\.kind === 'network'[\s\S]*return error\.retryable[\s\S]*error\.kind === 'abort'[\s\S]*\/超时\/\.test\(error\.message\)/,
  'only retryable network errors and timeouts should be treated as transient'
)

const queueFailure = readFunction(
  'markAutoAnalyzeQueueEntryFailed',
  'removeAutoAnalyzeQueueEntry'
)
assert.match(
  queueFailure,
  /const willRetry = retryable && attempts < AUTO_ANALYZE_QUEUE_MAX_ATTEMPTS/,
  'queue retries must require an explicitly transient failure'
)
assert.match(
  queueFailure,
  /return willRetry[\s\S]*nextRunAt:[\s\S]*: \[\]/,
  'terminal failures must be removed instead of being scheduled again'
)
const queueRemoval = readFunction(
  'removeAutoAnalyzeQueueEntry',
  'updateAutoAnalyzeQueue'
)
assert.match(
  queueRemoval,
  /Promise<AutoAnalyzeQueueEntry\[]>[\s\S]*return updateAutoAnalyzeQueue/,
  'queue removal must return the remaining entries for a stable status handoff'
)

const queueProcessor = readFunction(
  'processAutoAnalyzeQueueEntry',
  'invalidateAutoAnalyzeFolders'
)
assert.match(
  queueProcessor,
  /const retryable = isRetryableAutoAnalyzeError\(error\)[\s\S]*markAutoAnalyzeQueueEntryFailed\([\s\S]*\{ retryable \}/,
  'the queue processor must classify an error before deciding whether to retry'
)
assert.match(
  queueProcessor,
  /failureDisposition\.willRetry[\s\S]*已安排稍后重试[\s\S]*不可重试的错误/,
  'status details must distinguish scheduled retries from terminal failures'
)
assert.match(
  queueProcessor,
  /maxAttempts: failureDisposition\.willRetry[\s\S]*AUTO_ANALYZE_QUEUE_MAX_ATTEMPTS[\s\S]*failureDisposition\.attempts/,
  'terminal failures must not advertise a retry that was not scheduled'
)
assert.ok(
  queueProcessor.indexOf('scheduleAutoAnalyzeQueueAlarm(AUTO_ANALYZE_QUEUE_WATCHDOG_MS)') <
    queueProcessor.indexOf('runAutoAnalysisForBookmark(entry)'),
  'a persistent watchdog alarm must be armed before long page and AI requests begin'
)
const queueLoop = readFunction(
  'processAutoAnalyzeQueue',
  'processAutoAnalyzeQueueEntry'
)
assert.match(
  queueLoop,
  /if \(autoAnalyzeQueueProcessing\) \{[\s\S]*scheduleAutoAnalyzeQueueAlarm\(AUTO_ANALYZE_QUEUE_WATCHDOG_MS\)[\s\S]*return/,
  'a watchdog firing during a live run must rearm itself'
)
assert.match(
  queueLoop,
  /finally \{[\s\S]*await settleAutoAnalyzeQueueStatus\(\)[\s\S]*autoAnalyzeQueueProcessing = false/,
  'queue status must settle once after the processing loop instead of disappearing between entries'
)
assert.match(
  source,
  /chrome\.runtime\.onInstalled\.addListener\([\s\S]*resumeAutoAnalyzeQueue\(\)[\s\S]*chrome\.runtime\.onStartup\.addListener\([\s\S]*resumeAutoAnalyzeQueue\(\)/,
  'installation and browser startup must recover a persisted non-empty queue'
)

const enqueue = readFunction(
  'enqueueAutoAnalyzeBookmark',
  'persistAutoBookmarkTagAnalysis'
)
assert.match(
  enqueue,
  /Promise<AutoAnalyzeEnqueueResult>/,
  'enqueue must return an explicit admission result'
)
assert.match(
  enqueue,
  /entries\.length >= AUTO_ANALYZE_QUEUE_LIMIT[\s\S]*accepted: false[\s\S]*reason: 'queue-full'[\s\S]*return entries/,
  'a full queue must preserve existing work and reject the new entry'
)
assert.doesNotMatch(
  enqueue,
  /\.slice\(0,\s*AUTO_ANALYZE_QUEUE_LIMIT\)/,
  'enqueue must never truncate old queue entries'
)

const normalizeQueue = readFunction(
  'normalizeAutoAnalyzeQueue',
  'pruneAutoAnalyzeQueue'
)
const pruneQueue = readFunction(
  'pruneAutoAnalyzeQueue',
  'loadAutoAnalyzeSettings'
)
assert.doesNotMatch(
  normalizeQueue + pruneQueue,
  /\.slice\(0,\s*AUTO_ANALYZE_QUEUE_LIMIT\)/,
  'loading or pruning a queue must not silently discard overflow entries'
)
const queueUpdate = readFunction(
  'updateAutoAnalyzeQueue',
  'loadAutoAnalyzeQueue'
)
assert.match(
  queueUpdate,
  /let entries = pruneAutoAnalyzeQueue\(await loadAutoAnalyzeQueue\(\), now\)[\s\S]*?update\.updater\(entries\)/,
  'expired jobs must be pruned before queue-capacity admission is evaluated'
)

const inboxCapture = readFunction(
  'captureCurrentTabToInbox',
  'getActiveTab'
)
assert.match(
  inboxCapture,
  /const enqueueResult = await enqueueAutoAnalyzeBookmark[\s\S]*enqueueResult\.accepted === false[\s\S]*status: 'failed'[\s\S]*maxAttempts: 0[\s\S]*return[\s\S]*scheduleAutoAnalyzeQueueProcessing/,
  'Inbox capture must publish a failed status and stop when admission is rejected'
)

const createdHandler = readFunction(
  'handleBookmarkCreatedForAutoAnalysis',
  'processAutoAnalyzeQueue'
)
assert.match(
  createdHandler,
  /const enqueueResult = await enqueueAutoAnalyzeBookmark[\s\S]*enqueueResult\.accepted === false[\s\S]*status: 'failed'[\s\S]*maxAttempts: 0[\s\S]*return[\s\S]*status: 'queued'/,
  'bookmark creation must not publish queued after queue admission is rejected'
)

const runAnalysis = readFunction(
  'runAutoAnalysisForBookmark',
  'scheduleAutoAnalyzeQueueProcessing'
)
assert.doesNotMatch(
  runAnalysis,
  /clearAutoAnalyzeStatusForBookmark/,
  'an individual queue entry must not clear the shared queue status'
)
const latestRead = runAnalysis.indexOf('const latestBookmark = await getBookmarkById(bookmarkId)')
const conflictCheck = runAnalysis.indexOf('getAutoBookmarkMutationConflict(bookmark, latestBookmark)')
const baseTagPersist = runAnalysis.indexOf(
  'await persistAutoBookmarkTagAnalysis({',
  runAnalysis.indexOf('const preMutationFolderPath')
)
const folderCreate = runAnalysis.indexOf('await ensureBookmarkFolderPath(recommendation.path, analysis.supportedFolder?.id)')
const postFolderRead = runAnalysis.indexOf(
  'await getBookmarkById(bookmarkId)',
  folderCreate
)
const bookmarkMove = runAnalysis.indexOf('await moveBookmarkNode(bookmarkId, folderId)')
const preRenameRead = runAnalysis.indexOf(
  'await getBookmarkById(bookmarkId)',
  bookmarkMove
)
const bookmarkRename = runAnalysis.indexOf("await updateBookmarkNode(bookmarkId, { title: suggestedTitle })")
assert.ok(
  latestRead >= 0 &&
    latestRead < conflictCheck &&
    conflictCheck < baseTagPersist &&
    baseTagPersist < folderCreate &&
    folderCreate < postFolderRead &&
    postFolderRead < bookmarkMove &&
    bookmarkMove < preRenameRead &&
    preRenameRead < bookmarkRename,
  'analysis must persist and revalidate URL/title/parent before folder creation, move, and rename'
)
assert.match(
  runAnalysis,
  /return withAvailabilityAutoAnalysisMutationLock\(\(\) => commitAutoAnalysis\(analysis, recommendation\)\)/,
  'post-AI bookmark writes must share the global availability mutation lock'
)
const targetFolderValidation = runAnalysis.indexOf('!await isCurrentAutoTarget(recommendation)')
assert.ok(
  targetFolderValidation > conflictCheck && targetFolderValidation < baseTagPersist,
  'an existing target must be checked inside the lock before writing'
)
assert.match(
  runAnalysis,
  /await readBookmarkFolder\(recommendation\.folderId, getBookmarkById\)[\s\S]*!target\.managed[\s\S]*target\.title === recommendation\.title[\s\S]*=== recommendation\.path/,
  'target validation must use the complete live folder path and reject managed folders'
)
assert.match(
  runAnalysis,
  /const targetConflict =[\s\S]*completeAutoAnalysisWithMutationConflict\([\s\S]*?, null\s*\)[\s\S]*return targetConflict\(initialBookmark\)/,
  'a changed or deleted target folder must fall back to review without retaining a stale target'
)

const conflictBranchStart = runAnalysis.indexOf('if (mutationConflict)')
const recommendationBranchStart = runAnalysis.indexOf('if (!recommendation)', conflictBranchStart)
const conflictBranch = runAnalysis.slice(conflictBranchStart, recommendationBranchStart)
assert.match(
  conflictBranch,
  /return completeAutoAnalysisWithMutationConflict\(/,
  'a changed bookmark must use the non-mutating conflict completion path'
)
assert.doesNotMatch(
  conflictBranch,
  /ensureBookmarkFolderPath|moveBookmarkNode|updateBookmarkNode/,
  'the conflict branch must not create folders, move, or rename'
)
const conflictCompletion = readFunction(
  'completeAutoAnalysisWithMutationConflict',
  'scheduleAutoAnalyzeQueueProcessing'
)
assert.match(
  conflictCompletion,
  /await persistAutoBookmarkTagAnalysis\([\s\S]*status: 'needs-review'[\s\S]*未自动移动或改名/,
  'a title or parent change must retain analysis data and require review without mutation'
)
assert.match(
  conflictCompletion,
  /if \(latestBookmark\.url !== bookmarkRecord\.url\) return stopOutdatedAnalysis\(entry, inboxItem\)[\s\S]*await persistAutoBookmarkTagAnalysis/,
  'a URL change must stop before writing tags'
)

const finalCommit = runAnalysis.slice(runAnalysis.indexOf('const preMutationFolderPath'))
assert.match(
  finalCommit,
  /await persistAutoBookmarkTagAnalysis\([\s\S]*ensureBookmarkFolderPath/,
  'base tag persistence must finish before any folder or bookmark mutation'
)
const metadataRefresh = finalCommit.slice(
  finalCommit.indexOf('let tagMetadataRefreshError'),
  finalCommit.indexOf('if (inboxItem)')
)
assert.match(
  metadataRefresh,
  /await persistAutoBookmarkTagAnalysis\([\s\S]*\.catch\([\s\S]*tagMetadataRefreshError/,
  'post-mutation metadata refresh failures must not retry already-applied mutations'
)
assert.match(
  finalCommit,
  /const liveFinalFolderPath = await getBookmarkFolderPath\([\s\S]*const finalFolderPath = liveFinalFolderPath/,
  'completed metadata and status must use the bookmark actual current parent path'
)
assert.doesNotMatch(
  finalCommit.slice(
    finalCommit.indexOf('const liveFinalFolderPath'),
    finalCommit.indexOf('let tagMetadataRefreshError')
  ),
  /recommendation\.path|recommendation\.title/,
  'the final path must not reuse the pre-AI recommendation snapshot'
)
assert.match(
  finalCommit,
  /const completionWarning[\s\S]*lastError: completionWarning[\s\S]*detail: \[[\s\S]*completionWarning/,
  'non-fatal mutation and metadata warnings must remain visible to the user'
)

assert.match(
  source,
  /throw new AiRuntimeError\(\s*'permission',\s*'缺少 AI 服务地址访问权限/,
  'missing provider permission must be represented as a deterministic AI runtime error'
)
assert.match(
  source,
  /chrome\.bookmarks\.onCreated\.addListener\([\s\S]*?invalidateAutoAnalyzeFolders\(\)[\s\S]*?chrome\.bookmarks\.onRemoved\.addListener\([\s\S]*?invalidateAutoAnalyzeFolders\(\)[\s\S]*?chrome\.bookmarks\.onChanged\.addListener\([\s\S]*?invalidateAutoAnalyzeFolders\(bookmarkId\)[\s\S]*?chrome\.bookmarks\.onMoved\.addListener\([\s\S]*?invalidateAutoAnalyzeFolders\(bookmarkId\)/,
  'folder additions, removals, renames and moves invalidate the directory snapshot'
)

const fetchText = readFunction(
  'fetchAutoTextWithTimeout',
  'readAutoResponseTextWithLimit'
)
const pageContextBuilder = readFunction(
  'buildAutoPageContext',
  'buildAutoPageContentFromHtml'
)
const readText = readFunction(
  'readAutoResponseTextWithLimit',
  'isAutoAbortError'
)
assert.match(
  fetchText,
  /const text = await readAutoResponseTextWithLimit\([\s\S]*finally \{[\s\S]*clearTimeout\(timeoutId\)/,
  'the auto-analysis request timeout must cover the full response body'
)
assert.match(
  readText,
  /content-length[\s\S]*getReader\(\)[\s\S]*bytesRead > normalizedMaxBytes/,
  'direct and Jina page responses must enforce declared and streamed body limits'
)
assert.doesNotMatch(
  runAnalysis,
  /fetchWithAutoTimeout/,
  'auto-analysis must not use the old headers-only timeout helper'
)
assert.match(
  pageContextBuilder,
  /Math\.min\(settings\.timeoutMs, AI_NAMING_CONTENT_FETCH_TIMEOUT_MS\)/,
  'auto-analysis page extraction must keep its shorter content-fetch timeout'
)
assert.match(
  source,
  /requestSmartClassification[\s\S]*requestStructuredAiOutput[\s\S]*timeoutMs: settings\.timeoutMs|requestAutoClassification[\s\S]*requestStructuredAiOutput[\s\S]*timeoutMs: settings\.timeoutMs/,
  'auto-analysis model requests must retain the full configured AI timeout'
)

assert.doesNotMatch(runAnalysis, /loadAiFolderEvidence|createAiFolderProfileIndex/)
assert.match(source, /await lookupAiFolders\(folders,/)
assert.match(runAnalysis, /pageContext\.extractionStatus === 'failed' \|\| pageContext\.extractionStatus === 'fallback'\s*\? null/)

// MV3 chrome.alarms.create returns a Promise when no callback is passed and rejects during shutdown.
const unawaitedAlarmCreates = []
for (const match of source.matchAll(/(?<!await\s)chrome\.alarms\.create\(/g)) {
  let depth = 1
  let cursor = match.index + match[0].length
  while (cursor < source.length && depth > 0) {
    const ch = source[cursor]
    if (ch === '(') depth += 1
    else if (ch === ')') depth -= 1
    cursor += 1
  }
  const callText = source.slice(match.index, cursor)
  const trailing = source.slice(cursor, cursor + 16)
  if (!callText.includes('=>') && !trailing.includes('.catch(')) {
    unawaitedAlarmCreates.push(callText)
  }
}
assert.deepEqual(
  unawaitedAlarmCreates,
  [],
  'chrome.alarms.create calls must handle Promise rejection or pass a callback to avoid shutdown unhandledrejection'
)
await import('./auto-analysis-flow.test.mjs')

console.log('Service worker auto-analysis boundary contract tests passed.')
