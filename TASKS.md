# Curator Tasks

## Round 1

### detail.design 查阅情况
- 已通过 `ego-browser` 在内存中只读访问 `https://detail.design` 并查阅 `Hold to Reveal Shortcut Hint`、`Progressive Blur Edge`、`Reduce Edge Blur While Scrolling`、`Smarter Word Break`、`Describe Link Action` 等条目正文与 DOM 结构。
- 受严格零写盘约束限制（截图写盘与 `view_image` 本地文件读取均不可用），未对站内 `<video>` 演示流做落盘抽帧；动效与交互细节结合站内条目说明、`DESIGN.md` 与项目现有实现推导转化。

### Round 1 任务清单

- [x] **R1-1 打通跨表面「稍后阅读」消费面板与 `has:read-later` 检索闭环**
  - **类别**：功能闭环
  - **依据/问题点**：当前有 6 处入口写入 `READ_LATER_STORAGE_KEY`（`src/popup/components/PopupSmartClassifier.tsx` 当前页按钮与 `Alt+L`、`src/popup/components/PopupContent.tsx` 右键菜单、`src/popup/components/PopupSelectionDock.tsx` 批量操作、`src/popup/components/PopupOpenTabsPanel.tsx`、`src/newtab/components/NewtabOpenTabsLens.tsx`、`src/service-worker/context-menus.ts` 网页与链接右键），但唯一读取面板位于 `src/newtab/components/widgets/SpacesReadLaterTab.tsx`，且 `src/newtab/module-settings.ts` 中 `DEFAULT_NEW_TAB_MODULE_SETTINGS.spaces` 默认关闭；Popup、Side Panel 与设置页「全部书签」无查看入口，未收藏网页加入队列后在默认配置下无法访问。同时 `src/shared/search-query.ts`、`src/shared/search-status-sets.ts`、`src/shared/search-autocomplete.ts` 与 `src/popup/components/PopupSearchHelpPopover.tsx` 均缺少 `read-later` 状态筛选。
  - **涉及文件**：`src/shared/types.ts`, `src/shared/search-query.ts`, `src/shared/search-status-sets.ts`, `src/shared/search-autocomplete.ts`, `src/popup/search.ts`, `src/popup/popup-controller.ts`, `src/newtab/content-state.ts`, `src/popup/components/PopupSearchHelpPopover.tsx`, `src/popup/components/PopupChromeHost.tsx`, `src/popup/popup-read-later-state.ts`, `src/popup/components/PopupReadLaterBar.tsx`, `src/popup/PopupApp.tsx`
  - **设计规格**：在 `SearchHasFilter` 增加 `read-later`（支持 `read-later`、`readlater`、`reading`、`稍后阅读`、`待读` 别名），在 `BookmarkSearchStatusSets` 增加 `readLaterIds`（按 `bookmarkId` 与规范化 URL 双重匹配），同步接入自动补全、搜索帮助胶囊、Popup 搜索与 New Tab 书签检索。新增独立状态与面板文件 `popup-read-later-state.ts` 与 `PopupReadLaterBar.tsx`（单文件不超 1000 行，不在 `popup-controller.ts` 与 `PopupContent.tsx` 中堆叠大段逻辑），在 `PopupChromeHost.tsx` 搜索元数据行与 `PopupInboxPill` 并列挂载待读入口：未读数为 0 且面板关闭时隐藏；展开时与 `PopupInboxBar`、`PopupOpenTabsPanel`、`PopupSyncWorkspace`、`PopupQuickTagHost` 互斥收起。面板支持打开链接、切换已读与未读、将未收藏条目保存为书签、移除条目及上下方向键行间聚焦。读取或写入失败必须在面板有界状态区通过 `StatusMessage` 暴露错误原因与重试操作，并输出 `console.warn('[Curator] ...')` 日志，禁止静默吞错。
  - **验收标准（DoD）**：Popup、Side Panel 与设置页「全部书签」均可查看并操作稍后阅读队列（含未收藏的右键入队网页）；`has:read-later`、`-has:read-later`、`状态:待读` 在搜索框、自动补全与帮助弹层生效且胶囊可移除；面板展开与错误提示不挤压主列表重排，`@max-[N]/popup:` 在 1440 / 768 / 390px 下无横向溢出；存储失败时显示错误与重试按钮且控制台有 `[Curator]` 日志；通过 `npm run typecheck`、`npm test`、新增检索与队列单测及 `ego-browser` 隔离工作区交互验证。

- [x] **R1-2 补齐回收站删除与撤销恢复对定时提醒、工作区固定与稍后阅读绑定的回写，并修正汇总提醒跳转**
  - **类别**：功能闭环
  - **依据/问题点**：`src/shared/recycle-bin.ts` 的 `deleteBookmarkToRecycle`、`deleteBookmarksBatchToRecycle`、`deleteFolderTreeToRecycle` 仅保存 `tagRecord` 与 `customIcon`；执行删除触发 `src/service-worker/service-worker.ts` 的 `chrome.bookmarks.onRemoved` 后，`removeBookmarkRemindersForBookmarks` 与 `cleanupAuxiliaryStoresOnBookmarkRemoved`（`src/shared/backup-restore-sync.ts`）立即清除定时提醒、移除 `newTabWorkspaceSettings` 中的 `pinnedIds` 并解绑 `readLater` 的 `bookmarkId`。用户点击删除提示条「撤销」或从设置页回收站恢复时，Chrome 分配新 `bookmarkId`，原有定时提醒、闹钟调度、工作区固定顺序与稍后阅读绑定全部永久丢失。此外 `src/service-worker/bookmark-reminders-service.ts` 中 `handleBookmarkReminderNotificationAction` 点击 `SUMMARY_NOTIFICATION_ID` 时，在默认未开启新标签页提醒卡片下调用无参 `buildBookmarkManagerUrl()` 未筛选提醒书签，且空 `catch {}` 静默吞掉跳转失败。
  - **涉及文件**：`src/shared/recycle-auxiliary-snapshot.ts`, `src/shared/recycle-bin.ts`, `src/service-worker/bookmark-reminders-service.ts`
  - **设计规格**：新增辅助快照模块 `src/shared/recycle-auxiliary-snapshot.ts`（控制在 400 行以内），在单条删除、批量删除与目录删除写入 `RecycleEntry` 前，采集目标书签关联的 `BookmarkReminderItem` 列表、`newTabWorkspaceSettings` 各工作区的固定槽位（工作区 ID 与原索引）以及绑定的 `ReadLaterItem` ID。在 `restoreBookmarkFromRecycleEntry`（含批量恢复与目录树撤销恢复）拿到新建 `createdBookmark.id` 后，在本地存储事务中将快照提醒重绑定到新 `bookmarkId` 并去重写回 `BOOKMARK_REMINDERS_STORAGE_KEY`（联动同步闹钟）、按原工作区与夹紧后的原索引恢复 `pinnedIds`、重绑定 `ReadLaterItem.bookmarkId`；若辅助数据回写失败，沿用现有回滚路径回滚并抛出明确错误且记录 `console.warn('[Curator] ...')`。将 `SUMMARY_NOTIFICATION_ID` 的回退跳转目标改为 `buildBookmarkManagerUrl({ query: 'has:reminder' })`，并在 `catch` 分支补充 `console.warn('[Curator] 打开到期提醒汇总页失败', error)`。
  - **验收标准（DoD）**：对同时含定时提醒、新标签页工作区固定与稍后阅读绑定的书签执行单删、批删、目录删后再执行「撤销」或回收站恢复，提醒条目、闹钟、固定位次与稍后阅读绑定均完整映射到新 `bookmarkId`；辅助回写异常时触发完整回滚并暴露错误；新标签页提醒模块关闭时点击汇总通知直达 `#bookmarks:q=has%3Areminder`；通过 `npm run typecheck`、`npm test` 及回收站与提醒联动单测验证。

- [x] **R1-3 清理新标签页小组件与设置面板的静默吞错，补齐未水合写保护与可追溯日志**
  - **类别**：功能闭环
  - **依据/问题点**：多处关键用户路径存在空 `catch {}` 或错误状态被覆盖：1）`src/newtab/components/NewtabRemindersModule.tsx` 的 `reloadFromStorage`（第 193 行）在读取失败时仍置 `hydrated = true`，后续写入会用空初始状态覆盖真实提醒数据；第 315 行 `getBookmarkTree()` 失败时静默置 `bookmarksLoaded = true` 且无日志，伪装为空书签库；2）`src/newtab/components/widgets/SpacesReadLaterTab.tsx` 第 549 行转存永久书签前 `fetchLiveBookmarkLookup()` 抛错被空 `catch {}` 吞掉，跳过查重直接新建重复书签；第 154 行回退查询同样静默吞错；3）`src/newtab/components/widgets/NotesSnippetsTab.tsx` 第 380–386 行在 `recordSnippetCopy` 存储失败后用成功提示覆盖错误提示；4）`src/options/components/DomainRulesSection.tsx`（第 843、877、1051、1061 行）、`src/options/components/HighlightsLibraryPanel.tsx`（第 133、151、185 行）、`src/ui/components/BookmarkReminderDialog.tsx`（第 233 行）与 `src/newtab/components/CustomBangsSection.tsx`（第 191、211 行）均在 `catch {}` 中丢弃底层错误对象且无日志。
  - **涉及文件**：`src/newtab/components/NewtabRemindersModule.tsx`, `src/newtab/components/widgets/SpacesReadLaterTab.tsx`, `src/newtab/components/widgets/NotesSnippetsTab.tsx`, `src/options/components/DomainRulesSection.tsx`, `src/options/components/HighlightsLibraryPanel.tsx`, `src/ui/components/BookmarkReminderDialog.tsx`, `src/newtab/components/CustomBangsSection.tsx`
  - **设计规格**：`NewtabRemindersModule` 初始读取失败时保持 `hydrated = false` 并记录持久 `loadError`，在卡片有界槽位渲染带「重试」按钮的错误态且拦截写入；书签选择器 `getBookmarkTree()` 失败时展示可读错误与重试入口，禁止显示为空库。`SpacesReadLaterTab` 转存书签前若实时查重读取失败，立即中止创建并在状态槽位提示读取失败可重试，防止产生重复书签。`NotesSnippetsTab` 复制成功但计数落盘失败时保留警告提示与日志，不再被成功文案覆盖。其余涉及文件的捕获分支全部保留 `error` 参数，输出 `console.warn('[Curator] <模块动作>失败', error)`，界面错误文案优先提取有效 `Error.message`（如存储配额不足或权限拒绝），所有反馈复用既有有界状态槽位，零布局重排。
  - **验收标准（DoD）**：模拟存储读取报错、配额写满与书签树读取失败时，提醒模块不解锁空态写入且可点击重试恢复，稍后阅读转存不产生重复书签，片段复制计数失败保留错误反馈；上述模块全部无裸空吞错，控制台可查见带 `[Curator]` 前缀的结构化警告；通过 `npm run typecheck`、`npm test` 与对应模块错误态测试。

- [x] **R1-4 统一打开标签页列表按意图显隐次要操作，并落地「长按 Alt 浮现快捷键角标」交互记忆点**
  - **类别**：UI 与动效
  - **依据/问题点**：`DESIGN.md` 第 4 节要求平时隐藏次要操作按钮，悬停、聚焦或操作时再显示；但 `src/newtab/components/NewtabOpenTabsLens.tsx`（第 134–165 行）与 `src/popup/components/PopupOpenTabsPanel.tsx`（第 575–608 行）每行常驻展示「收藏」「稍后阅读」「关闭」按钮，多行列表视觉拥挤。同时 Popup / Side Panel（`Alt+B`、`Alt+O`、`Alt+L`）与 New Tab（`Alt+O`）的高频快捷键目前仅能通过 `?` 弹窗静态查阅；参考 `detail.design` 的 `Hold to Reveal Shortcut Hint`，长按修饰键原位浮现键帽提示可直接建立操作直觉。
  - **涉及文件**：`src/newtab/components/NewtabOpenTabsLens.tsx`, `src/popup/components/PopupOpenTabsPanel.tsx`, `src/ui/motion/useModifierHoldReveal.ts`, `src/styles/controls-motion.css`, `src/popup/components/PopupChromeHost.tsx`, `src/popup/components/PopupInboxBar.tsx`, `src/popup/components/PopupSmartClassifier.tsx`, `src/newtab/components/NewtabSearchWidget.tsx`
  - **设计规格**：1）按意图显隐：在 `@media (hover: hover) and (pointer: fine)` 下，将 `NewtabOpenTabsLens` 与 `PopupOpenTabsPanel` 行尾操作区默认设为透明且不可点（保留原占位尺寸，零重排），在行悬停、`:focus-within`、键盘激活（`data-active="true"` / `aria-selected="true"`）或任务执行中以 `--ds-motion-fast` 与 `--ds-ease-standard` 显现；粗指针触控环境保持常显。2）长按 `Alt` 角标：新增 `useModifierHoldReveal.ts`（控制在 150 行内），在窗口聚焦、无模态框或菜单打开、非输入法合成态下单独按住 `Alt` 达 220ms 时在当前表面根容器设置 `data-alt-hints="true"`；按下任意其他键、松开 `Alt`、指针交互或窗口失焦时立即清除。仅在当前表面可见的对应入口（Popup/Side Panel 的打开标签页台 `O`、待整理胶囊 `B`、当前页稍后阅读 `L`；New Tab 搜索栏旁的标签页检索入口或提示）以绝对定位浮层角标（`pointer-events: none`、`aria-hidden="true"`）渲染单字母键帽，使用 Geist Mono `11px`、4px 栅格与 `--ds-surface-3` / `--ds-border` / `--ds-text-primary` 中性 token，禁止硬编码色值与阴影堆砌，零布局挤压；`prefers-reduced-motion: reduce` 下仅切换透明度，不做缩放位移。
  - **验收标准（DoD）**：桌面指针下两个打开标签页面板空闲时隐藏行尾次要按钮，悬停、Tab 聚焦与上下键选中时平滑显现且行高与文本宽度无抖动；单独长按 `Alt` 220ms 浮现对应键帽角标，触发组合键、松键或失焦立即消失，有弹窗或菜单打开时不误触；通过 `npm run typecheck`、`npm test`、`npm run test:layout-stability-browser` 及 `ego-browser` 在 1440 / 768 / 390px 下的真实渲染核验。

- [x] **R1-5 校准横向筛选轨 4px 栅格与渐进边缘遮罩，并统一高频操作按钮双态图标合成层过渡**
  - **类别**：UI 与动效
  - **依据/问题点**：`src/newtab/components/NewtabSourceFilterRail.tsx` 第 10 行使用 `mb-3.5`（14px）违反 `DESIGN.md` 的 4px 栅格规范；该目录轨与 `src/popup/components/PopupChromeHost.tsx` 第 52 行的搜索筛选胶囊轨均隐藏滚动条，内容横向溢出时边缘呈生硬裁切且不支持普通纵向滚轮平移。同时 `src/popup/components/PopupSmartClassifier.tsx`（第 487 行当前页稍后阅读切换）、`src/newtab/components/widgets/ReadLaterRow.tsx`（第 196 行转存书签按钮）、`src/newtab/components/widgets/NotesSnippetsTab.tsx`（第 886 行复制按钮）与 `src/options/components/HighlightsLibraryPanel.tsx` 均直接条件替换图标节点，缺少项目既有 `.t-icon-swap` 的平顺状态衔接。
  - **涉及文件**：`src/newtab/components/NewtabSourceFilterRail.tsx`, `src/popup/components/PopupChromeHost.tsx`, `src/styles/globals.css`, `src/popup/components/PopupSmartClassifier.tsx`, `src/newtab/components/widgets/ReadLaterRow.tsx`, `src/newtab/components/widgets/NotesSnippetsTab.tsx`, `src/options/components/HighlightsLibraryPanel.tsx`
  - **设计规格**：1）栅格与边缘遮罩：将 `NewtabSourceFilterRail` 底部间距改为 `mb-4`（16px）严格对齐 4px 栅格；参考 `detail.design` 的边缘消隐细节并遵守项目禁用背景色渐变规则，通过 `ResizeObserver` 与滚动位置动态维护 `data-overflow-left` / `data-overflow-right`，仅在存在未滚完内容的溢出侧应用 16px 纯透明度 `mask-image` 渐隐遮罩（未溢出侧保持 100% 不裁切，不添加装饰箭头或分割线），并为两条横向轨补充 `deltaY !== 0 && deltaX === 0` 时的横向滚动映射。2）双态图标过渡：复用项目 `.t-icon-swap` / `.t-icon[data-visible]` 机制（仅过渡 `opacity` 与 `transform: scale`，严禁动画化 `filter` 以符合 `src/interface-quality-motion-remediation.test.mjs` 契约），为当前页稍后阅读按钮（`Clock` 与 `Check`）、稍后阅读行转存按钮（`BookmarkPlus` 与 `Bookmark`）及片段与摘录复制按钮（`Copy` 与 `Check`）接入原位双态切换，语义色仅取 `--ds-success*` 与中性色 token，按钮外框固定为 4px 栅格尺寸零重排，遵循 `prefers-reduced-motion: reduce` 降级。
  - **验收标准（DoD）**：`NewtabSourceFilterRail` 间距符合 4px 整数倍；两条横向轨无溢出时不裁切首尾描边，左/右溢出时对应侧柔和渐隐且鼠标滚轮可顺畅横移；4 处操作按钮状态切换时图标平滑缩放交替、无 `filter` 动画、按钮宽高 0px 跳变；通过 `npm run typecheck`、`npm test`（含 `test:interface-quality` 与 `corners.test.mjs`）及 `ego-browser` 真实画面对齐与遮罩检查。

## Round 2

### detail.design 查阅情况
- 已通过 `ego-browser` 在内存中只读翻阅 `https://detail.design` 更深层信息流及详情页，重点参考并转化了 `Smart Time Decision`（凌晨时段按睡眠周期解析「明早」）、`Visibility Based Active Items in ToC`（按可视区高亮多章节目录形成微缩导航）、`Prevent Layout Shift from Font Weight Change`（预留粗体字宽消除激活态字重切换抖动）与 `Larger Hit Area than It Appears`（保持精致视觉尺寸同时用透明热区扩充点击容错）四条细节。
- 受严格零写盘约束限制（禁止截图落盘，`view_image` 仅支持读取本地磁盘路径），未对站内 `<video>` 动图流做落盘抽帧；动效曲线与视觉实现均结合站内文字说明、`DESIGN.md` 与项目既有动画契约推导。

### Round 2 任务清单

- [x] **R2-1 补齐重复书签清理的元数据无损合并与撤销回退闭环**
  - **类别**：功能闭环
  - **依据/问题点**：`src/options/sections/duplicates.ts` 的 `deleteSelectedDuplicates`（第 335–355 行）直接将选中副本交由 `deleteBookmarksToRecycle` 删除，未向同组保留书签合并任何附加资产（与 R1-2 单条回收站自身恢复不同，此处是跨书签去重合并缺失）。当用户采用「保留最新」或「保留路径最短」等策略删除较早副本时，`service-worker` 的 `onRemoved` 会清除被删副本在 `bookmarkTagIndex`（手动与 AI 标签、笔记与划词摘录 `BookmarkHighlightClip`）、`contentSnapshotIndex`（本地正文快照与全文存储）及自定义图标中的记录，导致保留下来的唯一书签丢失历史积累的标签、摘录与离线快照。
  - **涉及文件**：`src/shared/duplicate-metadata-merge.ts`, `src/options/sections/duplicates.ts`, `src/options/sections/recycle.ts`, `src/options/components/DuplicateGroups.tsx`
  - **设计规格**：新增独立模块 `src/shared/duplicate-metadata-merge.ts`（控制在 400 行以内，不膨胀 `options-controller.ts`），在 `deleteSelectedDuplicates` 执行删除前，按每个重复组定位组内保留的主书签（优先选未被勾选删除的 `recommendedKeepId`，否则取组内首条保留项），在事务中将被删副本的元数据无损合并至该保留项：1）并集合并手动与 AI 标签，去重拼接普通笔记与划词摘录块（若超出 `BOOKMARK_TAG_NOTES_LIMIT` 则在完成提示中明确告知截断条数，禁止静默丢弃）；2）当保留项无有效本地快照或自定义图标而被删副本拥有时，迁移快照索引/全文与自定义图标引用至保留项 `bookmarkId`；3）记录合并前保留项的原快照，使用户在删除提示条点击「撤销」恢复被删副本时同步还原保留项原状，避免元数据重复膨胀。若预合并阶段写入失败，立即中止该次重复删除并在 `availabilityState.lastError` 暴露具体原因，同时输出 `console.warn('[Curator] 重复书签元数据合并失败', error)`。
  - **验收标准（DoD）**：对旧副本含标签/划词摘录/本地快照/自定义图标、新副本为空的重复组执行「保留最新」并清理后，保留的新书签完整继承上述标签、摘录、快照与图标；点击撤销提示条后被删副本与原保留项状态均准确还原；模拟合并写盘报错时不误删任何书签且界面展示可读错误与控制台 `[Curator]` 日志；通过 `npm run typecheck`、`npm test` 及新增去重合并单测验证。

