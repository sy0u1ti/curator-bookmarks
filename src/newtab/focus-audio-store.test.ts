import assert from 'node:assert/strict'
import { afterEach, describe, test } from 'node:test'
import { DEFAULT_AMBIENT_SOUND_PREFS } from './ambient-sound.js'
import {
  getNewtabFocusAudioSnapshot,
  publishNewtabFocusAudioState,
  requestMuteNewtabFocusAudio,
  resetNewtabFocusAudioState,
  subscribeNewtabFocusAudio
} from './focus-audio-store.js'

const IDLE_EXPECTED = {
  playing: false,
  soundLabel: '',
  preset: DEFAULT_AMBIENT_SOUND_PREFS.preset,
  volume: DEFAULT_AMBIENT_SOUND_PREFS.volume,
  error: ''
}

afterEach(() => {
  resetNewtabFocusAudioState()
})

describe('focus-audio-store', () => {
  test('starts idle and ignores mute requests when no handler is registered', () => {
    assert.deepEqual(getNewtabFocusAudioSnapshot(), IDLE_EXPECTED)
    assert.doesNotThrow(() => {
      requestMuteNewtabFocusAudio()
    })
  })

  test('publishes playback state to subscribers and stops notifying after unsubscribe', () => {
    let notifications = 0
    const unsubscribe = subscribeNewtabFocusAudio(() => {
      notifications += 1
    })

    const inputSnapshot = { playing: true, soundLabel: ' 雨声 ' }
    publishNewtabFocusAudioState(inputSnapshot, () => undefined)
    inputSnapshot.soundLabel = '已篡改'

    assert.equal(notifications, 1)
    assert.deepEqual(getNewtabFocusAudioSnapshot(), {
      ...IDLE_EXPECTED,
      playing: true,
      soundLabel: '雨声'
    })

    publishNewtabFocusAudioState({ playing: true, soundLabel: '林风' }, () => undefined)
    assert.equal(notifications, 2)
    assert.deepEqual(getNewtabFocusAudioSnapshot(), {
      ...IDLE_EXPECTED,
      playing: true,
      soundLabel: '林风'
    })

    unsubscribe()
    publishNewtabFocusAudioState({ playing: false, soundLabel: '' }, null)
    assert.equal(notifications, 2)
  })

  test('skips notifications for idempotent updates while refreshing the mute handler', () => {
    let notifications = 0
    let firstMuteCalls = 0
    let secondMuteCalls = 0
    const unsubscribe = subscribeNewtabFocusAudio(() => {
      notifications += 1
    })

    try {
      publishNewtabFocusAudioState({ playing: true, soundLabel: '轻白噪' }, () => {
        firstMuteCalls += 1
      })
      const firstSnapshotRef = getNewtabFocusAudioSnapshot()
      assert.equal(notifications, 1)

      publishNewtabFocusAudioState({ playing: true, soundLabel: '轻白噪' }, () => {
        secondMuteCalls += 1
      })
      assert.equal(notifications, 1)
      assert.equal(getNewtabFocusAudioSnapshot(), firstSnapshotRef)

      requestMuteNewtabFocusAudio()
      assert.equal(firstMuteCalls, 0)
      assert.equal(secondMuteCalls, 1)
    } finally {
      unsubscribe()
    }
  })

  test('invokes the registered mute handler and resets cleanly on unmount', () => {
    let notifications = 0
    let muteCalls = 0
    const unsubscribe = subscribeNewtabFocusAudio(() => {
      notifications += 1
    })

    try {
      const stopPlayback = () => {
        muteCalls += 1
        publishNewtabFocusAudioState({ playing: false, soundLabel: '' }, null)
      }

      publishNewtabFocusAudioState({ playing: true, soundLabel: '深海' }, stopPlayback)
      assert.equal(notifications, 1)

      requestMuteNewtabFocusAudio()
      assert.equal(muteCalls, 1)
      assert.equal(notifications, 2)
      assert.deepEqual(getNewtabFocusAudioSnapshot(), IDLE_EXPECTED)

      requestMuteNewtabFocusAudio()
      assert.equal(muteCalls, 1)

      publishNewtabFocusAudioState({ playing: true, soundLabel: '雨声' }, stopPlayback)
      assert.equal(notifications, 3)

      resetNewtabFocusAudioState()
      assert.equal(notifications, 4)
      assert.deepEqual(getNewtabFocusAudioSnapshot(), IDLE_EXPECTED)

      resetNewtabFocusAudioState()
      assert.equal(notifications, 4)

      requestMuteNewtabFocusAudio()
      assert.equal(muteCalls, 1)

      publishNewtabFocusAudioState({ playing: false, soundLabel: '残留标签' }, null)
      assert.equal(notifications, 4)
      assert.deepEqual(getNewtabFocusAudioSnapshot(), IDLE_EXPECTED)
    } finally {
      unsubscribe()
    }
  })
})
