import { downloadBlobFile } from '../shared/download.js'
import { describeDownloadReason, type ArchiveDownloadState } from './archive-single-copy.js'

/** Resolves true once the browser accepted the download; later states keep arriving through onState. */
export function startArchiveDownload(
  fileName: string,
  blob: Blob,
  onState: (state: ArchiveDownloadState) => void
): Promise<boolean> {
  const emit = (status: ArchiveDownloadState['status'], reason = '') => onState({ status, fileName, size: blob.size, reason })

  return new Promise((resolve) => {
    let objectUrl = ''
    let downloadId: number | null = null
    let finished = false
    let changedEvent: typeof chrome.downloads.onChanged | null = null
    const earlyChanges: chrome.downloads.DownloadDelta[] = []

    const finish = (status: 'completed' | 'cancelled' | 'failed', code?: string) => {
      if (finished) return
      finished = true
      for (const release of [() => { if (objectUrl) URL.revokeObjectURL(objectUrl) }, () => changedEvent?.removeListener(handleChanged)]) {
        try {
          release()
        } catch (error) {
          console.warn('[Curator] 清理离线存档下载失败', error)
        }
      }
      emit(status, status === 'failed' ? describeDownloadReason(code) : '')
    }
    const applyState = (state: string | undefined, code: string | undefined) => {
      if (state === 'complete') finish('completed')
      else if (state === 'interrupted') finish(code === 'USER_CANCELED' ? 'cancelled' : 'failed', code)
    }
    const reportTrackingError = (error: unknown) => {
      console.warn('[Curator] 查询离线存档下载进度失败', error)
      if (!finished) emit('tracking-error')
    }
    function handleChanged(delta: chrome.downloads.DownloadDelta) {
      try {
        if (downloadId === null) earlyChanges.push(delta)
        else if (delta.id === downloadId) applyState(delta.state?.current, delta.error?.current)
      } catch (error) {
        reportTrackingError(error)
      }
    }

    try {
      const downloadsApi = chrome.downloads
      if (!downloadsApi) {
        downloadBlobFile(fileName, blob)
        emit('started')
        resolve(true)
        return
      }
      objectUrl = URL.createObjectURL(blob)
      changedEvent = downloadsApi.onChanged
      changedEvent.addListener(handleChanged)
      downloadsApi.download({ url: objectUrl, filename: fileName }, (id) => {
        try {
          const startError = chrome.runtime.lastError
          if (startError || typeof id !== 'number') {
            console.warn('[Curator] 离线存档下载未能发起', startError)
            applyState('interrupted', startError?.message)
            return
          }
          downloadId = id
          emit('started')
          earlyChanges.forEach(handleChanged)
          if (finished) return
          downloadsApi.search({ id }, (items) => {
            try {
              const searchError = chrome.runtime.lastError
              if (searchError) throw new Error(searchError.message)
              applyState(items[0]?.state, items[0]?.error)
            } catch (error) {
              reportTrackingError(error)
            }
          })
        } catch (error) {
          reportTrackingError(error)
        } finally {
          resolve(downloadId !== null)
        }
      })
    } catch (error) {
      console.warn('[Curator] 发起离线存档下载失败', error)
      finish('failed')
      resolve(false)
    }
  })
}
