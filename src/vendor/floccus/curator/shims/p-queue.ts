/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 *
 * The part of p-queue that floccus uses: a first-in, first-out queue with a
 * concurrency limit.
 */
export default class PQueue {
  private waiting: (() => void)[] = []
  private running = 0
  private concurrency: number

  constructor({ concurrency }: { concurrency: number }) {
    this.concurrency = concurrency
  }

  add<T>(task: () => T | Promise<T>): Promise<T> {
    return new Promise((resolve, reject) => {
      this.waiting.push(async() => {
        this.running++
        try {
          resolve(await task())
        } catch (error) {
          reject(error)
        }
        this.running--
        this.startNext()
      })
      this.startNext()
    })
  }

  /** Drops the waiting tasks; as in p-queue, their promises never settle. */
  clear(): void {
    this.waiting = []
  }

  private startNext(): void {
    if (this.running < this.concurrency) this.waiting.shift()?.()
  }
}
