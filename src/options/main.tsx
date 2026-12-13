import { createRoot } from 'react-dom/client'
import '../styles/globals.css'
// A reload can paint the last panel before its lazy component is evaluated.
import '../ui/actions/actions.css'
import '../ui/sync/sync-profile-editor.css'
import '../popup/popup.css'
import './options.css'
import { OptionsApp } from './OptionsApp'

const root = document.getElementById('options-root')

if (!root) {
  throw new Error('Missing options React root')
}

createRoot(root).render(<OptionsApp />)
