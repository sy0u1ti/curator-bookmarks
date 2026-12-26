# floccus sync engine

Bookmark sync in Curator is the sync engine of [floccus](https://github.com/floccusaddon/floccus)
by Marcel Klehr and contributors, licensed under the Mozilla Public License 2.0 (`LICENSE.txt`).

- Upstream: `https://github.com/floccusaddon/floccus`, branch `develop`
- Base version: 5.15.0 (`cb86ee7baa`, 2026-12-18) plus `develop` up to `fbf2922bc0` (2026-12-24); the last source change is `dbc7952ab5`
- Includes Linkwarden 2.17+ link/collection ordering, PR #2430 (caching-adapter tag sync), PR #2439 (file-backend sync reliability, Git conditional writes/conflict retry/lease, server-before-local commit, continuation preservation, lock-safe `account.reset()`), PR #2442 (Karakeep scope check & API scope hint), PR #2444 (LocalTabs reload avoidance), `ignorePinnedTabs` tab-sync option, `ignoredBookmarks` sync notice, Edge URL normalization, and Logger truncation.
- Since 5.14.0 (`8a0b409713`): encrypted files can no longer be replaced by plaintext ones (E062), strong S3 ETags, pre-parsed JSON files, the Nextcloud Bookmarks folder, order, tag paging and duplicate fixes, tab ids carried over a browser restart (`TabRematch.ts`), the window placeholder and unnamed group fixes, `bookmark_file_folder`, and `BrowserTree.isSyncedByBrowser`.
- Kept as Curator's own: the Dropbox `dropboxAccountId` binding and the htmlparser2 XBEL reader. The reader never expands declared entities and refuses a file that declares them, so upstream's parser limits (`a26e1129`) don't apply.
- Fixed here, not upstream: `adapters/Caching.ts` never allocates an id the file already uses (its `highestId` comment may be missing or outdated), stops with E047 when no safe integer is left, and puts the synced folder back by identity, and `e2eeFile` stays out of exports.
- Fixed here, not upstream: `Account#setData` changes the stored profile instead of replacing it with the copy in memory, so a cancelled or scheduled sync can't bring back a login that was renewed meanwhile, and never brings back a deleted profile.
- Local size trims: profiles are not encrypted with an account key here, so `BrowserAccountStorage.js` leaves that out together with `DefunctCrypto.js`, `serializers/Html.ts` uses a lightweight native Netscape HTML parser (same tag/attribute semantics without bundling `cheerio`), and `LocalTabs.ts` / `adapters/NextcloudBookmarks.ts` use native `Set` / `flatMap` instead of `lodash`.

Page extraction and XBEL share one bundled copy of htmlparser2. The XBEL reader builds the folder tree from XML events and keeps floccus tags and derived IDs. The writer escapes the fixed XBEL fields directly. BrowserTree creates a seeded generator only for browsers with separators. Bookmark hashes use the UTF-8 xxHash32 implementation from js-xxhash with seed zero.

Every file in this directory is covered by the MPL 2.0, including the ones written for Curator.
The rest of Curator stays under its own licence; the MPL applies per file.

## What is here

`src/lib` and `src/errors` retain the upstream implementations at the revisions
listed above, except the browser API and I18n replacements listed below. To update,
copy the applicable upstream files and record their revisions.

Not copied: the Vue interface (`src/ui`), the mobile app (`src/lib/native`, `android`, `ios`),
`Controller.ts`, `browser/BrowserController.js`, `interfaces/Controller.ts`, `on-wake-up.ts`,
`getFavicon.js`, `SharedUrls.js`, `QuickSetup.ts`, the locale files, and floccus' OAuth client credentials.

Written for Curator:

| File | Replaces |
| --- | --- |
| `src/lib/browser-api.ts` | `src/lib/browser-api.js`: reads `chrome` at call time, namespaces storage, reports created bookmarks |
| `src/lib/native/I18n.ts` | `src/lib/native/I18n.ts`: bundled messages instead of `_locales` |
| `curator/SyncController.ts` | `src/lib/browser/BrowserController.js`: upstream trigger rules, serial per-profile requests through completion, no listeners or floccus chrome of its own |
| `curator/engine.ts` | the profile operations of `src/ui/store/actions.js` |
| `curator/messages.ts` | the engine's messages from `_locales` |
| `curator/shims/*` | Capacitor HTTP's web contract (used by Drive/Dropbox), native-only plugins, Node's `util`/`process`/`Buffer`, `package.json`, OAuth credentials, and the few functions used of `js-base64` and `p-queue` (`shims.test.mjs` compares them with the originals) |
| `curator/oauth.ts` | Per-attempt OAuth with SHA-256 PKCE and validated redirects; client settings are saved only after success |
| `curator/build.mjs` | the webpack build |

## How it is built

Vite loads two static modules for the worker. The sync engine initializes on its first call. The Git adapter then initializes its own runtime only when selected. Both modules count toward the worker's static size. The in-memory `Fake*` adapters are left out of the worker and remain available to the standalone build. Their internal adapter imports are compiled by esbuild and require no dynamic script loading. The standalone build used by Node tests embeds both the parser and Git runtime.

`curator/git-runtime.ts` lists the Git operations the adapter uses. The Git build supplies the browser Buffer implementation and narrows the conversion helper used by sha.js to strings and byte arrays. Curator's pages reach the worker through runtime messages (`src/shared/sync`).

The directory is excluded from Curator's TypeScript project: the upstream files are checked
upstream with their own compiler settings, and the engine is built with those settings here.

## Google Drive and Dropbox

floccus' OAuth clients belong to floccus. Curator bundles its own publisher clients so users
can sign in directly. The optional custom-client controls live in advanced settings.
See [publisher configuration and release validation](OAUTH.md).

The publisher supplies the clients at build time; `npm run build:release` refuses a release
without them. A development build without those settings cannot authorize real accounts.
