import {
  MAX_NEWTAB_NOTES_LENGTH,
  NEWTAB_NOTES_STORAGE_KEY,
  loadNewtabNotesDetailed,
  loadNewtabNotesState,
  saveNewtabNotesState
} from './newtab-widgets-data.js'

type NotesConflict = { content: string; again: boolean }
type NotesView = {
  content: string; revision: number; hydrated: boolean; loadError: string; saveError: string
  conflict: NotesConflict | null; resolving: boolean; announcement: string
}

const emptyView: NotesView = {
  content: '', revision: 0, hydrated: false, loadError: '', saveError: '',
  conflict: null, resolving: false, announcement: ''
}

function createNotesSession() {
  let view = emptyView
  let baseline = ''
  let dirty = false
  let views = 0
  let attachment = 0
  let readGeneration = 0
  let busy = false
  let refreshAfter = false
  let recheckShownVersion = false
  let timer: ReturnType<typeof setTimeout> | null = null
  const listeners = new Set<() => void>()

  function update(changes: Partial<NotesView>) {
    view = { ...view, ...changes }
    for (const listener of listeners) listener()
  }

  function cancelTimer() {
    if (timer !== null) clearTimeout(timer)
    timer = null
  }

  function forgetCleanView() {
    if (!views && !busy && !dirty) {
      baseline = ''
      view = emptyView
    }
  }

  function adopt(content: string, announcement = view.conflict ? '' : view.announcement) {
    cancelTimer()
    dirty = false
    baseline = content
    update({ content, revision: view.revision + Number(content !== view.content), conflict: null, saveError: '', announcement })
  }

  function showConflict(content: string, again: boolean) {
    cancelTimer()
    dirty = true
    update({ conflict: { content, again }, saveError: '', announcement: again
      ? '外部便签再次更新，未覆盖，请重新确认' : '其他标签页已更新便签，可载入最新或覆盖保存' })
  }

  async function refresh() {
    if (busy) {
      refreshAfter = true
      return
    }
    const request = ++readGeneration
    const result = await loadNewtabNotesDetailed()
    if (!views || request !== readGeneration) return
    if (!result.ok) {
      const detail = result.error || '读取便签失败，请重试。'
      console.warn('读取速记便签失败。', detail)
      update({ ...(!dirty || !view.hydrated ? { hydrated: false, loadError: detail }
        : { saveError: '读取最新便签失败，草稿已保留' }), announcement: '便签读取失败，请重试' })
      return
    }
    const incoming = result.state.content
    const checkShown = recheckShownVersion
    recheckShownVersion = false
    if (!view.hydrated || view.loadError) update({ hydrated: true, loadError: '' })
    if (!dirty || incoming === view.content) adopt(incoming)
    else if (view.conflict) {
      if (checkShown && incoming !== view.conflict.content) showConflict(incoming, true)
    } else if (incoming !== baseline) showConflict(incoming, false)
  }

  function finish() {
    busy = false
    if (view.resolving) update({ resolving: false })
    const next = refreshAfter
    refreshAfter = false
    if (views && next) void refresh()
    forgetCleanView()
  }

  async function save(shown: NotesConflict | null = null) {
    if (busy || !view.hydrated || view.loadError || !dirty || view.conflict !== shown) return
    cancelTimer()
    busy = true
    readGeneration++
    let expected = shown?.content ?? baseline
    let overwrite = shown !== null
    update({ saveError: '', ...(overwrite && { resolving: true, announcement: '正在覆盖保存便签' }) })
    try {
      while (dirty) {
        const result = await saveNewtabNotesState(view.content, expected)
        if (result.state.content === view.content) {
          adopt(result.state.content, overwrite ? (result.status === 'saved' ? '已用当前内容覆盖保存' : '便签内容已一致，无需覆盖') : undefined)
          return
        }
        if (result.status === 'conflict') { showConflict(result.state.content, overwrite); return }
        expected = baseline = result.state.content
        overwrite = false
        cancelTimer()
        if (view.conflict) update({ conflict: null, resolving: false })
      }
    } catch (error) {
      cancelTimer()
      console.warn('保存速记便签失败。', error)
      const message = overwrite ? '覆盖保存失败，草稿已保留' : '保存失败，草稿已保留'
      update({ saveError: message, announcement: message })
    } finally { finish() }
  }

  function flush() { cancelTimer(); void save() }

  function edit(text: string) {
    if (!view.hydrated || view.loadError) return
    dirty = true
    update({ content: text.slice(0, MAX_NEWTAB_NOTES_LENGTH), revision: view.revision + 1, saveError: '', announcement: '' })
    cancelTimer()
    if (!view.conflict) timer = setTimeout(flush, 300)
  }

  async function loadLatest(shown: NotesConflict) {
    if (busy || !view.hydrated || view.loadError || view.conflict !== shown) return
    const revision = view.revision
    const source = attachment
    busy = true
    readGeneration++
    cancelTimer()
    update({ resolving: true, saveError: '', announcement: '正在读取最新便签' })
    try {
      const latest = await loadNewtabNotesState()
      if (source !== attachment || !views) {
        if (view.announcement === '正在读取最新便签') update({ announcement: '草稿已保留，可载入最新或覆盖保存' })
        return
      }
      if (revision !== view.revision && view.content !== latest.content) {
        showConflict(latest.content, true)
        update({ announcement: '载入期间仍有编辑，草稿已保留' })
      } else adopt(latest.content, '已载入其他标签页的最新便签')
    } catch (error) {
      console.warn('载入最新速记便签失败。', error)
      update({ saveError: '载入最新失败，草稿已保留', announcement: '载入最新失败，草稿已保留' })
    } finally { finish() }
  }

  function onChange(changes: Record<string, chrome.storage.StorageChange>, area: string) {
    if (area === 'local' && NEWTAB_NOTES_STORAGE_KEY in changes) void refresh()
  }

  function attach() {
    const changed = typeof chrome !== 'undefined' ? chrome.storage?.onChanged : undefined
    if (++views === 1) {
      recheckShownVersion = true
      changed?.addListener(onChange)
      void refresh()
    }
    return () => {
      if (--views) return
      attachment++
      readGeneration++
      changed?.removeListener(onChange)
      cancelTimer()
      if (dirty && !view.saveError && !view.conflict) void save()
      forgetCleanView()
    }
  }

  return { getSnapshot: () => view, subscribe(listener: () => void) {
    listeners.add(listener)
    return () => { listeners.delete(listener) }
  }, attach, refresh, edit, flush, save, loadLatest, announce: (announcement: string) => update({ announcement }) }
}

const sessions = new WeakMap<Document, ReturnType<typeof createNotesSession>>()

export function getNewtabNotesSession(owner = typeof document === 'undefined' ? null : document) {
  if (!owner) return createNotesSession()
  const existing = sessions.get(owner)
  if (existing) return existing
  const session = createNotesSession()
  sessions.set(owner, session)
  return session
}
