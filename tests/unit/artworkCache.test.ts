// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import {
  ARTWORK_FAILURE_TTL_MS,
  artworkRequestKey,
  loadArtworkFailures,
  runBounded,
  saveArtworkFailures,
  selectArtworkRequests,
} from '../../src/artworkCache'

afterEach(() => localStorage.clear())

describe('selectArtworkRequests', () => {
  const now = 1_800_000_000_000
  const sources = [
    { id: 'déjà', artworkUrl: 'https://img.invalid/a.jpg' },
    { id: 'manquante', artworkUrl: 'https://img.invalid/b.jpg' },
    { id: 'en-vol', artworkUrl: 'https://img.invalid/c.jpg' },
    { id: 'échec', artworkUrl: 'https://img.invalid/d.jpg' },
    { id: 'sans-image', artworkUrl: '' },
    { id: 'changée', artworkUrl: 'https://img.invalid/e2.jpg' },
  ]

  it('ne demande que ce qui manque vraiment', () => {
    const requests = selectArtworkRequests(
      sources,
      new Map([['déjà', 'https://img.invalid/a.jpg'], ['changée', 'https://img.invalid/e1.jpg']]),
      new Set([artworkRequestKey('en-vol', 'https://img.invalid/c.jpg')]),
      { 'https://img.invalid/d.jpg': now - 1_000 },
      now,
    )
    expect(requests.map((request) => request.sourceId)).toEqual(['manquante', 'changée'])
  })

  it('un échec plus vieux que le délai est redemandé, et les échecs survivent à la session', () => {
    saveArtworkFailures({ 'https://img.invalid/d.jpg': now - 1_000, 'https://img.invalid/vieille.jpg': now - ARTWORK_FAILURE_TTL_MS - 1 })
    const failures = loadArtworkFailures(now)
    expect(failures).toEqual({ 'https://img.invalid/d.jpg': now - 1_000 })
    const requests = selectArtworkRequests(
      [{ id: 'échec', artworkUrl: 'https://img.invalid/d.jpg' }],
      new Map(), new Set(), failures, now + ARTWORK_FAILURE_TTL_MS,
    )
    expect(requests).toHaveLength(1)
  })
})

describe('runBounded', () => {
  it('borne les demandes concurrentes et continue après un échec', async () => {
    let inFlight = 0
    let maxInFlight = 0
    const done: number[] = []
    await runBounded([1, 2, 3, 4, 5, 6, 7], 3, async (value) => {
      inFlight += 1
      maxInFlight = Math.max(maxInFlight, inFlight)
      await new Promise((resolve) => setTimeout(resolve, 5))
      inFlight -= 1
      if (value === 2) throw new Error('image injoignable')
      done.push(value)
    })
    expect(maxInFlight).toBe(3)
    expect(done.sort()).toEqual([1, 3, 4, 5, 6, 7])
  })
})
