// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getApiToken, importRssFeed, observeDetectionJob, refreshRssFeed, setApiToken, setApiUrl } from '../../src/api'

const sourcePayload = {
  id: 's1', kind: 'podcast', title: 'Podcast', description: '', artworkUrl: '',
  feedUrl: 'https://example.invalid/flux.xml',
  episodes: [{
    id: 'e1', title: 'Épisode', description: '', publishedAt: '2026-12-01',
    duration: '1:00:00', audioUrl: 'https://example.invalid/e1.mp3', artworkUrl: '',
  }],
}

type Sent = { url: string; headers: Headers; body: string }
let sent: Sent[] = []

function mockServer(handler: (request: Sent) => Response) {
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const request = {
      url: String(input),
      headers: new Headers(init.headers),
      body: String(init.body ?? ''),
    }
    sent.push(request)
    return handler(request)
  }))
}

const ok = (etag?: string) => new Response(JSON.stringify(sourcePayload), {
  status: 201,
  headers: etag ? { ETag: etag } : {},
})

beforeEach(() => {
  sent = []
  localStorage.clear()
  setApiUrl('http://serveur.test:8099')
})
afterEach(() => {
  vi.unstubAllGlobals()
  localStorage.clear()
})

describe('jeton serveur (fetch mocké, aucun service réel)', () => {
  it('sans jeton, aucun en-tête Authorization : bascule douce', async () => {
    mockServer(() => ok())
    await importRssFeed('https://example.invalid/flux.xml')
    expect(sent[0].headers.get('Authorization')).toBeNull()
  })

  it('avec un jeton, Authorization Bearer est envoyé, jamais dans l’URL', async () => {
    setApiToken('jeton-de-test')
    mockServer(() => ok())
    await importRssFeed('https://example.invalid/flux.xml')
    expect(sent[0].headers.get('Authorization')).toBe('Bearer jeton-de-test')
    expect(sent[0].url).not.toContain('jeton-de-test')
    expect(sent[0].body).not.toContain('jeton-de-test')
  })

  it('un jeton vide efface le jeton stocké', () => {
    setApiToken('jeton-de-test')
    expect(getApiToken()).toBe('jeton-de-test')
    setApiToken('  ')
    expect(getApiToken()).toBe('')
    expect(localStorage.getItem('podmix-api-token')).toBeNull()
  })
})

