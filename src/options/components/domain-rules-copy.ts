// Approved verbatim Chinese UI copy for T12b (36 entries from docs/COPY.md).
export const T12B_PLACEHOLDER_DOMAIN = '例如 github.com'
export const T12B_PLACEHOLDER_URL = '例如 /docs/ 或 */blog/*'
export const T12B_PLACEHOLDER_TITLE = '例如 教程'

export const T12B_SEMANTIC_DOMAIN_CONTAINS =
  '按域名边界匹配：如填 github.com 会命中自身及 docs.github.com 等子域名，不会误匹配 mygithub.com；粘贴完整网址会自动提取域名。'
export const T12B_SEMANTIC_DOMAIN_EQUALS =
  '仅精确匹配该主域名（自动忽略 www.），不包含其他子域名。'
export const T12B_SEMANTIC_DOMAIN_STARTS_WITH =
  '按点号分段匹配开头：如填 docs 会命中 docs.github.com，不会误匹配 docsite.com。'
export const T12B_SEMANTIC_DOMAIN_ENDS_WITH =
  '按域名边界匹配结尾：如填 github.com 会命中自身及各级子域名，不会误匹配 fakegithub.com。'
export const T12B_SEMANTIC_URL =
  '匹配完整网址中的路径或参数片段（不区分大小写，支持 * 通配符），例如 /docs/ 或 */blog/*。'
export const T12B_SEMANTIC_TITLE =
  '匹配书签标题中的关键词（不区分大小写，支持 * 通配符），例如 教程 或 周报。'

export const T12B_PRIORITY_RULE_HINT =
  '规则按从上到下的优先级顺序匹配，每条书签仅套用第一条命中的已启用规则；可上移或下移调整优先级。'
export const T12B_REORDER_HINT =
  '通过规则右侧的上移、下移按钮调整顺序，排在前面的规则优先命中。'
export const T12B_REORDER_MOVED_LIVE = '已将规则「{ruleName}」移至第 {position} 位。'

export const T12B_SHADOWED_BADGE = '被前序规则遮蔽'
export const T12B_SHADOWED_PARTIAL_BADGE = '部分被遮蔽（{count}）'
export const T12B_SHADOWED_FULL_BADGE = '已全部被遮蔽'
export const T12B_SHADOWED_ITEM_REASON =
  '将被优先级更高的规则「{ruleName}」优先命中，本条规则不会对此书签生效。'
export const T12B_SHADOWED_RULE_TOOLTIP =
  '全库匹配中有 {count} 条符合本规则的书签会被更靠前的规则「{ruleName}」优先命中；如需让本规则生效，请将其上移。'
export const T12B_SHADOWED_FULL_HINT =
  '符合本规则的 {count} 条书签均会被更靠前的规则「{ruleName}」优先命中，可将本规则上移以提高优先级。'
export const T12B_SHADOWED_RULE_TOOLTIP_MULTI =
  '全库匹配中有 {count} 条符合本规则的书签会被多条更靠前的规则优先命中（{breakdown}）；如需让本规则生效，请将其上移。'
export const T12B_SHADOWED_FULL_HINT_MULTI =
  '符合本规则的 {count} 条书签均会被多条更靠前的规则优先命中（{breakdown}），可将本规则上移以提高优先级。'

export const T12B_LIVE_PREVIEW_TITLE = '全库实时匹配预览'
export const T12B_LIVE_PREVIEW_ARIA = '当前规则的全库实时匹配预览'
export const T12B_LIVE_PREVIEW_LOADING = '正在匹配书签库…'
export const T12B_LIVE_PREVIEW_EMPTY_PATTERN =
  '输入匹配内容后，将实时预览书签库中的命中情况。'
export const T12B_LIVE_PREVIEW_SUMMARY_HITS = '预计生效 {hitCount} 条书签（共扫描 {scannedCount} 条）。'
export const T12B_LIVE_PREVIEW_SUMMARY_WITH_SHADOWED =
  '预计生效 {hitCount} 条，另有 {shadowedCount} 条会被前序规则遮蔽（共匹配 {totalCount} 条）。'
export const T12B_LIVE_PREVIEW_SUMMARY_ALL_SHADOWED =
  '匹配到 {shadowedCount} 条书签，但均会被前序规则遮蔽；保存后需上移本规则才会生效。'
export const T12B_LIVE_PREVIEW_SUMMARY_NONE =
  '当前书签库中暂无匹配此条件的书签，保存后仍会对新收藏书签生效。'
export const T12B_LIVE_PREVIEW_TRUNCATED = '仅展示前 {shownCount} 条示例，共匹配 {totalCount} 条。'
export const T12B_LIVE_PREVIEW_KEYBOARD_HINT =
  '按 Enter 保存规则，按 Esc 取消编辑；修改条件时会自动更新下方预览。'
export const T12B_INVALID_DOMAIN_PATTERN =
  '请输入有效的域名或完整网址（例如 github.com），不能包含账号密码或无效端口。'
export const T12B_LIVE_PREVIEW_LOAD_ERROR =
  '暂时无法读取书签库，未能生成实时匹配预览；请稍后重试或刷新页面。'
export const T12B_LIVE_PREVIEW_DISABLED_HITS =
  '当前规则已停用，保存后不会生效；启用后预计可生效 {hitCount} 条书签（共扫描 {scannedCount} 条）。'
export const T12B_LIVE_PREVIEW_DISABLED_WITH_SHADOWED =
  '当前规则已停用，保存后不会生效；启用后预计可生效 {hitCount} 条，另有 {shadowedCount} 条会被前序规则遮蔽（共匹配 {totalCount} 条）。'
export const T12B_LIVE_PREVIEW_DISABLED_ALL_SHADOWED =
  '当前规则已停用，保存后不会生效；匹配到的 {shadowedCount} 条书签也均会被前序规则遮蔽，需启用并上移本规则后才会生效。'
export const T12B_LIVE_PREVIEW_DISABLED_NONE =
  '当前规则已停用，保存后不会生效；当前书签库中暂无匹配此条件的书签，启用后才会对新收藏书签生效。'
