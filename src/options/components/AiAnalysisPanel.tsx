import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { prefersReducedMotion } from '../../shared/motion'
import {
  CONTINUITY_EASE_SETTLE,
  isKeyboardMotionInput
} from '../../ui/motion/continuity'
import { useDirectionalPanelEntrance } from '../../ui/motion/useTabSlideDirection'
import { AiAnalysisActions } from './AiAnalysisActions.js'
import { AiAnalysisDecisionMetrics } from './AiAnalysisDecisionMetrics.js'
import { AiAnalysisProgressPanel } from './AiAnalysisProgressPanel.js'
import { AiAnalysisResults } from './AiAnalysisResults.js'
import { AiAnalysisResultsFilter } from './AiAnalysisResultsFilter.js'
import { AiAnalysisResultsHeader } from './AiAnalysisResultsHeader.js'
import { AiAnalysisResultsPagination } from './AiAnalysisResultsPagination.js'
import { AiAnalysisScopePickerButton } from './AiAnalysisScopePicker.js'
import { AiAnalysisSelectionActions } from './AiAnalysisSelectionActions.js'
import { AiAnalysisStatusCard } from './AiAnalysisStatusCard.js'
import { AiConfigLink } from './AiConfigLink.js'
import { AI_ANALYSIS_RESULTS_GROUP_CLASS } from './ai-analysis-classes.js'
import { useAiConfigLinkState } from './ai-config-link-store.js'
import { BookmarkAddHistory } from './BookmarkAddHistory.js'
import { OptionEmptyState } from './OptionEmptyState.js'
import {
  OPTION_PANEL_CLASS,
  OPTION_RUN_ACTIONS_CLASS,
  OPTION_RUN_CELL_CLASS,
  OPTION_RUN_CELL_TITLE_CLASS,
  OPTION_RUN_HEADER_CLASS
} from './option-layout-classes.js'
import { OptionPanelHeader } from './OptionPanelHeader.js'
import {
  OptionsSegmentedTabs,
  type OptionsSegmentedTabItem
} from './OptionsSegmentedTabs.js'
import { useAiAnalysisResultsHeader } from './ai-analysis-status-store.js'
import {
  navigateToOptionsSectionHash,
  readOptionsSectionAnchor,
  readOptionsSectionKey,
  subscribeToOptionsSectionChanges
} from '../options-section-store.js'

const AI_ANALYSIS_TOOLBAR_ACTIONS_CLASS = OPTION_RUN_ACTIONS_CLASS

type AiAnalysisTab = 'analysis' | 'history'

const AI_ANALYSIS_TAB_ITEMS: readonly OptionsSegmentedTabItem<AiAnalysisTab>[] = [
  {
    value: 'analysis',
    label: '智能分析',
    tabId: 'ai-tab-analysis',
    panelId: 'ai-analysis-panel'
  },
  {
    value: 'history',
    label: 'AI 整理记录',
    tabId: 'ai-tab-history',
    panelId: 'bookmark-history'
  }
]
const AI_ANALYSIS_TAB_ORDER: readonly AiAnalysisTab[] = ['analysis', 'history']

function resolveAiAnalysisTabFromHash(): AiAnalysisTab {
  if (readOptionsSectionKey() !== 'ai') return 'analysis'
  return readOptionsSectionAnchor() === 'history' ? 'history' : 'analysis'
}

interface OptionsPanelVisibilityProps {
  hidden: boolean
}