- [x] **R2-2 打通网页离线存档（Archive）右键入口与「存档联动入库书签及本地检索快照」闭环**
  - **类别**：功能闭环
  - **依据/问题点**：当前离线存档页 `src/archive/main.tsx` 仅能从 `src/popup/components/PopupWorkspaceTools.tsx`（第 139 行 `#open-page-archive`）单一图标进入，网页右键菜单（`src/service-worker/context-menus.ts`）无入口；且 `ArchivePage.save`（`src/archive/main.tsx` 第 46–70 行）仅触发浏览器下载孤立的 `.mhtml` 文件，与 Curator 自身的书签库和本地全文快照（`src/shared/content-snapshot-capture.ts`）完全割裂：用户无法获知来源页是否已收藏或已有可检索快照，归档后的重要网页无法在 Popup / New Tab 中被全文检索或离线阅读。此外 `src/archive/main.tsx` 第 35、65、79 行的异常捕获均未输出可追溯日志。
  - **涉及文件**：`src/service-worker/context-menus.ts`, `src/service-worker/service-worker.ts`, `src/archive/main.tsx`, `src/archive/page-archive.ts`
  - **设计规格**：1）入口扩充：在 `context-menus.ts` 与 `service-worker.ts` 新增网页右键菜单项「存档当前网页（离线 MHTML）」，校验普通 `http/https` 标签页后打开 `src/archive/archive.html?tabId=...`；对受限协议页显示瞬态错误徽标并记录 `console.warn`。2）库内闭环：`src/archive/main.tsx` 加载来源页时同步查询书签库与 `loadContentSnapshotIndex`，在来源卡片内展示当前收藏目录状态与本地快照状态（监听 `chrome.bookmarks` 与 `chrome.storage.onChanged` 实时刷新）；提供显式开关「保存时同步加入书签并生成本地可检索快照」（使用 `captureSingleBookmarkSnapshot`，已收藏网页直接复用现有 `bookmarkId` 更新快照，未收藏网页先存入待整理或默认书签栏再抓取快照），存档完成后提供「在书签管理中查看」跳转入口（`openBookmarkManagerWorkspace({ bookmarkId })`）。3）错误隔离与日志：`.mhtml` 生成下载与书签/快照入库分步隔离——若 `.mhtml` 成功但快照抓取因权限或解析失败，保留下载成功结果并在有界 `StatusMessage` 中独立提示快照失败原因与「重试生成快照」按钮；全文件捕获分支补齐 `console.warn('[Curator] ...', error)`。
  - **验收标准（DoD）**：网页右键菜单可直接唤起对应标签页的离线存档页；存档未收藏网页并勾选同步入库后，下载 `.mhtml` 的同时成功创建书签与本地全文快照，可在 Popup 中通过 `has:snapshot` 检索并打开阅读；快照抓取单独失败时不丢失已生成的 `.mhtml`「再次下载」能力且可独立重试；通过 `npm run typecheck`、`npm test`（含 `test:page-archive`）及 `ego-browser` 隔离工作区实测。

- [x] **R2-3 校准凌晨定时提醒心智时间、修复本地 RSS 未水合写覆盖隐患，并统一过时的 AI 配置引导路径**
  - **类别**：功能闭环
  - **依据/问题点**：经核查存在三处未在 Round 1 覆盖的逻辑与引导缺陷：1）`src/shared/bookmark-reminders.ts` 的 `computeReminderPresetTimestamp`（第 290–299 行）对 `tomorrow-morning` 无条件执行日期 `+1` 的 09:00；用户在凌晨 `00:00–04:59` 选择「明早 09:00」时会被排期到 28–33 小时后的次日早晨，跳过几小时后的当晨 09:00（违背 `detail.design` `Smart Time Decision` 的睡眠周期心智）；2）`src/newtab/components/NewtabRssModule.tsx` 在初始读取失败（第 446–450 行）时仍执行 `setHydrated(true)`，后续操作会以空列表覆盖真实 RSS 订阅存储；第 338 行缓存更新与第 700 行收藏前实时书签查重均为空 `catch {}`（查重异常会静默跳过并重复创建书签），第 503、645、749 行亦丢弃异常未打日志；3）设置页已将 AI 配置拆分为独立一级栏目「AI 服务配置」（`#ai-settings`），但 `src/popup/natural-search-ai.ts`（第 91 行）、`src/popup/smart-classifier.ts`（第 70 行）、`src/shared/ai-runtime.ts`（第 183、1186 行）与 `src/service-worker/service-worker.ts`（第 1904、1912 行）仍报错提示「请先到通用设置配置…」，`src/newtab/newtab-controller.ts`（第 5966 行）与 `src/options/options-section-store.ts`（第 72 行）仍发送旧锚点 `#general:ai-provider`。
  - **涉及文件**：`src/shared/bookmark-reminders.ts`, `src/ui/components/BookmarkReminderDialog.tsx`, `src/newtab/components/NewtabRemindersModule.tsx`, `src/newtab/components/NewtabRssModule.tsx`, `src/popup/natural-search-ai.ts`, `src/popup/smart-classifier.ts`, `src/shared/ai-runtime.ts`, `src/service-worker/service-worker.ts`, `src/newtab/newtab-controller.ts`, `src/options/options-section-store.ts`
  - **设计规格**：1）凌晨时间心智校准：在 `computeReminderPresetTimestamp` 中，当本地时间处于 `00:00–04:59` 时，将 `tomorrow-morning` 解析为当天 `09:00`，并同步在 `BookmarkReminderDialog` 与 `NewtabRemindersModule` 将该时段内的预设按钮文案动态呈现为「今早 09:00」（配合底部精确相对时间预览消除歧义；`05:00–23:59` 保持次日 `09:00` 与「明早 09:00」）。2）RSS 水合锁与错误暴露：`NewtabRssModule` 初始读取失败时保持 `hydrated = false`，渲染有界错误态与「重试」按钮并拦截写入；第 700 行书签查重读取失败时中止盲目新建书签并提示用户重试；补齐第 338、446、503、645、700、749 行的 `console.warn('[Curator] ...', error)` 与具体错误摘要。3）AI 引导统一：将上述 4 个文件中的「通用设置」引导文案全部更新为「AI 服务配置」，并将 `newtab-controller.ts` 与 `options-section-store.ts` 发出的跳转哈希统一为 `#ai-settings`（保留 `options-section-store.ts` 第 26 行对外部旧哈希 `#general:ai-provider` 的向后兼容解析）。
  - **验收标准（DoD）**：在 `01:30` 与 `10:30` 两个基准时间下测试 `tomorrow-morning` 预设，分别准确落点当日 `09:00`（文案显示「今早 09:00」）与次日 `09:00`（文案显示「明早 09:00」）；模拟 RSS 存储读取失败时不解锁写入且可重试恢复，查重报错时不产生重复书签且控制台输出 `[Curator]` 警告；未配置 AI 时触发语义搜索、智能分类与自动分析均准确提示前往「AI 服务配置」并直达 `#ai-settings`；通过 `npm run typecheck` 与 `npm test`。

- [x] **R2-4 为本地快照阅读器打造「可视区多章节微缩导航（Visibility ToC）」交互记忆点**
  - **类别**：UI 与动效
  - **依据/问题点**：`src/ui/components/BookmarkSnapshotDialog.tsx`（第 583–602 行）在长文快照顶部渲染了 `<nav aria-label="快照章节锚点">` 胶囊栏，但所有章节按钮全程保持静态灰色（`bg-ds-hover/65 text-ds-text-secondary`），滚动正文时既不指示当前所读章节，也未接入横向溢出渐隐与滚轮横移。参考 `detail.design` 条目 `Visibility Based Active Items in ToC`，按视口可见范围同时高亮所有处于屏幕内的章节可让横向目录成为实时阅读微缩地图。
  - **涉及文件**：`src/ui/components/useSnapshotVisibleSections.ts`, `src/ui/components/BookmarkSnapshotDialog.tsx`
  - **设计规格**：新增独立 Hook `src/ui/components/useSnapshotVisibleSections.ts`（控制在 180 行以内，不使 `BookmarkSnapshotDialog.tsx` 突破 1000 行），按 `anchorHeadings` 的段落锚点将正文划分为连续章节区间，在 `DialogBody` 滚动与尺寸变化时通过 `requestAnimationFrame` 节流计算与阅读视口相交（上下各留 16px 视觉缓冲）的全部章节索引集合 `visibleIndices` 及首个主导章节 `primaryIndex`。在章节导航栏中为所有处于可视区内的章节胶囊设置 `data-section-visible="true"`（主导章节附加 `aria-current="location"`），采用 `--ds-accent-soft` 背景、`--ds-accent-line` 1px 描边与 `--ds-text-primary` 文本色，以 `--ds-motion-fast` + `--ds-ease-standard` 平滑过渡颜色与描边；字重全程锁定同级常规/中等字重，确保多章节同时亮起或切换时胶囊宽度 `0px` 跳变。同时在该导航栏复用 `useHorizontalRailOverflow` 支持左右溢出 16px 透明度遮罩与纵向滚轮横移，并在用户滚动正文使 `primaryIndex` 移出导航栏可视范围时自动平滑跟随至可见区域；`prefers-reduced-motion: reduce` 下禁用平滑滚动并以 80ms 线性透明度/颜色切换降级。
  - **验收标准（DoD）**：打开含多章节的本地快照滚动阅读时，单个或多个同时出现在视口内的章节胶囊实时高亮，滚出视口即恢复常态，点击任一胶囊精准跳转对应段落；长目录横向溢出时具备渐进边缘遮罩、支持鼠标滚轮横移且主章节自动跟随入视口；切换全程导航栏高度与各胶囊宽度 `0px` 抖动，配色仅用设计系统 token；通过 `npm run typecheck`、`npm test` 及 `ego-browser` 在弹窗紧凑态与全页态下的真实渲染验证。

- [x] **R2-5 对齐离线存档页视觉基线，并消除设置侧栏字重切换抖动与速览胶囊细小热区**
  - **类别**：UI 与动效
  - **依据/问题点**：存在三处未打磨的规范偏离与交互生涩细节：1）`src/archive/archive.css` 第 1–13 行硬编码覆写了 `#000000`、`#0a0a0a` 等 11 个旧色值，脱离 `src/styles/tokens.css` 中性灰阶体系；`src/archive/main.tsx` 第 97 行标题使用 `text-[22px]`（违反 `DESIGN.md` 第 3 节「标题 18px 并加粗」）、第 129 行 `mt-1.5`（6px，违反 4px 栅格整数倍），且第 146 行手写内联 `<svg>` 勾号未复用共享控件反馈；2）`src/options/components/options-chrome-classes.ts` 第 37–39 行（`navLinkClass`）与第 60–62 行（`navSubitemClass`）在 `[aria-current=page]` 时由 `font-medium`（500）切换为 `font-semibold`（600），在 Geist 可变字体下会改变文本宽度，在 `max-[920px]` 多列自适应导航下引发文字微幅重排；3）`src/ui/components/BookmarkPeekPopover.tsx` 第 71–78 行的标签与提醒胶囊按钮（`TAG_PILL_BUTTON_CLASS`、`REMINDER_PILL_BUTTON_CLASS`）高度仅为 `h-5`（20px），低于桌面端 24px 舒适点击热区（参考 `detail.design` `Larger Hit Area than It Appears`）。
  - **涉及文件**：`src/archive/archive.css`, `src/archive/main.tsx`, `src/options/components/options-chrome-classes.ts`, `src/options/OptionsApp.tsx`, `src/options/options.css`, `src/ui/components/BookmarkPeekPopover.tsx`
  - **设计规格**：1）存档页基线对齐：移除 `src/archive/archive.css` 顶部的硬编码色盘覆写，直接继承 `tokens.css` 标准暗色 token；将 `src/archive/main.tsx` 主标题调整为 `18px` 加粗（`text-lg font-semibold`），将所有非 4px 倍数间距（如 `mt-1.5`、`gap-2.5` 等）校准为 4px 整数倍（`mt-2`、`gap-2` / `gap-3`），保存按钮与状态反馈改用共享 `Reicon` 与 `.t-icon-swap` 合成层过渡。2）导航零位移字重预留：参考 `detail.design` 的 `Prevent Layout Shift from Font Weight Change`，为设置页导航项文本容器增加不可见的 `font-semibold` 宽度预留层（如叠放于同一 `inline-grid` 单元格的 `visibility: hidden` 粗体副本或 `data-text` 伪元素，`aria-hidden="true"`），保留激活态 `font-semibold` 视觉对比度的同时使选中前后几何宽度恒定不变。3）隐式热区扩充：保持 `BookmarkPeekPopover` 内标签与提醒胶囊 `20px` 的紧凑视觉外观不变，通过定位伪元素（`::before`）将指针可点击热区在桌面端扩展至至少 `24px` 高、粗指针触控端扩展至 `32px` 高（调整行间 `gap-2` 防止相邻伪元素热区重叠），零布局挤压。
  - **验收标准（DoD）**：`archive.css` 无硬编码十六进制表面色值，存档页主标题为 18px 加粗且全页间距严格满足 4px 整数倍；在 1440 / 768 / 390px 下切换设置页一级与二级导航时，导航项文本容器 `getBoundingClientRect().width` 变化量为 `0px`；`BookmarkPeekPopover` 标签与提醒胶囊视觉高度保持 20px 且上下边缘外 2px 处点击仍能可靠触发，相邻胶囊点击互不串扰；通过 `npm run typecheck`、`npm test`（含 `test:interface-quality`、`test:sidebar-motion`）及 `ego-browser` 真实渲染核查。

## Round 3

### detail.design 查阅情况
- 已通过 `ego-browser` 在内存中只读查阅 `https://detail.design` 的 `Inline Regex Tester`、`Use Live Text Formatter to Highlight`、`Clicking the Input Label Focuses the Input Field`、`Drop the WWW Prefix`、`Name-Derived Placeholder` 等条目正文与结构，结合 `Progressive Blur Edge` 与 `Larger Hit Area than It Appears` 转化为本轮未覆盖模块的同源设计规格。
- 受严格零写盘约束限制（禁止截图落盘，`view_image` 仅读取本地文件），未对站内 `<video>` 演示流落盘抽帧；视觉与过渡参数严格依据站内条目说明、`DESIGN.md` 与项目动效测试契约推导。

### Round 3 任务清单

- [x] **R3-1 统一书签网址变更的跨存储联动同步与撤销回退闭环**
  - **类别**：功能闭环
  - **依据/问题点**：R1-2 与 R2-1 仅处理了书签删除恢复与重复清理，未覆盖「书签网址更新」链路。`src/shared/search/content-identity.ts` 第 4 行 `isSearchContentForBookmark` 通过 `buildDuplicateKey`（`new URL(url).href`）严格比对书签 URL 与存储记录 URL，被 `src/shared/search-status-sets.ts`（第 144 行 `has:snapshot`）、`src/popup/search-index.ts`（第 178、241 行）、`src/newtab/content-state.ts`（第 585 行）及 `src/shared/search-autocomplete.ts`（第 154 行）共同依赖。当前 5 处改网址入口存在跨存储失步：1）`src/options/sections/redirects.ts` 第 529 行将重定向书签更新为 `finalUrl` 后，未同步 `bookmarkTagIndex`、`contentSnapshotIndex`、`BOOKMARK_REMINDERS_STORAGE_KEY` 与 `READ_LATER_STORAGE_KEY`，导致更新后 AI 标签与本地快照立即从检索和 `has:snapshot` 中失效；2）`src/options/components/UrlCleanerSection.tsx`（第 603、651、751、762 行）与 `src/shared/url-bulk-replace.ts`（第 634、666、719 行）用 `.catch(() => {})` 静默吞掉标签同步错误，且未更新 `contentSnapshotIndex`、定时提醒与稍后阅读 URL，净化追踪参数或迁移域名后本地快照即刻失联，到期提醒仍打开旧死链；3）`src/shared/bookmark-broken-rescue.ts` 第 471 行时光机替换后未同步本地快照、提醒与稍后阅读 URL；4）`src/popup/popup-controller.ts` 第 8017、9802 行与 `src/newtab/newtab-controller.ts` 第 5882 行在手动修改 URL 但未改标签备注时未调用 `syncBookmarkTagRecordUrl` 及关联存储同步。
  - **涉及文件**：`src/shared/bookmark-url-sync.ts`, `src/options/sections/redirects.ts`, `src/options/components/UrlCleanerSection.tsx`, `src/shared/url-bulk-replace.ts`, `src/shared/bookmark-broken-rescue.ts`, `src/service-worker/auto-routing.ts`, `src/popup/popup-controller.ts`, `src/newtab/newtab-controller.ts`
  - **设计规格**：新增独立模块 `src/shared/bookmark-url-sync.ts`（控制在 400 行以内，不使超千行控制器膨胀），提供批量与单条书签 URL 变更的辅助存储同步与可逆回退函数：1）对等价净化、重定向更新、批量替换、时光机救援与新建自动净化的 URL 变更，在本地事务中同步更新对应 `bookmarkId` 的 `bookmarkTagIndex`、`contentSnapshotIndex`（更新 `record.url` 保持 `isSearchContentForBookmark` 命中）、`BOOKMARK_REMINDERS_STORAGE_KEY`（按绑定 `bookmarkId` 或旧 URL 同步为新安全 HTTP/HTTPS 链接，保留 `remindAt` 与 `notifiedAt`）以及 `READ_LATER_STORAGE_KEY`（同步 `url` 与 `host`），并生成变更前快照供网址净化撤销、批量替换撤销与时光机撤销完整还原；2）对 Popup / Side Panel / New Tab 的手动编辑 URL，始终同步绑定的提醒、稍后阅读与 `bookmarkTagIndex`，当新旧 URL 去追踪参数后属同一站点路径时保留并同步 `contentSnapshotIndex` URL，改为跨站新网页时保留快照原 URL 不误匹配并在编辑撤销时恢复；3）移除 `UrlCleanerSection.tsx` 与 `url-bulk-replace.ts` 中的空 `.catch(() => {})`，捕获同步异常时写入界面状态警告并输出 `console.warn('[Curator] ...', error)`。
  - **验收标准（DoD）**：对同时含 AI 标签、本地全文快照、定时提醒与稍后阅读绑定的书签分别执行追踪参数净化、301 重定向更新、批量域名替换、时光机替换与手动改链接后，`has:snapshot` 与全文检索持续命中，提醒触发与稍后阅读点击均打开新网址；执行对应「撤销」后四类存储全部回退至原 URL；模拟辅助存储写失败时界面显示明确警告且控制台输出 `[Curator]` 日志；通过 `npm run typecheck`、`npm test` 及新增跨存储 URL 同步单测。

