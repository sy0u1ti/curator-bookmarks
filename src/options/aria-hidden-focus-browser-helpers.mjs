import assert from 'node:assert/strict'

export function assertNoWarnings(consoleWarnings, label) {
  assert.equal(
    consoleWarnings.length,
    0,
    `${label}: expected zero Blocked aria-hidden warnings, got: ${JSON.stringify(consoleWarnings)}`
  )
}

export async function getActiveSummary(page) {
  return page.evaluate(() => {
    const el = document.activeElement
    if (!el) return null
    const dialog = el.closest('[role="dialog"]')
    const dialogLabelledBy = dialog?.getAttribute('aria-labelledby') || ''
    const dialogLabel =
      dialog?.getAttribute('aria-label') ||
      (dialogLabelledBy ? (document.getElementById(dialogLabelledBy)?.textContent || '').trim() : '')
    return {
      tag: el.tagName,
      id: el.id || '',
      role: el.getAttribute('role') || '',
      text: (el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 80),
      ariaLabel: el.getAttribute('aria-label') || '',
      ariaDisabled: el.getAttribute('aria-disabled') || '',
      disabled: 'disabled' in el ? Boolean(el.disabled) : false,
      inAriaHidden: Boolean(el.closest('[aria-hidden="true"]')),
      inInert: Boolean(el.closest('[inert]')),
      sectionId: el.closest('section')?.id || '',
      dialogRole: dialogLabel,
      popupLabel: el.closest('.base-select-popup')?.getAttribute('aria-label') || ''
    }
  })
}

export async function assertOperableFocus(page, label) {
  const active = await getActiveSummary(page)
  assert.ok(active, `${label}: activeElement missing`)
  assert.notEqual(active.tag, 'BODY', `${label}: focus must not fall to document.body`)
  assert.equal(active.inAriaHidden, false, `${label}: focus must not be inside aria-hidden="true"`)
  assert.equal(active.inInert, false, `${label}: focus must not be inside inert ancestor`)
  assert.equal(active.disabled, false, `${label}: focused element must not be disabled`)
  assert.notEqual(active.ariaDisabled, 'true', `${label}: focused element must not be aria-disabled`)
  return active
}

export async function getVisualStyleSnapshot(locator) {
  return locator.evaluate((el) => {
    const cs = getComputedStyle(el)
    return {
      outlineStyle: cs.outlineStyle,
      outlineWidth: cs.outlineWidth,
      outlineColor: cs.outlineColor,
      outlineOffset: cs.outlineOffset,
      boxShadow: cs.boxShadow,
      borderColor: cs.borderColor,
      backgroundColor: cs.backgroundColor
    }
  })
}

function assertVisibleFocusStyle(style, label) {
  const hasOutline =
    style.outlineStyle !== 'none' &&
    parseFloat(style.outlineWidth || '0') >= 1.5 &&
    style.outlineColor !== 'rgba(0, 0, 0, 0)'
  const hasShadow = Boolean(style.boxShadow && style.boxShadow !== 'none')
  assert.ok(
    hasOutline || hasShadow,
    `${label}: expected visible focus outline or ring, got ${JSON.stringify(style)}`
  )
}

export async function waitForFocusIndicatorChange(locator, beforeStyle, label) {
  let latest = null
  await locator.evaluate(() => true)
  const deadline = Date.now() + 3000
  while (Date.now() < deadline) {
    latest = await getVisualStyleSnapshot(locator)
    const changed =
      latest.outlineStyle !== beforeStyle.outlineStyle ||
      latest.outlineWidth !== beforeStyle.outlineWidth ||
      latest.outlineColor !== beforeStyle.outlineColor ||
      latest.boxShadow !== beforeStyle.boxShadow ||
      latest.borderColor !== beforeStyle.borderColor ||
      latest.backgroundColor !== beforeStyle.backgroundColor
    if (changed) {
      assertVisibleFocusStyle(latest, label)
      return latest
    }
    await locator.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => resolve())))
  }
  assert.fail(`${label}: focus indicator never changed from ${JSON.stringify(beforeStyle)}; latest=${JSON.stringify(latest)}`)
}

export async function getLiveAnnouncement(page, selector) {
  return page.locator(selector).evaluate((el) => (el.textContent || '').trim())
}

export async function waitForLiveAnnouncement(page, selector, expectedText, label) {
  try {
    await page.waitForFunction(
      ({ sel, text }) => {
        const el = document.querySelector(sel)
        return Boolean(el && (el.textContent || '').trim() === text)
      },
      { sel: selector, text: expectedText },
      { timeout: 6000 }
    )
  } catch (error) {
    const actual = await page.locator(selector).evaluate((el) => (el ? (el.textContent || '').trim() : null)).catch(() => null)
    throw new Error(`${label}: expected live region "${expectedText}", got "${actual}"`, { cause: error })
  }
}

