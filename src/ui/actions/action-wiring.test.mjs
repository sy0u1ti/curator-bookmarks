import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import vm from 'node:vm'
import { transform } from 'esbuild'

// Execute the production handlers with isolated services, never a real extension profile.
async function handler(file, name, globals) {
  const source = await readFile(file, 'utf8')
  const match = new RegExp(`^(?:export )?(?:async )?function ${name}\\(`, 'm').exec(source)
  assert.ok(match, `${name} exists`)
  const tail = source.slice(match.index)
  const end = /\n(?:export )?(?:async )?function \w+\(/.exec(tail)
  const code = tail.slice(0, end?.index).replace(/^export /, '')
  const compiled = await transform(`${code}\nglobalThis.subject = ${name}`, { loader: 'ts' })
  const context = vm.createContext({ Error, Date, Blob, console, ...globals })
  vm.runInContext(compiled.code, context)
  return context
}
function deferred() {
  let resolve, reject
  const promise = new Promise((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
const idle = { status: 'idle', updatedAt: 0 }
const actionFeedback = status => ({ status, updatedAt: Date.now() })
const noop = () => {}
const optionsFile = 'src/options/options-controller.ts'
const tagRepoSource = await readFile('src/shared/repositories/tag-repository.ts', 'utf8')
const classifierStart = tagRepoSource.indexOf('const TAG_REPOSITORY_ERROR_CODES')
assert.ok(classifierStart >= 0, 'TAG_REPOSITORY_ERROR_CODES exists')
const classifierCompiled = await transform(
  tagRepoSource.slice(classifierStart).replace('export function classifyBookmarkTagErrorReason', 'function classifyBookmarkTagErrorReason') +
    '\nglobalThis.classifyBookmarkTagErrorReason = classifyBookmarkTagErrorReason',
  { loader: 'ts' }
)
const classifierContext = vm.createContext({ Set })
vm.runInContext(classifierCompiled.code, classifierContext)
const { classifyBookmarkTagErrorReason } = classifierContext

for (const success of [true, false]) {
  const service = deferred()
  const context = await handler(optionsFile, 'handleAiConnectivityTest', {
    actionFeedback, aiConnectionFeedback: idle,
    aiNamingState: {}, aiNamingManagerState: { settings: { timeoutMs: 30000 } },
    areAiProviderSettingsLocked: () => false,
    syncAiNamingSettingsDraftFromState: () => ({ baseUrl: 'https://fixture.invalid' }),
    validateAiNamingSettings: noop, resetAiNamingConnectivityState: noop,
    renderAvailabilitySection: noop, ensureAiNamingProviderPermission: async () => true,
    requestAiNamingConnectivityTest: () => service.promise,
    hydrateAiNamingPermissionState: async () => {},
    normalizeAiNamingConnectivityError: error => error.message
  })
  const running = context.subject()
  await Promise.resolve()
  assert.equal(context.aiConnectionFeedback.status, 'pending')
  if (success) service.resolve('Connected')
  else service.reject(new Error('Permission denied'))
  await running
  assert.equal(context.aiConnectionFeedback.status, success ? 'success' : 'error')
  assert.equal(context.aiNamingState.testingConnection, false)
}

for (const success of [true, false]) {
  const service = deferred()
  const settings = { baseUrl: 'https://fixture.invalid', apiKey: 'fake', apiStyle: 'chat', timeoutMs: 30000 }
  const context = await handler(optionsFile, 'handleFetchAiModels', {
    actionFeedback, aiModelsFeedback: idle, aiNamingState: {},
    aiNamingManagerState: { settings },
    areAiProviderSettingsLocked: () => false, syncAiNamingSettingsDraftFromState: noop,
    getAiProviderBaseUrlIssue: () => '', isAiProviderKeyConfigured: () => true,
    renderAiFetchModelsStatus: noop, renderAiNamingSection: noop,
    ensureAiNamingProviderPermission: async () => true, getAiModelsEndpoint: () => settings.baseUrl,
    AI_NAMING_FETCHED_MODELS_LIMIT: 100, AI_AUXILIARY_RESPONSE_MAX_BYTES: 10000,
    getAiProviderAuthHeaders: () => ({}), fetchTextWithRequestTimeout: () => service.promise,
    parseJsonResponseText: JSON.parse,
    parseAiModelCatalogPage: payload => ({ models: payload.data, nextPageUrl: null }),
    normalizeAiNamingFetchedModels: ids => ids, extractModelReasoningCapabilities: () => ({}),
    normalizeAiNamingSettings: value => value, saveAiNamingSettings: async () => {},
    recordPrivacyAudit: noop, getSafeAuditTarget: value => value
  })
  const running = context.subject()
  await Promise.resolve()
  assert.equal(context.aiModelsFeedback.status, 'pending')
  if (success) service.resolve({ response: { ok: true }, text: '{"data":[{"id":"fixture-model"}]}' })
  else service.reject(new Error('Unavailable'))
  await running
  assert.equal(context.aiModelsFeedback.status, success ? 'success' : 'error')
  assert.equal(context.aiNamingState.fetchingModels, false)
}

for (const [name, field] of [
  ['handleFullBackupExport', 'backup'],
  ['handleBookmarkHtmlExport', 'html'],
  ['handleBookmarkMarkdownExport', 'markdown']
]) {
  for (const success of [true, false]) {
    const service = deferred()
    let downloads = 0
    const context = await handler(optionsFile, name, {
      actionFeedback, classifyBookmarkTagErrorReason, exportFeedback: { backup: idle, html: idle, markdown: idle },
      backupRestoreState: { restoring: false, exporting: false },
      renderBackupRestoreSection: noop, createCuratorBackupFile: () => service.promise,
      getBookmarkTree: () => service.promise,
      loadBookmarkTagIndex: async () => ({ records: {} }),
      buildBookmarkHtmlExport: () => '<html></html>',
      buildBookmarkMarkdownExport: () => '# Bookmarks',
      getBackupFileName: () => 'fixture.json',
      downloadJsonFile: () => { downloads++ }, downloadBlobFile: () => { downloads++ }
    })
    const running = context.subject()
    assert.equal(context.exportFeedback[field].status, 'pending')
    for (const other of ['backup', 'html', 'markdown']) {
      if (other !== field) assert.equal(context.exportFeedback[other].status, 'idle')
    }
    if (success) service.resolve({ notes: [] })
    else service.reject(new Error('Storage unavailable'))
    await running
    assert.equal(context.exportFeedback[field].status, success ? 'success' : 'error')
    assert.equal(downloads, success ? 1 : 0)
    assert.equal(context.backupRestoreState.exporting, false)
  }
}
for (const [name, field] of [['handleBookmarkHtmlExport', 'html'], ['handleBookmarkMarkdownExport', 'markdown']]) {
  let failTags = true
  const downloadedBlobs = []
  const warnings = []
  const secretNote = '首行秘密笔记\n次行秘密笔记'
  const context = await handler(optionsFile, name, {
    actionFeedback, classifyBookmarkTagErrorReason, exportFeedback: { backup: idle, html: idle, markdown: idle },
    backupRestoreState: { restoring: false, exporting: false },
    renderBackupRestoreSection: noop,
    getBookmarkTree: async () => [{ id: '1', title: 'Bar', children: [{ id: 'b1', title: 'Site', url: 'https://site.invalid/' }] }],
    loadBookmarkTagIndex: async () => {
      if (failTags) throw Object.assign(new Error('无法读取标签与备注数据 https://site.invalid/ ' + secretNote), { code: 'tag-repository:read-indexeddb' })
      return { records: { b1: { bookmarkId: 'b1', manualTags: ['work'], tags: [], notes: secretNote } } }
    },
    getEffectiveBookmarkTags: record => record.manualTags,
    buildBookmarkHtmlExport: (_tree, options) => JSON.stringify(options),
    buildBookmarkMarkdownExport: (_tree, options) => JSON.stringify(options),
    downloadBlobFile: (_filename, blob) => { downloadedBlobs.push(blob) },
    console: { ...console, warn: (...args) => warnings.push(args) }
  })
  await context.subject()
  assert.equal(downloadedBlobs.length, 0, name + ' must not download when tags cannot be read')
  assert.equal(context.exportFeedback[field].status, 'error')
  assert.match(context.backupRestoreState.exportStatus, /无法读取标签与备注数据/)
  assert.doesNotMatch(context.backupRestoreState.exportStatus, /已导出/)
  assert.equal(warnings.length, 1)
  assert.equal(warnings[0][1].stage, 'options-export:' + field + '-read-tags')
  assert.equal(warnings[0][1].reason, 'tag-repository:read-indexeddb')
  assert.doesNotMatch(JSON.stringify(warnings), /秘密笔记|site\.invalid/)
  failTags = false
  await context.subject()
  assert.equal(downloadedBlobs.length, 1, name + ' retry after recovery downloads exactly one file')
  assert.equal(context.exportFeedback[field].status, 'success')
  const text = await downloadedBlobs[0].text()
  assert.match(text, /work/)
  assert.match(text, /首行秘密笔记\\n次行秘密笔记/)

  const concurrentWarnings = []
  const treeDeferred = deferred()
  const tagsDeferred = deferred()
  const concurrentContext = await handler(optionsFile, name, {
    actionFeedback, classifyBookmarkTagErrorReason, exportFeedback: { backup: idle, html: idle, markdown: idle },
    backupRestoreState: { restoring: false, exporting: false },
    renderBackupRestoreSection: noop,
    getBookmarkTree: () => treeDeferred.promise,
    loadBookmarkTagIndex: () => tagsDeferred.promise,
    buildBookmarkHtmlExport: () => '<html></html>',
    buildBookmarkMarkdownExport: () => '# md',
    downloadBlobFile: () => assert.fail('Must not download on concurrent read failure'),
    console: { ...console, warn: (...args) => concurrentWarnings.push(args) }
  })
  const runningConcurrent = concurrentContext.subject()
  treeDeferred.reject(new Error('tree read failed https://site.invalid/ 首行秘密笔记\n次行秘密笔记'))
  tagsDeferred.reject(new Error('tags read failed https://site.invalid/ 首行秘密笔记\n次行秘密笔记'))
  await runningConcurrent
  assert.equal(concurrentWarnings.length, 1)
  assert.equal(concurrentWarnings[0][1].stage, 'options-export:' + field + '-read-bookmarks')
  assert.equal(concurrentWarnings[0][1].reason, 'Error')
  assert.doesNotMatch(JSON.stringify(concurrentWarnings), /秘密笔记|site\.invalid/)
}
{
  const fullWarnings = []
  const fullContext = await handler(optionsFile, 'handleFullBackupExport', {
    actionFeedback, classifyBookmarkTagErrorReason, exportFeedback: { backup: idle },
    backupRestoreState: { restoring: false, exporting: false },
    renderBackupRestoreSection: noop,
    createCuratorBackupFile: async () => {
      throw Object.assign(new Error('backup failed https://site.invalid/ 首行秘密笔记\n次行秘密笔记'), {
        code: 'tag-repository:patient-consent-note'
      })
    },
    getBackupFileName: () => 'fixture.json',
    downloadJsonFile: () => assert.fail('Must not download'),
    console: { ...console, warn: (...args) => fullWarnings.push(args) }
  })
  await fullContext.subject()
  assert.equal(fullWarnings.length, 1)
  assert.equal(fullWarnings[0][1].stage, 'options-export:full-backup')
  assert.equal(fullWarnings[0][1].reason, 'unknown-error')
  assert.doesNotMatch(JSON.stringify(fullWarnings), /秘密笔记|site\.invalid|patient-consent-note/)

  const tagWarnings = []
  const tagContext = await handler(optionsFile, 'handleBookmarkTagExport', {
    actionFeedback, classifyBookmarkTagErrorReason, exportFeedback: { tags: idle }, aiNamingState: {},
    renderBackupControls: noop, renderAiNamingSection: noop, renderActiveOptionsSection: noop,
    getCurrentBookmarksForTagData: async () => [],
    loadBookmarkTagIndex: async () => {
      throw Object.assign(new Error('tags failed https://site.invalid/ 首行秘密笔记\n次行秘密笔记'), {
        code: 'tag-repository:patient-consent-note'
      })
    },
    buildBookmarkTagExport: () => ({ records: [] }),
    downloadJsonFile: () => assert.fail('Must not download'),
    console: { ...console, warn: (...args) => tagWarnings.push(args) }
  })
  await tagContext.subject()
  assert.equal(tagWarnings.length, 1)
  assert.equal(tagWarnings[0][1].stage, 'options-export:tags-read-tags')
  assert.equal(tagWarnings[0][1].reason, 'unknown-error')
  assert.doesNotMatch(JSON.stringify(tagWarnings), /秘密笔记|site\.invalid|patient-consent-note/)
}
{
  const context = await handler(optionsFile, 'handleBookmarkTagExport', {
    actionFeedback, classifyBookmarkTagErrorReason, exportFeedback: { tags: idle }, aiNamingState: {},
    renderBackupControls: noop, renderAiNamingSection: noop, renderActiveOptionsSection: noop,
    getCurrentBookmarksForTagData: async () => [], loadBookmarkTagIndex: async () => ({}),
    buildBookmarkTagExport: () => ({ records: [] }),
    downloadJsonFile: () => assert.fail('Empty exports must not download')
  })
  await context.subject()
  assert.equal(context.exportFeedback.tags.status, 'error', 'an empty export is not a successful export')
}

for (const outcome of ['success', 'error', 'stale']) {
  const service = deferred()
  const pending = new Set()
  let writes = 0
  let errors = 0
  const context = await handler('src/popup/popup-controller.ts', 'copyBookmarkUrl', {
    actionFeedback, popupCopyFeedback: new Map(), popupActionStateVersion: 0, popupSessionId: 1,
    state: { bookmarkMap: new Map([['fixture', { title: 'Fixture', url: 'https://fixture.invalid' }]]) },
    isPopupActionPending: (_, id) => pending.has(id),
    setPopupActionPending: (_, id, busy) => busy ? pending.add(id) : pending.delete(id),
    renderMainContent: noop, writeClipboardText: () => { writes++; return service.promise },
    showActivity: () => { errors++ }
  })
  const running = context.subject('fixture')
  await context.subject('fixture')
  assert.equal(writes, 1, 'repeated copies are deduplicated while pending')
  assert.equal(context.popupCopyFeedback.get('fixture').status, 'pending')
  if (outcome === 'stale') {
    context.popupSessionId++
    context.popupCopyFeedback.clear()
  }
  if (outcome === 'error') service.reject(new Error('Clipboard unavailable'))
  else service.resolve()
  await running
  assert.equal(context.popupCopyFeedback.get('fixture')?.status, outcome === 'stale' ? undefined : outcome)
  assert.equal(errors, outcome === 'error' ? 1 : 0)
}
for (const outcome of ['success', 'error', 'stale']) {
  const service = deferred()
  const context = await handler('src/newtab/newtab-controller.ts', 'copyActiveMenuBookmarkUrl', {
    actionFeedback, bookmarkCopyFeedback: idle, bookmarkMenuSession: 1,
    state: { menuBusy: false },
    getActiveMenuBookmark: () => ({ url: 'https://fixture.invalid' }),
    closeBookmarkMenu: noop, renderBookmarkMenu: noop,
    writeClipboardText: () => service.promise
  })
  context.isCurrentBookmarkMenuSession = session => session === context.bookmarkMenuSession
  const running = context.subject()
  assert.equal(context.bookmarkCopyFeedback.status, 'pending')
  if (outcome === 'stale') {
    context.bookmarkMenuSession++
    context.bookmarkCopyFeedback = idle
  }
  if (outcome === 'error') service.reject(new Error('Clipboard unavailable'))
  else service.resolve()
  await running
  assert.equal(context.bookmarkCopyFeedback.status, outcome === 'stale' ? 'idle' : outcome)
}
console.log('Production action wiring passed (15 isolated async scenarios).')
