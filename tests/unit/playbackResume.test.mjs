import test from 'node:test'
import assert from 'node:assert/strict'
import { barePlaybackEpisodeId, canPersistResumeProgress, selectPlaybackResume, trackIndexAtPosition, webPlaybackState } from '../../src/playbackResume.ts'

test('Android Auto progress survives a suspended WebView and is tied to the same episode', () => {
  const web = { position: 568, duration: 7200, at: 100 }
  const car = { position: 6990, duration: 7200, at: 200 }
  assert.equal(selectPlaybackResume([web, car]).position, 6990)
  assert.equal(barePlaybackEpisodeId('resume::episode::rss-495'), 'rss-495')
  assert.equal(barePlaybackEpisodeId('episode-resume::rss-495'), 'rss-495')
  assert.equal(barePlaybackEpisodeId('rss-495::track::song'), 'rss-495::track::song')
})

test('newest intentional backward seek wins, irrespective of source', () => {
  assert.equal(selectPlaybackResume([{ position: 3000, at: 1 }, { position: 568, at: 2 }]).position, 568)
})

test('completion invalidates an older resume, including when duration is unknown', () => {
  const old = { position: 568, duration: 7200, at: 100 }
  const end = { position: 0, at: 120, completed: true }
  assert.equal(selectPlaybackResume([old, end]).position, 0)
  assert.equal(selectPlaybackResume([end, { ...old, at: 120 }]).position, 0)
  assert.equal(selectPlaybackResume([end, { ...old, at: 121 }]).position, 568)
})

test('invalid samples cannot reset progress; real duration wins over stale RSS duration', () => {
  const valid = { position: 98, duration: 100, at: 3 }
  assert.equal(selectPlaybackResume([valid, { position: NaN, at: 4 }], 150).position, 0)
  assert.equal(selectPlaybackResume([{ position: 98, at: 3 }, { position: -1, at: 4 }], 150).position, 98)
})

test('track matches the resume position and moves at the exact next timestamp', () => {
  const tracks = [{ time: 0 }, { time: 306 }, { time: 700 }]
  assert.equal(trackIndexAtPosition(tracks, 568), 1)
  assert.equal(trackIndexAtPosition(tracks, 700), 2)
})

test('web buffering and enough-data do not masquerade as an ended episode', () => {
  assert.equal(webPlaybackState(4, false, true, false), 3)
  assert.equal(webPlaybackState(4, true, true, false), 4)
  assert.equal(webPlaybackState(1, false, true, false), 2)
  assert.equal(webPlaybackState(4, false, true, true), 1)
  assert.equal(webPlaybackState(0, false, false, false), 1)
})

test('a confirmed short play survives pause, but buffering and failed starts cannot save it', () => {
  assert.equal(canPersistResumeProgress(0.25, 3, true), true)
  assert.equal(canPersistResumeProgress(0.25, 3, false), false)
  assert.equal(canPersistResumeProgress(80, 2, true), false)
  assert.equal(canPersistResumeProgress(80, 3, true, 'network error'), false)
  assert.equal(canPersistResumeProgress(80, 3, false), true)
  assert.equal(canPersistResumeProgress(0.25, 4), true)
})
