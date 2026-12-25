/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 *
 * The part of async-parallel that floccus uses.
 */
export class MultiError extends Error {
  constructor(public list: unknown[]) {
    super(`${list.length} errors`)
  }
}

/** Runs the action on every item in order; after a failure no further item is started. */
export async function each<T>(list: T[], action: (item: T, index: number) => unknown, concurrency?: number): Promise<void> {
  if (!list?.length) return
  const items = list.slice(0)
  const errors: unknown[] = []
  let next = 0
  const worker = async() => {
    while (next < items.length && !errors.length) {
      const index = next++
      try {
        await action(items[index], index)
      } catch (error) {
        errors.push(error)
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency || items.length, items.length) }, worker))
  if (errors.length) throw new MultiError(errors)
}

export async function map<T, R>(list: T[], action: (item: T, index: number) => R | Promise<R>, concurrency?: number): Promise<R[]> {
  const result: R[] = []
  await each(list, async(item, index) => {
    result[index] = await action(item, index)
  }, concurrency)
  return result
}
