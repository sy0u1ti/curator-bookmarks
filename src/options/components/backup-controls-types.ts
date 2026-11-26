import type {
  BackupRestoreMode,
  BackupRestorePreview
} from '../../shared/backup.js'
import type { ActionFeedback } from '../../shared/action-feedback.js'

export type BackupAction =
  | 'export-backup'
  | 'export-html'
  | 'export-markdown'
  | 'preview-auto-backup'
  | 'export-tags'
  | 'clear-tags'
  | 'import-backup'
  | 'import-external'
  | 'import-tags'
  | 'restore'
  | 'close-preview'

export interface BackupActionDetail {
  action: BackupAction
  file?: File
  backupId?: string
  mode?: BackupRestoreMode
}

export interface BackupPreviewState {
  preview: BackupRestorePreview | null
}

export interface BackupControlsState {
  backup: {
    busy: boolean
    exportFeedback: ActionFeedback
    exportStatus: string
    htmlExportFeedback: ActionFeedback
    markdownExportFeedback?: ActionFeedback
    hasBackup: boolean
    preview: BackupRestorePreview | null
    restoring?: boolean
    status: string
    statusTone?: 'neutral' | 'error' | 'success'
  }
  tagData: {
    busy: boolean
    exportFeedback: ActionFeedback
    countLabel: string
    hasRecords: boolean
    status: string
    statusTone?: 'neutral' | 'error' | 'success'
    updatedLabel: string
  }
}