- [x] **R3-2 修复批量整理抑制令牌误杀删除联删队列，并补齐标签页快照入回收站与文件夹对比去重合并**
  - **类别**：功能闭环
  - **依据/问题点**：Round 1/2 未排查 `service-worker` 的抑制令牌语义、标签页快照卡片与文件夹对比面板。核查发现三处联动漏洞：1）`src/service-worker/service-worker.ts` 第 2126–2135 行 `chrome.bookmarks.onRemoved` 在 `isBookmarkMutationSuppressedAsync()` 为真时直接 `return`，跳过了 `enqueueBookmarkRemoval`；而 `src/shared/dormant-bookmarks.ts`（第 1742 行 `trashDormantBookmarks`）、`src/shared/folder-compare.ts`（第 1022、1236 行）、`src/options/components/TabSessionsCard.tsx`（第 709 行）与 `src/options/components/BulkLinkImportCard.tsx`（第 646 行）为暂停自动归类与 Floccus 同步均包裹了 `withSuppressedAutoBookmarkMutations`，导致这些入口删除书签后，到期提醒闹钟（`removeBookmarkRemindersForBookmarks`）、工作区固定位与稍后阅读解绑（`cleanupAuxiliaryStoresOnBookmarkRemoved`）、标签索引与 IndexedDB 快照清理全部被跳过，产生幽灵闹钟与孤儿数据；2）`src/options/components/TabSessionsCard.tsx` 第 710 行删除标签页快照目录时直接调用 `removeBookmarkTree` 而非 `deleteFolderTreeToRecycle`，未点瞬态撤销即关闭页面会永久丢失整组书签且第 739 行存在空 `.catch(() => {})`；3）`src/shared/folder-compare.ts` 第 879 行 `executeDedupeSharedEntriesInB` 删除文件夹 B 的重复书签前未将其标签、摘录笔记、快照与自定义图标合并至文件夹 A 的保留书签。
  - **涉及文件**：`src/shared/auto-mutation-suppression.ts`, `src/service-worker/service-worker.ts`, `src/options/components/TabSessionsCard.tsx`, `src/shared/folder-compare.ts`, `src/options/components/FolderComparePanel.tsx`
  - **设计规格**：1）拆分抑制粒度：在 `SuppressAutoBookmarkMutationsOptions` 与消息协议中区分「抑制新建自动处理与自动同步」与「抑制删除联删清理（`suppressRemovalCleanup`，默认 `false`）」，仅全量备份恢复（`performJournaledBackupRestore` 内部 `withBookmarkMutationSuppressed` 或显式 `suppressRemovalCleanup: true`）跳过 `enqueueBookmarkRemoval`；常规 UI 批量删除在 `recycle-bin` 完成快照采集后正常触发 `enqueueBookmarkRemoval` 清空闹钟、固定位、稍后阅读绑定与残留记录。2）标签页快照接入回收站：将 `TabSessionsCard.tsx` 的删除操作改为调用 `deleteFolderTreeToRecycle`，使被删会话书签进入 `#recycle` 保留完整恢复能力，撤销时优先通过 `restoreFolderTreeFromUndo` 还原目录层级与全部辅助元数据，并补齐异常日志。3）文件夹对比无损去重：在 `folder-compare.ts` 的 `executeDedupeSharedEntriesInB` 与 `undoFolderCompareOperation` 中复用 `src/shared/duplicate-metadata-merge.ts`，删除 B 目录重复项前将其标签、笔记摘录、快照与自定义图标合并至 A 目录对应保留项，撤销时同步回滚保留项原状；合并失败时中止删除并在面板状态区暴露错误。
  - **验收标准（DoD）**：在「陈年书签清理」「文件夹对比去重」「删除标签页快照」中删除带定时提醒、工作区固定与本地快照的书签后，到期闹钟与固定位立即清零且无孤儿快照残留；删除标签页快照后可在「回收站」看到对应条目并完整恢复；文件夹对比去重后 A 目录保留书签完整继承 B 目录副本的标签、摘录与快照，点击撤销双向还原；通过 `npm run typecheck` 与 `npm test`。

- [x] **R3-3 打通地址栏 Omnibox（`cb`）动态参数书签直达与结构化语法筛选闭环**
  - **类别**：功能闭环
  - **依据/问题点**：地址栏 `src/service-worker/omnibox.ts` 与动态参数书签 `src/shared/parameterized-bookmark.ts` 在 Round 1/2 均未涉及。当前 Popup 与 New Tab 支持通过 `resolveFastPathQuicklinkMatch` 输入「前缀 + 参数」直接展开 `%s` / `{q}` / `{name}` 动态书签，但在 `omnibox.ts` 中存在三处体验断点：1）输入 `cb gh login-bug` 时，`scorePreparedCandidateForTerms`（第 258 行）强制要求所有分词同时命中书签自身文本，因 `login-bug` 是动态参数而返回 0 条结果；2）若用户选中含 `%s` 或 `{query}` 的参数化书签建议，`omnibox.ts` 直接将未展开的原始模板 URL 作为 `content` 交给 `openOmniboxTargetUrl`（`src/service-worker/service-worker.ts` 第 1820 行），导致浏览器打开含字面量 `%s` / `%7Bquery%7D` 的无效网页；3）`omnibox.ts` 不解析 `tag:` / `#`、`site:`、`in:` 结构化筛选词，`service-worker.ts` 第 1565 行 `loadOmniboxBookmarkCandidates` 未校验 `isSearchContentForBookmark` 且未纳入 `contentSnapshotIndex` 摘要标题（第 641 行亦未在快照索引变更时失效缓存），`omnibox.ts` 第 696 行还存在空 `catch` 吞错。
  - **涉及文件**：`src/service-worker/omnibox.ts`, `src/service-worker/service-worker.ts`
  - **设计规格**：1）动态书签直达与安全降级：在 `omnibox.ts` 检索入口接入 `resolveFastPathQuicklinkMatch`，当 `cb <前缀> <参数>` 命中单占位符动态书签时，置顶生成直达建议（描述格式显示书签标题、高亮填入参数与展开后 URL），回车直接打开校验后的展开 URL 并按模板 `bookmarkId` 记录访问频次；当用户仅输入名称选中尚未填参的单/多占位符动态书签时，将其目标路由至全页书签管理 `buildBookmarkManagerHash({ bookmarkId, query })`（或触发对应参数填写态），严禁直接跳转字面量 `%s` / `{…}` 地址。2）结构化筛选与数据源对齐：在 `omnibox.ts` 支持解析 `tag:` / `#标签`、`site:` / `domain:`、`in:` / `folder:` 精确收敛候选集并保留关键词与拼音打分；在 `loadOmniboxBookmarkCandidates` 中对 `tagRecord` 与 `contentSnapshotIndex` 记录统一执行 `isSearchContentForBookmark` 校验，补充快照 `summary` 与 `headings` 参与检索，并在 `STORAGE_KEYS.contentSnapshotIndex` 变更时调用 `invalidateOmniboxCandidateCache()`；将 `omnibox.ts` 第 696 行的空 `catch` 改为输出 `console.warn('[Curator] Omnibox 检索失败', error)`。
  - **验收标准（DoD）**：地址栏输入 `cb <动态书签前缀> <关键词>` 置顶返回展开后的真实目标 URL 并正常跳转计次；直接回车未填参的 `%s` / `{…}` 书签安全进入 Curator 书签管理定位该条目而非打开错误模板地址；`cb #标签`、`cb site:域名`、`cb in:目录` 与快照摘要词均准确命中；通过 `npm run typecheck`、`npm test` 及 `frecency-and-omnibox-browser.test.mjs` 实测。

- [x] **U-1 用户优先：移除书签行的「已打开」功能**
  - **目标与依据**：用户指定移除截图中书签行末的「已打开」功能。范围是行内标记、切换动作及其专属权限入口，不是独立标签页面板、访问次数或搜索语法。
  - **涉及文件**：Popup 的书签行、搜索结果行、行模型、控制器、搜索帮助、行样式及对应回归测试。
  - **验收标准（DoD）**：Popup、侧栏与设置页「全部书签」在浏览和搜索时均无「已打开」按钮和专用占位；没有开启该标记的提示；书签正常打开、行菜单、访问次数、打开标签页面板和已授权的 `has:open` 检索保留。通过类型检查、单测、构建与隔离 Ego 实测。

- [x] **R3-4 落地批量替换与动态参数书签「实时词元高亮与内联正则试炼」，并补齐参数浮层退场过渡**
  - **类别**：UI 与动效
  - **依据/问题点**：`UrlBulkReplacePanel.tsx`、`TitleCleanerPanel.tsx`、`PopupQuicklinkBar.tsx` 与 `NewtabQuicklinkPopover.tsx` 在 Round 1/2 均未打磨。现状存在三处交互与视觉粗糙点：1）`src/options/components/UrlBulkReplacePanel.tsx` 第 745–758 行将整条 `originalUrl` 置为删除线、整条 `nextUrl` 整行染绿（`text-ds-success-text`），长链接中仅改协议或单个参数时难以辨识实际变更区间，且开启「正则表达式」后缺乏样本实时试炼反馈；第 51–63 行存在 `gap-3.5`、`pt-3.5`、`gap-2.5`、`gap-1.5` 等非 4px 栅格间距；2）`src/popup/components/PopupQuicklinkBar.tsx`（第 118 行）与 `src/newtab/components/NewtabQuicklinkPopover.tsx`（第 156 行）的 URL 预览均为纯单色字符串，输入参数时看不出各占位符在 URL 中的落点；3）`PopupQuicklinkBar.tsx`（第 175 行 `if (!quicklink) return null`）与 `NewtabQuicklinkPopover.tsx`（第 169 行 `if (!target) return null`）关闭时直接硬卸载，缺少合成层退场过渡。
  - **涉及文件**：`src/shared/url-diff-segments.ts`, `src/options/components/UrlBulkReplacePanel.tsx`, `src/options/components/TitleCleanerPanel.tsx`, `src/popup/components/PopupQuicklinkBar.tsx`, `src/newtab/components/NewtabQuicklinkPopover.tsx`
  - **设计规格**：1）词元级差异与参数高亮（转化 `detail.design` 的 `Use Live Text Formatter to Highlight`）：新增纯函数模块 `src/shared/url-diff-segments.ts`（控制在 220 行以内），计算新旧字符串公共前后缀与变更片段，以及参数化 URL 的静态片段/未填占位符/已填参数片段。在 `UrlBulkReplacePanel` 与 `TitleCleanerPanel` 预览行中，未变更上下文保持中性色（`--ds-text-muted` / `--ds-text-secondary`），仅对被替换片段使用 `--ds-danger-soft` + `--ds-danger-text`、对新写入片段使用 `--ds-success-soft` + `--ds-success-text`（严格控制状态色在 10% 面积内）；在 `PopupQuicklinkBar` 与 `NewtabQuicklinkPopover` 预览中，未填 `{token}` 用中性胶囊展示，已输入值用 `--ds-accent-soft` + `--ds-accent-text` 实时着色。2）内联正则试炼（转化 `Inline Regex Tester`）：在 `UrlBulkReplacePanel` 勾选「正则表达式」时，在表单内固定有界区域展示单行样本测试栏（默认取首条书签 URL，可就地改写），实时高亮正则命中区间、捕获组替换结果或语法错误提示，不挤压下方结果流。3）栅格与浮层过渡：将 `UrlBulkReplacePanel` 全部非 4px 间距校准为 4px 整数倍（`gap-4`、`pt-4`、`gap-2`）；`NewtabQuicklinkPopover` 接入 Base UI Popover 受控常驻退场过渡（`curator-overlay-panel`），`PopupQuicklinkBar` 接入仅作用于 `opacity` 与 `transform` 的 `--duration-quick` 开合过渡（零布局重排，`prefers-reduced-motion: reduce` 降级为 80ms 线性透明度切换）。
  - **验收标准（DoD）**：批量替换与标题净化预览仅在变更字符区间着色，未变更部分保持中性灰；开启正则模式可就地编辑样本 URL 实时看到命中高亮、`$1` 展开结果与非法正则报错；Popup 与 New Tab 动态参数输入时 URL 预览实时高亮填入词元，按 `Esc` 关闭浮层具备平滑退场且周围搜索栏 0px 跳变；`UrlBulkReplacePanel` 间距全部符合 4px 栅格；通过 `npm run typecheck`、`npm test` 及 `ego-browser` 在 1440 / 768 / 390px 下的渲染核查。

- [x] **R3-5 统一新标签页多视图小组件滑块指示器与设置分段栏溢出遮罩，并消除导入导出卡片嵌套线框与栅格偏离**
  - **类别**：UI 与动效
  - **依据/问题点**：Round 1/2 未覆盖新标签页 4 个多标签小组件的头部切换栏、设置页 `OptionsSegmentedTabs` 以及数据导入导出卡片。核查发现：1）`src/newtab/components/NewtabDigestModule.tsx`（第 300–355 行）、`src/newtab/components/NewtabNotesModule.tsx`（第 641–685 行）、`src/newtab/components/NewtabFocusModule.tsx`（第 1098–1145 行）与 `src/newtab/components/NewtabSpacesModule.tsx`（第 1154–1215 行）切换子视图时仅靠类名硬切背景色，未挂载 `TabsIndicator` 滑块过渡；且后三者的 `overflow-x-auto` 容器遗漏隐藏滚动条样式，在 Windows 窄卡片下会挤出原生横向滚动条；`NewtabFocusModule.tsx` 第 1075、1088 行番茄钟开始/重置按钮仅 `20px × 20px`（`h-5 w-5`），低于桌面 24px 热区标准；2）`src/options/components/OptionsSegmentedTabs.tsx` 第 19 行（承载「整理与净化工具」7 个标签页与「书签库洞察」3 个标签页）在 768px / 390px 横向溢出时无渐隐遮罩且不支持滚轮横移；3）`src/options/components/BulkLinkImportCard.tsx`（第 97–115、880、940 行）与 `src/options/components/StartpageExportCard.tsx`（第 98–110、711、1091–1099 行）在外层 `AI_SETTINGS_CARD_CLASS` 边框卡片内部嵌套多层带边框子框（违反 `DESIGN.md` 第 1 节「禁止大框套小框」），存在 `gap-3.5`、`px-3.5`、`py-2.5`、`gap-2.5`、`gap-1.5` 非 4px 栅格值，且 `BulkLinkImportCard.tsx` 第 940 行 `htmlFor="bulk-link-target-folder-control"` 与 `<Select id="bulk-link-target-folder">` ID 失配导致点击标签无法聚焦控件。
  - **涉及文件**：`src/newtab/components/NewtabDigestModule.tsx`, `src/newtab/components/NewtabNotesModule.tsx`, `src/newtab/components/NewtabFocusModule.tsx`, `src/newtab/components/NewtabSpacesModule.tsx`, `src/options/components/OptionsSegmentedTabs.tsx`, `src/options/components/BulkLinkImportCard.tsx`, `src/options/components/StartpageExportCard.tsx`
  - **设计规格**：1）小组件与设置分段栏同源过渡：为 `NewtabDigestModule`、`NewtabNotesModule`、`NewtabFocusModule` 接入 Base UI `TabsIndicator` 合成层滑块（使用 `--tabs-dur` 与 `--tabs-ease` 仅过渡 `transform` 与 `width`，首帧测量完成前禁用过渡防跳闪），为动态增删标签的 `NewtabSpacesModule` 补充同规格滑块指示器，统一隐藏原生滚动条并复用 `useHorizontalRailOverflow` 在 `NewtabSpacesModule` 与 `OptionsSegmentedTabs` 上提供左右 16px 透明度渐隐遮罩与纵向滚轮横移；通过透明伪元素将 `NewtabFocusModule` 番茄钟控制按钮热区扩充至桌面至少 24px、触控 32px（零布局挤压）。2）去嵌套线框与表单聚焦校准：移除 `BulkLinkImportCard` 与 `StartpageExportCard` 内部开关栏、统计栏与预览外框的多余外层 `border` 嵌套，改用留白、对齐与单层列表分隔表达层级；修正 `BulkLinkImportCard` 目标文件夹等 `<label htmlFor>` 与触发器真实 `id` 的绑定（转化 `Clicking the Input Label Focuses the Input Field`）；将两张卡片内所有非 4px 倍数间距统一校准为 `8px` / `12px` / `16px`。`prefers-reduced-motion: reduce` 下所有滑块禁用位移动画。
  - **验收标准（DoD）**：新标签页 4 个多视图小组件切换子标签时滑块平滑过渡、Windows 下无原生滚动条露出，番茄钟按钮边缘外点击可可靠触发；设置页「整理与净化工具」分段栏在 768px / 390px 下具备溢出侧渐隐遮罩且支持鼠标滚轮横移；批量提取导入与起始页导出卡片无「大框套小框」嵌套边框、点击任一字段标签均可聚焦对应控件、间距严格满足 4px 整数倍；通过 `npm run typecheck`、`npm test`（含 `test:interface-quality`、`test:newtab-ui`）及 `ego-browser` 多视口渲染验收。

## Round 4

### 查阅情况
- 已重读磁盘上的项目规范、完整任务历史和下列调用链。收尾时 HEAD 为 `eb38db9d`：R3-4 已勾选，R3-5 仍待执行。本轮接在 R3-5 后，不重开旧项，不恢复书签行「已打开」标记。
- 在自有隔离 Ego 空间阅读了 `detail.design` 的 5 个条目。对 **Describe Link Action**、**Hold Option for Underlying Details**、**Prevent Continuous Click** 实际播放并在内存查看了各两个时间点的画面：分别看到链接提示交代打开方式、同一位置展示另一层详情、连续点击时反馈的对照。三页均无详细编辑说明。另两页 **Time-Based CTA**、**Overflow-tolerant input** 只作正文参考，不推断动效。本轮只转化「执行前说明后果」和「重试不重复写入」，不新增快捷键、动画或主按钮。
- 下述故障注入使用工作树中的处理函数、内存存储或下载替身；不是对用户真实数据的操作，也不是完整扩展验收。未写文件、修改 Git 或创建子代理。

### 关键矩阵与判断
行是可调整的设计参数（DP），列是用户需要的结果（FR）。单元格为**当前 → 建议后**；× 表示影响，— 表示此范围内无直接影响。

**标签导出：有一项依赖应当保留。**

| DP ↓ / FR → | F1 文件与成功提示可信 | F2 能区分真空库与读失败 |
|---|---|---|
| 导出端收到读错误后是否继续生成文件 | × → × | — → — |
| 仓库如何判定主库、完整副本与迁移标记 | × → × | × → × |

当前和建议后均为**下三角**。先让仓库给出可信读结果，再让导出端据此决定是否下载。只删页面上的空值兜底，挡不住仓库已把故障变成空索引；只修仓库，又会被页面吞错。两种情况都已用内存故障注入证实。无需为得到对角矩阵另造一套导出仓库。

**同步配置导入：列表刷新不应决定能否再写一次。**

| DP ↓ / FR → | F1 已确认的导入不重复提交 | F2 列表读取失败后可重读 |
|---|---|---|
| 收到导入回执后，何时消费本次提交入口 | × → × | — → — |
| 后续列表读取的成败及其重试目标 | × → — | × → × |

当前**下三角**，建议后**对角**。业务顺序仍是先写入、再读列表。项目已有更容易一次成功的做法：备份恢复先消费提交入口，刷新失败时仍说明「数据已经提交，请勿重复恢复」（`src/options/options-controller.ts:5502`、`src/options/options-controller.ts:5524`）。同步导入可沿用这一做法，不需要全局去重或新增事务框架。

**外部书签导入：新建数量不是是否发生写入的证据。**

| DP ↓ / FR → | F1 首次数据改动前有恢复点 | F2 已有书签不重复创建 |
|---|---|---|
| 恢复点的触发条件与调用位置 | × → × | — → — |
| 按 URL 分成新增、已有两条路径 | × → — | × → × |

当前**下三角**，建议后**对角**。保留现有 URL 去重；保护条件改看「有无实际待写内容」，不看「有无新书签」。以下排序按用户影响与可复现证据，不假设故障发生率。

### Round 4 任务清单

