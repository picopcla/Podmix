import { describe, expect, it } from 'vitest'
import {
  completedDownloadsSignature,
  createDownloadRefresher,
  mergeNativeDownloads,
  sameIdList,
} from '../../src/downloadSync'
import type { DownloadCatalogEntry, NativeDownloadState } from '../../src/downloadSync'
import type { OfflineEpisode } from '../../src/domain'

const item = (patch: Partial<OfflineEpisode> = {}): OfflineEpisode => ({
  id: 'e1',
  title: 'Épisode',
  artist: 'Podcast',
  remoteUrl: 'https://example.invalid/e1.mp3',
  status: 'downloading',
  bytesDownloaded: 10,
  totalBytes: 100,
  addedAt: '2026-12-15T00:00:00.000Z',
  ...patch,
})
const entries = new Map<string, DownloadCatalogEntry>([
  ['e1', { id: 'e1', title: 'Épisode', artist: 'Podcast', remoteUrl: 'https://example.invalid/e1.mp3' }],
  ['dj1', { id: 'dj1', title: 'Set', artist: 'DJ', remoteUrl: 'https://serveur.test/v1/live-sets/stream?url=x' }],
])
const state = (patch: Partial<NativeDownloadState> = {}): NativeDownloadState => ({
  id: 'e1', status: 'downloading', bytesDownloaded: 10, totalBytes: 100, ...patch,
})

describe('mergeNativeDownloads', () => {
  it('réconcilie preparing dès que le natif le connaît', () => {
    const current = [item({ status: 'preparing', bytesDownloaded: undefined, totalBytes: undefined })]
    const next = mergeNativeDownloads(current, [state({ bytesDownloaded: 42 })], entries)
    expect(next[0].status).toBe('downloading')
    expect(next[0].bytesDownloaded).toBe(42)
  })

  it('une préparation restaurée inconnue du natif devient un échec relançable', () => {
    const current = [item({ status: 'preparing' })]
    expect(mergeNativeDownloads(current, [], entries)[0].status).toBe('failed')
    expect(mergeNativeDownloads(current, [state({ status: 'not_found' })], entries)[0].status).toBe('failed')
  })

  it('une demande encore en vol dans la session n’est pas marquée en échec', () => {
    const current = [item({ status: 'preparing' })]
    expect(mergeNativeDownloads(current, [], entries, new Set(['e1']))).toBe(current)
  })

  it('un completed confirmé ne régresse jamais sur la foi d’une liste', () => {
    const done = item({ status: 'completed', localUri: 'file:///e1.mp3', bytesDownloaded: 100 })
    for (const states of [
      [],
      [state({ status: 'not_found' })],
      [state({ status: 'downloading', bytesDownloaded: 3 })],
      [state({ status: 'failed' })],
      [state({ status: 'unknown' })],
    ]) {
      const current = [done]
      expect(mergeNativeDownloads(current, states, entries)).toBe(current)
    }
  })

  it('unknown et un état identique gardent le même tableau', () => {
    const current = [item()]
    expect(mergeNativeDownloads(current, [state({ status: 'unknown' })], entries)).toBe(current)
    expect(mergeNativeDownloads(current, [state()], entries)).toBe(current)
  })

  it('restaure un téléchargement natif inconnu de React, DJ compris, et ignore le hors catalogue', () => {
    const next = mergeNativeDownloads([], [
      { id: 'dj1', status: 'completed', localUri: 'file:///set.mp3', bytesDownloaded: 7, totalBytes: 7 },
      { id: 'inconnu', status: 'completed', localUri: 'file:///x.mp3' },
      { id: 'e1', status: 'not_found' },
    ], entries, new Set(), () => '2026-12-15T01:00:00.000Z')
    expect(next).toEqual([expect.objectContaining({
      id: 'dj1', status: 'completed', localUri: 'file:///set.mp3', addedAt: '2026-12-15T01:00:00.000Z',
    })])
  })

  it('la progression en octets ne change pas la signature Android Auto, une fin ou une suppression si', () => {
    const done = item({ id: 'a', status: 'completed', localUri: 'file:///a.mp3' })
    const before = completedDownloadsSignature([done, item({ bytesDownloaded: 10 })])
    expect(completedDownloadsSignature([done, item({ bytesDownloaded: 99 })])).toBe(before)
    expect(completedDownloadsSignature([done, item({ status: 'completed', localUri: 'file:///e1.mp3' })])).not.toBe(before)
    expect(completedDownloadsSignature([item()])).not.toBe(before)
  })
})

describe('createDownloadRefresher', () => {
  it('jette une réponse dépassée : les réponses dans le désordre n’écrasent pas la récente', async () => {
    const applied: string[] = []
    let calls = 0
    let resolveFirst: (value: string) => void = () => undefined
    const refresh = createDownloadRefresher(
      () => {
        calls += 1
        return calls === 1
          ? new Promise<string>((resolve) => { resolveFirst = resolve })
          : Promise.resolve('récent')
      },
      (value) => applied.push(value),
    )
    const first = refresh()
    await Promise.resolve()
    const second = refresh()
    resolveFirst('ancien')
    expect(await first).toBe(false)
    expect(await second).toBe(true)
    expect(applied).toEqual(['récent'])
    expect(calls).toBe(2)
  })

  it('sérialise les appels et coalesce les demandes en file', async () => {
    let calls = 0
    let inFlight = 0
    let maxInFlight = 0
    const applied: number[] = []
    const refresh = createDownloadRefresher(
      async () => {
        calls += 1
        inFlight += 1
        maxInFlight = Math.max(maxInFlight, inFlight)
        await new Promise((resolve) => setTimeout(resolve, 5))
        inFlight -= 1
        return calls
      },
      (value) => applied.push(value),
    )
    await Promise.all([refresh(), refresh(), refresh()])
    expect(calls).toBe(1)
    expect(maxInFlight).toBe(1)
    expect(applied).toEqual([1])
  })

  it('une erreur est renvoyée sans empoisonner les rafraîchissements suivants', async () => {
    let calls = 0
    const applied: string[] = []
    const refresh = createDownloadRefresher(
      async () => {
        calls += 1
        if (calls === 1) throw new Error('natif injoignable')
        return 'ok'
      },
      (value) => applied.push(value),
    )
    await expect(refresh()).rejects.toThrow('natif injoignable')
    expect(await refresh()).toBe(true)
    expect(applied).toEqual(['ok'])
  })
})

describe('sameIdList', () => {
  it('des favoris identiques sont reconnus, quel que soit l’ordre', () => {
    expect(sameIdList(['a', 'b'], ['a', 'b'])).toBe(true)
    expect(sameIdList(['a', 'b'], ['b', 'a'])).toBe(true)
    expect(sameIdList(['a'], ['a', 'b'])).toBe(false)
  })
})