async function getOperableTabbableKeys(page, containerSelector) {
  return page.evaluate((selector) => {
    const container = document.querySelector(selector)
    if (!container) return []
    const isOperable = (el) => {
      if (!(el instanceof HTMLElement)) return false
      if (el.hidden || el.closest('[hidden], [inert], [aria-hidden="true"]')) return false
      const cs = getComputedStyle(el)
      if (cs.display === 'none' || cs.visibility === 'hidden') return false
      if (el.getClientRects().length === 0) return false
      if ('disabled' in el && el.disabled) return false
      if (el.getAttribute('aria-disabled') === 'true') return false
      return el.tabIndex >= 0
    }
    return Array.from(
      container.querySelectorAll('button, input, textarea, select, a[href], [tabindex]')
    )
      .filter(isOperable)
      .map((el) => {
        const stableId = el.id && (el.id.startsWith('scope-') || el.id.startsWith('move-')) ? el.id : ''
        return `${el.tagName}:${stableId || el.getAttribute('role') || el.getAttribute('aria-label') || ''}`
      })
  }, containerSelector)
}

export async function assertBidirectionalTabLoop(
  page,
  containerSelector,
  label,
  { expectedOrder = null, minDistinctControls = 1 } = {}
) {
  const discoveredOrder = await getOperableTabbableKeys(page, containerSelector)
  assert.ok(
    discoveredOrder.length >= minDistinctControls,
    `${label}: expected at least ${minDistinctControls} operable control(s), got ${JSON.stringify(discoveredOrder)}`
  )
  if (expectedOrder) {
    assert.deepEqual(
      discoveredOrder,
      expectedOrder,
      `${label}: operable control order mismatch`
    )
  }

  const readCurrentKey = async () => page.evaluate((selector) => {
    const container = document.querySelector(selector)
    const el = document.activeElement
    if (!container || !el || !container.contains(el)) return null
    const stableId = el.id && (el.id.startsWith('scope-') || el.id.startsWith('move-')) ? el.id : ''
    return `${el.tagName}:${stableId || el.getAttribute('role') || el.getAttribute('aria-label') || ''}`
  }, containerSelector)

  const startKey = await readCurrentKey()
  assert.ok(
    startKey && discoveredOrder.includes(startKey),
    `${label}: focus escaped before the loop started (active=${JSON.stringify(await getActiveSummary(page))})`
  )

  let idx = discoveredOrder.indexOf(startKey)
  const forwardVisited = [startKey]
  for (let step = 0; step < discoveredOrder.length + 1; step += 1) {
    await page.keyboard.press('Tab')
    const key = await readCurrentKey()
    idx = (idx + 1) % discoveredOrder.length
    assert.equal(key, discoveredOrder[idx], `${label}: Tab step ${step + 1} expected ${discoveredOrder[idx]}, got ${key}`)
    forwardVisited.push(key)
  }
  assert.ok(
    new Set(forwardVisited).size >= minDistinctControls,
    `${label}: forward Tab must visit at least ${minDistinctControls} distinct controls, got ${JSON.stringify(forwardVisited)}`
  )

  const backwardVisited = [discoveredOrder[idx]]
  for (let step = 0; step < discoveredOrder.length + 1; step += 1) {
    await page.keyboard.press('Shift+Tab')
    const key = await readCurrentKey()
    idx = (idx - 1 + discoveredOrder.length) % discoveredOrder.length
    assert.equal(key, discoveredOrder[idx], `${label}: Shift+Tab step ${step + 1} expected ${discoveredOrder[idx]}, got ${key}`)
    backwardVisited.push(key)
  }
  assert.ok(
    new Set(backwardVisited).size >= minDistinctControls,
    `${label}: backward Shift+Tab must visit at least ${minDistinctControls} distinct controls, got ${JSON.stringify(backwardVisited)}`
  )
}

export async function waitForNextAnimationFrames(page, count = 2) {
  await page.evaluate(
    (frames) => new Promise((resolve) => {
      let remaining = frames
      const step = () => {
        remaining -= 1
        if (remaining <= 0) resolve()
        else requestAnimationFrame(step)
      }
      requestAnimationFrame(step)
    }),
    count
  )
}

export function treeItem(dialog, folderId) {
  return dialog.locator(`[data-folder-picker-row-key="${folderId || '__root__'}"] [role="treeitem"]`)
}

export async function readLiveTexts(page, selector) {
  return page.locator(selector).evaluateAll((nodes) =>
    nodes.map((node) => (node.textContent || '').trim()).filter(Boolean)
  )
}

/** Records every non-empty text a live region shows until stopLiveLog reads it back. */
export async function startLiveLog(page, selector) {
  await page.evaluate((sel) => {
    const live = document.querySelector(sel)
    if (!live) throw new Error(`live region missing: ${sel}`)
    const lines = []
    const observer = new MutationObserver(() => {
      const text = (live.textContent || '').trim()
      if (text) lines.push(text)
    })
    observer.observe(live, { childList: true, characterData: true, subtree: true })
    window.__t06LiveLog = { lines, observer }
  }, selector)
}