- [!] **R4-1 防止导出时静默遗漏标签与备注**
  - **目标**：标签或备注不可读时，不交付看似完整的迁移文件；真正没有标签的书签库仍可正常导出。
  - **证据/用户影响**：`src/shared/repositories/tag-repository.ts:42` 把 IndexedDB 读错转成空结果；`src/shared/repositories/tag-repository.ts:254` 把已迁移、仅留记录数的本地标记视为没有完整副本。内存复现：标记明示 1 条、主库打开失败，读取却成功返回 0 条。即便仓库明确拒绝，Markdown 与 HTML 入口也分别吞错（`src/options/options-controller.ts:5084`、`src/options/options-controller.ts:5113`）；两种格式均触发 1 次模拟下载并报成功，HTML 还称已保留备注。完整 JSON 也依赖这个仓库结果（`src/shared/backup.ts:276`）。
  - **涉及文件**：`src/shared/repositories/tag-repository.ts`、`src/options/options-controller.ts`、`src/shared/tag-repository.test.ts`、`src/testing/backup-interface-scenarios.mjs`。
  - **最小改动范围**：保留有效 IndexedDB 和现有完整本地副本的读取顺序。主库失败或记录不全、又无可信副本时，传出错误；不把迁移标记当数据。两个文本格式入口复用既有失败状态与原格式重试，不改序列化格式、文件选择界面或 R3-5 卡片布局。日志记录阶段与原因，不记录书签或笔记内容。
  - **DoD**：对真空库、有效旧副本、正数迁移标记但主库不可读、有效标签与多行备注分别测试。前两种按真实数据导出；第三种 HTML、Markdown、完整 JSON 均不触发下载、不报成功；恢复可读后重试一次，仅下载一个文件，并在文件中核对标签与备注。已有清空最后一条记录的行为不得回退。
  - **第 5 轮未决问题（已达复审上限，转 `[!]` 提交）**：
    1. 历史窗口满（>16 次提交）后的真实双分支分叉：`tag-repository.ts` 中 `seqDistance > CURATOR_DATA_STORE_MAX_PREV_REVISIONS` 仅凭序号差与窗口满即修复旧标记，可能把分叉分支当作合法后继。
    2. 本地完整回退副本（`localResult.status === 'full'`）与有效主库并存时仍仅按业务时间戳比较，未纳入提交序号核验，同毫秒离线写入或时钟回拨场景下可能选错或覆盖有效主库。
    3. 从无 `revision`/`commitSeq` 的旧版迁移标记首次升级全量写入、遇时钟回拨且本次压缩标记写失败时，未在主库保留可核验的旧标记前序凭据，导致恢复后连续重试仍被阻断。

- [x] **R4-2 同步配置导入成功后，重试只刷新列表**
  - **目标**：Popup、Side Panel 和 Options 收到写入回执后，不因后续读取失败而让用户重复添加账号配置。
  - **证据/用户影响**：`src/popup/components/PopupSyncWorkspace.tsx:473` 先请求导入，再读列表，最后才清掉待导入文件。内存复现：写入成功、首次读取失败后，提交入口仍在；再按一次，写请求累计 2 次。Options 在 `src/options/components/SyncCard.tsx:175` 也把写和读合在同一个错误分支。`src/vendor/floccus/src/lib/browser/BrowserAccount.ts:32` 每次创建都会分配新 ID，因此重复写不是无害刷新。
  - **涉及文件**：`src/popup/components/PopupSyncWorkspace.tsx`、`src/options/components/SyncCard.tsx`、`src/testing/popup-sync-scenarios.mjs`、`src/options/sync-ui-scenarios.mjs`。
  - **最小改动范围**：成功回执到达即记录已导入数量及待补全配置 ID，消费本次提交。读列表失败，在原状态槽说明「已导入，列表未刷新」；重试只读列表，成功后接回原配置的授权或文件夹选择。没有拿到成功回执时不宣称成功，也不自动重发。保留用户以后主动再次选择同一文件的能力；不改同步协议或凭据处理。
  - **DoD**：隔离 Ego 三表面导入一份含两项配置的文件，使导入成功后的列表读取失败。连续重试，断言 `sync:import` 总计 1 次、只增加两个 ID；恢复读取后能打开回执指向的待补全项。验证文件预校验失败时零写入；回执丢失时提示先刷新核对，不声称“零写入”。正常授权流程和自动同步默认关闭的行为不变。

- [!] **R4-3 在最终确认前说清备份会替换什么**
  - **目标**：用户能分清「保留现有 Chrome 书签」与「保留本地数据」；不必先执行恢复才知道区别。
  - **证据/用户影响**：`src/shared/backup.ts:437` 已生成集合替换警告，`src/options/components/BackupRestoreDialog.tsx:82` 却只留下密钥或图标类提示。`src/options/options-controller.ts:5474` 的完整恢复确认强调保留书签树，没有点出回收站、忽略规则等会被写回；实际写入见 `src/shared/backup.ts:871`。「仅新标签页设置」也可能写入便签、订阅、提醒和稍后读，并非只改外观（`src/shared/backup-newtab.ts:34`、`src/shared/backup.ts:812`）。
  - **涉及文件**：`src/shared/backup.ts`、`src/options/components/BackupRestoreDialog.tsx`、`src/options/options-controller.ts`、`src/testing/backup-interface-scenarios.mjs`。
  - **最小改动范围**：只打磨预览与现有确认框。按恢复模式及实际待写字段，用「会替换／会保留」两句明文说明；空集合会替换时不能隐去，不会写入的缺省字段不能标成覆盖。复用已有模式描述；关键后果不藏在悬停、修饰键或帮助按钮后。沿用中性正文，仅警示项用语义色；在原确认正文按两行排版，窄屏自然换行；不增加卡片、确认步骤或新的动画。沿用现有对话框及减少动态效果设置，不动恢复引擎。
  - **DoD**：本地回收站非空、备份回收站为空时，完整恢复在确认前明确说明后果；取消后零写入。「书签与标签」明确保留清理记录；「仅新标签页」用含与不含便签的两份备份，提示分别符合实际写入。1440／768／390px 长文件名下说明和按钮均可读、可键盘操作；返回焦点、成功后不再提供重复恢复的行为保持不变。
  - **未解决问题（第 5 轮审查未过）**：1）`src/shared/repositories/curator-data-db.ts:102` 只读打开 `curatorData` 未校验版本 1，当数据库版本高于 1（如版本 2）时未按 `VersionError` 走正式仓库回退或「无法核实」分支，自动恢复点确认可能低报标签清除数；2）`src/shared/backup-restore-summary.ts:494,508` 天气提示仍依据兼容字段 `weatherPrefs.enabled` / `weatherPrefs.city`，未按真实生效来源 `moduleSettings.weather`（`src/newtab/newtab-controller.ts:7769`）与 `weatherPrefs.location`（`src/newtab/newtab-weather.ts:448`）判断组件关闭与地点清空。

- [!] **R4-4 为只补标签或备注的外部文件导入保留恢复点**
  - **目标**：同一份 HTML、CSV 或 Markdown 文件，无论新建书签还是只补已有书签的字段，第一次实际改动前都受到保护；完全无变化时不占恢复点。
  - **证据/用户影响**：`src/options/options-controller.ts:5244` 的「全部已存在」分支直接回填，绕过 `src/options/options-controller.ts:5262` 的恢复点。内存注入恢复点创建失败：已有 URL 带待补元数据时仍调用写入并报成功；同一 URL 改为新增时则先请求备份、停止导入。回填每 100 条分批，若后批失败且未新建书签，错误分支也不报告已补全数量（`src/options/options-controller.ts:5233`、`src/options/options-controller.ts:5390`）。
  - **涉及文件**：`src/options/options-controller.ts`、`src/shared/bookmark-tags.ts`、`src/shared/bookmark-tags.test.ts`、`src/testing/backup-interface-scenarios.mjs`。
  - **最小改动范围**：复用 `src/shared/bookmark-tags.ts:1229` 的只补空字段判定。只读预判后，有新增或可补空字段才建一个恢复点；成功后才写，提交时复核，不覆盖期间新增的用户笔记。不在已持有的存储锁内递归创建备份。逐批记实数，失败时说明已提交部分和重试方式；不改去重规则，不涉及粘贴导入卡片。
  - **DoD**：重复 URL 且无字段可补时，新增书签、元数据写入、恢复点均为 0；有可补字段时为 0 个新书签、1 个恢复点。备份失败时零写入并显示原因。用 101 个不同的已有书签使第二批失败，应报告首批已提交 100 条；重试仅补剩余 1 条；混合新旧 URL 仍只建一个恢复点。
  - **未解决问题（第 5 轮审查仍 FAIL，依规则标 [!] 暂结）**：
    1. `src/shared/auto-backup-index.ts` 续办按旧读数调用 `markAutoBackupIndexEntryDiscarding` 时，事务内未复核当前 `stagePhase`，迟到列表读取可能误删已进入 `writing` 并落盘的恢复点。
    2. `src/shared/auto-backup-index.ts` 以 `typeof document !== 'undefined'` 判定是否走 Web Lock，MV3 Service Worker（无 `document`）建点时看不到同源 Options 页持有的 Web Lock，可能误清活跃暂存点。
    3. `src/shared/backup.ts` 全库指纹/URL 总数与 `!leaseHeld` 误晋升判定未精确归因到本次目标写入，并发编辑/删除或账本读失败时可能误占恢复点、挤掉旧点或漏判新建。
    4. IDB `put` 落盘后回调未返回即关页可能留下无索引载荷；`external-bookmark-import.ts` 先建导入空目录、首条 URL 前才标 `writing`，目录建完关页时可能留空目录而快照被回收。
    5. `src/options/options-controller.ts` 的 `commitAiNamingTagIndex` 在只读导出标签时递增了标签与正文共用的 `largeRepositoryHydrationVersion`，可能取消正在进行的首次正文快照水合。

- [x] **R4-5 让新标签页的「打开待整理」直达可处理的队列**
  - **目标**：从命令面板或「书签动态」打开待整理，落到同一列表，并能完成一次实际分拣。
  - **证据/用户影响**：命令 `open-inbox` 在 `src/newtab/newtab-controller.ts:9542` 打开 `#bookmark-history`；小组件入口在 `src/newtab/newtab-controller.ts:7061` 打开 `#inbox`。Options 分别渲染 AI 整理记录和待整理操作页（`src/options/OptionsApp.tsx:773`）。现有测试只检查小组件处理函数，不会发现同名命令走错页（`src/newtab/digest-inbox-triage.test.ts:35`）。
  - **涉及文件**：`src/newtab/newtab-controller.ts`、`src/newtab/digest-inbox-triage.test.ts`、`src/organizing-workflows.test.mjs`。
  - **最小改动范围**：命令复用已有待整理入口，副文案说明进入队列而不是查看历史。打开失败时在发起操作的新标签页使用已有通知和重试，不把错误写到壁纸设置（现状见 `src/newtab/newtab-controller.ts:6010`）。不新增导航层，不改变原有 AI 整理记录入口。
  - **DoD**：隔离环境放入一条待整理书签、保持 AI 历史为空。从命令面板输入「待整理」，键盘选中并执行，以及从小组件点击，两者均到 `#inbox`，能处理同一条书签；空队列显示待整理空态。模拟首次打开失败时，当前页可见原因，重试成功只开一个目标页。

各项可独立提交，无需新增抽象层或扩展点；已有长控制器只改相应动作分支。实现时运行对应单测、`npm run typecheck` 与 `npm test`；浏览器验收使用已构建产物和自有隔离 Ego，不触及用户书签、账号或安装。以上是待验收规格，不是测试通过声明。

## Round 5

### 查阅情况
- 已重读磁盘最新 `AGENTS.md`、`DESIGN.md`、`package.json` 与 `TASKS.md` 完整历史（`HEAD = f5cb8b28`，工作树干净）。严格避开 R1–R4 全部 `[x]` 与 `[!]` 条目（含 `R4-1`、`R4-3`、`R4-4`），不重开已结项，不恢复 `U-1` 已移除的书签行「已打开」标记。
- 在单个自有隔离 Ego 空间查阅了 `https://detail.design` 与 `https://vibedesign.tips/zh/`，并在 `finally` 执行 `await task.finish({ keep: [] })` 关闭（核验残留代理空间数为 `0`，全程零文件写盘）。`detail.design` 实测播放并核对了 **Name-Derived Placeholder**（`file.detail.design/name-derived-placeholder.mp4`、`readyState=4`，依据已填字段实时派生目标输入框占位提示）与 **Blurred Image Appearing**（`file.detail.design/soft-image-reveal.mp4`、`readyState=4`，异步图片到达时轻柔显影）；原 `prevent-continuous-click` 路径现返回 404，按规则跳过不引用。`vibedesign.tips` 实测阅读并核对了 **开关、复选框、单选和下拉怎么选**（`/zh/020-choice-controls/`，动态候选单选带搜索过滤、选中打勾与无匹配反馈）、**善用界面连续性，让切换更流畅**（`/zh/015-ui-continuity/`）与 **中英文排版的 CSS 细节**（`/zh/007-type-switches/`，弹性子项 `min-w-0` 防溢出与 `tabular-nums` 等宽数字），页面内嵌演示视频（`025.av1-psj_cv55.mp4`、`readyState=4`）均已在内存核实。
- 本轮聚焦 R1–R4 未覆盖的四块高价值链路与界面：标签治理与自动归类联动、目录合并/套娃清理的跨模块目录引用同步、跨表面窗口标签页快照落点与回滚、以及设置页标签管理器/摘录库/归类规则表单与新标签页壁纸画廊的 `DESIGN.md` 合规演进。

### 关键矩阵与判断
行是可调整的设计参数（DP），列是功能需求（FR）。单元格格式为**当前 → 建议后**；`×` 表示有源码或行为证据的直接影响，`—` 表示无直接影响。

**1. 标签治理与自动归类规则联动（对应 R5-1）**

| DP ↓ / FR → | FR1 书签库历史标签重命名/合并/删除且可单步撤销 | FR2 后续新存匹配书签与移动建议不再写入已废弃标签 |
|---|---|---|
| DP1 标签索引批处理与撤销补丁（`src/shared/tag-manager.ts`） | × → × | — → — |
| DP2 自动归类规则 `addTags` 事务重写与原规则快照还原（`src/shared/domain-rules.ts`） | — → — | —（缺失） → × |

当前缺失 `DP2` 导致 `FR2` 落空，建议后为**对角阵（无耦合）**。`DomainRulesSection`（`src/options/components/DomainRulesSection.tsx:337`）、`popup-controller`（`src/popup/popup-controller.ts:1252`）、`newtab-controller`（`src/newtab/newtab-controller.ts:1249`）与 `auto-routing`（`src/service-worker/auto-routing.ts:382`）均已监听或实时读取 `BOOKMARK_ROUTING_RULES_STORAGE_KEY`。按最小信息量原则，在 `domain-rules.ts` 用既有本地存储事务同步重写 `addTags` 并返回变更前规则快照即可一次闭环，无需引入跨存储两阶段账本或扩充规则结构。

**2. 目录合并/套娃展开与辅助目录引用迁移（对应 R5-2）**

| DP ↓ / FR → | FR1 重复夹合并或套娃外层移除后书签归入承接目录 | FR2 新标签页书签来源、最近目录与忽略规则不断链 |
|---|---|---|
| DP1 书签迁入承接目录并删除被合并/外层旧目录（`folder-cleanup.ts` / `folder-structure-cleaner.ts`） | × → × | ×（删旧夹留死 ID 或清空最近目录） → × |
| DP2 按已确认的旧目录 → 承接目录映射表原位替换三处目录引用（`backup-restore-sync.ts`） | — → — | —（缺失） → × |

当前缺少 `DP2`：`DP1` 删除旧目录后，`selectedFolderIds` 保留失效目录 ID 且因非空不回退默认目录（`src/newtab/folder-settings.ts:46`），导致新标签页书签区直接少块或变空；`recentTargetFolderIds` 被直接剔除（`src/shared/backup-restore-sync.ts:125`）；`ignoreRules.folders` 保留失效 `folderId`。建议后为**下三角矩阵（可按序解耦）**，执行次序固定：**先由 `DP1` 完成书签树合并/展开并收集实际成功的 `{ fromFolderId, toFolderId }` 映射，再由 `DP2` 在删除清理收敛后事务更新三处目录引用**。相比在后台 `onRemoved` 猜测被删目录去向，由发起合并处直接传入确定映射零歧义、信息量最小。

**3. 跨表面窗口标签页快照落点与失败回滚（对应 R5-3）**

| DP ↓ / FR → | FR1 三表面保存的窗口快照归入同一根目录并可管理 | FR2 零有效网页或中途建书签失败时不残留空目录 |
|---|---|---|
| DP1 通过可存网页非空校验后惰性解析/创建「标签页快照」根目录 | ×（新标签页写死书签栏） → × | ×（`open-tabs-workspace.ts:228` 校验前建根夹） → — |
| DP2 会话/分组目录失败时调用 `removeBookmark` 回滚空夹并透传清理异常 | — → — | ×（新标签页漏传删除函数 + `tab-session-bookmarks.ts:585` 吞错） → × |

当前两行耦合且残缺，把根目录创建移至可存标签页校验之后并补齐删除回调，建议后收敛为**对角阵**。直接复用 `TabSessionsCard.tsx:475-493` 已验证的惰性根目录创建模式，避免重写会话格式。

**4. 表单候选控件、线框层级与壁纸缩略图显影（对应 R5-4、R5-5）**

| DP ↓ / FR → | FR1 满足无装饰箭头、无嵌套线框、无渐变与 4px 栅格 | FR2 提供即时上下文反馈与柔和显影且全程零重排 |
|---|---|---|
| DP1 静态容器结构（去原生 `datalist`、去内层套框、纯色底栏替渐变、固定 `aspect-video` 画框） | × → × | ×（原生弹层与套框挤压） → — |
| DP2 有界槽位内容与一次性图片显影态（候选胶囊过滤、派生 `placeholder`、加载完成清 `filter: none`） | — → — | — → × |

建议后为**对角阵**。容器尺寸与边框层级由 `DP1` 静态锁定，`DP2` 仅在固定槽位更新文案或在未缓存图片首次解码完成时执行一次性过渡、稳态恢复 `filter: none`（遵守 `src/newtab/wallpaper-gallery.test.ts:2139` 防合成层风暴契约），互不触发重排。

### Round 5 任务清单

