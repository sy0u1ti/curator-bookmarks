import { findTitleAbbreviation, getApproximateTokenCost, getTitleWords } from '../shared/search/fuzzy-title.js'
import { findPinyinMatchIndex } from '../shared/search/pinyin-match.js'
import { buildPinyinTokensSync, getPinyinHighlightTerms, type PinyinTokens } from '../shared/search/pinyin.js'
import { foldSearchDiacritics } from '../shared/text.js'
import { SECTION_META } from './shared-options/constants.js'
import type { OptionsSectionKey } from './options-section-store.js'

export interface SettingsSearchItem {
  id: string
  label: string
  section: OptionsSectionKey
  anchor: string
  targetId: string
  keywords: string
}

const setting = (
  section: OptionsSectionKey, anchor: string, label: string, targetId: string, keywords = ''
): SettingsSearchItem => ({ id: `${section}:${anchor}`, section, anchor, label, targetId, keywords })

// Only public setting names and destinations belong in this index. Never index
// saved values (especially provider keys), or execute the control on selection.
export const SETTINGS_SEARCH_ITEMS: readonly SettingsSearchItem[] = [
  setting('general', 'auto-analyze', '自动分析', 'settings-autoAnalyzeBookmarks', '新增书签 标签 自动整理 auto analyze'),
  setting('general', 'remote-parsing', '网页内容辅助解析', 'settings-allowRemoteParsing', 'Jina Reader 第三方 授权 远程解析'),
  setting('general', 'inbox-workflow', '待整理方式', 'settings-inbox-workflow', 'Inbox 快捷键 保存 收藏 移动 标签 建议 手动'),
  setting('general', 'input-caret', '动态输入光标', 'settings-input-caret', '输入框 光标 动画 动效 系统光标 caret cursor animation'),
  setting('general', 'bookmark-badge', '已收藏网页角标', 'settings-bookmark-badge', '扩展图标 角标 星标 徽章 收藏提示 badge icon star'),
  setting('general', 'bookmark-peek', '书签速览卡', 'settings-bookmark-peek', '悬停 预览 速览 卡片 浮层 peek hover preview popover alt+i'),
  setting('general', 'content-index', '保存网页内容索引', 'settings-content-index', '全文 搜索 摘要 本地 离线 index'),
  setting('general', 'full-text', '保存完整正文', 'settings-full-text', '全文 搜索 本地 离线 full text'),
  setting('general', 'shortcuts', '快捷键', 'settings-shortcuts', '键盘 绑定 shortcut keyboard'),
  setting('ai-settings', 'provider', 'AI 服务配置', 'ai-provider-settings', '模型 服务商 渠道 provider 人工智能'),
  setting('ai-settings', 'base-url', 'AI 服务地址', 'ai-base-url', 'Base URL 接口 域名 本机 localhost'),
  setting('ai-settings', 'api-key', 'API Key', 'ai-api-key', 'AI 密钥 令牌 token key'),
  setting('ai-settings', 'model', 'AI 模型', 'settings-ai-model', '推理强度 模型列表 自定义 models reasoning'),
  setting('ai-settings', 'requests', '接口与请求设置', 'ai-advanced-settings', '每批 并发 接口类型 请求数 batch api style'),
  setting('backup', 'sync', '同步', 'settings-sync', '书签同步 WebDAV Nextcloud S3 Git Google Drive Dropbox Linkwarden Karakeep 标签页 多设备 floccus sync'),
  setting('backup', 'full-backup', '备份与恢复', 'settings-full-backup', '完整备份 备份到文件 从文件恢复 导出 HTML Markdown CSV JSON Pocket Omnivore Karakeep Hoarder 数据 迁移 backup export import'),
  setting('backup', 'tag-data', '标签数据', 'settings-tag-data', '摘要 别名 导出 导入 清空 tags'),
  setting('backup', 'recovery', '自动恢复点', 'settings-recovery-points', '恢复 导入备份 撤销 回滚 snapshots restore rollback'),
  setting('backup', 'storage', '存储空间', 'settings-storage', '本地 缓存 清理 图标 正文 用量 storage cache'),
  setting('availability', 'settings', '检测设置', 'settings-availability', '并发数 超时时长 站点权限 检测 timeout concurrency'),
  setting('ai', 'history', 'AI 整理记录', 'ai-tab-history', 'AI 整理 历史 记录 新增书签 自动归类 history log'),
  setting('url-cleaner', 'auto-clean', '收藏新书签时自动净化追踪参数', 'url-cleaner-auto-clean-toggle', '自动净化 新建书签 追踪参数 utm fbclid spm auto clean'),
  setting('url-cleaner', 'structure', '目录结构瘦身', 'url-cleaner-tab-structure', '空文件夹 套娃 单层目录 同名重复夹 合并 瘦身 清理 structure empty wrapper duplicate folder'),
  setting('inbox', 'rss-auto-inbox', 'RSS 自动收入待整理', 'settings-rss-auto-inbox', 'RSS Atom 订阅 自动收藏 自动入库 关键词 过滤 待整理 inbox feed'),
  ...Object.entries(SECTION_META).filter(([key]) => key !== 'ai-settings').map(([key, { title }]) =>
    setting(key as OptionsSectionKey, 'section', title, `${key}-title`, ({
      bookmarks: '书签管理 全部书签 文件夹 目录 多选 拖滑 排序 拖拽 移动 重命名 定位 搜索 bookmarks manager',
      general: '设置 settings',
      backup: '导入 导出 数据 同步 备份 恢复 backup sync',
      availability: '死链 失效 链接 检测',
      duplicates: '重复 去重 duplicates',
      tags: '标签管理 标签 重命名 合并 删除 整理 手动标签 AI 标签 tag manager rename merge delete',
      'url-cleaner': '链接与目录净化 链接净化 追踪参数 utm spm fbclid 清理 网址 目录结构瘦身 空文件夹 套娃 同名夹 cleaner tracking structure empty wrapper',
      rules: '自动归类 规则 域名 匹配 自动标签 批量整理 rules routing',
      recycle: '恢复 删除 回收站 trash',
      ignore: '白名单 跳过 域名 ignore',
      redirects: '网址 重定向 301 302 redirect',
      inbox: '待整理 收藏 inbox',
      ai: '智能 分类 命名 摘要 tags AI 整理 历史 记录',
      history: '检测 历史 记录',
      'ai-settings': 'AI 模型 服务'
    } as Record<string, string>)[key] || '')
  )
]

