import { describe, expect, it } from 'vitest'
import { mergeNativeHistory } from '../../src/nativeHistory'
import type { ListeningSession } from '../../src/history'

const t0 = Date.parse('2026-12-23T14:00:00.000Z')
const iso = (ms: number) => new Date(ms).toISOString()

const entry = (over: Record<string, unknown> = {}) => ({
  key: 'ep1-abc', episodeId: 'ep1', title: 'Titre natif', artist: 'Artiste natif', url: 'https://x/ep1.mp3',
  positionMs: 600_000, durationMs: 3_600_000, startedAt: t0, updatedAt: t0 + 20 * 60_000, completed: false, revision: 3,
  ...over,
})

const appSession = (over: Partial<ListeningSession> = {}): ListeningSession => ({
  id: 'ep1', title: 'Titre', artist: 'Podcast', url: 'https://x/ep1.mp3', position: 100, playedAt: iso(t0 + 60_000),
  sessionId: 'abc-web', startedAt: iso(t0), updatedAt: iso(t0 + 60_000), ...over,
})

describe('mergeNativeHistory', () => {
  it('ajoute une écoute Android Auto absente de l’historique', () => {
    const merged = mergeNativeHistory([], [entry()], () => ({ title: 'Titre catalogue', artist: 'Podcast', url: 'https://x/ep1.mp3' }))
    expect(merged).toHaveLength(1)
    expect(merged[0]).toMatchObject({ id: 'ep1', sessionId: 'native-ep1-abc', title: 'Titre catalogue', artist: 'Podcast', position: 600, duration: 3600, startedAt: iso(t0), updatedAt: iso(t0 + 20 * 60_000) })
  })

  it('garde les métadonnées natives si l’épisode n’est plus au catalogue', () => {
    const merged = mergeNativeHistory([], [entry()])
    expect(merged[0].title).toBe('Titre natif')
  })

  it('ne duplique pas une session déjà écrite par l’app ouverte', () => {
    const sessions = [appSession({ updatedAt: iso(t0 + 20 * 60_000) })]
    expect(mergeNativeHistory(sessions, [entry()])).toBe(sessions)
  })

  it('met à jour sans dupliquer une session native déjà fusionnée', () => {
    const first = mergeNativeHistory([], [entry()])
    const again = mergeNativeHistory(first, [entry({ updatedAt: t0 + 40 * 60_000, positionMs: 900_000, revision: 9 })])
    expect(again).toHaveLength(1)
    expect(again[0].position).toBe(900)
    expect(mergeNativeHistory(again, [entry({ updatedAt: t0 + 40 * 60_000, positionMs: 900_000 })])).toBe(again)
  })

  it('trie du plus récent au plus ancien et ignore les entrées invalides', () => {
    const older = appSession({ id: 'ep9', sessionId: 'old', startedAt: iso(t0 - 7_200_000), updatedAt: iso(t0 - 3_600_000) })
    const merged = mergeNativeHistory([older], [null, { key: '' }, entry()])
    expect(merged.map((s) => s.id)).toEqual(['ep1', 'ep9'])
  })
})
