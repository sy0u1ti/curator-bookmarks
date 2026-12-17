import assert from 'node:assert/strict'
import { buildBookmarkOrderAfterInsert, buildMinimalBookmarkMoveOperations, createBookmarkDragResolver, resolveBookmarkDragInsertIndex } from './interactions.js'

function permutations(values: string[]): string[][] {
  if (values.length < 2) return [values]
  return values.flatMap((value, index) => permutations(values.filter((_, cursor) => cursor !== index))
    .map((tail) => [value, ...tail]))
}

const original = ['a', 'b', 'c', 'd']
for (let mask = 0; mask < 32; mask += 1) {
  const children: string[] = []
  for (let index = 0; index <= original.length; index += 1) {
    if (mask & (1 << index)) children.push(`folder-${index}`)
    if (index < original.length) children.push(original[index])
  }
  for (const target of permutations(original)) {
    let nextIndex = 0
    const expected = children.map((id) => id.startsWith('folder-') ? id : target[nextIndex++])
    const operations = buildMinimalBookmarkMoveOperations(original, target, 'parent', children.map((id) => ({ id })))
    const actual = [...children]
    for (const operation of operations) {
      assert.ok(original.includes(operation.id), 'Reordering must never move a folder.')
      const from = actual.indexOf(operation.id)
      const to = operation.index > from ? operation.index - 1 : operation.index
      actual.splice(from, 1)
      actual.splice(to, 0, operation.id)
    }
    assert.deepEqual(actual, expected, `${JSON.stringify(children)} -> ${JSON.stringify(target)}`)
  }
}
assert.equal(buildMinimalBookmarkMoveOperations(original, ['d', 'a', 'b', 'c'], 'parent').length, 1,
  'Dragging one bookmark must retain the minimal single Chrome move.')
assert.deepEqual(buildMinimalBookmarkMoveOperations(['a'], ['missing'], 'parent'), [])

// A scrolled grid only mounts part of the folder. Dragging across a row break
// must preserve the hidden prefix and suffix in both directions.
const folder = Array.from({ length: 18 }, (_, i) => String(i))
const slots = folder.slice(8, 12).map((id, i) => ({
  id, orderIndex: 8 + i, left: (i % 2) * 120, top: Math.floor(i / 2) * 60, width: 100, height: 48
}))
const insertAt = createBookmarkDragResolver(slots, '9')
assert.equal(insertAt(175, 24), 9)
assert.deepEqual(buildBookmarkOrderAfterInsert(folder, '9', insertAt(50, 85)), [
  ...folder.slice(0, 9), '10', '9', ...folder.slice(11)
])
assert.equal(createBookmarkDragResolver(slots, '11')(30, 12), 8)
assert.equal(createBookmarkDragResolver(slots, 'missing')(50, 24), -1)
const fullGrid = slots.map(({ orderIndex, ...slot }) => slot)
assert.equal(resolveBookmarkDragInsertIndex(fullGrid, '9', { x: 50, y: 85 }), 2)
console.log('New Tab mixed-sibling bookmark ordering tests passed (768 permutations).')