const normalize = (text: string) =>
  foldSearchDiacritics(text.normalize('NFKC'))
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .toLocaleLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()

interface IndexedSettingsEntry {
  item: SettingsSearchItem
  sectionTitle: string
  label: string
  text: string
  words: string[]
  labelPinyin: PinyinTokens | null
  metaPinyin: PinyinTokens | null
}

const indexed: IndexedSettingsEntry[] = SETTINGS_SEARCH_ITEMS.map(item => {
  const sectionTitle = SECTION_META[item.section].title
  const combined = `${item.label} ${item.keywords} ${sectionTitle}`
  const splitWords = getTitleWords(combined)
  const rawWords = foldSearchDiacritics(combined.normalize('NFKC'))
    .toLowerCase()
    .match(/[a-z][a-z0-9]{1,}/g) || []
  return {
    item,
    sectionTitle,
    label: normalize(item.label),
    text: normalize(combined),
    words: [...new Set([...splitWords, ...rawWords])],
    labelPinyin: null,
    metaPinyin: null
  }
})

function ensureEntryPinyin(entry: IndexedSettingsEntry): void {
  if (entry.labelPinyin && entry.metaPinyin) return
  entry.labelPinyin = buildPinyinTokensSync([entry.item.label])
  entry.metaPinyin = buildPinyinTokensSync([entry.sectionTitle, entry.item.keywords])
}

function matchPinyinScore(tokens: PinyinTokens, term: string, baseRank: number): number | null {
  let best: number | null = null
  for (const run of tokens.runs || []) {
    const fullIdx = findPinyinMatchIndex(run.full, term, run.syllableStarts)
    if (fullIdx >= 0) {
      const score = run.full === term ? baseRank : fullIdx === 0 ? baseRank + 0.15 : baseRank + 0.35
      if (best === null || score < best) best = score
    }
    const initIdx = findPinyinMatchIndex(run.initials, term, null)
    if (initIdx >= 0) {
      const score = run.initials === term ? baseRank + 0.05 : initIdx === 0 ? baseRank + 0.2 : baseRank + 0.4
      if (best === null || score < best) best = score
    }
  }
  return best
}

