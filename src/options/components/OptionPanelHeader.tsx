import { createContext, useContext } from 'react'
import { Icon, type IconName } from '../../ui/icons/Icon'
import {
  OPTION_PANEL_DESCRIPTION_CLASS,
  OPTION_PANEL_HEADER_CLASS,
  OPTION_PANEL_TITLE_CLASS
} from './option-layout-classes.js'

export const SectionIconContext = createContext<IconName | undefined>(undefined)

interface OptionPanelHeaderProps {
  description?: string
  title: string
  titleId: string
}

export function OptionPanelHeader({ description, title, titleId }: OptionPanelHeaderProps) {
  const name = useContext(SectionIconContext)
  return (
    <header className={OPTION_PANEL_HEADER_CLASS}>
      <h1 id={titleId} className={OPTION_PANEL_TITLE_CLASS}>
        {name && (
          <span className="options-section-emblem" aria-hidden="true">
            <Icon name={name} size={19} />
          </span>
        )}
        {title}
      </h1>
      {description ? <p className={OPTION_PANEL_DESCRIPTION_CLASS}>{description}</p> : null}
    </header>
  )
}
