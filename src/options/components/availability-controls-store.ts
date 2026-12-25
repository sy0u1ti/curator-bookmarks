import { createUiViewStoreSlice, useUiViewStoreSlice } from '../../shared/ui-view-store.js'
import {
  T11A_PERM_PURPOSE_TITLE,
  T11A_PERM_REVOKE_GUIDE,
  T11A_PERM_REVOKE_GUIDE_TRIGGER,
  formatScopedSitesPurpose
} from '../sections/availability-permission-view.js'
import type { AvailabilityControlsState } from './availability-controls-types.js'

const defaultState: AvailabilityControlsState = {
  actionBusy: false,
  actionDisabled: true,
  actionLabel: '开始检测全部书签',
  badgeText: '多层校验',
  badgeTone: 'muted',
  pauseDisabled: true,
  pauseHidden: true,
  pauseLabel: '暂停检测',
  permissionTitle: T11A_PERM_PURPOSE_TITLE,
  permissionPurposeCopy: formatScopedSitesPurpose(0),
  permissionCopy: '正在读取书签并准备校验。',
  permissionStatusTone: 'neutral',
  revokeGuideTrigger: T11A_PERM_REVOKE_GUIDE_TRIGGER,
  revokeGuideCopy: T11A_PERM_REVOKE_GUIDE,
  runPreparing: false,
  settingsDisabled: true,
  settingsDraft: {
    concurrency: '2',
    navigationTimeoutSeconds: '30'
  },
  settingsOpen: false,
  settingsStatus: '',
  settingsStatusTone: 'muted',
  stopBusy: false,
  stopDisabled: true,
  stopHidden: true,
  stopLabel: '停止本次检测'
}

const availabilityControlsStore = createUiViewStoreSlice(
  'options',
  'availability-controls',
  defaultState
)

export function publishAvailabilityControls(state: AvailabilityControlsState): void {
  availabilityControlsStore.setState(state)
}

export function useAvailabilityControls(): AvailabilityControlsState {
  return useUiViewStoreSlice(availabilityControlsStore)
}
