import { BookmarkBadgeSettings } from './BookmarkBadgeSettings.js'
import { BookmarkPeekSettings } from './BookmarkPeekSettings.js'
import { ContentSnapshotControls } from './ContentSnapshotControls.js'
import { FeatureSettingsControls } from './FeatureSettingsControls.js'
import { InputCaretSettings } from './InputCaretSettings.js'
import { OPTION_PANEL_SETTINGS_CLASS } from './option-layout-classes.js'
import { OptionPanelHeader } from './OptionPanelHeader.js'
import { ShortcutControls } from './ShortcutControls.js'

interface OptionsPanelVisibilityProps {
  hidden: boolean
}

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

      <InputCaretSettings />

      <BookmarkBadgeSettings />

      <BookmarkPeekSettings />

      <ContentSnapshotControls />

      <ShortcutControls />

    </section>
  )
}
