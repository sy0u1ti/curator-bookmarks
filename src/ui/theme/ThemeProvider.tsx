import { useEffect, type ReactNode } from 'react'
import { observeMotionPreferences } from '../../shared/motion-preferences'
import { observeThemePreference, resolveDocumentTheme, useThemePreference } from '../../shared/theme'
import { TooltipProvider } from '../base/Tooltip'

export function ThemeProvider({ children }: { children: ReactNode }) {
  const resolved = resolveDocumentTheme(useThemePreference().resolved)

  useEffect(observeMotionPreferences, [])
  useEffect(observeThemePreference, [])

  return (
    <TooltipProvider>
      <div className={`curator-react-root ${resolved}`} data-theme={resolved}>{children}</div>
    </TooltipProvider>
  )
}
