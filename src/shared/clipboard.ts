export async function writeClipboardText(text: string, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted()
  const value = String(text ?? '')

  try {
    const clipboard = typeof navigator === 'undefined' ? undefined : navigator.clipboard
    if (clipboard?.writeText) {
      await clipboard.writeText(value)
      signal?.throwIfAborted()
      return
    }
  } catch {
    signal?.throwIfAborted()
    if (typeof document === 'undefined') {
      throw new Error('浏览器拒绝写入剪贴板。')
    }
  }

  if (typeof document === 'undefined') {
    throw new Error('Clipboard API is unavailable.')
  }

  const previousActive =
    document.activeElement instanceof HTMLElement ? document.activeElement : null
  const textarea = document.createElement('textarea')
  textarea.value = value
  textarea.readOnly = true
  textarea.style.position = 'fixed'
  textarea.style.top = '-9999px'
  textarea.style.left = '-9999px'
  const container = previousActive?.closest('[role="dialog"], [role="alertdialog"], dialog[open]') ?? document.body
  container.appendChild(textarea)

  try {
    textarea.focus({ preventScroll: true })
    signal?.throwIfAborted()
    textarea.select()
    signal?.throwIfAborted()
    if (document.activeElement !== textarea || !document.execCommand('copy')) {
      throw new Error('浏览器拒绝写入剪贴板。')
    }
  } finally {
    const restoreFocus = document.activeElement === textarea
    textarea.remove()
    if (restoreFocus && !signal?.aborted && previousActive?.isConnected) {
      previousActive.focus({ preventScroll: true })
    }
  }
}
