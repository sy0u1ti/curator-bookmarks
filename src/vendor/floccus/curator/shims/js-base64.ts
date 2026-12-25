/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 *
 * The part of js-base64 that floccus uses, on the browser's own btoa and atob.
 */
export function fromUint8Array(bytes: Uint8Array): string {
  let binary = ''
  for (let index = 0; index < bytes.length; index += 4096) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 4096))
  }
  return btoa(binary)
}

export function toUint8Array(text: string): Uint8Array {
  const base64 = text.replace(/-/g, '+').replace(/_/g, '/').replace(/[^A-Za-z0-9+/]/g, '')
  return Uint8Array.from(atob(base64), character => character.charCodeAt(0))
}

export const Base64 = {
  encode: (text: string): string => fromUint8Array(new TextEncoder().encode(text)),
  fromUint8Array,
}
