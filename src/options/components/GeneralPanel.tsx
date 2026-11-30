import { AiProviderCard } from '../../ui/ai/AiProviderCard'
import {
  AI_SETTINGS_BODY_CLASS,
  AI_SETTINGS_HEADER_CLASS,
  AI_SETTINGS_NARROW_CARD_CLASS,
  AI_SETTINGS_READY_BODY_CLASS,
  AI_SETTINGS_TITLE_CLASS
} from './ai-settings-card-classes.js'
import { BookmarkBadgeSettings } from './BookmarkBadgeSettings.js'
import { BookmarkPeekSettings } from './BookmarkPeekSettings.js'
import { ContentSnapshotControls } from './ContentSnapshotControls.js'
import { FeatureSettingsControls } from './FeatureSettingsControls.js'
import { InputCaretSettings } from './InputCaretSettings.js'
import { OPTION_PANEL_SETTINGS_CLASS } from './option-layout-classes.js'
import { OptionPanelHeader } from './OptionPanelHeader.js'
import { ShortcutControls } from './ShortcutControls.js'
import { ThemeModeSettings } from './ThemeModeSettings.js'

interface OptionsPanelVisibilityProps {
  hidden: boolean
}

const INTERACTION_CARD_TITLE = <h2 className={AI_SETTINGS_TITLE_CLASS}>外观与交互</h2>

export function GeneralPanel({
  hidden
}: OptionsPanelVisibilityProps) {
  return (
    <section id="general" className={OPTION_PANEL_SETTINGS_CLASS} aria-labelledby="general-title" hidden={hidden}>
      <OptionPanelHeader
        titleId="general-title"
        title="通用设置"
      />

      <FeatureSettingsControls />

      <AiProviderCard
        className={AI_SETTINGS_NARROW_CARD_CLASS}
        title={INTERACTION_CARD_TITLE}
        headerClassName={AI_SETTINGS_HEADER_CLASS}
        iconName={false}
        bodyClassName={`${AI_SETTINGS_BODY_CLASS} ${AI_SETTINGS_READY_BODY_CLASS}`}
      >
        <ThemeModeSettings embedded />
        <InputCaretSettings embedded />
        <BookmarkBadgeSettings embedded />
        <BookmarkPeekSettings embedded />
      </AiProviderCard>

      <ContentSnapshotControls />

      <ShortcutControls />

    </section>
  )
}