export function AiAnalysisPanel({ hidden }: OptionsPanelVisibilityProps) {
  const { configured } = useAiConfigLinkState()
  const [activeTab, setActiveTab] = useState<AiAnalysisTab>(() => resolveAiAnalysisTabFromHash())
  const tabContentRef = useRef<HTMLDivElement | null>(null)

  useDirectionalPanelEntrance(tabContentRef, activeTab, AI_ANALYSIS_TAB_ORDER, {
    disabled: hidden
  })

  useEffect(() => {
    const syncTabFromHash = () => {
      if (readOptionsSectionKey() !== 'ai') return
      setActiveTab(readOptionsSectionAnchor() === 'history' ? 'history' : 'analysis')
    }
    const unsubscribe = subscribeToOptionsSectionChanges(syncTabFromHash)
    window.addEventListener('popstate', syncTabFromHash)
    window.addEventListener('hashchange', syncTabFromHash)
    return () => {
      unsubscribe()
      window.removeEventListener('popstate', syncTabFromHash)
      window.removeEventListener('hashchange', syncTabFromHash)
    }
  }, [])

  const handleSelectTab = useCallback((nextTab: AiAnalysisTab) => {
    setActiveTab(nextTab)
    navigateToOptionsSectionHash(nextTab === 'history' ? '#ai:history' : '#ai', {
      revealTarget: false
    })
  }, [])

  return (
    <section id="ai" className={OPTION_PANEL_CLASS} aria-labelledby="ai-title" hidden={hidden}>
      <OptionPanelHeader
        titleId="ai-title"
        title="书签智能分析"
      />

      <OptionsSegmentedTabs
        ariaLabel="AI 分析与整理记录视图"
        value={activeTab}
        items={AI_ANALYSIS_TAB_ITEMS}
        onValueChange={handleSelectTab}
      />

      <div ref={tabContentRef} className="overflow-x-clip">
      <div
        id="ai-analysis-panel"
        role="tabpanel"
        aria-labelledby="ai-tab-analysis"
        className="flow-root outline-none"
        hidden={activeTab !== 'analysis'}
      >
        {configured ? (
          <>
            <div className={OPTION_RUN_HEADER_CLASS}>
              <div className={OPTION_RUN_CELL_CLASS}>
                <strong className={OPTION_RUN_CELL_TITLE_CLASS}>分析范围</strong>
                <div className="mt-3">
                  <AiAnalysisScopePickerButton className="min-w-full" />
                </div>
              </div>
              <AiAnalysisStatusCard />
              <div className={AI_ANALYSIS_TOOLBAR_ACTIONS_CLASS}>
                <AiConfigLink />
                <AiAnalysisActions />
              </div>
            </div>

            <AiAnalysisProgressPanel>
              <AiAnalysisDecisionMetrics />
            </AiAnalysisProgressPanel>

            <AiAnalysisSelectionActions />

            <AiAnalysisResultGroup />
          </>
        ) : (
          <div className="mt-6">
            <OptionEmptyState
              title="先配置 AI 服务"
              description="填写服务地址并选择模型后，即可开始分析。本机服务可不填密钥。"
              actions={[{ action: 'configure-ai', label: '配置 AI 服务', variant: 'primary' }]}
            />
          </div>
        )}
      </div>

      <div
        id="bookmark-history"
        role="tabpanel"
        aria-labelledby="ai-tab-history"
        className="flow-root outline-none"
        hidden={activeTab !== 'history'}
      >
        <BookmarkAddHistory />
      </div>
      </div>
    </section>
  )
}

function AiAnalysisResultGroup() {
  const { visible } = useAiAnalysisResultsHeader()
  const groupRef = useRef<HTMLDivElement | null>(null)

  // A run finishing mounts this group in place of nothing: the results arrive
  // after the progress block has been read, instead of appearing instantly.
  useLayoutEffect(() => {
    if (!visible) return
    const node = groupRef.current
    if (!node || typeof node.animate !== 'function' || prefersReducedMotion()) return
    const duration = isKeyboardMotionInput() ? 140 : 260
    node.animate(
      [
        { opacity: 0, transform: 'translate3d(0, 8px, 0)' },
        { opacity: 1, transform: 'translate3d(0, 0, 0)' }
      ],
      {
        duration,
        delay: isKeyboardMotionInput() ? 0 : Math.round(duration * 0.45),
        easing: CONTINUITY_EASE_SETTLE,
        fill: 'backwards'
      }
    )
  }, [visible])

  if (!visible) return null

  return (
    <div ref={groupRef} className={AI_ANALYSIS_RESULTS_GROUP_CLASS}>
      <AiAnalysisResultsHeader />
      <AiAnalysisResultsFilter />
      <AiAnalysisResults />
      <AiAnalysisResultsPagination />
    </div>
  )
}