function scoreTermAgainstEntry(entry: IndexedSettingsEntry, term: string): number | null {
  if (entry.label === term) return 0
  if (entry.label.startsWith(term)) return 1
  if (entry.label.includes(term)) return 2
  if (entry.text.includes(term)) return 3

  const isAscii = /^[a-z0-9]+$/.test(term)
  if (!isAscii) return null

  let best: number | null = null
  if (/^[a-z]{2,}$/.test(term)) {
    ensureEntryPinyin(entry)
    const labelPinyinScore = entry.labelPinyin ? matchPinyinScore(entry.labelPinyin, term, 4.0) : null
    if (labelPinyinScore !== null) best = labelPinyinScore
    const metaPinyinScore = entry.metaPinyin ? matchPinyinScore(entry.metaPinyin, term, 5.0) : null
    if (metaPinyinScore !== null && (best === null || metaPinyinScore < best)) best = metaPinyinScore
  }

  if (term.length >= 3 && entry.words.length >= 2) {
    const abbr = findTitleAbbreviation(entry.words, term)
    if (abbr) {
      const abbrScore = 5.4 + Math.min(0.5, abbr.cost * 0.08)
      if (best === null || abbrScore < best) best = abbrScore
    }
  }

  if (term.length >= 4 && entry.words.length > 0) {
    for (const word of entry.words) {
      if (word.length < 4) continue
      const cost = getApproximateTokenCost(term, word)
      if (cost !== null && cost <= 1) {
        const typoScore = 6.2 + cost * 0.25
        if (best === null || typoScore < best) best = typoScore
      }
    }
  }

  return best
}

export function searchSettings(query: string): SettingsSearchItem[] {
  const normalized = normalize(query)
  if (!normalized) return []
  const terms = normalized.split(/\s+/)
  const matches: Array<{ item: SettingsSearchItem; rank: number }> = []

  for (const entry of indexed) {
    let worstTermRank = 0
    let sumTermRank = 0
    let matchedAll = true
    for (const term of terms) {
      const termRank = scoreTermAgainstEntry(entry, term)
      if (termRank === null) {
        matchedAll = false
        break
      }
      worstTermRank = Math.max(worstTermRank, termRank)
      sumTermRank += termRank
    }
    if (!matchedAll) continue

    const fullLabelBoost =
      entry.label === normalized ? 0
        : entry.label.startsWith(normalized) ? 1
          : entry.label.includes(normalized) ? 2
            : 3
    const baseRank = terms.length === 1 && worstTermRank <= 3
      ? fullLabelBoost
      : Math.min(fullLabelBoost, worstTermRank) + (worstTermRank > 3 ? worstTermRank - 3 : 0) + (sumTermRank / terms.length) * 0.05
    matches.push({
      item: entry.item,
      rank: baseRank + (entry.item.anchor === 'section' ? 0.5 : 0)
    })
  }

  return matches
    .sort((a, b) => a.rank - b.rank)
    .slice(0, 12)
    .map(entry => entry.item)
}

export function getSettingsHighlightTerms(text: string, query: string): string[] {
  const normalized = normalize(query)
  if (!normalized) return []
  const terms = normalized.split(/\s+/).filter(Boolean)
  const highlights = new Set<string>(terms)
  const asciiPinyinTerms = terms.filter(term => /^[a-z]{2,}$/.test(term))
  if (asciiPinyinTerms.length > 0 && /[\u3400-\u9fff]/.test(text)) {
    for (const term of asciiPinyinTerms) {
      for (const matched of getPinyinHighlightTerms(text, term)) {
        highlights.add(matched)
      }
    }
  }
  return [...highlights]
}

export function resolveSettingsSearchTarget(section: OptionsSectionKey, anchor: string): SettingsSearchItem | undefined {
  return SETTINGS_SEARCH_ITEMS.find(item => item.section === section && item.anchor === anchor)
}
