import {
  normalizeBookmarkNotes,
  normalizeBookmarkTags
} from '../shared/bookmark-tags.js'

export interface PopupEditBookmarkDraftBookmark {
  title?: string
  url?: string
  parentId?: string
  manualTags?: string[]
  notes?: string
}

export interface PopupEditBookmarkDraftInput {
  bookmark: PopupEditBookmarkDraftBookmark | null | undefined
  draftTitle: string
  draftUrl: string
  draftParentId: string
  draftManualTags?: string[]
  draftTagInput?: string
  draftNotes?: string
  metadataLoaded?: boolean
}

export interface PopupEditBookmarkDraftState {
  dirty: boolean
  titleChanged: boolean
  urlChanged: boolean
  parentChanged: boolean
  manualTagsChanged: boolean
  notesChanged: boolean
}

export interface PopupEditBookmarkSavePlan extends PopupEditBookmarkDraftState {
  updateChanges: { title?: string; url?: string } | null
  parentId: string
  manualTags: string[]
  notes: string
  metadataPatch: { manualTags?: string[]; notes?: string } | null
}

export interface PopupEditBookmarkDraftSnapshot {
  baseTitle: string
  baseUrl: string
  baseParentId: string
  baseManualTags: string[]
  baseNotes: string
  draftTitle: string
  draftUrl: string
  draftParentId: string
  draftManualTags: string[]
  draftTagInput: string
  draftNotes: string
  tagsDirty: boolean
  notesDirty: boolean
}

export interface PopupEditBookmarkConcurrentUpdate {
  title?: string
  url?: string
  parentId?: string
  manualTags?: string[]
  notes?: string
  syncBookmarkFields?: boolean
  syncMetadataFields?: boolean
}

export interface SyncedPopupEditBookmarkDraft extends PopupEditBookmarkDraftSnapshot {
  changed: boolean
}

export function displayNotesOnOneLine(notes: string): string {
  return notes.replace(/\n/g, ' ')
}

export function applySingleLineNotesEdit(notes: string, value: string): string {
  if (!notes.includes('\n')) return value
  const previous = displayNotesOnOneLine(notes)
  if (previous === value) return notes

  let start = 0
  while (start < Math.min(previous.length, value.length) && previous[start] === value[start]) start++
  let previousEnd = previous.length
  let nextEnd = value.length
  while (previousEnd > start && nextEnd > start && previous[previousEnd - 1] === value[nextEnd - 1]) {
    previousEnd--
    nextEnd--
  }
  return notes.slice(0, start) + value.slice(start, nextEnd) + notes.slice(previousEnd)
}

export function getPopupEditBookmarkDraftState(
  input: PopupEditBookmarkDraftInput
): PopupEditBookmarkDraftState {
  const bookmark = input.bookmark
  if (!bookmark) {
    return {
      dirty: false,
      titleChanged: false,
      urlChanged: false,
      parentChanged: false,
      manualTagsChanged: false,
      notesChanged: false
    }
  }

  const titleChanged = String(input.draftTitle || '') !== String(bookmark.title || '')
  const urlChanged = String(input.draftUrl || '') !== String(bookmark.url || '')
  const parentChanged = normalizeParentId(input.draftParentId) !== normalizeParentId(bookmark.parentId)
  const metadataLoaded = input.metadataLoaded !== false
  const tracksManualTags = metadataLoaded && (input.draftManualTags !== undefined || input.draftTagInput !== undefined)
  const initialManualTags = normalizeBookmarkTags(bookmark.manualTags)
  const nextManualTags = tracksManualTags
    ? resolveDraftManualTags(input.draftManualTags, input.draftTagInput)
    : initialManualTags
  const manualTagsChanged = tracksManualTags && !areTagListsEqual(initialManualTags, nextManualTags)
  const tracksNotes = metadataLoaded && input.draftNotes !== undefined
  const initialNotes = normalizeBookmarkNotes(bookmark.notes)
  const nextNotes = tracksNotes ? normalizeBookmarkNotes(input.draftNotes) : initialNotes
  const notesChanged = tracksNotes && nextNotes !== initialNotes

  return {
    dirty: titleChanged || urlChanged || parentChanged || manualTagsChanged || notesChanged,
    titleChanged,
    urlChanged,
    parentChanged,
    manualTagsChanged,
    notesChanged
  }
}