describe('ETag / 304 RSS', () => {
  it('l’import stocke l’ETag, le refresh l’envoie et un 304 renvoie null', async () => {
    mockServer((request) => request.headers.get('If-None-Match') === '"v1"'
      ? new Response(null, { status: 304 })
      : ok('"v1"'))
    const imported = await importRssFeed('https://example.invalid/flux.xml', 'podcast', 100)
    expect(imported.id).toBe('s1')
    expect(sent[0].headers.get('If-None-Match')).toBeNull()
    expect(await refreshRssFeed('https://example.invalid/flux.xml', 'podcast', 100)).toBeNull()
    expect(sent[1].headers.get('If-None-Match')).toBe('"v1"')
  })

  it('l’import initial reste inconditionnel même avec un ETag stocké', async () => {
    mockServer((request) => request.headers.get('If-None-Match')
      ? new Response(null, { status: 304 })
      : ok('"v1"'))
    await importRssFeed('https://example.invalid/flux.xml', 'podcast', 100)
    const again = await importRssFeed('https://example.invalid/flux.xml', 'podcast', 100)
    expect(again.episodes).toHaveLength(1)
    expect(sent[1].headers.get('If-None-Match')).toBeNull()
  })

  it('l’ETag est par flux : autre limite, autre type ou autre URL partent sans lui', async () => {
    mockServer(() => ok('"v1"'))
    await importRssFeed('https://example.invalid/flux.xml', 'podcast', 100)
    await refreshRssFeed('https://example.invalid/flux.xml', 'podcast', 50)
    await refreshRssFeed('https://example.invalid/flux.xml', 'show', 100)
    await refreshRssFeed('https://example.invalid/autre.xml', 'podcast', 100)
    expect(sent.slice(1).map((request) => request.headers.get('If-None-Match'))).toEqual([null, null, null])
  })

  it('un serveur sans ETag reste compatible et fait oublier l’ancien ETag', async () => {
    let withEtag = true
    mockServer(() => ok(withEtag ? '"v1"' : undefined))
    await importRssFeed('https://example.invalid/flux.xml', 'podcast', 100)
    withEtag = false
    const refreshed = await refreshRssFeed('https://example.invalid/flux.xml', 'podcast', 100)
    expect(refreshed?.id).toBe('s1')
    await refreshRssFeed('https://example.invalid/flux.xml', 'podcast', 100)
    expect(sent[2].headers.get('If-None-Match')).toBeNull()
  })

  it('un 304 non demandé est une erreur, pas un catalogue vide', async () => {
    mockServer(() => new Response(null, { status: 304 }))
    await expect(importRssFeed('https://example.invalid/flux.xml')).rejects.toThrow('Import du flux impossible')
    await expect(refreshRssFeed('https://example.invalid/flux.xml')).rejects.toThrow('Import du flux impossible')
  })

  it('un nouvel ETag remplace l’ancien', async () => {
    let version = '"v1"'
    mockServer(() => ok(version))
    await importRssFeed('https://example.invalid/flux.xml', 'podcast', 100)
    version = '"v2"'
    await refreshRssFeed('https://example.invalid/flux.xml', 'podcast', 100)
    await refreshRssFeed('https://example.invalid/flux.xml', 'podcast', 100)
    expect(sent[2].headers.get('If-None-Match')).toBe('"v2"')
  })
})

describe('suivi de job : SSE et sondage de repli', () => {
  const job = {
    id: 'j1', episodeId: 'e1', status: 'completed', stage: 'done', progress: 100,
    createdAt: '2026-12-15', updatedAt: '2026-12-15', tracks: [],
  }

  class FakeEventSource {
    static instances: FakeEventSource[] = []
    onerror: (() => void) | null = null
    closed = false
    constructor(public url: string) { FakeEventSource.instances.push(this) }
    addEventListener() { return undefined }
    close() { this.closed = true }
  }

  it('avec un jeton, pas d’EventSource du tout : sondage authentifié, jeton hors URL', async () => {
    FakeEventSource.instances = []
    vi.stubGlobal('EventSource', FakeEventSource)
    setApiToken('jeton-de-test')
    mockServer(() => new Response(JSON.stringify(job), { status: 200 }))
    const updates: string[] = []
    const errors: number[] = []
    observeDetectionJob('j1', (update) => updates.push(update.status), () => errors.push(1))
    await vi.waitFor(() => expect(updates).toEqual(['completed']))
    expect(FakeEventSource.instances).toHaveLength(0)
    expect(errors).toHaveLength(0)
    expect(sent[0].headers.get('Authorization')).toBe('Bearer jeton-de-test')
    expect(sent[0].url).not.toContain('jeton-de-test')
  })

  it('sans jeton, un SSE refusé est fermé une fois puis le sondage prend le relais', async () => {
    FakeEventSource.instances = []
    vi.stubGlobal('EventSource', FakeEventSource)
    mockServer(() => new Response(JSON.stringify(job), { status: 200 }))
    const updates: string[] = []
    observeDetectionJob('j1', (update) => updates.push(update.status), () => undefined)
    expect(FakeEventSource.instances).toHaveLength(1)
    // 401 côté serveur : le navigateur signale onerror et retenterait seul
    // en boucle si on ne fermait pas.
    FakeEventSource.instances[0].onerror?.()
    expect(FakeEventSource.instances[0].closed).toBe(true)
    await vi.waitFor(() => expect(updates).toEqual(['completed']))
    expect(FakeEventSource.instances).toHaveLength(1)
    expect(sent).toHaveLength(1)
  })
})
