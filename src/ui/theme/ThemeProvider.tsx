import { useEffect, type ReactNode } from 'react'
import { observeMotionPreferences } from '../../shared/motion-preferences'
import { TooltipProvider } from '../base/Tooltip'

export function ThemeProvider({ children }: { children: ReactNode }) {
  useEffect(observeMotionPreferences, [])

  return (
    <TooltipProvider>
      <div className="curator-react-root dark">{children}</div>
    </TooltipProvider>
  )
}
