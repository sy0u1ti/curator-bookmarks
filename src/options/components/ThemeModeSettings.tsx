import { ThemeModeSegmented } from '../../ui/theme/ThemeModeSegmented'
import {
  AI_SETTINGS_COPY_CLASS,
  AI_SETTINGS_ROW_CLASS,
  AI_SETTINGS_ROW_TITLE_CLASS,
  AI_SETTINGS_SECONDARY_CLASS
} from './ai-settings-card-classes.js'

export function ThemeModeSettings({ embedded = false }: { embedded?: boolean } = {}) {
  return (
    <div
      className={`${AI_SETTINGS_ROW_CLASS} max-[760px]:grid-cols-1 max-[760px]:items-start max-[760px]:gap-3`}
      data-embedded={embedded ? 'true' : undefined}
    >
      <div className={AI_SETTINGS_COPY_CLASS}>
        <label htmlFor="options-theme-mode-control" className={AI_SETTINGS_ROW_TITLE_CLASS}>
          外观主题
        </label>
        <p className={AI_SETTINGS_SECONDARY_CLASS}>
          暗色使用纯中性炭黑，亮色使用暖石纸面（Stone）；切换时同步到弹窗、侧边栏与设置页（新标签页保持暗色毛玻璃）。
        </p>
      </div>
      <ThemeModeSegmented id="options-theme-mode-control" />
    </div>
  )
}
