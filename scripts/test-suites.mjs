export const uiSuites = new Set(['rolling-number', 'popup-session', 'newtab-module', 'performance'])

export const suites = {
  'sync': [
    'src/shared/sync/sync.test.ts',
    'src/shared/background-runtime.test.ts',
    'scripts/sync-oauth-config.test.mjs',
    'src/options/sync/nextcloud-login.test.mjs',
    'src/vendor/floccus/curator/oauth.test.mjs',
    'src/vendor/floccus/curator/sync-controller.test.mjs',
    'src/vendor/floccus/curator/linkwarden.test.mjs',
    'src/vendor/floccus/curator/profile-settings.test.mjs',
    'src/vendor/floccus/curator/sync-bundle.test.mjs',
    'src/vendor/floccus/curator/shims.test.mjs',
    'src/vendor/floccus/curator/file-backends.test.mjs',
    'src/vendor/floccus/curator/nextcloud-and-tree.test.mjs',
    'src/vendor/floccus/curator/tab-restart.test.mjs'
  ],
  'action-feedback': [
    'src/ui/actions/action-feedback.test.mjs',
    'src/ui/actions/action-wiring.test.mjs',
    'src/ui/base/slider-weight.test.mjs'
  ],
  'menu-intent': [
    'src/ui/base/menu-intent.test.mjs',
    'src/newtab/bookmark-move-menu.test.mjs'
  ],
  'interface-quality': [
    'src/interface-razor.test.mjs',
    'src/options/sections/inbox-settings.test.mjs',
    'src/options/sections/content-snapshot-settings.test.mjs',
    'src/ui/async-state-isolation.test.mjs',
    'src/ui/layout-stability.test.mjs',
    'src/ui/interaction-continuity.test.mjs',
    'src/shared/motion-system.test.mjs',
    'src/shared/anchor-origin.test.mjs',
    'src/ui/alma-ui.test.mjs',
    'src/interface-quality-motion-remediation.test.mjs',
    'src/interface-refinements.test.mjs'
  ],
  'rolling-number': [
    'src/ui/motion/RollingNumber.test.ts'
  ],
  'availability': [
    'src/options/sections/ai-analysis-run-session.ts',
    'src/options/sections/availability-global-run-lock.ts',
    'src/options/sections/availability-run-session.ts',
    'src/options/sections/availability-runner.ts',
    'src/options/sections/classifier.ts',
    'src/options/sections/history.ts',
    'src/options/sections/ignore.ts',
    'src/options/sections/recycle.ts',
    'src/options/sections/redirects.ts',
    'src/shared/bookmark-path.ts',
    'src/shared/auto-backup-index.ts',
    'src/options/external-bookmark-import.ts',
    'src/shared/backup.ts',
    'src/shared/backup-restore-summary.ts',
    'src/shared/messages.ts',
    'src/shared/sensitive-url.ts',
    'src/shared/storage.ts',
    'src/options/sections/ai-analysis-run-session.test.ts',
    'src/options/sections/availability-global-run-lock.test.ts',
    'src/options/sections/availability-run-session.test.ts',
    'src/options/sections/availability-runner.test.ts',
    'src/options/sections/classifier.test.ts',
    'src/options/sections/history.test.ts',
    'src/options/sections/ignore.test.ts',
    'src/options/sections/recycle.test.ts',
    'src/options/sections/redirects.test.ts',
    'src/shared/bookmark-path.test.ts',
    'src/shared/auto-backup-index.test.ts',
    'src/options/external-bookmark-import.test.ts',
    'src/shared/backup.test.ts',
    'src/shared/backup-restore-summary.test.ts',
    'src/shared/messages.test.ts',
    'src/shared/sensitive-url.test.ts',
    'src/shared/storage.test.ts',
    'src/shared/tag-repository.test.ts',
    'src/options/options-controller-availability-boundary.test.mjs',
    'src/service-worker/service-worker-navigation-boundary.test.mjs',
    'src/service-worker/service-worker-auto-analysis-boundary.test.mjs'
  ],
  'availability-health': [
    'src/options/sections/availability-health.test.ts',
    'src/options/sections/availability-presentation.test.ts'
  ],
  'ui-view-store': [
    'src/shared/ui-view-store.ts',
    'src/shared/ui-view-store.test.ts'
  ],
  'popup-search-focus': [
    'src/popup/popup-search-focus.ts',
    'src/popup/popup-search-focus.test.ts'
  ],
  'popup-session': [
    'src/shared/extension-surfaces.test.ts',
    'src/popup/popup-smart-classifier-status.test.ts',
    'src/popup/popup-controller-store.test.ts',
    'src/popup/popup-critical-shell.test.ts',
    'src/popup/popup-preboot-input.test.ts',
    'src/popup/popup-active-result-indicator-style.test.ts',
    'src/popup/popup-active-result-scroll.test.ts',
    'src/popup/popup-repeat-navigation.test.ts',
    'src/popup/popup-keyboard-navigation.test.ts',
    'src/popup/popup-bookmark-reorder.test.ts',
    'src/popup/popup-folder-filter.test.ts',
    'src/popup/popup-folder-management.test.ts',
    'src/popup/popup-search-pinyin.test.ts',
    'src/popup/smart-loading-progress.test.ts',
    'src/popup/popup-smart-progress-style.test.ts',
    'src/popup/popup-ai-flow-boundary.test.mjs',
    'src/popup/popup-frame-budget.test.mjs'
  ],
  'popup-activity': [
    'src/popup/popup-activity.test.ts'
  ],
  'newtab-preboot': [
    'src/newtab/newtab-bookmark-preboot.ts',
    'src/newtab/newtab-bookmark-preboot.test.ts',
    'src/newtab/newtab-motion-classes.test.ts'
  ],
  'newtab-ui': [
    'src/newtab/active-favicon.ts',
    'src/newtab/newtab-search-focus.ts',
    'src/newtab/wallpaper-adjustments.ts',
    'src/newtab/newtab-background-settings-store.ts',
    'src/newtab/newtab-bookmark-events-store.ts',
    'src/newtab/bookmark-folder-drop.ts',
    'src/shared/parameterized-bookmark.ts',
    'src/shared/bookmark-peek.ts',
    'src/shared/quick-tag-picker.ts',
    'src/shared/open-tabs-workspace.ts',
    'src/shared/newtab-snippets-core.ts',
    'src/newtab/active-favicon.test.ts',
    'src/newtab/newtab-search-focus.test.ts',
    'src/newtab/wallpaper-adjustments.test.ts',
    'src/newtab/newtab-bookmark-events-store.test.ts',
    'src/newtab/newtab-ui-contract.test.ts',
    'src/newtab/bookmark-folder-drop.test.ts',
    'src/shared/parameterized-bookmark.test.ts',
    'src/shared/bookmark-peek.test.ts',
    'src/shared/quick-tag-picker.test.ts',
    'src/shared/open-tabs-workspace.test.ts',
    'src/shared/newtab-snippets-core.test.ts',
    'src/newtab/newtab-glass.test.mjs',
    'src/newtab/newtab-dialogs-and-rows.test.mjs',
    'src/newtab/newtab-settings-policy.test.ts',
    'src/newtab/browser-search.test.ts'
  ],
  'newtab-module': [
    'src/newtab/newtab-module-toggle-flow.test.ts'
  ],
  'newtab-textures': [
    'src/newtab/newtab-textures.test.mjs',
    'src/newtab/texture-animation.test.mjs'
  ],
  'content-extraction': [
    'src/options/sections/content-extraction.ts',
    'src/options/sections/content-extraction.test.ts',
    'src/shared/content-snapshot-reader.test.ts',
    'src/shared/content-snapshot-capture.test.ts'
  ],
  'ai-settings': [
    'src/options/sections/ai-settings.ts',
    'src/options/sections/ai-settings.test.ts'
  ],
  'ai-runtime': [
    'src/shared/ai-failure-circuit.ts',
    'src/shared/ai-runtime.ts',
    'src/shared/ai-response.ts',
    'src/shared/ai-provider-url.ts',
    'src/shared/ai-reasoning.ts',
    'src/shared/ai-failure-circuit.test.ts',
    'src/shared/ai-runtime.test.ts',
    'src/options/options-controller-ai-analysis-boundary.test.mjs'
  ],
  'ai-folders': [
    'src/shared/ai-folder-profiles.test.ts',
    'src/shared/ai-folder-evidence.test.ts',
    'src/shared/ai-folder-index-store.test.ts',
    'src/shared/ai-folder-index-status.test.ts',
    'src/popup/smart-folder-choices.test.ts'
  ],
  'ai-compatibility': [
    'src/shared/ai-compatibility.test.ts'
  ],
  'models-dev': [
    'src/shared/models-dev.test.ts'
  ],
  'performance': [
    'src/shared/startup-data.test.ts',
    'src/popup/popup-content-row-cache.test.ts',
    'src/newtab/newtab-performance.test.ts',
    'src/options/sections/options-performance.test.ts'
  ],
  'product-regressions': [
    'src/shared/bookmark-identity.test.ts',
    'src/shared/bookmark-html.test.ts',
    'src/shared/bookmark-external-import.test.ts',
    'src/shared/bookmark-migration-importers.test.ts',
    'src/shared/bookmark-markdown.test.ts',
    'src/shared/ai-context-pack.test.ts',
    'src/shared/live-tab-capture.test.ts',
    'src/shared/tab-session-bookmarks.test.ts',
    'src/shared/bookmark-tags.test.ts',
    'src/shared/tag-manager.test.ts',
    'src/shared/bookmark-highlights.test.ts',
    'src/shared/bookmark-reminders.test.ts',
    'src/shared/recycle-auxiliary-snapshot.test.ts',
    'src/shared/duplicate-metadata-merge.test.ts',
    'src/shared/bookmark-url-sync.test.ts',
    'src/shared/batch-delete-cleanup-and-compare-merge.test.ts',
    'src/shared/error-handling-regressions.test.ts',
    'src/service-worker/bookmark-reminders-service.test.ts',
    'src/shared/url-cleaner.test.ts',
    'src/shared/folder-structure-cleaner.test.ts',
    'src/shared/qr-code.test.ts',
    'src/shared/domain-rules.test.ts',
    'src/shared/domain-rules-tiered.test.ts',
    'src/shared/folder-recommendations.test.ts',
    'src/shared/backup-restore-sync.test.ts',
    'src/shared/read-later.test.ts',
    'src/shared/wayback-recovery.test.ts',
    'src/shared/bookmark-broken-rescue.test.ts',
    'src/shared/rss-feed.test.ts',
    'src/shared/rss-auto-inbox.test.ts',
    'src/shared/popup-preferences.test.ts',
    'src/shared/search-query.test.ts',
    'src/shared/search-query-operators.test.ts',
    'src/shared/search-autocomplete.test.ts',
    'src/shared/search-status-sets.test.ts',
    'src/shared/search/frecency.test.ts',
    'src/service-worker/inbox-undo.test.ts',
    'src/service-worker/omnibox.test.ts',
    'src/service-worker/context-menus.test.ts',
    'src/service-worker/auto-routing.test.ts',
    'src/service-worker/tab-bookmark-badge.test.ts',
    'src/popup/bookmark-notes-and-tags.test.ts',
    'src/popup/popup-open-tabs.test.ts',
    'src/popup/popup-read-later-state.test.ts',
    'src/options/sections/power-toolbox.test.ts',
    'src/newtab/bookmark-order.test.ts',
    'src/newtab/source-filter-rail.test.ts',
    'src/popup/popup-folder-drop.test.ts',
    'src/newtab/search-instant.test.ts',
    'src/newtab/newtab-widgets-data.test.ts',
    'src/newtab/newtab-privacy.test.ts',
    'src/newtab/newtab-digest-and-bangs.test.ts',
    'src/newtab/custom-bangs.test.ts',
    'src/newtab/wallpaper-gallery.test.ts',
    'src/newtab/newtab-settings-persistence.test.ts',
    'src/newtab/newtab-workspace-persistence.test.ts',
    'src/ui/input-caret/input-caret.test.ts',
    'src/ui/motion/modifier-hold-reveal.test.ts',
    'src/ui/motion/horizontal-rail-and-icon-swap.test.ts',
    'src/ui/input-caret/input-caret-contract.test.mjs'
  ],
  'page-archive': [
    'src/archive/page-archive.test.ts',
    'src/archive/archive-formats.test.ts'
  ],
  'organizing': [
    'src/shared/organizing-lifecycle.test.ts',
    'src/shared/inbox-client.test.ts',
    'src/newtab/digest-inbox-triage.test.ts',
    'src/popup/popup-inbox-tree-reads.test.ts',
    'src/popup/current-page-context.test.ts'
  ]
}
