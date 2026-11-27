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

- [ ] **R4-5 让新标签页的「打开待整理」直达可处理的队列**
  - **目标**：从命令面板或「书签动态」打开待整理，落到同一列表，并能完成一次实际分拣。
  - **证据/用户影响**：命令 `open-inbox` 在 `src/newtab/newtab-controller.ts:9542` 打开 `#bookmark-history`；小组件入口在 `src/newtab/newtab-controller.ts:7061` 打开 `#inbox`。Options 分别渲染 AI 整理记录和待整理操作页（`src/options/OptionsApp.tsx:773`）。现有测试只检查小组件处理函数，不会发现同名命令走错页（`src/newtab/digest-inbox-triage.test.ts:35`）。
  - **涉及文件**：`src/newtab/newtab-controller.ts`、`src/newtab/digest-inbox-triage.test.ts`、`src/organizing-workflows.test.mjs`。
  - **最小改动范围**：命令复用已有待整理入口，副文案说明进入队列而不是查看历史。打开失败时在发起操作的新标签页使用已有通知和重试，不把错误写到壁纸设置（现状见 `src/newtab/newtab-controller.ts:6010`）。不新增导航层，不改变原有 AI 整理记录入口。
  - **DoD**：隔离环境放入一条待整理书签、保持 AI 历史为空。从命令面板输入「待整理」，键盘选中并执行，以及从小组件点击，两者均到 `#inbox`，能处理同一条书签；空队列显示待整理空态。模拟首次打开失败时，当前页可见原因，重试成功只开一个目标页。

各项可独立提交，无需新增抽象层或扩展点；已有长控制器只改相应动作分支。实现时运行对应单测、`npm run typecheck` 与 `npm test`；浏览器验收使用已构建产物和自有隔离 Ego，不触及用户书签、账号或安装。以上是待验收规格，不是测试通过声明。
