// The browser fixture replaces only I/O dispatch, not the production UI.
export const fixtureActions: Record<string, (detail: any) => void> = {}
/** @esbuild-test */
export const handleAiProviderSettingsAction = (detail: any) => fixtureActions.ai?.(detail)
/** @esbuild-test */
export const handleBackupAction = (detail: any) => fixtureActions.backup?.(detail)
/** @esbuild-test */
export const handleOptionsModalAction = (detail: any) => fixtureActions.modal?.(detail)
/** @esbuild-test */
export const handleFolderPickerAction = () => {}
/** @esbuild-test */
export const requestOptionsConfirmation = async () => true
