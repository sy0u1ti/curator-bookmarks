import { installNewtabBookmarkPreboot } from './newtab-bookmark-preboot'
import { applyGlassSettingsCss, readGlassSettingsCache } from './glass-settings'
import { installNewtabReloadFrame } from './newtab-reload-frame'

applyGlassSettingsCss(readGlassSettingsCache())

// Fetch this script in the head. Once the parser creates the wallpaper and
// content hosts, populate them in the same task, before the first body paint.
const observer = new MutationObserver(installSurface)
function installSurface(): void {
  if (!document.getElementById('newtab-react-root')) return
  observer.disconnect()
  if (!installNewtabReloadFrame()) installNewtabBookmarkPreboot()
}
observer.observe(document.documentElement, { childList: true, subtree: true })
installSurface()
