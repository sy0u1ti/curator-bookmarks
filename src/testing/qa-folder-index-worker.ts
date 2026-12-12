import { installFolderIndexer } from '../service-worker/folder-indexer.js'
import { readFolderIndexStatus } from '../shared/ai-folder-index-store.js'
import { normalizeAiNamingSettings } from '../options/sections/ai-settings.js'
import { isAiProviderConfigured } from '../shared/ai-provider-url.js'
import { STORAGE_KEYS } from '../shared/constants.js'

if (!chrome.runtime.getManifest().name.startsWith('Curator QA ')) throw new Error('Expected isolated QA extension')
let isWaiting = false
let release = () => {}
let gate: Promise<void> | undefined
chrome.alarms.create = new Proxy(chrome.alarms.create, {
  async apply(create, receiver, args) {
    if (gate && args[0] === 'curator-folder-index-resume') { isWaiting = true; await gate }
    return Reflect.apply(create, receiver, args)
  }
})

installFolderIndexer(async () => {
  const stored = await chrome.storage.local.get(STORAGE_KEYS.aiProviderSettings)
  return isAiProviderConfigured(normalizeAiNamingSettings(stored[STORAGE_KEYS.aiProviderSettings]))
})
chrome.runtime.onMessage.addListener((message, _sender, respond) => {
  if (message === 'qa-hold-index') {
    isWaiting = false
    gate = new Promise<void>(resolve => { release = resolve })
    respond(true); return
  }
  if (message === 'qa-index-waiting') { respond(isWaiting); return }
  if (message === 'qa-release-index') { gate = undefined; isWaiting = false; release(); respond(true); return }
  if (message === 'qa-worker-permission-requests') {
    respond((globalThis as typeof globalThis & { qaPermissionRequests: chrome.permissions.Permissions[] }).qaPermissionRequests)
    return
  }
  if (message !== 'qa-folder-index-status') return
  void readFolderIndexStatus().then(respond, () => respond(null))
  return true
})