export async function readLiveLog(page) {
  return page.evaluate(() => [...window.__t06LiveLog.lines])
}

export async function stopLiveLog(page) {
  return page.evaluate(() => {
    const { lines, observer } = window.__t06LiveLog
    observer.disconnect()
    window.__t06LiveLog = null
    return lines
  })
}

/** Samples focus once per frame and records each frame where it is outside the container or on a disabled control. */
export async function startFocusEscapeMonitor(page, containerSelector) {
  await page.evaluate((selector) => {
    const monitor = { active: true, frames: 0, escapes: [] }
    const sample = () => {
      if (!monitor.active) return
      monitor.frames += 1
      const el = document.activeElement
      const container = document.querySelector(selector)
      if (!container || !el || !container.contains(el) || el.matches(':disabled, [aria-disabled="true"]')) {
        monitor.escapes.push(`${el?.tagName}:${el?.getAttribute('aria-label') || el?.id || ''}`)
      }
      requestAnimationFrame(sample)
    }
    requestAnimationFrame(sample)
    window.__t06FocusMonitor = monitor
  }, containerSelector)
}

export async function assertNoFocusEscape(page, label) {
  const result = await page.evaluate(() => {
    const monitor = window.__t06FocusMonitor
    monitor.active = false
    return { frames: monitor.frames, escapes: monitor.escapes }
  })
  assert.ok(result.frames > 0, `${label}: focus monitor never sampled a frame`)
  assert.deepEqual(result.escapes, [], `${label}: focus must stay on an operable control inside the dialog`)
}

export const FOCUS_RING_THEMES = [
  { name: 'light', colorScheme: 'light', forcedColors: 'none', attr: 'light' },
  { name: 'dark', colorScheme: 'dark', forcedColors: 'none', attr: 'dark' },
  { name: 'forced-colors', colorScheme: 'light', forcedColors: 'active', attr: 'light' }
]

export async function applyTheme(page, theme) {
  await page.emulateMedia({ colorScheme: theme.colorScheme, forcedColors: theme.forcedColors })
  await page.evaluate((mode) => {
    document.documentElement.setAttribute('data-theme', mode)
    document.documentElement.classList.toggle('dark', mode === 'dark')
  }, theme.attr)
}

export async function readActiveVsSelectedRowVisual(page, listSelector) {
  return page.evaluate(async (selector) => {
    const activeRow = document.activeElement
    const selectedRow = document.querySelector(`${selector} [role="treeitem"][aria-selected="true"]`)
    if (!(activeRow instanceof HTMLElement) || !(selectedRow instanceof HTMLElement)) return null
    const readVisual = async (el) => {
      getComputedStyle(el).outlineStyle
      await Promise.allSettled(el.getAnimations().map((animation) => animation.finished))
      const css = getComputedStyle(el)
      return {
        text: el.textContent?.trim() || '',
        outlineStyle: css.outlineStyle,
        outlineWidth: parseFloat(css.outlineWidth) || 0,
        outlineColor: css.outlineColor,
        outlineOffset: css.outlineOffset,
        boxShadow: css.boxShadow,
        borderColor: css.borderColor,
        backgroundColor: css.backgroundColor,
        focusVisibleMatched: el.matches(':focus-visible')
      }
    }
    return {
      sameNode: activeRow === selectedRow,
      active: await readVisual(activeRow),
      selected: await readVisual(selectedRow)
    }
  }, listSelector)
}

export function assertDistinctActiveFocusRing(comparison, themeLabel) {
  assert.ok(comparison && !comparison.sameNode, `${themeLabel}: active and selected rows must be distinct`)
  const { active, selected } = comparison
  const detail = JSON.stringify(comparison)
  assert.equal(active.focusVisibleMatched, true, `${themeLabel}: active treeitem must match :focus-visible: ${detail}`)
  assert.equal(active.outlineStyle, 'solid', `${themeLabel}: active treeitem must render solid outline: ${detail}`)
  assert.ok(active.outlineWidth >= 2, `${themeLabel}: active treeitem outline width must be >= 2px: ${detail}`)
  assert.notEqual(active.outlineColor, 'rgba(0, 0, 0, 0)', `${themeLabel}: active outline must not be transparent: ${detail}`)
  assert.equal(selected.outlineStyle, 'none', `${themeLabel}: selected-only treeitem must not show focus outline: ${detail}`)
  if (themeLabel === 'forced-colors') return
  assert.notEqual(active.boxShadow, 'none', `${themeLabel}: active treeitem must render focus ring box-shadow: ${detail}`)
  assert.notEqual(active.boxShadow, selected.boxShadow, `${themeLabel}: active row box-shadow must differ from selected row: ${detail}`)
  assert.notEqual(active.backgroundColor, selected.backgroundColor, `${themeLabel}: active row background must differ from selected row fill: ${detail}`)
  assert.notEqual(active.borderColor, selected.borderColor, `${themeLabel}: active row border must differ from selected row border: ${detail}`)
}
