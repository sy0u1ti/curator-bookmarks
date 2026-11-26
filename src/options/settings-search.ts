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
  setting('backup', 'full-backup', '备份与恢复', 'settings-full-backup', '完整备份 备份到文件 从文件恢复 导出 HTML 数据 迁移 backup export'),
  setting('backup', 'startpage', '离线导航页 HTML 导出', 'settings-startpage-export', '导航页 startpage html 离线 静态页 书签页 导出 预览 分享'),
  setting('backup', 'bulk-links', '粘贴文本批量提取导入链接', 'settings-bulk-link-import', '粘贴 批量 提取 导入 链接 网址 Markdown OneTab 聊天记录 去重 bulk paste extract links'),
  setting('backup', 'tab-sessions', '标签页会话快照', 'settings-tab-sessions', '会话 快照 标签页 一键保存 按组恢复 分组 窗口 tab session restore snapshot'),
  setting('backup', 'tag-data', '标签数据', 'settings-tag-data', '摘要 别名 导出 导入 清空 tags'),
  setting('backup', 'recovery', '自动恢复点', 'settings-recovery-points', '恢复 导入备份 撤销 回滚 snapshots restore rollback'),
  setting('backup', 'storage', '存储空间', 'settings-storage', '本地 缓存 清理 图标 正文 用量 storage cache'),
  setting('availability', 'settings', '检测设置', 'settings-availability', '并发数 超时时长 站点权限 检测 timeout concurrency'),
  setting('insights', 'tags', '标签管理', 'insights-tab-tags', '标签 重命名 合并 删除 整理 手动标签 AI 标签 tag manager rename merge delete'),
  setting('insights', 'highlights', '摘录笔记库', 'insights-tab-highlights', '摘录 笔记 划词 引用 标注 导出 Markdown highlights notes quotes excerpts'),
  setting('url-cleaner', 'auto-clean', '收藏新书签时自动净化追踪参数', 'url-cleaner-auto-clean-toggle', '自动净化 新建书签 追踪参数 utm fbclid spm auto clean'),
  setting('url-cleaner', 'replace', '网址批量查找替换', 'url-cleaner-tab-replace', '批量替换 正则 域名迁移 查找替换 http https bulk replace regex migrate'),
  setting('url-cleaner', 'titles', '书签标题噪音净化', 'url-cleaner-tab-titles', '标题 净化 未读角标 网站后缀 哔哩哔哩 知乎 CSDN 掘金 空白字符 title cleaner'),
  setting('url-cleaner', 'sort', '文件夹一键排序', 'url-cleaner-tab-sort', '排序 文件夹 字母 拼音 域名 收藏时间 置顶 递归 撤销 folder sort order'),
  setting('url-cleaner', 'compare', '文件夹对比与智能合并', 'url-cleaner-tab-compare', '对比 合并 文件夹 差异 独有 去重 同链接 标题冲突 compare diff merge folder'),
  setting('url-cleaner', 'dormant', '陈年与未访问书签沉淀', 'url-cleaner-tab-dormant', '陈年 久未访问 沉睡 归档 清理 历史记录 待复查 dormant stale archive unused'),
  setting('url-cleaner', 'structure', '目录结构瘦身', 'url-cleaner-tab-structure', '空文件夹 套娃 单层目录 同名重复夹 合并 瘦身 清理 structure empty wrapper duplicate folder'),
  setting('rules', 'batch', '按域名批量整理书签', 'rules-tab-batch', '域名 聚类 批量 移动 打标签 整理 合并 domain batch cluster organizer'),
  ...Object.entries(SECTION_META).filter(([key]) => key !== 'ai-settings').map(([key, { title }]) =>
    setting(key as OptionsSectionKey, 'section', title, `${key}-title`, ({
      bookmarks: '书签管理 全部书签 文件夹 目录 多选 拖滑 排序 拖拽 移动 重命名 定位 搜索 bookmarks manager',
      general: '设置 settings',
      backup: '导入 导出 离线导航页 startpage 粘贴 提取 批量链接 标签页 会话快照 数据 backup bulk paste session',
      availability: '死链 失效 链接 检测',
      duplicates: '重复 去重 duplicates',
      insights: '书签洞察 健康度 统计 域名 文件夹 趋势 分析 标签管理 摘录笔记库 摘录 笔记 划词 重命名 合并 删除 insights health stats tags highlights notes',
      'url-cleaner': '整理与净化工具 链接净化 追踪参数 utm spm fbclid 清理 网址 批量查找替换 标题噪音净化 文件夹一键排序 文件夹对比 合并 去重 陈年书签 沉睡 归档 未访问 目录结构瘦身 空文件夹 套娃 同名夹 cleaner tracking replace title sort compare merge dormant stale archive structure empty wrapper',
      rules: '自动归类 规则 域名 匹配 按域名批量整理 聚类 自动标签 批量整理 rules routing batch organizer',
      recycle: '恢复 删除 回收站 trash',
      ignore: '白名单 跳过 域名 ignore',
      redirects: '网址 重定向 301 302 redirect',
      inbox: '待整理 收藏 inbox',
      ai: '智能 分类 命名 摘要 tags',
      'bookmark-history': 'AI 整理 历史 记录',
      history: '检测 历史 记录',
      'ai-settings': 'AI 模型 服务'
    } as Record<string, string>)[key] || '')
  )
]

const normalize = (text: string) => text.normalize('NFKC').toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
const indexed = SETTINGS_SEARCH_ITEMS.map(item => ({
  item,
  label: normalize(item.label),
  text: normalize(`${item.label} ${item.keywords} ${SECTION_META[item.section].title}`)
}))

export function searchSettings(query: string): SettingsSearchItem[] {
  const normalized = normalize(query)
  if (!normalized) return []
  const terms = normalized.split(/\s+/)
  return indexed
    .filter(entry => terms.every(term => entry.text.includes(term)))
    .map(entry => ({
      ...entry,
      rank: (entry.label === normalized ? 0 : entry.label.startsWith(normalized) ? 1 : entry.label.includes(normalized) ? 2 : 3) +
        (entry.item.anchor === 'section' ? 0.5 : 0)
    }))
    .sort((a, b) => a.rank - b.rank)
    .slice(0, 12)
    .map(entry => entry.item)
}

export function resolveSettingsSearchTarget(section: OptionsSectionKey, anchor: string): SettingsSearchItem | undefined {
  return SETTINGS_SEARCH_ITEMS.find(item => item.section === section && item.anchor === anchor)
}