- [!] **R5-1 同步标签治理与自动归类规则，防止已改名或已删除标签在新存书签上复活**
  - **类别**：功能闭环
  - **目标**：在标签管理器重命名、合并、删除标签或执行单步撤销时，同步更新自动归类规则中的附加标签，避免后台自动归类与目录建议继续写入已废弃标签。
  - **证据/问题点**：`src/options/components/TagManagerPanel.tsx:295`、`361`、`414` 调用 `renameTagAcrossLibrary`、`mergeTagsAcrossLibrary`、`deleteTagAcrossLibrary`（`src/shared/tag-manager.ts`），仅修改 `bookmarkTagIndex`，未更新 `BOOKMARK_ROUTING_RULES_STORAGE_KEY`（`src/shared/domain-rules.ts:9, 22, 135`）。后台 `src/service-worker/auto-routing.ts:124, 382` 在新建书签命中规则时继续写入旧 `addTags`，`src/popup/popup-controller.ts:623` 与 `src/newtab/newtab-controller.ts:2957` 也继续引用旧规则标签，导致刚删除或已合并的旧标签在新存书签上立即复活；`TagManagerPanel.tsx:448` 的撤销（`undoTagMutationPatch`）同样不会还原规则。此外 `src/shared/domain-rules.ts:137` 在 `targetFolderPath` 为空且 `addTags` 变空时会静默丢弃整条纯打标规则，缺乏明确计数与撤销恢复。
  - **涉及文件**：`src/shared/domain-rules.ts`、`src/options/components/TagManagerPanel.tsx`、`src/shared/domain-rules.test.ts`、`src/shared/tag-manager.test.ts`。
  - **设计规格（最小改动范围）**：在 `src/shared/domain-rules.ts`（现 438 行，不膨胀超千行的 `tag-manager.ts`）新增基于 `withLocalStorageTransaction` 的规则标签同步与按规则 ID 还原辅助函数：重命名/合并按大小写不敏感匹配将 `addTags` 中的源标签替换为目标标签并去重；删除移除目标标签，对 `targetFolderPath` 为空且移除后无剩余标签的空动作规则记录原规则快照并在移除后计入提示，不新增规则字段。`TagManagerPanel` 在重命名、合并、删除成功后汇总已更新书签数与同步规则数（含书签命中为 0 但规则命中的情形），将规则快照并入 `lastUndo`，点击撤销时同时还原书签标签补丁与受影响规则（保留期间新增的其他规则）。若书签标签已写入而规则同步失败，不回滚已提交书签标签，保留撤销入口并在原状态槽以警告态展示原因、输出 `[Curator]` 日志。
  - **验收标准（DoD）**：创建一条含目录路径与 `addTags: ['old']` 的规则及一条仅含 `addTags: ['only-tag']` 的纯标签规则；在标签管理器将 `old` 重命名和合并为 `new` 后，规则自动更新为 `['new']`，新建匹配书签仅写入 `new`；删除 `only-tag` 后提示已同步清理空动作规则，点击「撤销」完整恢复书签标签与两条原规则；模拟规则存储写失败时状态栏呈警告态且控制台有 `[Curator]` 记录；通过 `npm run typecheck`、`npm test` 及隔离 Ego 端到端验证。
  - **未解决问题（第 5 轮审查仍 FAIL，依规则标 [!] 暂结）**：
    1. `src/shared/auto-backup-index.ts` 仍以 `typeof document !== 'undefined'` 判断是否查询 Web Lock；无 DOM 的 MV3 Service Worker 回退查本模块 Map，会把仍在持锁的 Options 页误判为已离开（`!leaseHeld`），在零写入批量归类微窗口内绕过 `promoteOnLiveMutation: false` 提前晋升并淘汰最旧恢复点。
    2. `src/shared/domain-rules.ts` 的常规规则写入（`mutateBookmarkRoutingRules`）未推进 `curatorTagGovernanceEpoch`；在 `stageAutoBackup` 读取规则与标签之间交替执行“新增临时规则 -> 删除临时规则 -> 改标签”时，仍可能提交包含已删临时规则与新标签的混合快照。

- [!] **R5-2 目录合并、套娃展开与移出清理时同步迁移新标签页书签来源、最近目录与忽略规则引用**
  - **类别**：功能闭环
  - **目标**：合并重复文件夹、移出小文件夹书签并删夹、或展开单子目录套娃链时，自动将指向旧目录的新标签页书签来源、最近移动目录与体检目录忽略规则迁移至承接目录，避免新标签页书签视图变空或忽略规则失效。
  - **证据/问题点**：`src/options/sections/folder-cleanup.ts:232, 244`（`moveBookmarksAndRemoveFolders`、`mergeFolders`）与 `src/shared/folder-structure-cleaner.ts:1269, 1421`（同名目录合并、套娃包装目录移除）把书签迁入目标目录后直接调用 `removeBookmark` 删除旧目录，未迁移辅助存储中的目录 ID：`STORAGE_KEYS.newTabFolderSettings.selectedFolderIds`（`src/newtab/folder-settings.ts:41-48`）因数组非空既不切换到保留目录也不回退默认目录，当用户仅勾选被合并目录时新标签页书签直接变空；`src/shared/backup-restore-sync.ts:125-137` 在删除事件中直接把旧目录从 `STORAGE_KEYS.recentTargetFolderIds` 移除；`STORAGE_KEYS.ignoreRules.folders`（`src/options/sections/ignore.ts:52-65`）继续保留已删除的 `folderId`，体检再次扫描时忽略规则失效。
  - **涉及文件**：`src/shared/backup-restore-sync.ts`、`src/options/sections/folder-cleanup.ts`、`src/options/components/FolderStructureCleanerPanel.tsx`、`src/shared/backup.test.ts`、`src/options/folder-cleanup-safety.test.mjs`。
  - **设计规格（最小改动范围）**：在 `src/shared/backup-restore-sync.ts`（现 230 行，不膨胀 `folder-structure-cleaner.ts`）新增目录引用迁移与快照还原函数：接收实际执行成功的目录映射列表，在存储事务中将 `STORAGE_KEYS.newTabFolderSettings.selectedFolderIds`、`STORAGE_KEYS.recentTargetFolderIds` 与 `STORAGE_KEYS.ignoreRules.folders` 中的旧目录 ID 原位替换为承接目录 ID 并保序去重（`ignoreRules.folders` 同步更新承接目录的 `title` 与 `path`）；对纯空目录删除（无承接目录）剔除失效目录 ID，若剔除后原本非空的 `selectedFolderIds` 变为空数组则回退至 `findDefaultNewTabSourceFolder` 默认来源而非留死 ID。按矩阵次序先执行目录树整理、待删除事件收敛后写入映射；`FolderStructureCleanerPanel.tsx:562` 保存引用变更快照并在点击「撤销上次瘦身」重建目录后迁移回新目录 ID。辅助存储写失败不回滚已完成目录整理，在状态栏附加警告并记录 `[Curator]` 日志。
  - **验收标准（DoD）**：将源目录设为新标签页唯一书签来源，并加入最近移动目录与体检目录忽略规则；分别执行「同名目录合并」与「套娃链展开」，新标签页自动切换显示承接目录书签且不出现空白态，最近目录与忽略规则均指向承接目录且无重复项；执行「撤销上次瘦身」后引用切回恢复目录；删除纯空已选目录后新标签页自动回退有效来源；模拟本地存储写失败时显示明确警告；通过 `npm run typecheck`、`npm test` 与 `src/options/folder-cleanup-safety.test.mjs`。
  - **未解决问题（第 5 轮审查仍 FAIL，依规则标 [!] 暂结）**：
    1. `src/shared/folder-reference-sync.ts` 在多页并发链式清理（`W→T` 与 `T→K`，`B` 先写、`A` 后写）且最近目录初始为 `[T, W, K]` 并经 SW 删空后，按已折叠的 `K` 回插 `W` 得到 `[W, K]`，整序列相等校验无法继承 `[T, W, K]`，`B→A` 撤销后最近目录漏掉排在 `W` 之前的独立 `T′`。
    2. `src/shared/folder-reference-sync.ts` 补偿 `A` 的 `pendingFallback` 临时回退来源时仅将其替换为接入键 `T`，当同批 `B` 还将另一独立来源 `U→K` 合并至同一承接目录（初始 `[W, U]`）时，`B.snapshot.before` 漏记 `U`，撤销后丢失 `U′`。
    3. `src/shared/folder-reference-sync.ts` 跨跳原序继承采用整列表投影完全相等判据；当初始 `[W, T]` 在 `B` 与 `A` 两次引用事务之间被用户仅于末尾追加无关项 `X` 时，未继承含 `T` 的原序，`B→A` 撤销后丢掉原有的 `T′`。

- [!] **R5-3 统一新标签页与打开标签页工作台的窗口快照落点及部分失败空目录回滚**
  - **类别**：功能闭环
  - **目标**：新标签页「保存当前窗口标签页」与打开标签页工作台、设置页统一归入「标签页快照」根目录，并在无有效标签页或中途创建书签失败时回收空会话夹与本次新建的空根目录，禁止静默吞掉清理失败。
  - **证据/问题点**：1）跨表面落点不一致：`src/options/components/TabSessionsCard.tsx:485` 与 `src/shared/open-tabs-workspace.ts:228` 均通过 `findOrCreateTabSessionsRootFolder` 存入「标签页快照」根目录，而 `src/newtab/newtab-controller.ts:10944-10947` 硬编码写入顶层书签栏 `{ parentId: bookmarksBar?.id || BOOKMARKS_BAR_ID }` 且漏传第 3 个参数 `removeBookmarkFn`（`src/shared/tab-session-bookmarks.ts:1078`）；2）提前建空根夹：`src/shared/open-tabs-workspace.ts:227-229` 在 `saveWindowTabsToFolder` 校验可保存网页前就创建「标签页快照」根目录，当无有效网页或建会话目录失败时残留空根目录；3）静默吞错：`src/shared/tab-session-bookmarks.ts:585` 的 `cleanupEmptyBookmarkFolder` 用空 `catch { return }` 忽略空目录回滚失败。
  - **涉及文件**：`src/shared/tab-session-bookmarks.ts`、`src/shared/open-tabs-workspace.ts`、`src/newtab/newtab-controller.ts`、`src/shared/tab-session-bookmarks.test.ts`、`src/shared/open-tabs-workspace.test.ts`。
  - **设计规格（最小改动范围）**：在 `src/shared/tab-session-bookmarks.ts` 提炼统一的惰性快照根目录保存入口（复用 `TabSessionsCard.tsx:475-493` 模式：先校验可存网页非空，真正创建会话目录时才查找或创建「标签页快照」根目录；若会话内 0 条书签保存成功且根目录为本次新建，回滚删除会话空夹后再回收该空根目录）。`src/newtab/newtab-controller.ts:10944-10955` 改调该统一入口并传入 `removeBookmarkLazy`（原控制器改动不超 10 行）；`src/shared/open-tabs-workspace.ts:224-244` 同步改用惰性根目录解析。`cleanupEmptyBookmarkFolder` 删除空夹失败时输出 `[Curator]` 警告日志，并将未能清理的空目录名并入抛出的错误消息。
  - **验收标准（DoD）**：从新标签页执行「保存当前窗口标签页」，快照归入「标签页快照」根目录而非顶层书签栏，设置页「标签页快照」立即可见并支持重命名与恢复；在零有效网页或首条/分组书签创建失败场景下，书签树不残留空会话夹或本次新建的空「标签页快照」根目录；模拟空目录删除失败时错误提示点明残留目录名且有 `[Curator]` 警告；通过 `npm run typecheck`、`npm test` 及隔离 Ego 跨表面实测。
  - **未解决问题（第 5 轮审查仍 FAIL，依规则标 [!] 暂结）**：
    1. `src/shared/tab-session-root-coordinator.ts:508, 532, 913, 931` 在 A 已读完 `session/local` 尚未查 Web Locks 租约的窄窗口内，若 B 转正取锁失败并向双区落盘兜底 token 且成功返回，A 放行后仍会删除已腾空的根（B 的非空会话未丢）。
    2. `src/shared/tab-session-root-coordinator.ts:341, 599, 635, 648, 710` 双区主账本 `set` 均失败时未降级写兜底键且无警告；并发无锁写不同根的兜底键存在读改写互盖；双区读均失败时未阻止删根。
    3. `src/shared/recycle-bin.ts:709, 746, 790` 多分组 `[GA/U1, GB/U2, U3]` 首次失败于 `U3`、外部仅删 `U1/U2` 留空组后，第二次在 `U1` 即失败时未遍历到的既有空组 `GB` 会阻止会话夹回收。
    4. `src/shared/recycle-bin.ts:737, 740, 903` 与 `src/options/components/TabSessionsCard.tsx:688` 首次部分恢复已消费回收项，外部删 `U1` 后二次撤销降级为无 `index` 裸 `createBookmark`，丢失顺序与标签/笔记元数据而面板仍提示「及关联元数据」。

- [x] **R5-4 消除标签管理器与书签摘录库的嵌套线框及原生 `datalist` 箭头，补齐归类规则派生占位提示**
  - **类别**：UI 与动效
  - **目标**：清理 `TagManagerPanel`、`HighlightsLibraryPanel` 与 `DomainRulesSection` 三处未打磨设置面板中的嵌套线框、非 4px 间距与浏览器原生 `datalist` 装饰箭头，并为自动归类规则名称提供随匹配内容实时派生的占位提示。
  - **证据/问题点**：1）原生下拉箭头与无主题弹层：`src/options/components/TagManagerPanel.tsx:751, 768` 在合并目标 `<Input>` 上挂载 `<datalist id={mergeListId}>`，Chromium 悬停或聚焦输入框右侧会自动绘制原生下拉箭头（违反 `DESIGN.md §4` 禁止装饰性下拉箭头），且系统弹层不随亮暗主题切换、无空匹配反馈；2）大框套小框与非 4px 栅格：`TagManagerPanel.tsx:55-61, 77` 含 `mt-5`、`px-5`、`gap-1.5`、`mt-2.5`、`py-2.5` 且 `INLINE_EDITOR_CLASS` 在带边框列表行内再套四周边框；`HighlightsLibraryPanel.tsx:96, 104-108, 1161, 1218` 在带边框列表行内嵌套四周边框的 `CLIP_CARD_CLASS` 与 `PLAIN_NOTES_CLASS`（违反 `DESIGN.md §1` 禁止大框套小框），并含 `px-2.5`、`py-0.5`、`px-3.5`、`py-2.5`、`gap-1.5`；3）静态泛化占位：`src/options/components/DomainRulesSection.tsx:1220, 1303` 含 `mt-3.5`，且用户输入匹配内容后，「规则名称（可选）」仍固定显示 `留空则默认使用匹配内容`，未直观展示 `src/shared/domain-rules.ts:205` 实际生成的默认名称。
  - **涉及文件**：`src/options/components/TagManagerPanel.tsx`、`src/options/components/HighlightsLibraryPanel.tsx`、`src/options/components/DomainRulesSection.tsx`、`src/options/sections/power-toolbox.test.ts`。
  - **设计规格（最小改动范围）**：1）转化 `vibedesign.tips`《开关、复选框、单选和下拉怎么选》与《中英文排版的 CSS 细节》：移除 `TagManagerPanel.tsx:751, 768` 的 `list` 属性与 `<datalist>`，在原行内已有快捷候选槽位随 `draftTargetTag` 实时过滤前 8 个匹配标签胶囊（附 `tabular-nums` 书签计数，精确匹配当前选中目标项显示勾选态，无已有标签匹配且输入合法时在同一有界行提示「将合并至新标签『…』」）；2）去除嵌套线框并对齐 4px 栅格：`TagManagerPanel` 的 `INLINE_EDITOR_CLASS` 去掉四周边框，改为行内顶部分隔线（`border-t border-ds-border-subtle mt-3 pt-3`）；`HighlightsLibraryPanel` 的 `PLAIN_NOTES_CLASS` 去掉四周边框与底色盒直接排版正文（保留既有 `.t-icon-swap` 复制按钮），`CLIP_CARD_CLASS` 去掉四周边框仅保留左侧 `2px` 引用竖线与内边距；将上述三处组件的 `mt-5`、`px-5`、`mt-3.5`、`mt-2.5`、`px-3.5`、`py-2.5`、`px-2.5`、`gap-1.5` 收敛至 4 / 8 / 12 / 16 / 24px；3）转化 `detail.design`《Name-Derived Placeholder》：`DomainRulesSection.tsx:1303` 在 `ruleName` 为空且 `pattern.trim()` 非空时，将 `placeholder` 动态设为 `默认：${pattern.trim()}`，不改写受控输入值与提交逻辑。
  - **验收标准（DoD）**：在隔离 Ego（1440 / 768 / 390px，亮暗双模式）验证：标签合并输入框无 `<datalist>` 与原生悬停箭头，输入关键字实时过滤候选胶囊并正确提示新建标签；摘录库笔记与片段无四周边框套框，复制图标切换契约保持通过；自动归类规则输入 `github.com` 时规则名称占位实时显示 `默认：github.com`；涉及节点计算间距均为 4px 整数倍且 390px 无横向滚动；通过 `npm run typecheck` 与 `npm test`（含 `test:interface-quality`）。

- [x] **R5-5 打磨新标签页壁纸画廊的纯色底栏替代渐变与异步缩略图柔焦显影**
  - **类别**：UI 与动效
  - **目标**：移除 `WallpaperGalleryModal` 违反 `DESIGN.md` 的线性渐变遮罩与非 4px 间距，并为首次异步解码到达的壁纸缩略图补齐零重排柔焦显影，消除远程缩略图硬闪跳出。
  - **证据/问题点**：Round 1–4 未打磨 `src/newtab/components/WallpaperGalleryModal.tsx`。现状存在三处缺陷：1）`WallpaperGalleryModal.tsx:525` 使用 `bg-gradient-to-t from-ds-page/85 via-ds-page/40 to-transparent`，直接违反 `DESIGN.md §2`「禁止渐变：禁用线性渐变、径向渐变、圆锥渐变及彩色发光阴影」；2）`WallpaperGalleryModal.tsx:426-446, 508-522` 中远程缩略图经并发槽位排队解码后从纯色块瞬间 `100%` 硬切上屏，且 `handleCardImageLoad`（第 442 行）仅对非 `isObjectUrl` 图片更新 `imageLoadedSrc`；3）第 476–495、525–555 行存在 `pb-2.5`、`gap-1.5`、`mt-0.5`、`px-1.5`、`py-0.5`、`left-2.5`、`top-2.5` 等非 4px 栅格间距。
  - **涉及文件**：`src/newtab/components/WallpaperGalleryModal.tsx`、`src/newtab/newtab.css`、`src/newtab/wallpaper-gallery.test.ts`。
  - **设计规格（最小改动范围）**：1）纯色语义底栏替代渐变：移除 `WallpaperGalleryModal.tsx:525` 的 `bg-gradient-to-t` 类，改为底部紧凑纯色语义信息条（使用 `--ds-page` 透明度语义色与 `border-t border-ds-border-subtle`，严禁引入 `backdrop-blur`、`group-hover:scale-*` 或任何渐变，保持 `src/newtab/wallpaper-gallery.test.ts:2139` 性能与无障碍契约）；将第 476–495、525–555 行的非 4px 间距统一校准为 `0 / 4 / 8 / 12px`；2）异步缩略图柔焦显影（转化 `detail.design`《Blurred Image Appearing》与 `vibedesign.tips`《善用界面连续性，让切换更流畅》）：统一跟踪 `isObjectUrl` 与直连缩略图的就绪态（已在缓存命中 `isDirectImageLoaded` 或已完成解码的卡片直接呈终态，切分类不重播）；仅首次异步加载中的缩略图从 `opacity: 0` + 轻微模糊经 `180ms` `--ease-out-quart` 过渡至清晰不透明，过渡完成后稳态样式保持 `filter: none` 避免常驻离屏滤镜层，`prefers-reduced-motion: reduce` 下禁用模糊仅保留无位移瞬时切换，外框维持 `aspect-video` 确保 `0px` 重排。
  - **验收标准（DoD）**：在隔离 Ego（1440 / 768 / 390px，亮暗双模式）打开新标签页壁纸画廊：任一壁纸卡片底栏计算样式 `backgroundImage` 为 `none`、`backdropFilter` 为 `none`，标题与分辨率标签清晰可读，间距符合 4px 栅格；首次加载远程缩略图平滑显影且稳态 `filter` 为 `none`，切换分类回到已加载壁纸不重复闪烁，网格全程 `0px` 布局跳动；开启 `prefers-reduced-motion: reduce` 时无模糊动画；通过 `npm run typecheck`、`npm test`（含 `test:newtab-ui` 与 `wallpaper-gallery.test.ts`）及隔离 Ego 渲染核查。

## Round 6

### 查阅情况

- 基线 `60c40b47`，工作树干净。重读了 `AGENTS.md`、`DESIGN.md`、`TASKS.md` 全部五轮记录，核对近期提交、各表面入口和下列调用链。跳过全部 `[x]`、`[!]` 及 U-1。本轮不改标签治理、目录迁移、会话恢复、壁纸显影或书签行状态。
- 在一个自有隔离 Ego 空间查阅两站。`detail.design` 的 **Top Scroll Thumb of Table** 与 **Smart Corner Morph Animation** 均能播放，采样分别从第 17 帧到第 30 帧、第 26 帧到第 52 帧；页面均无编辑说明。本轮只借鉴“让操作靠近正在看的内容”，用于二维码弹窗的就地选取，不移植滚动条或圆角动画。`vibedesign.tips` 的《空状态的三种画法》正文与演示可读、可播放，采用其紧凑失败态：说明原因，原位给下一步。《AI 生图的点阵等待与出图动效》读到正文、观察到短暂播放后暂停；不据此推断完整转场，也不引入装饰动效。已在 `finally` 中执行 `task.finish({ keep: [] })`，核实本次空间已关闭。
- 摘录目标、待办容量、天气缺测和二维码复制回执均用工作树实际函数及内存替身核对。正文清理依据生产调用链与已提交浏览器测试。以下 DoD 是实施后的验收条件，不是本轮已通过的测试。