export function getPopupEditBookmarkSavePlan(
  input: PopupEditBookmarkDraftInput
): PopupEditBookmarkSavePlan {
  const state = getPopupEditBookmarkDraftState(input)
  const trimmedTitle = String(input.draftTitle || '').trim()
  const normalizedTitle = trimmedTitle || '未命名书签'
  const normalizedUrl = String(input.draftUrl || '').trim()
  const parentId = normalizeParentId(input.draftParentId)
  const metadataLoaded = input.metadataLoaded !== false
  const manualTags = metadataLoaded && (input.draftManualTags !== undefined || input.draftTagInput !== undefined)
    ? resolveDraftManualTags(input.draftManualTags, input.draftTagInput)
    : normalizeBookmarkTags(input.bookmark?.manualTags)
  const notes = metadataLoaded && input.draftNotes !== undefined
    ? normalizeBookmarkNotes(input.draftNotes)
    : normalizeBookmarkNotes(input.bookmark?.notes)
  const metadataPatch: { manualTags?: string[]; notes?: string } | null =
    state.manualTagsChanged || state.notesChanged
      ? {
          ...(state.manualTagsChanged ? { manualTags } : {}),
          ...(state.notesChanged ? { notes } : {})
        }
      : null
  const updateChanges: { title?: string; url?: string } | null =
    state.titleChanged || state.urlChanged
      ? {
          ...(state.titleChanged ? { title: normalizedTitle } : {}),
          ...(state.urlChanged ? { url: normalizedUrl } : {})
        }
      : null

  return {
    ...state,
    updateChanges,
    parentId,
    manualTags,
    notes,
    metadataPatch
  }
}

export function syncPopupEditBookmarkDraft(
  current: PopupEditBookmarkDraftSnapshot,
  latest: PopupEditBookmarkConcurrentUpdate
): SyncedPopupEditBookmarkDraft {
  let changed = false
  let baseTitle = current.baseTitle
  let baseUrl = current.baseUrl
  let baseParentId = current.baseParentId
  let baseManualTags = [...current.baseManualTags]
  let baseNotes = current.baseNotes
  let draftTitle = current.draftTitle
  let draftUrl = current.draftUrl
  let draftParentId = current.draftParentId
  let draftManualTags = [...current.draftManualTags]
  let draftTagInput = current.draftTagInput
  let draftNotes = current.draftNotes

  if (latest.syncBookmarkFields) {
    const titleDirty = current.draftTitle !== current.baseTitle
    const urlDirty = current.draftUrl !== current.baseUrl
    const parentDirty = normalizeParentId(current.draftParentId) !== normalizeParentId(current.baseParentId)

    if (!titleDirty && latest.title !== undefined) {
      const nextTitle = String(latest.title || '')
      if (nextTitle !== baseTitle || nextTitle !== draftTitle) {
        baseTitle = nextTitle
        draftTitle = nextTitle
        changed = true
      }
    }

    if (!urlDirty && latest.url !== undefined) {
      const nextUrl = String(latest.url || '')
      if (nextUrl !== baseUrl || nextUrl !== draftUrl) {
        baseUrl = nextUrl
        draftUrl = nextUrl
        changed = true
      }
    }

    if (!parentDirty && latest.parentId !== undefined) {
      const nextParentId = normalizeParentId(latest.parentId)
      if (
        nextParentId !== normalizeParentId(baseParentId) ||
        nextParentId !== normalizeParentId(draftParentId)
      ) {
        baseParentId = nextParentId
        draftParentId = nextParentId
        changed = true
      }
    }
  }

  if (latest.syncMetadataFields) {
    if (!current.tagsDirty) {
      const nextManualTags = normalizeBookmarkTags(latest.manualTags)
      if (
        !areTagListsEqual(baseManualTags, nextManualTags) ||
        !areTagListsEqual(draftManualTags, nextManualTags) ||
        draftTagInput !== ''
      ) {
        baseManualTags = [...nextManualTags]
        draftManualTags = [...nextManualTags]
        draftTagInput = ''
        changed = true
      }
    }

    if (!current.notesDirty) {
      const nextNotes = normalizeBookmarkNotes(latest.notes)
      if (nextNotes !== baseNotes || nextNotes !== draftNotes) {
        baseNotes = nextNotes
        draftNotes = nextNotes
        changed = true
      }
    }
  }

  return {
    baseTitle,
    baseUrl,
    baseParentId,
    baseManualTags,
    baseNotes,
    draftTitle,
    draftUrl,
    draftParentId,
    draftManualTags,
    draftTagInput,
    draftNotes,
    tagsDirty: current.tagsDirty,
    notesDirty: current.notesDirty,
    changed
  }
}

function normalizeParentId(parentId: unknown): string {
  return String(parentId || '').trim()
}

function resolveDraftManualTags(
  draftManualTags: string[] | undefined,
  draftTagInput: string | undefined
): string[] {
  const baseTags = Array.isArray(draftManualTags) ? draftManualTags : []
  const pendingTags = typeof draftTagInput === 'string' && draftTagInput.trim()
    ? normalizeBookmarkTags(draftTagInput)
    : []
  return normalizeBookmarkTags([...baseTags, ...pendingTags])
}

function areTagListsEqual(left: string[], right: string[]): boolean {
  if (left.length !== right.length) {
    return false
  }
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) {
      return false
    }
  }
  return true
}
