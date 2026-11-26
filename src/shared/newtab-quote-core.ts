export const NEWTAB_QUOTE_STORAGE_KEY = 'curatorNewtabQuoteState'
export const MAX_CUSTOM_NEWTAB_QUOTES = 40
export const MAX_QUOTE_TEXT_LENGTH = 220
export const MAX_QUOTE_AUTHOR_LENGTH = 48
const MAX_RAW_CUSTOM_SCAN = 128
const CONTROL_CHAR_PATTERN = /[\u0000-\u001F\u007F-\u009F\u200B-\u200D\uFEFF]/g

export type NewtabQuoteCategory = 'all' | 'focus' | 'craft' | 'calm' | 'custom'
export type NewtabQuoteRotationMode = 'daily' | 'manual'

export interface NewtabQuoteEntry {
  id: string
  text: string
  author: string
  category: 'focus' | 'craft' | 'calm' | 'custom'
  isCustom?: boolean
  createdAt?: number
}

export interface CustomNewtabQuoteRecord {
  id: string
  text: string
  author: string
  createdAt: number
}

export interface NewtabQuoteState {
  version: 1
  updatedAt: number
  category: NewtabQuoteCategory
  rotationMode: NewtabQuoteRotationMode
  pinnedQuoteId: string | null
  manualQuoteId: string | null
  manualDateKey: string | null
  customQuotes: CustomNewtabQuoteRecord[]
}

export const NEWTAB_QUOTE_CATEGORIES: readonly { id: NewtabQuoteCategory; label: string }[] = [
  { id: 'all', label: '全部' },
  { id: 'focus', label: '专注' },
  { id: 'craft', label: '匠心' },
  { id: 'calm', label: '静思' },
  { id: 'custom', label: '我的' }
]

export const CURATED_NEWTAB_QUOTES: readonly NewtabQuoteEntry[] = [
  { id: 'focus-01', category: 'focus', text: '少做一点，但把每一件做到值得交付。', author: 'Dieter Rams' },
  { id: 'focus-02', category: 'focus', text: '把今天最重要的一件事做完，剩下的都是加分项。', author: '专注清单' },
  { id: 'focus-03', category: 'focus', text: 'Simplicity is about subtracting the obvious and adding the meaningful.', author: 'John Maeda' },
  { id: 'focus-04', category: 'focus', text: '注意力是你最稀缺的货币，别把它花在噪音上。', author: 'Cal Newport' },
  { id: 'focus-05', category: 'focus', text: '先完成粗糙的第一版，再打磨成清晰的作品。', author: '写作法则' },
  { id: 'focus-06', category: 'focus', text: 'The secret of getting ahead is getting started.', author: 'Mark Twain' },
  { id: 'focus-07', category: 'focus', text: '一次只打开一扇门，反而走得更快。', author: '专注备忘' },
  { id: 'focus-08', category: 'focus', text: '你如何度过今天，就如何度过一生。', author: 'Annie Dillard' },
  { id: 'focus-09', category: 'focus', text: 'Work expands to fill the time available; give important work a clear boundary.', author: 'Parkinson' },
  { id: 'focus-10', category: 'focus', text: '停下来整理工具的五分钟，往往省下后续两小时。', author: '工程手记' },
  { id: 'craft-01', category: 'craft', text: '好设计是尽可能少的设计。', author: 'Dieter Rams' },
  { id: 'craft-02', category: 'craft', text: 'Details are not the details. They make the design.', author: 'Charles Eames' },
  { id: 'craft-03', category: 'craft', text: '代码首先是写给人读的，其次才是给机器执行的。', author: 'Harold Abelson' },
  { id: 'craft-04', category: 'craft', text: 'Make it work, make it right, make it fast.', author: 'Kent Beck' },
  { id: 'craft-05', category: 'craft', text: '优雅的界面不需要说明书，布局本身就在说话。', author: '界面原则' },
  { id: 'craft-06', category: 'craft', text: '把复杂藏在秩序背后，把从容留给使用的人。', author: '设计笔记' },
  { id: 'craft-07', category: 'craft', text: 'Perfection is achieved not when there is nothing more to add, but when there is nothing left to take away.', author: 'Antoine de Saint-Exupéry' },
  { id: 'craft-08', category: 'craft', text: '真正的高手，会把看不见的背面也打磨平整。', author: '工匠备忘' },
  { id: 'craft-09', category: 'craft', text: '清晰是最好的礼貌，无论写文章、写代码还是做产品。', author: '工程手记' },
  { id: 'craft-10', category: 'craft', text: 'Good tools disappear when you are in flow.', author: '设计随笔' },
  { id: 'calm-01', category: 'calm', text: '慢一点没关系，只要方向没有偏。', author: '静思札记' },
  { id: 'calm-02', category: 'calm', text: '保持好奇，不必急着拥有所有答案。', author: 'Rainer Maria Rilke' },
  { id: 'calm-03', category: 'calm', text: 'Quiet minds notice what hurried minds overlook.', author: '静思札记' },
  { id: 'calm-04', category: 'calm', text: '每天留一段不看消息的空白，让思绪自己沉淀下来。', author: '数字极简' },
  { id: 'calm-05', category: 'calm', text: '日拱一卒，功不唐捐。', author: '胡适' },
  { id: 'calm-06', category: 'calm', text: '知止而后有定，定而后能静。', author: '大学' },
  { id: 'calm-07', category: 'calm', text: 'A calm browser is the start of a calm morning.', author: 'Curator' },
  { id: 'calm-08', category: 'calm', text: '收藏是为了将来用得上，而不只是为了拥有。', author: '知识整理' },
  { id: 'calm-09', category: 'calm', text: '松弛不是懈怠，而是把力气留给真正重要的瞬间。', author: '静思札记' },
  { id: 'calm-10', category: 'calm', text: '与其焦虑远方，不如把眼前这一行写好。', author: '日常备忘' }
]

