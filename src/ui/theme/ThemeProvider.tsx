import { useEffect, type ReactNode } from 'react'
import { observeMotionPreferences } from '../../shared/motion-preferences'
import { observeThemePreference, useThemePreference } from '../../shared/theme'
import { TooltipProvider } from '../base/Tooltip'

export function ThemeProvider({ children }: { children: ReactNode }) {
  const { resolved } = useThemePreference()

  useEffect(observeMotionPreferences, [])
  useEffect(observeThemePreference, [])

  return (
    <TooltipProvider>
      <div className={`curator-react-root ${resolved}`} data-theme={resolved}>{children}</div>
    </TooltipProvider>
  )
}
