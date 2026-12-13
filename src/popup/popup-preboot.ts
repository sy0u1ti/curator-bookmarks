import { installPopupPrebootInputCapture } from './popup-preboot-input'
import { prefetchPopupStartupData } from './popup-startup-data'
import { installBookmarkReload } from './popup-reload'

prefetchPopupStartupData()
installBookmarkReload()
installPopupPrebootInputCapture()