export function cleanNewtabQuoteText(raw: unknown, maxLength: number): string {
  return String(raw || '')
    .replace(CONTROL_CHAR_PATTERN, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength)
}

export function normalizeQuoteDateKey(raw: unknown): string | null {
  if (typeof raw !== 'string') {
    return null
  }
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw.trim())
  if (!match) {
    return null
  }
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  if (month < 1 || month > 12 || day < 1 || day > 31) {
    return null
  }
  const probe = new Date(Date.UTC(year, month - 1, day))
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() + 1 !== month ||
    probe.getUTCDate() !== day
  ) {
    return null
  }
  return `${match[1]}-${match[2]}-${match[3]}`
}

export function createDefaultNewtabQuoteState(now = 0): NewtabQuoteState {
  return {
    version: 1,
    updatedAt: now,
    category: 'all',
    rotationMode: 'daily',
    pinnedQuoteId: null,
    manualQuoteId: null,
    manualDateKey: null,
    customQuotes: []
  }
}

export function isValidNewtabQuoteCategory(value: unknown): value is NewtabQuoteCategory {
  return value === 'all' || value === 'focus' || value === 'craft' || value === 'calm' || value === 'custom'
}

export function normalizeNewtabQuoteState(raw: unknown): NewtabQuoteState {
  if (!raw || typeof raw !== 'object') {
    return createDefaultNewtabQuoteState(0)
  }
  const candidate = raw as Partial<NewtabQuoteState>
  const rawUpdatedAt = Number(candidate.updatedAt)
  const updatedAt = Number.isFinite(rawUpdatedAt) && rawUpdatedAt > 0 ? Math.round(rawUpdatedAt) : 0
  const category: NewtabQuoteCategory = isValidNewtabQuoteCategory(candidate.category) ? candidate.category : 'all'
  const rotationMode: NewtabQuoteRotationMode = candidate.rotationMode === 'manual' ? 'manual' : 'daily'

  const customQuotes: CustomNewtabQuoteRecord[] = []
  const seenIds = new Set<string>()
  if (Array.isArray(candidate.customQuotes)) {
    for (const rawItem of candidate.customQuotes.slice(0, MAX_RAW_CUSTOM_SCAN)) {
      if (!rawItem || typeof rawItem !== 'object') {
        continue
      }
      const record = rawItem as Partial<CustomNewtabQuoteRecord>
      const text = cleanNewtabQuoteText(record.text, MAX_QUOTE_TEXT_LENGTH)
      if (!text) {
        continue
      }
      const rawId = cleanNewtabQuoteText(record.id, 64)
      const id = rawId && rawId.startsWith('custom-') ? rawId : `custom-${customQuotes.length + 1}`
      if (seenIds.has(id)) {
        continue
      }
      seenIds.add(id)
      const author = cleanNewtabQuoteText(record.author, MAX_QUOTE_AUTHOR_LENGTH)
      const createdAt = Number.isFinite(Number(record.createdAt)) && Number(record.createdAt) > 0
        ? Math.round(Number(record.createdAt))
        : 0
      customQuotes.push({ id, text, author, createdAt })
      if (customQuotes.length >= MAX_CUSTOM_NEWTAB_QUOTES) {
        break
      }
    }
  }

  const validIds = new Set<string>([
    ...CURATED_NEWTAB_QUOTES.map((quote) => quote.id),
    ...customQuotes.map((quote) => quote.id)
  ])
  const rawPinned = cleanNewtabQuoteText(candidate.pinnedQuoteId, 64)
  const pinnedQuoteId = rawPinned && validIds.has(rawPinned) ? rawPinned : null
  const rawManual = cleanNewtabQuoteText(candidate.manualQuoteId, 64)
  const manualQuoteId = rawManual && validIds.has(rawManual) ? rawManual : null
  const manualDateKey = manualQuoteId ? normalizeQuoteDateKey(candidate.manualDateKey) : null

  return {
    version: 1,
    updatedAt,
    category,
    rotationMode,
    pinnedQuoteId,
    manualQuoteId,
    manualDateKey,
    customQuotes
  }
}