### 关键矩阵与判断

列为功能需求（FR），行为可独立调整的设计参数（DP）；单元格为**当前 → 建议后**。× 表示直接影响，— 表示无直接影响。不估算无数据支撑的成功率。

**R6-1 · 摘录目标与返回链接**

| DP ↓ / FR → | 笔记写入正确书签 | 定位链接保留原内容路由 |
|---|---|---|
| 接受候选书签的 URL 比较规则 | × → × | — → — |
| 构造摘录链接时保留的 fragment | — → — | × → × |

当前与建议后均为对角阵。两处分别丢失路由，只改一处仍走不完“摘录后回到原文”。沿用既有 URL 身份规则，不改全库标签索引。

**R6-2 · 本地正文清理**

| DP ↓ / FR → | 用户确认前零删除 | 清理仅影响正文而非书签、摘要 |
|---|---|---|
| 清除按钮直接执行还是先确认 | × → × | — → — |
| 实际清理函数的字段范围 | — → — | × → × |

对角阵。问题在按钮，不在数据格式；复用现有确认框比增设一套备份或撤销流程更小。

**R6-3 · 待办容量**

| DP ↓ / FR → | 草稿只在新增成功后清空 | 已有待办不因新增而丢失 |
|---|---|---|
| 两个输入入口清草稿的时机 | × → × | — → — |
| 新增事务的容量判定及结果 | — → × | × → × |

建议后为下三角。先让事务返回真实的接纳结果，再让两个入口消费；只在界面按显示条数禁用，挡不住另一页抢先占用最后一格。

**R6-4 · 天气读数**

| DP ↓ / FR → | 有效实时温度仍可显示 | 辅助指标缺测不报实数 |
|---|---|---|
| 快照接纳条件 | × → × | — → — |
| 缺测字段的表示方式 | × → — | × → × |

当前下三角，建议后对角。现有校验要求辅助字段全为数值，使去掉假零值会丢掉整张快照。保留有效主温、逐项表示缺测，一次响应就足够，无须补发请求。

**R6-5 · 二维码链接交接**

| DP ↓ / FR → | 键盘可取到完整地址 | 反馈只属于当前链接 |
|---|---|---|
| 地址行的选取方式 | × → × | — → — |
| 复制回执与本次打开、目标的绑定 | — → — | — → × |

建议后为对角阵。手动取址不依赖剪贴板许可；旧请求即使完成，也不能为新链接报成功。

### Round 6 任务清单

- [x] **R6-1 让划词摘录写回正确的哈希路由书签**
  - **类别**：功能闭环
  - **目标**：在同一网站的不同文档间摘录，不串写笔记；点击“定位原文”能回到摘录所在文档。
  - **证据/问题点**：`src/service-worker/service-worker.ts:1705` 用标签索引归一化函数匹配候选；`src/shared/bookmark-tags.ts:382` 清空整个 hash；精确查找未命中时，`src/service-worker/service-worker.ts:1740` 取树中第一条宽松匹配。`src/service-worker/context-menus.ts:116` 构造定位链接时也去掉原 hash。内存实测：仅存 `#/A`、在 `#/B` 摘录，选中了 A 的 ID，定位链接也失去 `#/B`。
  - **涉及文件**：`src/service-worker/context-menus.ts`、`src/service-worker/service-worker.ts`、`src/service-worker/context-menus.test.ts`；复用 `src/shared/text.ts:38` 的 URL 身份判定。
  - **设计规格（最小改动范围）**：只调整划词摘录。对 `#/`、`#!/` 内容路由，先匹配完整页面身份；去追踪参数后也须保留同一路由。没有正确书签时沿用现有待整理捕获，不写入相邻路由或无路由的首页。生成文本定位地址时保留内容路由，不重复追加已有文本定位指令；无法定位选中文字时，至少返回正确页面。不改普通章节锚点的既有策略，不改历史笔记、导入去重或归档。
  - **验收标准（DoD）**：同源 A/B 均已收藏，仅 B 的笔记增加；仅 A 已收藏，则新增 B 一条，A 原笔记不变。覆盖 hashbang、带跟踪参数和已有文本定位指令；普通章节锚点既有测试仍通过。在隔离 Ego 的测试路由页从划词菜单走到“定位原文”，核对实际打开 B，而不只断言字符串。

- [x] **R6-2 清空全部本地正文前取得明确确认**
  - **类别**：功能闭环
  - **目标**：在设置页查看存储用量时，单击“清除”不会直接抹掉全文检索数据。
  - **证据/问题点**：`src/options/components/StorageManagement.tsx:115` 一次点击即调用清理；`src/shared/storage-maintenance.ts:52` 接入 `src/shared/content-snapshots.ts:493`，移除正文引用并清正文库。常规备份明确不含完整正文（`src/shared/backup.ts:305`）。`src/reliability-regressions.test.mjs:175` 现有浏览器断言也是一击即清。
  - **涉及文件**：`src/options/components/StorageManagement.tsx`、`src/options/components/BackupControls.tsx`、`src/options/options-controller.ts`、`src/reliability-regressions.test.mjs`。
  - **设计规格（最小改动范围）**：只在“本地正文”这一行接入已有确认交互（`src/options/options-controller.ts:10510`）。标题写“清除全部本地正文？”，正文说明全文搜索影响、保留书签和摘要、普通备份不能还原正文。默认焦点给取消。确认后才执行一次原清理；不改存储格式，不给其他维护操作统一加弹窗，不承诺自动恢复。
  - **验收标准（DoD）**：隔离库放入内联与 IndexedDB 正文各一份。首次点击、取消、Esc 均零次清理，正文搜索仍命中、焦点回到发起按钮；确认连按只清理一次，两份正文消失，原书签和摘要仍在。清理失败不得报成功；清理已完成但刷新用量失败时保留现有分段提示。零正文按钮仍禁用。

- [x] **R6-3 待办满额时保留旧项和未提交草稿**
  - **类别**：功能闭环
  - **目标**：从“今日专注”或“今日焦点”添加第 61 项时，不让最早的待办悄悄消失。
  - **证据/问题点**：`src/newtab/newtab-widgets-data.ts:887` 将新项前插后截取 60 条，不区分是否完成。内存实测：60 条均未完成时新增，条数仍 60，但最早一条消失。`src/newtab/components/NewtabFocusModule.tsx:759` 发起写入即清草稿；`src/newtab/components/NewtabTodayFocusPill.tsx:257` 则按调用成功与否收起输入。`src/newtab/newtab-widgets-data.test.ts:605` 已将自动淘汰写成断言；这里是有意改变新增策略。
  - **涉及文件**：`src/newtab/newtab-widgets-data.ts`、`src/newtab/components/NewtabFocusModule.tsx`、`src/newtab/components/NewtabTodayFocusPill.tsx`、`src/newtab/newtab-widgets-data.test.ts`、`src/newtab/newtab-today-focus-browser.test.mjs`。
  - **设计规格（最小改动范围）**：保留 60 条上限。用现有存储事务（`src/newtab/newtab-widgets-data.ts:1008`）按最新列表决定是否接纳；满额不写，不自动丢弃已完成项。两个入口都保留原草稿，提示“待办已满 60 条，请先删除一项或清理已完成项”。仅确认新增成功才消耗本次草稿，不能清掉等待期间新输入的文字。沿用原删除、清理入口；不改计时器、不重做分段栏。
  - **验收标准（DoD）**：59 条时两页同时提交不同文字，最终恰好 60 条，原 59 个 ID 和顺序不变；未获接纳的一页保留草稿。60 条时两个入口均零新增、零淘汰；用户主动腾出一格后可提交一次。注入存储拒绝，不出现假成功或已清空的草稿。

- [x] **R6-4 让天气卡区分真实零值与缺测指标**
  - **类别**：功能闭环
  - **目标**：天气服务未提供湿度、风速或体感温度时，仍显示有效气温，但不把缺测显示成实测值。
  - **证据/问题点**：`src/newtab/newtab-weather.ts:938` 用主温代替缺失的体感、用 0 代替缺失的湿度和风速；`src/newtab/newtab-weather.ts:491` 又将三项作为快照有效条件。`src/newtab/components/NewtabWeatherModule.tsx:1080` 一律附单位显示。内存响应只有主温 19.5，结果却同时得到体感 19.5、湿度 0、风速 0。
  - **涉及文件**：`src/newtab/newtab-weather.ts`、`src/newtab/components/NewtabWeatherModule.tsx`、`src/newtab/newtab-weather.test.ts`。
  - **设计规格（最小改动范围）**：只对这三个指标保留“缺测”状态，贯穿响应、缓存、温标切换和显示。缺项原位显示“—”，不带数值单位；真实 0 正常显示。实时气温仍为必填；不更换服务、增加请求或修改备份字段。旧缓存里的合法 0 无法溯源，不能猜成缺测，待下次正常刷新更新。
  - **验收标准（DoD）**：用离线响应分别测三项全缺、单项缺、真实 0、主温为 0、主温缺失；有主温时卡片正常，缺主温仍走原错误分支。写缓存后重开、切换温标，缺测不得变成 0 或 32°F；完整数据现有测试保持通过。

- [x] **R6-5 二维码链接复制失败时允许原位全选**
  - **类别**：UI 与动效
  - **目标**：在 Popup、Side Panel 和 New Tab 分享书签时，系统拒绝剪贴板也能用键盘取走完整网址，并明确知道结果属于哪条链接。
  - **证据/问题点**：`src/ui/components/BookmarkQrDialog.tsx:157` 等待剪贴板回执后直接更新状态；`src/ui/components/BookmarkQrDialog.tsx:288` 只显示截断段落，失败提示却要求手动复制。内存时序：复制 A 尚未返回，改看 B，再放行 A；B 出现“已复制链接”，实际写入的是 A。Popup 与侧栏共用入口（`src/popup/components/PopupContent.tsx:1869`、`src/sidepanel/main.tsx:12`），New Tab 同用该弹窗（`src/newtab/components/BookmarkMenusHost.tsx:119`）。
  - **涉及文件**：`src/ui/components/BookmarkQrDialog.tsx`、`src/shared/clipboard.ts`（复用）、`src/shared/qr-code.test.ts`；补一个针对共享弹窗的隔离浏览器场景。
  - **设计规格（最小改动范围）**：地址行提供完整只读值。先走已有复制能力，均被拒绝时在原状态槽给出“手动复制”，由用户触发后就地聚焦并全选完整网址，不重开弹窗、不扩展卡片。唯一视觉重点是地址行获得原生选区与可见焦点；不新增动画，不翻修 Copy/Check 图标。复制回执与本次打开、当前 URL 和最后一次操作绑定；迟到回执和计时器不改新链接状态、不抢焦点。不改二维码编码、对比度或四模块留白。
  - **验收标准（DoD）**：三表面覆盖长中文 URL、超出二维码容量、自动复制成功与剪贴板拒绝。拒绝后仅用键盘可全选完整原值；对 A 发起复制后切 B 或关闭重开 A，旧回执不得报成功、清掉新提示或转移焦点。320px 紧凑容器及 390/768/1440px 页面无横向溢出，二维码、按钮与状态槽无反馈引起的位移。

## Round 7

### 查阅情况与证据边界

- 基线 `36b77beab31305494c40bbb43c7023933c657f3c`。重读 `AGENTS.md`、`DESIGN.md`、`TASKS.md` 六轮历史，核对 Options、Popup／Side Panel、New Tab 到 Service Worker、共享存储和书签 API 的入口及已有测试。只列四个仍能复现的问题。没有重开导出标签／备注、待整理入口路由或其他 `[x]`／`[!]` 项，不恢复书签行「已打开」。
- **代码实证**：在 Node 内存中调用当前生产函数，用合成书签树和存储回调复现了四个结果：指定已删除目录却导出两条范围外书签；未绑定对象的撤销移走 B，而指定 A 会拒绝；两笔基于同一正文的便签保存都返回成功，只留下后一笔；手排后的目录被撤回旧顺序且报零失败。入口和按钮按源码核对。未改项目或 Git，收尾工作树干净。以下 Ego 产品交互是待实施的验收，不是已通过的测试。
- **设计参考**：在自有隔离 Ego 阅读并实际播放了两站各一个详情示例。detail.design 的 *Smarter Word Break* 中，约 0.3、2.0、4.5 秒可见绿色宽度边界移过，英中日正文重新换行；中文词仍可能断开。转化为 R7-1 的窄屏处理：长目录名可以换行，但「重新选择」作为完整操作保留，不把解决办法截掉。vibedesign.tips 中文第 016 条 *Toast 和 Notification 怎么选* 的详情页浮层遮住了首次画面，改播该页同一视频源：约 3.5 秒显示复制成功，约 11 秒归档反馈带 Undo，约 19 秒同一位置显示上传中。取两点：动作提示里的撤销必须对应刚才那次动作；需用户解决的冲突留在便签原处，不用转瞬即逝的通知。未声称遍历整站或看完全部视频；本次 Ego 空间均已关闭，无保留标签页。

### 关键矩阵及判断

列是功能需求（FR），行是设计参数（DP）；每格为「当前 → 建议后」。× 是直接影响，— 是不直接影响；不是测试通过标记。

| DP（按任务分组） | FR1：输出／写入不越过用户选择 | FR2：用户能完成下一步 |
|---|---|---|
| 1a 生成导航页时核对明确选择的目录 ID | × → × | — → — |
| 1b 范围选择器在目录消失后的显示与重选 | × → — | × → × |
| 2a 指定移动回执的比对 | — → × | — → — |
| 2b 不指定对象的「撤销最近一次」 | × → — | × → × |
| 3a 便签在存储事务内核对保存基线 | — → × | — → — |
| 3b 当前页冲突状态、载入与覆盖操作 | × → × | × → × |
| 4a 各目录本次实际移动后的 ID 顺序 | — → × | — → — |
| 4b 按目录执行撤销、保留可重试项 | × → × | × → × |

按两行一组读：1、2 建议后是对角阵，选择器不再暗中扩大范围，全局撤销不再代替特定动作。3、4 建议后是下三角阵；用户明确覆盖便签、执行目录撤销，本就会影响最终数据，不应为拆耦另建系统。先确定范围、动作身份或写后基线，再接现有反馈。只增加判断所缺的信息，不加全库版本、通用撤销栈或新动效。四项可独立交付，顺序按越界导出、误撤销、覆盖文本、覆盖排序安排。

### Round 7 任务清单

- [x] **R7-1 导出离线导航页时，所选目录消失不能退回全部书签**
  - **类别／目标**：导出范围保护。用户选择分享一个目录，预览和下载就只能包含这个目录；「全部书签」须来自明确的全库选择。
  - **依据／问题点**：`src/options/components/StartpageExportCard.tsx:400` 把找不到的已选 ID 转为全库；`src/shared/bookmark-startpage-export.ts:303` 查不到指定目录也返回整棵树。下载与预览另在 `src/options/components/StartpageExportCard.tsx:437`、`src/options/components/StartpageExportCard.tsx:496` 读树失败时退回旧树。内存实测指定 `deleted-id` 得「全部书签」，包含两条范围外 ID。旧测试 `src/shared/bookmark-startpage-export.test.ts:197` 明确固化了这个回退，需要有意改掉该断言。
  - **涉及文件**：`src/options/components/StartpageExportCard.tsx`、`src/shared/bookmark-startpage-export.ts` 及其测试；复用 `src/shared/bookmarks-api.ts:7` 的新鲜读树入口。
  - **最小规格**：区分「全库」「有效目录」「原选目录不可用」。保留用户选的 ID，不按标题找替身。点击预览／下载时独立读取当前树，用同一份树校验、生成；读失败不使用旧树。指定目录缺失不返回全库；渲染摘要时能显示不可用而不抛垮面板。保留现有范围选择器和状态位，原位提示重选；长名称可换行、操作文字可读。仅管范围，不动标签仓、导出格式或其他备份功能。
  - **DoD**：设置页选目录 D，确认预览和 HTML 的书签 ID 均只在 D 子树内。分别在点击前和操作读树前删除 D，另建同名不同 ID 目录：均不打开新预览、不触发下载、不显示全库成功。一次读树错误也不下载；恢复后重选有效目录只下载一份；明确选择「全部」仍可导出全库。390px 下可键盘重选，范围失效提示不遮按钮。

- [x] **R7-2 待整理提示里的「撤销」只撤销这一次移动**
  - **类别／目标**：跨表面操作一致性。A 的提示尚在时，另一页整理 B，点击 A 的「撤销」不能移动 B，也不能消耗 B 的撤销机会。
  - **依据／问题点**：Options 的 `src/options/components/InboxReview.tsx:48` 和 New Tab 的 `src/newtab/components/widgets/DigestInboxTab.tsx:338` 只在展示提示前检查目标，点击时不带目标；Popup 的 `src/popup/components/PopupInboxBar.tsx:537` 已知书签 ID，但 `src/popup/popup-controller.ts:6779` 丢掉它。`src/service-worker/service-worker.ts:966` 对页面消息总是撤销最新一笔；通知入口 `src/service-worker/service-worker.ts:732` 已有按书签校验的先例。生产函数内存实测：槽位为 B 时，不带参数实际移动 B；指定 A 时拒绝。
  - **涉及文件**：上述三个界面及 Popup controller；`src/shared/inbox-client.ts`、`src/shared/messages.ts`、`src/service-worker/inbox-review.ts`、`src/service-worker/inbox-undo.ts` 和 SW 消息分支；既有 inbox 客户端、撤销单测和跨表面浏览器用例。
  - **最小规格**：分别保留「撤销这次」与明确写着「撤销最近一次移动」的语义。前者随成功移动回执绑定该笔身份，点击时在现有移动锁内对照当前槽位；不存在、失配或过期则停止，绝不降级为全局撤销。同一书签先后两次移动也须可区分；优先复用已有回执字段，若不能唯一识别才在该槽位加单次标识。不在提示点击时临时读取并绑定最新移动。后者保留既有无参行为；不新建撤销栈，不改待整理入口或 toast 样式。
  - **DoD**：A 整理成功后在另一自有页整理 B；分别从 Options 提示、Popup／Side Panel 活动条、New Tab 提示点击 A，断言移动调用为 0、B 槽仍在、提示说明该次已失效；点击 B 可恰好撤销一次。覆盖同一书签两次移动、过期、用户后来手动移走、实际移动失败后重试。另测明确标注的全局「最近一次」仍能撤销 B，现有系统通知用例继续通过。

- [x] **R7-3 两个新标签页同时编辑便签时保留双方文本**
  - **类别／目标**：本地草稿保护。第二份不同草稿不应在用户不知情时覆盖已保存文本；不把尚未成功的「覆盖保存」播报成成功。
  - **依据／问题点**：`src/newtab/components/NewtabNotesModule.tsx:133` 自动保存；`src/newtab/newtab-widgets-data.ts:717` 直接写入，不比较上次读取的正文。冲突保护依赖 `src/newtab/components/NewtabNotesModule.tsx:311` 的存储通知先到。`src/newtab/components/NewtabNotesModule.tsx:443` 发起写入就播报覆盖成功。两次读取同一基线后并发写 A/B，内存实测两笔都返回成功，最终只剩 B。
  - **涉及文件**：`src/newtab/components/NewtabNotesModule.tsx`、`src/newtab/newtab-widgets-data.ts`、`src/newtab/newtab-widgets-data.test.ts`；复用 `src/shared/storage.ts:29` 与现有双按钮冲突提示。
  - **最小规格**：对真实扩展存储，在同一已有事务内严格读当前正文、比较本次已知基线、再凭事务令牌写入，不二次取锁。内容已等于草稿视作无须写；基线不同则零写入，保留当前输入和最新外部正文。自动保存、失焦／离页刷新及重试同一规则。同页连续输入按顺序提交或合并，旧回执不得清新草稿；「覆盖保存」只覆盖用户刚看到的版本，再有第三版则重新提示。「载入最新」不写盘。覆盖成功只在写入回执后播报；读写失败保留原处恢复操作。不增加草稿历史，不动片段、待办或 R3 分段栏。
  - **DoD**：两个隔离测试页同时从同一正文编辑不同文本，延迟存储通知并放行两笔保存：仅一笔改盘，另一页正文仍在输入框，能选「载入最新」或「覆盖保存」。覆盖前第三页再改，不能静默覆盖；相同正文无伪冲突。覆盖读／写被拒时无成功播报，解除故障可重试。用键盘在真实便签卡完成两种选择；连打、切后台再回来不能让早回执覆盖新输入。这里的“保留”指编辑页仍存活，不承诺恢复已关闭页面的未保存草稿。

