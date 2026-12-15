import { describe, expect, it } from 'vitest'
import { mergeEpisode } from '../../src/catalogMerge'
import type { Episode, Track } from '../../src/domain'

const track = (patch: Partial<Track> = {}): Track => ({
  id: 1, time: 60, artist: 'A', title: 'T', confidence: 100,
  timestampSource: 'rss', timestampStatus: 'provided', source: 'detected', ...patch,
})
const episode = (patch: Partial<Episode> = {}): Episode => ({
  id: 'e1', title: 'Ancien titre', description: 'd', publishedAt: '2026-12-01',
  duration: '1:00:00', audioUrl: 'https://example.invalid/e1.mp3', artworkUrl: '', ...patch,
})
const analysis = { jobId: 'j1', status: 'completed' as const, stage: 'done', progress: 100, updatedAt: '2026-12-10' }

describe('mergeEpisode', () => {
  it('le RSS frais n’écrase pas les tracks analysées ni leurs enrichissements', () => {
    const analyzed = [track({
      timestampSource: 'external', artworkUrl: 'https://img.invalid/a.jpg',
      spotifyUrl: 'https://open.spotify.com/track/x', catalogValidated: true,
    })]
    const previous = episode({ tracks: analyzed, analysis })
    const fresh = episode({ title: 'Titre corrigé', tracks: [track({ time: 0, title: 'Repère RSS' })] })
    const merged = mergeEpisode(previous, fresh)
    expect(merged.tracks).toBe(analyzed)
    expect(merged.analysis).toBe(analysis)
    // Le reste du flux se met quand même à jour.
    expect(merged.title).toBe('Titre corrigé')
  })

  it('protège aussi les tracks RSS enrichies localement et les repères manuels', () => {
    const enriched = [track({ deezerUrl: 'https://www.deezer.com/track/1' })]
    expect(mergeEpisode(episode({ tracks: enriched }), episode({ tracks: [track({ time: 1 })] })).tracks).toBe(enriched)
    const manual = [track({ source: 'manual', timestampSource: 'manual', timestampStatus: 'manual' })]
    expect(mergeEpisode(episode({ tracks: manual }), episode({ tracks: [track({ time: 1 })] })).tracks).toBe(manual)
  })

  it('des tracks RSS nues ou provisoires restent remplaçables par le flux frais', () => {
    const freshTracks = [track({ time: 120, title: 'Nouveau' })]
    expect(mergeEpisode(episode({ tracks: [track()] }), episode({ tracks: freshTracks })).tracks).toBe(freshTracks)
    const provisional = [track({
      timestampSource: 'provisional', timestampStatus: 'pending', evidence: ['Ordre de la tracklist'],
    })]
    expect(mergeEpisode(episode({ tracks: provisional }), episode({ tracks: freshTracks })).tracks).toBe(freshTracks)
  })

  it('un flux sans tracks garde les tracks locales, et sans précédent le flux gagne', () => {
    const local = [track()]
    expect(mergeEpisode(episode({ tracks: local }), episode({ tracks: [] })).tracks).toBe(local)
    const fresh = episode({ tracks: [track()] })
    expect(mergeEpisode(undefined, fresh)).toBe(fresh)
  })
})
