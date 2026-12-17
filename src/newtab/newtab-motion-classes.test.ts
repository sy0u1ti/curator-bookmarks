import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const bookmarkTileClasses = readFileSync('src/newtab/components/bookmarkTileClasses.ts', 'utf8')
const bookmarkContent = readFileSync('src/newtab/components/NewtabBookmarkContent.tsx', 'utf8')
const bookmarkMenusHost = readFileSync('src/newtab/components/BookmarkMenusHost.tsx', 'utf8')
const folderSectionClasses = readFileSync('src/newtab/components/folderSectionClasses.ts', 'utf8')

assert.ok(
  bookmarkTileClasses.includes('bookmark-tile') &&
    bookmarkTileClasses.includes('curator-motion-disabled') &&
    !bookmarkTileClasses.includes('curator-motion-card'),
  'Newtab bookmark tiles should keep drag staging support without the shared card lift motion.'
)
assert.ok(
  bookmarkContent.includes('newtab-portal') &&
    !bookmarkContent.includes('curator-motion-surface') &&
    !bookmarkContent.includes('curator-motion-card') &&
    bookmarkContent.includes('curator-motion-chip'),
  'Newtab portal should mount steadily; quick links lift like speed-dial cards while source chips and folder controls retain interaction motion.'
)
assert.ok(
  !folderSectionClasses.includes('curator-motion-chip'),
  'Folder headings must not inherit the chip press transform that scales their text and drag geometry.'
)
assert.ok(
  bookmarkMenusHost.includes('curator-motion-popover'),
  'Newtab bookmark forms should use the shared in-place popover transition.'
)

console.log('Newtab motion class tests passed.')