- [x] **R7-4 撤销目录排序时保留后来手动拖出的顺序**
  - **类别／目标**：整理撤销。只恢复这次排序仍拥有的同级顺序；一个目录后来被手排，不妨碍撤销其他未冲突目录。
  - **依据／问题点**：`src/shared/folder-sorter.ts:762` 撤销快照只存排序前 ID；`src/shared/folder-sorter.ts:827` 把现有子项按旧顺序排列，没核对用户后续操作。`src/options/components/FolderSortPanel.tsx:329` 只区分失败、无需更改或成功。内存实测 `[C,A,B] → [A,B,C]`，用户改成 `[B,A,C]` 后撤销，结果被改回 `[C,A,B]`，回执称恢复 2 项、0 失败。
  - **涉及文件**：`src/shared/folder-sorter.ts`、`src/shared/folder-sorter.test.ts`、`src/options/components/FolderSortPanel.tsx`。不改 R5 的目录合并、重建或引用同步。
  - **最小规格**：每个实际移动过的目录，额外保留由这次成功移动推算的写后顺序，不能把未成功的计划当作已经执行。撤销前只比较仍在该目录的原同级项：已是原序则无须动；仍是写后序才恢复；第三种顺序保留并提示「已保留后来调整的目录」。不重新创建、拉回移出项，不把新增项挤到末尾；按原有项所占槽位恢复。读／移动失败与主动跳过分开计数；部分撤销失败只保留未完目录，重试基于上次已成功移动后的状态，而不是再跑已恢复目录。
  - **DoD**：至少两个目录同时排序，手排其中一个，真实点击撤销后分别核对两组完整 ID 顺序及汇总；冲突目录零移动。原有删除后撤销用例 `src/shared/folder-sorter.test.ts:500` 保持通过；插入新子项保留其位置、移出项不拉回。分别注入读失败和部分移动失败，解除后只恢复剩余项；所有目录均已手排时不显示「已恢复」或「与排序前一致」。

### Round 7 设计查阅补记

| 站点与可核对范围 | 去重后可枚举／已读 | 实际观察 |
|---|---:|---|
| detail.design：公开站点地图 `sitemap.xml` 中全部非翻译版 `/detail/*`，与首页滚动分页取并集 | 131／131 | 83 条含视频，84 段全部播放（*Anchored Scrolling* 有两段）；45 条只配静态 PNG／JPEG，已看原图；3 条公开正文无示例媒体。另在 *CSS Text-Box Trim* 切换裁切，在 *Prevent Layout Shift from Font Weight Change* 点击 Projects，观察同页示例变化。 |
| vibedesign.tips：中文「全部」目录与站点地图中的 `/zh/001-…/` 至 `/zh/025-…/`，编号连续 | 25／25 | 25 条各一段主视频，25 段全部播放。从 001 拟物按钮、005 拖拽排序、016 操作提示到 025 悬停延时，均核对正文对应的视频，不以首页预览代替。 |

**边界。** Detail 首页滚动取得 122 条，站点地图补出 9 条，含 *Keep Default Focus Ring*、*Tap Tab Again to Reset State* 和 *Time-Based CTA*。无示例媒体的 3 条是 *Blurred Gradient Edge*、*Keep Default Focus Ring*、*Reduced Animation for Frequently Used Features*。另有 37 条未提供编辑说明，不计作读到完整讲解。13 段 MOV／WebM 直开失败，改用同一隔离 Ego 播放详情页所指原媒体，均取得变化画面。上述 109 段视频逐段核对了播放时钟、解码帧推进和不同时点的画面，不等于从头看完每一秒。已区分资源目录和技巧正文；另读 Detail 的站内资源文 *Great vs Bad Detail*。未把译本、外链资源、需付费的 Craft Manual 或 Vibe 尚未发布的 026–999 算入覆盖。隔离空间已关闭，无保留页。

**对既定方案的印证。** *File Path Truncating* 的路径在变窄时仍保留辨认位置所需的首尾；R7-1 更应优先保住所选目录名与「重新选择」，不照搬截断。Vibe 016 的归档提示把 Undo 与当次操作放在一起，017 区分等待与完成：分别印证 R7-2 的按笔撤销、R7-3 收到保存回执才报成功。005 的插入线明确标出用户拖定的落点；R7-4 应尊重这个顺序，无须复制波纹避让。四项均不变，不追加视觉功能。

## Round 8

### 查阅范围与证据边界

- 基线 `3ad2f78c9010115827b415567f4b0c1a5961883e`。重读 `AGENTS.md`、`DESIGN.md`、`TASKS.md` 前七轮，核对设置页批量清理与回收站、检测历史与书签速览、Popup／Side Panel／New Tab 搜索、新标签页快捷搜索配置与提交入口及已有测试。跳过全部已结案和暂结项，不恢复 U-1，不重开 R7。没有为共用文件而翻修旧功能。
- **本轮亲查设计站点**：在同一个自有 Ego 空间，对照两站公开索引逐篇读页。Detail 首页滚动取得 126 个不同详情，站点地图补足至 **131 篇**；83 篇含视频，**84 段均播放并比较了不同时点画面**，45 篇查看了静态原图，3 篇无示例媒体。另实点 `CSS Text-Box Trim` 与 `Prevent Layout Shift from Font Weight Change` 的嵌入控件。Vibe 中文 001–025 与站点地图一致，**25 篇均读、25 段均播放**。一次详情页 TLS 加载失败，重试后读到正文与媒体。沿用 R7 已核实的翻译去重和范围界线，未把外链资源、会员手册或尚未发布的期数算入。不是把 R7 的播放数转抄为本轮，也不声称逐秒看完。空间已关闭，无保留页。
- **取用细节**：Detail 的 *Check Potential Problems in User Content* 原图把具体缺项放在操作旁；Vibe 022 的演示区分无结果与可重试错误。R8-1 因此区分「位置已变，已跳过」和「读取失败」，R8-3 把模板问题留在输入旁，而不是新增弹窗。Vibe 014 的碎片式删除、013 的光环不适合这里，均不采用。
- **产品证据**：在 Node 内存中运行本提交的生产函数，以合成书签树及本地存储替身复现下列结果；没有使用用户书签、真实回收站或外部搜索服务。没有构建、写文件或改 Git，工作树干净。下列真实界面操作是实施后的验收，不是本轮已经通过的产品测试。

### 关键矩阵及判断

列为 FR，行为 DP。每格为「当前 → 建议后」；× 表直接影响，— 表不直接影响，不表示当前已满足需求。

| DP | FR1 不删已移走书签 | FR2 恢复只记入对应检测记录 | FR3 失效筛选与当前网址一致 | FR4 快捷搜索把词送到指定位置 |
|---|---|---|---|---|
| 批删前比对选择时的父目录 | —→× | —→— | —→— | —→— |
| 恢复写回的检测批次／范围门禁 | —→— | ×→× | —→— | —→— |
| 异常与恢复记录按书签 ID、受检 URL 匹配 | —→— | —→× | ×→× | —→— |
| 自定义搜索模板显式位置／默认查询参数 | —→— | —→— | —→— | —→× |

当前近似分块对角，但缺 FR1 的目录门禁；FR2 和 FR4 虽有执行路径，选取规则不足。建议后为下三角：读写失效状态共用同一地址身份，这是有用的依赖；先定身份，再关联检测批次。不追求拆成四个服务。真实代价是批删多比较一个已有父 ID；死链读取需按当前书签建一次索引，恢复时核对一次来源；模板仅在保存时解析。均不增加权限、网络请求或全库历史。

### Round 8 任务清单

- [x] **R8-1 陈年书签移入回收站时保留已被手动移走的项**
  - **类别／用户目标**：批量清理保护。选中旧目录中的书签后，若另一页已把它整理进新目录，这次清理不能再把它删掉。
  - **入口／证据**：`src/options/components/DormantBookmarksPanel.tsx:927` 建保护点后仍提交点击时的选择；`src/shared/dormant-bookmarks.ts:1723` 已传原父 ID，但 `src/shared/recycle-bin.ts:255` 最后只核 URL。生产函数内存复现：同 ID、同 URL，父目录已是 `manual`，实际调用删除 1 次，回收记录仍写 `old`。并非回收站的元数据恢复或目录排序问题。
  - **最小范围**：只让此入口要求“仍在选中时的父目录”。在批删末次读到原生节点后核对 ID、URL、父 ID，再交给已有删除流程；不要把回收记录里的 parentId 一律解释成所有入口的强前提。过期项与 API 失败分开汇总；撤销只含实际成功项。不改陈年判定、保护点策略或其他批删语义，不承诺浏览器提供原子比较删除。
  - **DoD**：真实设置页勾 A、B，点击后暂停保护点，另一隔离页把 A 移走但不改 URL，再放行。要求 A 零删除、无回收条目，B 删除一次；反馈分清成功和跳过，撤销只恢复 B。全部移走时零删除、无本批可执行撤销。同名不同父 ID 也跳过；读节点失败不能当作已删除；解除故障后重新扫描选择可正常处理。保留已有 URL 变更及删除失败保护。

- [x] **R8-2 失效筛选与时光机恢复共用受检地址，不串网址或检测批次**
  - **类别／用户目标**：跨表面检测结果一致。换了地址的书签不沿用旧地址的失效标记；修好一项不能让未检查它的目录凭空多出一条「已恢复」。
  - **入口／证据**：Popup／Side Panel 与 New Tab 分别从 `src/popup/popup-controller.ts:980`、`src/newtab/newtab-controller.ts:11392` 载入状态。当前书签清单已传入，但 `src/shared/search-status-sets.ts:303` 算失效集合只看检测记录；速览 `src/shared/bookmark-broken-rescue.ts:193` 却核 URL。内存实测同 ID 从 old 改 new：`is:broken` 集合仍含该 ID，速览结果为空。另由 `src/ui/components/BookmarkPeekPopover.tsx:313` 触发的恢复在 `src/shared/bookmark-broken-rescue.ts:322`、`src/shared/bookmark-broken-rescue.ts:366` 按 ID 清待处理项、向最新批次补行：A 查过 b，较新的 B 只查 c，回写 b/old 后 B 的已恢复列表出现 b，b/new 的待处理异常也被清掉。
  - **最小范围**：读端复用当前书签 ID＋完整受检 URL 的同一判断，覆盖失败与已恢复两类记录；沿用现有取批次／pending 优先规则，不加扫描。写端只消费匹配本次原 URL 的待处理项；只更新能定位到本次异常、且实际含该身份的检测批次。可用现有 runId／scope；只有待处理凭据或无法定位时只清匹配项，不改无关历史、不遍历改写旧日志。旧记录没有 URL，保留历史可读，但不凭 ID 给现网址下结论或做破坏性回写。现有事务、网址替换、备注及失败警告都保留。
  - **DoD**：同 ID 不同 URL、同 URL 不同 ID、当前地址确实失效／已恢复、无 URL 旧记录分别验证。用 Popup／Side Panel 和 New Tab 的正反筛选，再打开速览，三处结论一致；重新检测能让当前地址重新获得标记。隔离数据造 A、B 两个范围及同 ID 的新地址待处理项，从速览恢复 A 的旧异常；B 的结果、计数和新地址待处理项不变，确证的匹配项清除一次。写回失败提示「网址已替换、检测记录未同步」，不再次替换网址；已有单批正常恢复继续通过。

- [x] **R8-3 自定义快捷搜索省略占位符时，把关键词放进真正的查询参数**
  - **类别／用户目标**：新标签页配置到实际导航。用户粘贴带章节锚点或空搜索框参数的地址，保存 `!wiki` 后，第一次按 Enter 就能检索输入的词。
  - **入口／证据**：`src/newtab/components/CustomBangsSection.tsx:170` 保存模板；`src/newtab/custom-bangs.ts:56` 在整个字符串末尾追加，`src/newtab/custom-bangs.ts:184` 展开，`src/newtab/newtab-controller.ts:8342` 提交。生产解析实测：`/search?lang=zh#results` 变成 `/search?lang=zh#results&q=release%20notes`，查询中没有 q；`/search?q=` 变成两个 q，首值仍为空。这是自定义搜索模板，不是 R6 的划词路由或 R3 的动态书签。
  - **最小范围**：仅改默认补位。显式 `{q}` 继续按作者指定的位置工作，包括路径或 # 内；无占位符且外层没有 q，在 # 前增添唯一 q；恰有一个空 q 就填其原位。若已有非空 q 或多个 q，推荐明确要求指定 `{q}`，不猜要替换哪一个；原位说明并保留草稿。保留其他参数、锚点和一次编码，不批量改写已存显式模板；无法区分手写和旧版自动生成的模板，让用户更新同一触发词，不静默迁移。
  - **DoD**：在真实新标签页设置保存规则，再从搜索栏以含中文、空格、`&` 的词提交，核对实际导航 URL 的参数值，而非只看已保存提示。覆盖无 query、已有其他参数、空 q、普通锚点、显式 hash 搜索；锚点不变、关键词恰好解码一次。含歧义 q 时不覆盖旧规则、不清草稿；改为显式模板后保存并导航成功，无需删除重建。

## 续跑记录：第 9 轮出单前（2026-11-30）

- 起点 `3572e479`。R1–R8 没有待办。字体等原有未提交改动不属于本轮。主线程在这份工作区运行 `npm run typecheck`、`npm test`、`npm run build`，均退出 0。
- 顾问首次启动 PowerShell 时被自动审批拦截。未放宽权限；同一顾问改用宿主的项目只读接口，读完代码与历史，定位到粘贴导入的两处缺口。
- **设计取证**：主线程在自有 Ego 空间读取 131 篇 Detail 与 26 篇 Vibe 正文，播放 110 段视频，逐段比对 4 个时点。静态图、无媒体章节、实时交互单列。隔离空间已关闭。原顾问将审阅逐篇材料并定稿，再追加正式任务。此记录不代表产品已修复。

## Round 9

### 查阅与证据边界

- 基线 `3572e479`。顾问通过项目只读接口重读磁盘上的 `AGENTS.md`、`DESIGN.md` 和 `TASKS.md` 全部历史。R1–R8 共 32 个 `[x]`、6 个 `[!]`，无待办。抽查 Popup／Side Panel 共用入口、批量打开、New Tab、Archive 和右键入口后，本轮只选设置页「数据与备份 → 粘贴文本批量提取与导入」。不重开旧项，不恢复 U-1，不动既有字体等未提交改动。
- **主线程操作，顾问审阅。** 主线程在本轮自有 Ego 空间核对公开目录。detail.design 首页分页得 126 篇，与站点地图合并去重后 131 篇全读：83 篇有视频，共 84 段；45 篇为静态图；D018、D065、D097 无独立示例媒体。vibedesign.tips 中文目录与站点地图均为 001–026，26 篇全读，各有一段视频和一张独立封面。两站 110 段均解码播放并在 9%、36%、65%、89% 取样，共 440 帧；14 段直开失败后回原文播放器核实。不是逐秒观看，也没有把上轮计数当作本轮结果。
- 顾问逐条审完 D001–D032、D033–D065、D066–D098、D099–D131、V001–V013、V014–V026 六批记录，对照两站原文，并目视 D-01–D-22、V-01–V-05 全部图版和 P-01–P-05 封面图版。28 条嵌入实操记录区分了「动作送达」与「结果已证实」：D033 开关读数改变，D093 两组导航均从 Home 切至 Projects；V005 拖动后 DOM 顺序未变，不算已经重排。主线程已关闭 Ego 空间 10，7 个页面均未保留。
- **只取两个细节。** D024 原图在发送控件旁分开列出已确认的收件人和缺失的退订链接：这里借位置，让用户提交前就知道「已识别出链接，但尚未核对书签库」，不照搬滑动发送。V022 实点 `No results` 与 `Failed` 后，后者只在受影响的卡片说明失败并给出原位重试：这里保留粘贴内容和预览，不把整页换成错误页。不采用 D106 的按钮抖动或 V024 的点阵加载，不新增动画。
- **产品证据是当前源码和已有测试，不是运行结果。** R3-5 改的是这张卡的布局和字段标签，R4-4 是外部文件补标签的恢复点，本轮不改这两块。以下 DoD 是实施后必须实测的场景，不能用出单前已通过的检查代替。

### 关键矩阵与成本判断

列为用户需求（FR），行为设计参数（DP）。每格为「当前 → 建议后」；× 表示直接影响，不表示已满足。

| DP | FR1 不重复导入已有链接 | FR2 库未读到时不误报、不写入 |
|---|---|---|
| 输入与库内地址按同一开关生成查重键 | ×→× | —→— |
| 只有取得可信的目录和网址集合才报告查重结果、放行提交 | —→× | —→× |

建议后为下三角。两个判断缺一不可：读库成功也挡不住两套比较规则；规则一致也不能拿未知的库冒充空库。成本是每次更新库内网址时计算比较键，首读未就绪时暂缓提交；用户仍能整理草稿。无需每次键入都重读书签树，无需全库索引、存储迁移或改造备份系统。

### 本轮任务

- [x] **R9-1 粘贴已收藏的原链接时，让「跳过已有书签」真正跳过**
  - **依据／问题点**：清洗跟踪参数和跳过已有书签默认同时开启（`src/options/components/BulkLinkImportCard.tsx:226`）。库里若有 `https://docs.example.com/start?id=7&utm_source=feed`，再粘贴**完全相同的字符串**，库侧按带参原地址建键（`src/shared/bulk-link-extractor.ts:185`），输入侧却先清掉 UTM，再按清洗结果查集合（同文件第 280、289、318 行）。预览因此误报「新链接」，默认选中并送入创建路径（`src/options/components/BulkLinkImportCard.tsx:347`、同文件第 471 行）。现有测试 `src/shared/bulk-link-extractor.test.ts:187` 只验证了相反方向：库内干净、粘贴带参。
  - **涉及文件／最小规格**：`src/shared/bulk-link-extractor.ts`、`src/options/components/BulkLinkImportCard.tsx`、`src/shared/bulk-link-extractor.test.ts`；两项共用一个隔离设置页用例，可放在 `src/options/bulk-link-import-browser.test.mjs`。复用现有 `cleanTrackingUrl`，让库内与输入使用同一比较规则，只改变比较键，不回写旧书签。关清洗时仍按未清洗地址比较；关「跳过已有」时仍可主动导入已有项。
  - **DoD**：隔离库预置上述 A。一起粘贴原样 A、仅 UTM 值不同的 A、业务参数变为 `id=8` 的 B、保留 `id=7` 但增加 `#chapter` 的 C。默认预览应为文本去重 1、已存在 1、新链接 2；实际提交只新增 B/C 两个原生 ID，原 A 的 ID、URL 不变。独立夹具中关闭清洗：原样 A 仍存在，仅 UTM 值不同的地址可区分；关闭跳过后可明确导入已有项。切换开关不用再粘贴。保留原有反向用例，通过 `npm run test:product-regressions` 及隔离 Ego 实际提交验收。

- [x] **R9-2 批量导入首次读库失败时保住草稿，不把「还不知道」显示成「没有」**
  - **依据／问题点**：`src/options/components/BulkLinkImportCard.tsx:229` 起始目录与网址集合为空；第 285 行捕获读库错误后只保留原目录，界面没有错误或重试。第 360 行用书签栏代替未取得的目标，第 802 行仅按写入忙碌和选中数量禁用提交，第 985 行起仍显示「新链接／已存在」数字。因此即使用**无跟踪参数**的已有链接，首读失败也足以让预览把它算作新链接，且可进入备份与导入流程；不依赖 R9-1 的复现条件。
  - **涉及文件／最小规格**：仅上述面板和两项共用的隔离设置页用例。首次读取未完成或失败时，仍可粘贴、改标题、填标签、勾选；可报本地已经识别的条数，但不宣称「已存在 0」、不把未确认的书签栏当作落点。按钮和提交处理均须挡在备份／创建之前。失败在现有 `#bulk-link-import-status` 说明「书签库未读到，草稿已保留」，附键盘可达的「重新读取」。重试成功只重算同一份草稿，不自动导入。
  - **DoD**：在隔离设置页将首次读库先挂起、再拒绝。粘贴库内 A 和新 B，编辑 B 标题并填批量标签。挂起和失败两阶段，用鼠标、键盘均不能触发提交；断言备份调用与原生创建调用均为零，未知状态不报零。用键盘重试，成功后 A 自动跳过，B 的标题、标签和选择保留；此时仍零写入，手动提交后仅新建 B 一次。另测「成功读到无 URL 书签的库」：显示真实的零并允许向有效目录导入。在 1440／768／390px 检查等待、长错误、重试与成功时输入不被遮挡、操作区不被推移。通过 `npm run typecheck`、`npm test` 及以上隔离 Ego 场景。

## Round 10

### 查阅范围与证据边界

- 基线 `2302bbd7cef146b9e1ca6d95f0ab8b7e1e02c4b9`。重读当前磁盘的 `AGENTS.md`、`DESIGN.md` 和完整 `TASKS.md`。前九轮有 34 个 `[x]`、6 个 `[!]`、0 个待办。本轮只处理标题净化和新标签页倒计时的三个结果，不重开旧项，不恢复书签行常驻「已打开」，不计入字体等既有未提交改动。
- **主线程操作、顾问审阅。** 本轮在自有 Ego 空间 11 查阅两站，不沿用 R9 计数。detail.design 首页滚动列出 127 篇，与站点地图核对后共 131 篇：83 篇含 84 段视频，45 篇为静态图，D018、D065、D097 无独立媒体。vibedesign.tips 中文目录与站点地图均为 001–026，26 篇各有一段视频和一张独立封面。110 段视频均实际播放、解码并在 9%、36%、65%、89% 取样，共 440 帧；无主示例取证失败，不等于逐秒看完。
- 顾问逐条审阅 D001–D032、D033–D065、D066–D098、D099–D131、V001–V013、V014–V026 六批记录，对照六批同号原文；目视 D-01–D-22、V-01–V-05 的媒体图版、P-01–P-05 的静态封面，以及 I-01–I-05、E-01 的操作前后图。28 个可操作示例区（Detail 2 个、Vibe 26 个）有输入和前后记录：V005 拖动后 DOM 顺序未变，不算持久重排；D080 的外部引用贴不算产品演示。空间已关闭，6 个受控页面零保留。
- **只取两个细节，均用于 R10-2。** D083 录屏末段显示输入仍完整、计数为 14/12、Save 不可用：采用「保住输入，另判能否提交」，不引入字符限制。V017 实点 Optimistic 后，说明区要求保存失败时恢复真实状态、交代原因并允许重试；这是现场读回的说明，不是真实写失败回执。倒计时直接等已有本地写入，比先造成功再回滚更小。D118 的同页标题联动不是跨页竞争，D110 的日界线也不是周年算法；R10-1、R10-3 靠产品代码和定向测试，不照搬 D106 抖动、V014 碎片或 V024 点阵。
- **产品证据与验收分开。** 顾问将现行源码中的净化／撤销逐项循环、倒计时提交分支和年度日期分支放入内存，用合成数据核对下列结果。没有运行完整组件或产品浏览器测试；下列 DoD 是实施后要做的事，不是已经通过的检查。

### 关键矩阵与成本判断

列为用户需要的结果（FR），行为可调整的设计参数（DP）。每格为「当前 → 建议后」；× 表直接影响，不等于已满足。

| DP | FR1 保住后来手改的标题 | FR2 没存下的日程不算成功 | FR3 年重复不早于首个目标日 |
|---|---|---|---|
| 写标题前核对该项当前标题，而非只看批次旧树 | ×→× | —→— | —→— |
| 有真实存储写入回执才更新已保存状态、清草稿 | —→— | —→× | —→— |
| 年度推算以完整目标日期为下限 | —→— | —→— | —→× |

三个结果可独立验收。标题净化的成本是每个待写 ID 一次正常单项读取，以避免覆盖手改；不为每项扫描全库。倒计时只等待原本就要发起的写入，不加一次落盘或全库回读；日期修正不增加读写。无需全局版本库、跨页锁、存储格式迁移或新增动画。

### 本轮任务

- [x] **R10-1 净化或撤销书签标题时，保留批次中用户刚改的名字**
  - **入口／依据**：设置 → 整理与净化工具 → 标题噪音净化。`src/options/components/TitleCleanerPanel.tsx:368` 在执行前取一次整树，第 392 行起按旧表判断；撤销在第 504、510 行使用相同做法。处理 A 后、轮到 B 前把 B 改成「用户新标题」：现行净化仍写「B」，计成功 2、跳过 0；独立的撤销夹具仍写「(1) B」，计恢复 2、跳过 0。两次都覆盖了用户改名。
  - **最小范围／契约裁定**：改 `src/options/components/TitleCleanerPanel.tsx`、`src/options/sections/power-toolbox.test.ts`，新增 `src/options/title-cleaner-live-title-browser.test.mjs`。复用 `src/shared/bookmarks-api.ts:57` 的 `getBookmarkById`，不改共享 API。正向写前核对预览原标题，撤销写前核对本次确实写入的净化后标题。对有效 ID，单项回执可信时直接用；单项报错或回执无效时沿用新树复查：找到就按真实标题判断，证实不存在才计跳过，两条渠道均失败则不写、计失败，撤销时保留该项供重试。不把读取和更新说成原子操作。
  - **性能契约**：`src/options/sections/power-toolbox.test.ts:586` 当前禁止四个面板使用单项读取，且确实编入并运行于 `test:product-regressions`。**仅将标题面板从此禁令拆出**，替换为正向／撤销写前读当前项的契约及行为测试；保留 BulkLinkImportCard、UrlCleanerSection、DomainRulesSection 的原保护，以及标题面板的分块、让步和停止。不得用别名、重拼名称或整段删除测试来通过检查。
  - **DoD**：在隔离 Ego 用 A/B/C 做正向和撤销两组交错操作：完成 A 后暂缓 B，在另一隔离页手改 B 再继续。B 在该批次零更新；A/C 分别净化或恢复，汇总均为 2 项完成、1 项跳过，逐个核对 ID／最终标题；正向跳过的 B 不进撤销记录。另测单项回执失败后新树分别找到原名、找到改名、证实缺失，以及两个读取渠道均失败；分别写入、跳过、跳过、计失败，后续 C 仍可处理。正常按 ID 回执成功时，选择数增加不导致逐项读全树（批前备份、批后刷新另计）；保留停止行为。通过 `npm run test:product-regressions` 和隔离用例。

- [x] **R10-2 倒计时确实保存后才收起表单；失败时保留草稿并可原位重试**
  - **入口／依据**：新标签页「倒计时与时间进度」→「添加倒计时」。`src/newtab/components/NewtabCountdownModule.tsx:239` 先更新列表再丢弃写入错误，第 352 行起立即清标题、重置「每年重复」、关闭表单。合成一次存储拒绝：写入尝试 1 次，列表显示 1 项，落盘 0 项，表单已关闭且标题为空。还有另一条假成功：`src/newtab/newtab-countdown.ts:517` 在缺少存储 API 时直接返回标准化状态，不执行写入。**仅给组件补 await 不够。**
  - **最小范围／契约裁定**：改 `src/newtab/components/NewtabCountdownModule.tsx`、`src/newtab/newtab-countdown.ts`、`src/newtab/newtab-countdown.test.ts`；与 R10-3 共用新增的 `src/newtab/newtab-countdown-browser.test.mjs`。**保留只读预览，收紧本模块写入语义**：无本地存储 API 时，读取仍可返回默认空预览，但保存须明确拒绝，不再用标准化后的草稿充当已写入的结果；有 API 时仅以原有 `storage.local.set` 的成功回调作为写入成功，真实读取／写入错误不吞掉。替换第 418 行的无 API 保存成功断言，保留第 409 行起的无 API 读取兼容性和真实成功路径，不改共享存储协议。
  - **交互**：等待中挡住双击和重复 Enter，保留本次表单；只有成功才显示新增行并清草稿。写失败或存储不可用时，在表单内说明「未保存」及原因，保留标题、目标日期和重复开关；由用户原位重试，不自动补写。共享提交流程的删除、置顶和进度开关也不应在失败后留下与已保存状态相反的画面。
  - **DoD**：无 Chrome／缺可写本地 API 的夹具：仍可读默认预览，调用保存明确失败、零写入，不能出现已保存行或清草稿。有 API 的隔离卡：挂起一次写，用 Enter 加点击只发一笔；拒绝后表单三项原值齐全、列表及存储均无新项；恢复后手动重试只新增一个 ID，刷新仍在。另测真实读取失败不解锁写入，删除失败后原项仍在、置顶和进度切换失败后与存储一致。在 390／768／1440px 核对等待、长错误、重试与成功，主要操作不被推移或遮挡。

- [x] **R10-3 年重复倒计时从所填目标日开始，不把两年后的活动算成今天**
  - **入口／依据**：上述表单提供完整年月日，字段标为「目标日期」（`src/newtab/components/NewtabCountdownModule.tsx:485`），另有「每年重复」。`src/newtab/newtab-countdown.ts:260` 却无条件用今年替换目标年份。固定本地日期为 `2026-11-30`：填写 `2028-11-30`，现行分支给出 `2026-11-30`、0 天，而非 731 天；填写首次 `2028-02-29`，又被提前到 `2027-02-28`、90 天，而非 456 天。现有 `src/newtab/newtab-countdown.test.ts:167` 覆盖的是已经开始的纪念日。
  - **最小范围**：改 `src/newtab/newtab-countdown.ts` 的有效日期计算，补 `src/newtab/newtab-countdown.test.ts` 和与 R10-2 共用的隔离用例。首次目标日未到，使用用户录入的完整日期；首日当天显示「今天」，之后才按原规则计算下一周年。保留本地日历日差、非闰年观察 2 月 28 日的既有规则、排序和所存目标值；不加开关或修改历史数据。
  - **DoD**：固定本地钟分别验证以上 731 天、456 天、首日当天和首日次日；已经开始的普通纪念日、2 月 29 日及非重复事件保留原断言。在隔离新标签页通过真实表单新增未来年重复事件，逐一核对行内日期、剩余天数及刷新后结果。通过 `npm run typecheck`、`npm run test:product-regressions`、`npm test` 及本轮隔离浏览器用例。

### R10 验证备注

- R10-3：隔离 Ego 的真实表单在保存和刷新后均显示 731 天、456 天；两个首日均显示「今天」，次日距下一周年均为 364 天。类型检查、构建、产品回归、`npm test` 和倒计时 Ego 套件通过。Orca reviewer 第 1 轮通过本条。
- 额外运行 R10-1 标题组合用例两次，均退出 1。第一次 `undo-fallback-rename` 多计一次设置页 240ms 目录刷新，B 的手改标题保留。第二次 `undo-unconfirmed` 等待 10 秒超时，撤销读写探针无记录；确切原因信息不足。同一构建的 13 个场景分开运行均通过，不抵销两次组合失败。

## Round 11

### 本轮界面与案例证据

**本轮只列一项：让用户在搜索补全里分清同名文件夹，选完也得到对应分支的书签。** 基线 `3fcff41eab567662457b7d0ffeba6996f51d4928`。已重读当前 `AGENTS.md`、`DESIGN.md`、完整 `TASKS.md` 及四个核心入口的相关源码。前十轮 37 个 `[x]`、6 个 `[!]`、无待办。本轮不重开旧项或 U-1，不纳入已有字体改动。

- **主线程操作／顾问审阅。** 本轮在自有 Ego 空间 24，用当前构建和项目已有的本地内存夹具观察 Popup 入口页、Side Panel、New Tab、设置页的静止态与操作态。没有安装 QA 扩展、打开真实工具栏弹窗或接触用户书签。8 页已全部关闭，两个本地预览已退出。
- **已复现的差异**：New Tab 在 390／768／1440px 输入 `in:归档`，出现两条 30px 候选。两行都写「in:归档　1」，可访问名称也都为「补全搜索语法：in:归档」。鼠标点第一行、另起一次用 ↓＋Tab 选第二行，活动行确实不同，却都填入同一查询，两次结果都含「周末阅读笔记」（4201，个人）和「项目交付清单」（4101，工作）。ID 由结果标题与网址对应夹具，不是候选行号。问题在选择**之前和之后**都可见，不是将字号调大就能解决。
- **界面边界**：Side Panel 的普通目录补全在 320／390px 可操作、无横向溢出。Popup 普通预览页的文档仍宽 800px，不能算窄 Popup 容器或真实工具栏通过。设置页查的是通用设置搜索，不是「全部书签」重名夹具；这两个入口的关联来自共用组件，不冒充当轮复现。附加组合探针并非全绿：紧凑入口有一次错误列表断言失败，设置组合 113 项中 3 项未过；不归因于本条，不用单案截图抵销。
- **当轮公开案例**：Detail 首页目录 126 篇，与站点地图合并为 131 篇；83 篇含 84 段视频，45 篇以静图为主，D018、D065、D097 无独立主媒体。Vibe 中文目录与站点地图均为 001–026，26 篇各有一段视频和独立封面。110 段均播放，按 9%／36%／65%／89% 取 440 帧；13 段直开失败后从原文播放器取到。部分静图直开失败后改看原文章；D005 的一张扩展引用图未定位，不影响其两个主视频。28 个嵌入示例有实际输入记录：D093 两组导航都从 Home 切至 Projects；V005 拖后 DOM 顺序未变，V008 的回读不证实翻页。不声称逐秒看完。
- 顾问已逐批审完 D001–032、D033–065、D066–098、D099–131、V001–013、V014–026 的索引与正文，按媒体映射对照产品 U-01–04、案例 D-01–22／V-01–05、封面 P-01–05、交互 I-01–05／E-01，共 42 张图版。以上是问题证据，不是修复验收。

### 取舍、FR／DP 与成本

取 D048 *File Path Truncating* 的一点：**空间紧时，把可用字宽留给真正能认出目标的部分。** 该例保留路径首尾；Curator 的两个候选恰好首尾相同，区别在中间的「工作／个人」。所以保留叶目录作主文字，把有区别的祖先放在同一行作次文字，不机械复制中段省略。上下键切换只沿用现有选中背景，不用字重、位移或新动画提示选择；D093 是保持文字位置稳定的对照，不是增加滑块的理由。

**不另立深路径改版。** New Tab「设置 → 来源 → 浏览方式 → 逐级浏览」进入六层长名目录后，390px 的路径由 1 行 26px 变为 4 行 116px，首个子项从 y=141 到 231；768px 为两行，1440px 仍一行。三档均无横向溢出，子项中心可命中，祖先可用键盘返回。拖过祖先有反馈，Esc 可取消；夹具无移动 API，未验证持久移动。此次没有看到内容被挡住；为省 90px 而隐藏现成导航和拖放目标，不值得。

| 设计参数（DP） | FR1：选前能分清目录 | FR2：选后筛到相应分支 |
|---|---|---|
| 从现有目录路径判别重名，生成每条候选的归属 | × | × |
| 在可见行与可访问名称中表达归属 | × | — |
| 用同一候选的可表示路径填回现有筛选语法 | — | × |

共享的是同一个目录事实，不是一个新服务。仅加次文字会变成「看起来不同，选完仍相同」；仅改填充值又会让用户选前仍靠猜。成本限于候选源更新时比较已有字符串、重名行多显示一段文字。不逐键重读书签树，不改匹配引擎，不新建按 ID 检索的协议。

### 本轮任务

- [x] **R11-1 在搜索补全中分清同名文件夹，选择后只看所选路径能区分的书签**
  - **入口／依据**：New Tab 主搜索；Popup、Side Panel、设置页「全部书签」共用的主搜索。`src/shared/search-autocomplete.ts:379` 用标题和路径找目录，却只把叶名放进可见标签（第 390 行）和补全值（第 393 行）。`src/newtab/newtab-controller.ts:9422` 的可访问名称也只有标题。两个不同目录因而变成两条外观、读屏名、提交值都一样的选项。
  - **显示与交互**：仅当同一目录名对应可由现有语法区分的不同路径时，在原 30px 行内显示能区分它们的上层名称。保留主文字 `in:归档`，旁边分别显示「工作」「个人」，原计数在右侧对齐；未高亮的行也能辨认，不依赖颜色、悬停、提示框或第二行。直接父名也相同时，再取必要的上一层；窄屏优先省略共用部分，不把唯一差异省掉。可访问名称包含相同的归属信息。
  - **查询边界**：选择重名项，插入该候选的可表示路径，可比行上显示的短名称更完整，不将省略号写进查询。保留前缀、否定号、空格引号、其他词项和光标行为。判断重名基于候选源，不因展示最多 6 条或暂时只匹配一行而换义。唯一名称沿用短补全；手动输入 `in:归档` 仍可查多支。现有过滤是路径文本包含（`src/shared/search-query.ts:661`）：相同文本路径、或当前语法不能唯一表达的分支，不承诺按目录 ID 精确筛选，不为此改语法。
  - **最小文件范围**：`src/shared/search-autocomplete.ts`、`src/popup/components/PopupSearchAutocomplete.tsx`、`src/newtab/newtab-controller.ts` 的候选读屏名、`src/newtab/components/NewtabSearchWidget.tsx` 的紧凑候选行；补 `src/shared/search-autocomplete.test.ts` 及一个自有 Ego 的定向交互用例。沿用 `src/shared/search-autocomplete-browser.test.mjs:134` 的 30px 契约、既有高亮和键盘操作。无需改设置导航、面包屑、地址栏或书签行。
  - **DoD · 看得出、选得对**：用「工作／归档」仅含 4101、「个人／归档」仅含 4201 的隔离夹具。选择前，截图和可访问名称均可辨「工作／个人」。不按序号猜目录：靠行内文字点「工作」，仅见 4101；用上下键定位「个人」再 Tab 或 Enter，仅见 4201。分别核对实际查询和结果书签 ID；直接手输短查询仍见两项。验证 `-in:` 只排除所选可区分分支、带空格祖先仍是一个筛选词、同名父目录需要再向上一层、唯一目录仍补短名；上下键保持输入焦点，Esc 可不提交地退出。
  - **DoD · 画面不退步**：New Tab 在 390／768／1440px 验证，紧凑候选在实际 320／390px 容器验证；另经自有隔离 Popup 入口、Side Panel、设置页「全部书签」分别走一次重名选择。记录候选容器实际宽度，不用缩窄 800px 普通文档截图代替。长共用前缀夹具下差异词仍可见，两行均不换行、右侧计数齐、无横向溢出；键盘切行不挤动文字或下方列表，减弱动效时同样可辨。不打开用户工具栏弹窗。通过 `npm run typecheck`、`npm run test:product-regressions` 及上述隔离用例。

### R11 验证记录

R11-1 经 Orca reviewer 第 2 轮通过。四个入口共 14 组隔离 Ego 用例通过：选「工作」只返回 4101，选「个人」只返回 4201，手输短查询仍返回两项。320px 下的三分支和共同祖先含四种右引号的用例均通过。未打开真实工具栏弹窗。

类型检查、构建、产品回归（811/811）和 `npm test` 通过。

### 轮次停止条件

按用户要求，R11 结案并提交后停止。不规划、不启动 R12。
