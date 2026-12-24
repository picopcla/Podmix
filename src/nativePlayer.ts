import { createPlayerStateOrder } from './playerStateOrder'
import { webPlaybackState } from './playbackResume'
import { Capacitor, registerPlugin } from '@capacitor/core'
import type { PluginListenerHandle } from '@capacitor/core'
import { decodeCredits } from './credits'
import { safeSetItem } from './safeStorage'
import { awaitCastState } from './castState'
import { decodeTextEntities } from './text'
import { getApiToken } from './apiToken'

export type NativeHistoryEntry = {
  key: string
  episodeId: string
  title: string
  artist: string
  url: string
  positionMs: number
  durationMs: number
  startedAt: number
  updatedAt: number
  completed?: boolean
  revision: number
}

export type NativeResumeRecord = { episodeId: string; positionMs: number; durationMs?: number; at: number; completed?: boolean }

export type PlayerState = {
  stateSequence?: number
  playing: boolean
  positionSeconds: number
  durationSeconds: number
  playbackState: number
  title: string
  artist: string
  queueIndex: number
  queueSize: number
  hasNext: boolean
  hasPrevious: boolean
  mediaId: string
  error?: string
  playRequested?: boolean
  absolutePositionSeconds?: number
  bufferedPositionSeconds?: number
  playbackSuppressionReason?: number
  positionOffsetSeconds?: number
  playbackConfirmed?: boolean
}

export type LoadOptions = {
  id?: string
  podmixSourceId?: string
  podmixEpisodeId?: string
  url: string
  title?: string
  artist?: string
  artworkUrl?: string
  autoplay?: boolean
  startPositionSeconds?: number
  endPositionSeconds?: number
  continuousEpisode?: boolean
  trackNavigation?: boolean
  live?: boolean
}

export type LibraryItem = Omit<LoadOptions, 'url'> & {
  id: string
  url?: string
  parentId: string
  groupId?: string
  favoriteId?: string
  browsable: boolean
  playable: boolean
  kind?: string
}

// Keep each Capacitor bridge message small without truncating the catalogue.
// The native side appends these chunks to a staging file and atomically commits
// it only after every source, episode and track has arrived.
const NATIVE_LIBRARY_CHUNK_SIZE = 100

function normalizedNativeLibrary(items: LibraryItem[]) {
  const snapshot: LibraryItem[] = []
  const includedIds = new Set<string>()

  for (const item of items) {
    const decoded = decodeCredits(item)
    const normalized: LibraryItem = {
      ...decoded,
      url: decoded.url === undefined ? undefined : secureMediaUrl(decoded.url),
      title: decoded.title === undefined ? undefined : decodeTextEntities(decoded.title),
      artist: decoded.artist === undefined ? undefined : decodeTextEntities(decoded.artist),
    }
    if (normalized.parentId !== 'podmix-root' && !includedIds.has(normalized.parentId)) continue
    snapshot.push(normalized)
    includedIds.add(normalized.id)
  }

  return snapshot
}

type LibrarySyncResult = { count: number; bytes?: number }
let nativeLibrarySyncQueue: Promise<void> = Promise.resolve()

export type DownloadState = {
  id: string
  requestId?: number
  status: 'queued' | 'downloading' | 'paused' | 'completed' | 'failed' | 'not_found' | 'unknown'
  bytesDownloaded?: number
  totalBytes?: number
  localUri?: string
  reason?: number
  removed?: boolean
}

export type ApkDownloadState = {
  requestId?: number
  status: 'queued' | 'downloading' | 'paused' | 'completed' | 'failed' | 'not_found' | 'unknown'
  bytesDownloaded?: number
  totalBytes?: number
  progress?: number
  localUri?: string
  path?: string
}

export type NativeTracklistResult = {
  sourceUrl: string
  pageTitle: string
  durationSeconds: number
  tracks: Array<{ artist: string; title: string; providedTime: number }>
}

export type NativeTracklistSearchResult = {
  candidates: Array<{ url: string; title: string; domain: string; address?: string }>
}

export type MusicRecognitionResult = {
  matched: boolean
  title: string
  artist: string
  album?: string
  artworkUrl?: string
  spotifyUrl?: string
  deezerUrl?: string
  appleMusicUrl?: string
}

export type BoseDevice = {
  ip: string
  name: string
  type?: string
  id?: string
}

export type CastDevice = {
  id: string
  name: string
  description?: string
  deviceType?: string
  connected?: boolean
}

type PodmixPlayerPlugin = {
  load(options: LoadOptions): Promise<PlayerState>
  play(): Promise<PlayerState>
  pause(): Promise<PlayerState>
  seekTo(options: { positionSeconds: number }): Promise<PlayerState>
  getState(): Promise<PlayerState>
  getPendingPlaybackTarget(): Promise<{ sourceId: string; episodeId: string }>
  setVolume(options: { volume: number }): Promise<{ volume: number }>
  getVolume(): Promise<{ volume: number }>
  recognizeMusic(options: { apiUrl: string; apiToken: string }): Promise<MusicRecognitionResult>
  getAppInfo(): Promise<{ versionName: string; versionCode: number; lastUpdateTime: number }>
  cacheArtwork(options: { url: string }): Promise<{ uri: string; dataUrl?: string }>
  beginLibrarySync(options: { syncId: string }): Promise<{ ok: boolean }>
  appendLibraryChunk(options: { syncId: string; items: LibraryItem[] }): Promise<{ count: number }>
  commitLibrarySync(options: { syncId: string; expectedCount: number }): Promise<LibrarySyncResult>
  syncFavorites(options: { ids: string[] }): Promise<{ count: number }>
  configureApiAuth(options: { apiUrl: string; apiToken?: string }): Promise<{ configured: boolean }>
  resetPlaybackResume(options: { episodeId: string }): Promise<{ reset: boolean }>
  syncResume(options: { items: Array<{ id: string; episodeId: string; title: string; artist: string; url: string; artworkUrl: string; positionSeconds: number; durationSeconds: number; updatedAtMs: number; completed?: boolean }>; completedEpisodeIds?: string[] }): Promise<{ count: number }>
  getPlaybackResume(): Promise<{ items: NativeResumeRecord[] }>
  getCompletedEpisodeIds(): Promise<{ ids: string[] }>
  getNativeHistory(): Promise<{ items: NativeHistoryEntry[]; maxRevision: number }>
  ackNativeHistory(options: { maxRevision: number }): Promise<{ removed: number }>
  getFavorites(): Promise<{ ids: string[]; initialized: boolean }>
  syncSubscriptions(options: { items: Array<{ id: string; title: string; feedUrl: string }> }): Promise<{ count: number }>
  getStorage(): Promise<{ downloadedBytes: number; availableBytes: number; totalBytes: number }>
  setQueue(options: { items: Array<LoadOptions & { id: string }>; startIndex?: number; startPositionSeconds?: number; autoplay?: boolean }): Promise<PlayerState>
  next(): Promise<PlayerState>
  previous(): Promise<PlayerState>
  setRepeatMode(options: { mode: 0 | 1 | 2 }): Promise<PlayerState>
  download(options: { id: string; url: string; title?: string; extractFrom?: string }): Promise<DownloadState>
  getDownload(options: { id: string }): Promise<DownloadState>
  listDownloads(): Promise<{ downloads: DownloadState[] }>
  removeDownload(options: { id: string }): Promise<DownloadState>
  extractTracks(options: { episodeId: string; audioPath: string; tracks: Array<{ id: string; start: number; end: number }> }): Promise<{ tracks: Array<{ trackId: string; path: string; status: string }> }>
  downloadApk(options: { url: string; versionName: string }): Promise<{ requestId: number; path: string }>
  getApkStatus(options: { requestId: number }): Promise<ApkDownloadState>
  installApk(options: { path?: string; localUri?: string }): Promise<{ ok: boolean }>
  openCastPicker(): Promise<{ pickerOpened?: boolean; connected?: boolean }>
  discoverCastDevices(): Promise<{ devices: CastDevice[] }>
  connectCastDevice(options: { id: string }): Promise<{ connected: boolean; deviceName?: string }>
  disconnectCast(): Promise<PlayerState & { connected: boolean }>
  cast(options: { url: string; title?: string; artist?: string; artworkUrl?: string; contentType?: string; positionSeconds?: number; positionOffsetSeconds?: number; endPositionSeconds?: number }): Promise<{ connected: boolean; deviceName?: string }>
  getCastState(): Promise<{ connected: boolean; deviceName?: string }>
  setCastVolume(options: { volume: number }): Promise<{ volume: number }>
  getCastVolume(): Promise<{ volume: number }>
  bosePlay(options: { ip: string; url: string; title?: string; positionSeconds?: number }): Promise<{ ok: boolean }>
  boseDiscover(): Promise<{ devices: BoseDevice[] }>
  boseKey(options: { ip: string; key: string }): Promise<{ ok: boolean }>
  boseSetVolume(options: { ip: string; volume: number }): Promise<{ ok: boolean }>
  boseGetState(options: { ip: string }): Promise<{ ok: boolean; name?: string; volume?: number; playing?: boolean; playStatus?: string; positionSeconds?: number; source?: string; title?: string; location?: string }>
  searchTracklists1001(options: { query: string }): Promise<NativeTracklistSearchResult>
  fetchTracklist1001(options: { url: string; address?: string }): Promise<NativeTracklistResult>
  fetchPublishedTracklist(options: { url: string }): Promise<NativeTracklistResult>
  startWebTimestampWorker(options: { apiUrl: string; apiToken: string }): Promise<{ started: boolean }>
  addListener(eventName: 'stateChanged', listener: (state: PlayerState) => void): Promise<PluginListenerHandle>
}

const NativePlayer = registerPlugin<PodmixPlayerPlugin>('PodmixPlayer')
const nativeStateOrder = createPlayerStateOrder<PlayerState>()
async function orderedNativeState(request: Promise<PlayerState>) {
  const state = await request
  return nativeStateOrder.resolve({
    ...state,
    title: decodeTextEntities(state.title),
    artist: decodeTextEntities(state.artist),
  })
}
const webAudio = new Audio()
webAudio.volume = Math.max(0, Math.min(1, Number(localStorage.getItem('podmix-player-volume') ?? 1)))
let webTitle = ''
let webArtist = ''
let webQueue: Array<LoadOptions & { id: string }> = []
let webQueueIndex = 0
let webRepeatMode = 0
let webAdvancing = false
let webLoadGeneration = 0
let webConfirmedGeneration = -1

async function startWebPlayback() {
  const generation = webLoadGeneration
  await webAudio.play()
  if (generation === webLoadGeneration) webConfirmedGeneration = generation
}

function webItemStart(item?: LoadOptions) {
  return Math.max(0, item?.startPositionSeconds ?? 0)
}

async function loadWebQueueItem(item: LoadOptions & { id: string }, autoplay: boolean) {
  const safeItem = secureLoadOptions(item)
  webAudio.src = safeItem.url
  webTitle = safeItem.title ?? 'Podmix'
  webArtist = safeItem.artist ?? ''
  webLoadGeneration++
  webAudio.load()
  const start = webItemStart(item)
  if (start > 0) webAudio.currentTime = start
  if (autoplay) await startWebPlayback()
}

webAudio.addEventListener('timeupdate', () => {
  const item = webQueue[webQueueIndex]
  const end = item?.endPositionSeconds
  if (!end || webAudio.currentTime < end || webAdvancing) return
  webAdvancing = true
  if (webQueueIndex < webQueue.length - 1) {
    webQueueIndex += 1
    void loadWebQueueItem(webQueue[webQueueIndex], true).finally(() => { webAdvancing = false })
  } else if (webRepeatMode === 2) {
    webQueueIndex = 0
    void loadWebQueueItem(webQueue[webQueueIndex], true).finally(() => { webAdvancing = false })
  } else if (webRepeatMode === 1) {
    void loadWebQueueItem(webQueue[webQueueIndex], true).finally(() => { webAdvancing = false })
  } else {
    webAudio.pause()
    webAdvancing = false
  }
})

webAudio.addEventListener('ended', () => {
  if (webAdvancing || webQueueIndex >= webQueue.length - 1) return
  webAdvancing = true
  webQueueIndex += 1
  void loadWebQueueItem(webQueue[webQueueIndex], true)
    .finally(() => { webAdvancing = false })
})

function secureMediaUrl(url: string): string {
  try {
    const parsed = new URL(url)
    if (parsed.protocol === 'http:' && parsed.hostname === 'audio.thisisdistorted.com') {
      parsed.protocol = 'https:'
      return parsed.toString()
    }
  } catch {
    // Let the player report malformed URLs with its normal error path.
  }
  return url
}

function secureLoadOptions<T extends LoadOptions>(options: T): T {
  return {
    ...options,
    url: secureMediaUrl(options.url),
    title: options.title === undefined ? undefined : decodeTextEntities(options.title),
    artist: options.artist === undefined ? undefined : decodeTextEntities(options.artist),
  }
}

function webState(): PlayerState {
  const item = webQueue[webQueueIndex]
  const start = webItemStart(item)
  const end = item?.endPositionSeconds
  const duration = end && end > start
    ? end - start
    : Number.isFinite(webAudio.duration) ? Math.max(0, webAudio.duration - start) : 0
  const currentTime = Math.max(0, webAudio.currentTime || 0)
  const ended = webAudio.ended
  return {
    playing: !webAudio.paused && !ended,
    positionSeconds: Math.max(0, currentTime - start),
    absolutePositionSeconds: currentTime,
    durationSeconds: duration,
    playbackState: webPlaybackState(webAudio.seeking ? 0 : webAudio.readyState, ended, Boolean(webAudio.currentSrc || webAudio.getAttribute('src')), Boolean(webAudio.error)),
    playbackConfirmed: webConfirmedGeneration === webLoadGeneration,
    title: webTitle,
    artist: webArtist,
    queueIndex: webQueueIndex,
    queueSize: webQueue.length,
    hasNext: webQueueIndex < webQueue.length - 1,
    hasPrevious: webQueueIndex > 0,
    mediaId: webQueue[webQueueIndex]?.id ?? '',
    error: webAudio.error?.message ?? '',
  }
}

export const podmixPlayer = {
  isNative: Capacitor.isNativePlatform(),
  async load(options: LoadOptions) {
    const safeOptions = secureLoadOptions(decodeCredits(options))
    if (Capacitor.isNativePlatform()) return orderedNativeState(NativePlayer.load(safeOptions))
    webQueue = []
    webQueueIndex = 0
    webAudio.src = safeOptions.url
    webTitle = safeOptions.title ?? 'Podmix'
    webArtist = safeOptions.artist ?? ''
    webLoadGeneration++
    webAudio.load()
    if (options.autoplay) await startWebPlayback()
    return webState()
  },
  async play() {
    if (Capacitor.isNativePlatform()) return orderedNativeState(NativePlayer.play())
    const item = webQueue[webQueueIndex]
    // A paused HTMLAudioElement keeps consuming the old radio connection's
    // buffered bytes. Radios are not podcasts: resuming one must reconnect to
    // the stream head instead of replaying delayed audio.
    if (item?.live && webAudio.paused) {
      await loadWebQueueItem(item, false)
    }
    await startWebPlayback()
    return webState()
  },
  async pause() {
    if (Capacitor.isNativePlatform()) return orderedNativeState(NativePlayer.pause())
    webAudio.pause()
    return webState()
  },
  async seekTo(positionSeconds: number) {
    if (Capacitor.isNativePlatform()) return orderedNativeState(NativePlayer.seekTo({ positionSeconds }))
    webAudio.currentTime = webItemStart(webQueue[webQueueIndex]) + Math.max(0, positionSeconds)
    return webState()
  },
  async getState() {
    return Capacitor.isNativePlatform() ? orderedNativeState(NativePlayer.getState()) : webState()
  },
  async setVolume(options: { volume: number }) {
    const volume = Math.max(0, Math.min(1, options.volume))
    if (Capacitor.isNativePlatform()) return NativePlayer.setVolume({ volume })
    webAudio.volume = volume
    safeSetItem('podmix-player-volume', String(volume))
    return { volume }
  },
  async getVolume() {
    if (Capacitor.isNativePlatform()) return NativePlayer.getVolume()
    return { volume: webAudio.volume }
  },
  async recognizeMusic(options: { apiUrl: string }) {
    if (!Capacitor.isNativePlatform()) throw new Error('La reconnaissance au microphone nécessite l’application Android')
    const result = await NativePlayer.recognizeMusic({ ...options, apiToken: getApiToken() })
    return { ...result, title: decodeTextEntities(result.title), artist: decodeTextEntities(result.artist) }
  },
  async getAppInfo() {
    if (Capacitor.isNativePlatform()) return NativePlayer.getAppInfo()
    return {
      versionName: import.meta.env.VITE_APP_VERSION ?? '1.0.0',
      versionCode: 0,
      lastUpdateTime: Date.now(),
    }
  },
  async cacheArtwork(url: string) {
    if (!Capacitor.isNativePlatform()) return { uri: url }
    return NativePlayer.cacheArtwork({ url })
  },
  async onStateChanged(listener: (state: PlayerState) => void) {
    if (!Capacitor.isNativePlatform()) return { remove: async () => undefined }
    return NativePlayer.addListener('stateChanged', (state) => {
      const normalized = { ...state, title: decodeTextEntities(state.title), artist: decodeTextEntities(state.artist) }
      if (nativeStateOrder.accept(normalized)) listener(normalized)
    })
  },
  async syncLibrary(items: LibraryItem[]) {
    if (!Capacitor.isNativePlatform()) return { count: items.length }
    const normalized = normalizedNativeLibrary(items)
    const task = nativeLibrarySyncQueue
      .catch(() => undefined)
      .then(async (): Promise<LibrarySyncResult> => {
        const syncId = `${Date.now()}-${Math.random().toString(36).slice(2)}`
        await NativePlayer.beginLibrarySync({ syncId })
        for (let offset = 0; offset < normalized.length; offset += NATIVE_LIBRARY_CHUNK_SIZE) {
          await NativePlayer.appendLibraryChunk({
            syncId,
            items: normalized.slice(offset, offset + NATIVE_LIBRARY_CHUNK_SIZE),
          })
        }
        const result = await NativePlayer.commitLibrarySync({
          syncId,
          expectedCount: normalized.length,
        })
        if (result.count !== normalized.length) {
          throw new Error(`Bibliothèque Android Auto incomplète : ${result.count}/${normalized.length}`)
        }
        return result
      })
    nativeLibrarySyncQueue = task.then(() => undefined, () => undefined)
    return task
  },
  async syncFavorites(ids: string[]) {
    if (!Capacitor.isNativePlatform()) return { count: ids.length }
    return NativePlayer.syncFavorites({ ids })
  },
  /**
   * Adresse et jeton du serveur pour les requêtes natives qu'aucun appel
   * plugin ne porte (lecture Media3 du flux protégé, téléchargements hors
   * ligne). Le jeton est relu à chaque appel : un jeton effacé part en
   * chaîne vide, ce qui efface aussi la copie native. Jamais loggé, jamais
   * dans une URL. Sur le web, aucun pont à configurer.
   */
  async configureApiAuth(apiUrl: string) {
    if (!Capacitor.isNativePlatform()) return { configured: false }
    return NativePlayer.configureApiAuth({ apiUrl, apiToken: getApiToken() })
  },
  /**
   * Reprise native à 0 horodatée, uniquement quand l'auditeur demande
   * explicitement « Depuis le début ». Jamais pour un chargement ordinaire,
   * un buffering ou une reprise : le natif ne peut pas les distinguer d'un
   * zéro délibéré.
   */
  async resetPlaybackResume(episodeId: string) {
    if (!Capacitor.isNativePlatform()) return { reset: false }
    return NativePlayer.resetPlaybackResume({ episodeId })
  },
  async syncResume(items: Array<{ id: string; episodeId: string; title: string; artist: string; url: string; artworkUrl: string; positionSeconds: number; durationSeconds: number; updatedAtMs: number; completed?: boolean }>, completedEpisodeIds: string[] = []) {
    if (!Capacitor.isNativePlatform()) return { count: items.length }
    return NativePlayer.syncResume({
      items: items.map((item) => ({ ...item, title: decodeTextEntities(item.title), artist: decodeTextEntities(item.artist) })),
      completedEpisodeIds,
    })
  },
  async getPlaybackResume() {
    if (!Capacitor.isNativePlatform()) return [] as NativeResumeRecord[]
    return (await NativePlayer.getPlaybackResume()).items
  },
  async getNativeHistory() {
    if (!Capacitor.isNativePlatform()) return { items: [] as NativeHistoryEntry[], maxRevision: 0 }
    return NativePlayer.getNativeHistory()
  },
  async ackNativeHistory(maxRevision: number) {
    if (!Capacitor.isNativePlatform()) return { removed: 0 }
    return NativePlayer.ackNativeHistory({ maxRevision })
  },
  async getCompletedEpisodeIds() {
    if (!Capacitor.isNativePlatform()) return [] as string[]
    const result = await NativePlayer.getCompletedEpisodeIds()
    return result.ids
  },
  async getFavorites() {
    if (!Capacitor.isNativePlatform()) return { ids: [] as string[], initialized: false }
    return NativePlayer.getFavorites()
  },
  async syncSubscriptions(items: Array<{ id: string; title: string; feedUrl: string }>) {
    if (!Capacitor.isNativePlatform()) return { count: items.length }
    return NativePlayer.syncSubscriptions({ items: items.map((item) => ({ ...item, title: decodeTextEntities(item.title) })) })
  },
  async getStorage() {
    if (!Capacitor.isNativePlatform()) {
      const estimate = await navigator.storage?.estimate()
      return { downloadedBytes: estimate?.usage ?? 0, availableBytes: Math.max(0, (estimate?.quota ?? 0) - (estimate?.usage ?? 0)), totalBytes: estimate?.quota ?? 0 }
    }
    return NativePlayer.getStorage()
  },
  async getPendingPlaybackTarget() {
    if (!Capacitor.isNativePlatform()) return { sourceId: '', episodeId: '' }
    return NativePlayer.getPendingPlaybackTarget()
  },
  async setQueue(items: Array<LoadOptions & { id: string }>, startIndex = 0, autoplay = false, startPositionSeconds = 0) {
    const safeItems = items.map((item) => secureLoadOptions(decodeCredits(item)))
    if (Capacitor.isNativePlatform()) {
      return orderedNativeState(NativePlayer.setQueue({ items: safeItems, startIndex, startPositionSeconds, autoplay }))
    }
    webQueue = safeItems
    webQueueIndex = Math.min(Math.max(0, startIndex), Math.max(0, items.length - 1))
    const item = webQueue[webQueueIndex]
    if (!item) return webState()
    await loadWebQueueItem(item, false)
    if (!item.startPositionSeconds && startPositionSeconds > 0) {
      webAudio.currentTime = startPositionSeconds
    }
    if (autoplay) await startWebPlayback()
    return webState()
  },
  async next() {
    if (Capacitor.isNativePlatform()) return orderedNativeState(NativePlayer.next())
    if (webQueueIndex < webQueue.length - 1) {
      webQueueIndex += 1
      await loadWebQueueItem(webQueue[webQueueIndex], true)
    }
    return webState()
  },
  async previous() {
    if (Capacitor.isNativePlatform()) return orderedNativeState(NativePlayer.previous())
    if (webQueueIndex > 0) {
      webQueueIndex -= 1
      await loadWebQueueItem(webQueue[webQueueIndex], true)
    }
    return webState()
  },
  async setRepeatMode(mode: 0 | 1 | 2) {
    webRepeatMode = mode
    if (Capacitor.isNativePlatform()) return orderedNativeState(NativePlayer.setRepeatMode({ mode }))
    return webState()
  },
  async download(id: string, url: string, title?: string, extractFrom?: string) {
    if (!Capacitor.isNativePlatform()) throw new Error('Les téléchargements durables nécessitent l’application Android')
    return NativePlayer.download({ id, url: secureMediaUrl(url), title: title === undefined ? undefined : decodeTextEntities(title), extractFrom })
  },
  async getDownload(id: string) {
    if (!Capacitor.isNativePlatform()) return { id, status: 'not_found' as const }
    return NativePlayer.getDownload({ id })
  },
  async listDownloads() {
    if (!Capacitor.isNativePlatform()) return { downloads: [] as DownloadState[] }
    return NativePlayer.listDownloads()
  },
  async removeDownload(id: string) {
    if (!Capacitor.isNativePlatform()) return { id, status: 'not_found' as const, removed: false }
    return NativePlayer.removeDownload({ id })
  },
  async downloadApk(url: string, versionName: string) {
    if (!Capacitor.isNativePlatform()) throw new Error('La mise à jour native nécessite l\'application Android')
    return NativePlayer.downloadApk({ url, versionName })
  },
  async getApkStatus(requestId: number) {
    if (!Capacitor.isNativePlatform()) return { status: 'not_found' as const, progress: 0 }
    return NativePlayer.getApkStatus({ requestId })
  },
  async installApk(path?: string, localUri?: string) {
    if (!Capacitor.isNativePlatform()) throw new Error('L\'installation native nécessite l\'application Android')
    return NativePlayer.installApk({ path, localUri })
  },
  async extractTracks(options: { episodeId: string; audioPath: string; tracks: Array<{ id: string; start: number; end: number }> }) {
    if (!Capacitor.isNativePlatform()) return { tracks: [] }
    return NativePlayer.extractTracks(options)
  },
  async openCastPicker() {
    if (!Capacitor.isNativePlatform()) throw new Error('Google Cast nécessite l’application Android')
    return NativePlayer.openCastPicker()
  },
  async discoverCastDevices() {
    if (!Capacitor.isNativePlatform()) return { devices: [] as CastDevice[] }
    return NativePlayer.discoverCastDevices()
  },
  async connectCastDevice(id: string) {
    if (!Capacitor.isNativePlatform()) throw new Error('Google Cast nécessite l’application Android')
    return NativePlayer.connectCastDevice({ id })
  },
  async disconnectCast() {
    if (!Capacitor.isNativePlatform()) return { ...webState(), connected: false }
    return orderedNativeState(NativePlayer.disconnectCast())
  },
  async cast(options: LoadOptions & {
    artworkUrl?: string
    contentType?: string
    live?: boolean
    positionSeconds?: number
    positionOffsetSeconds?: number
    endPositionSeconds?: number
  }) {
    if (!Capacitor.isNativePlatform()) throw new Error('Google Cast nécessite l’application Android')
    return NativePlayer.cast(secureLoadOptions(options))
  },
  async getCastState() {
    if (!Capacitor.isNativePlatform()) return { connected: false }
    return awaitCastState(() => NativePlayer.getCastState())
  },
  async setCastVolume(options: { volume: number }) {
    if (!Capacitor.isNativePlatform()) throw new Error('Google Cast nécessite l\'application Android')
    return NativePlayer.setCastVolume(options)
  },
  async getCastVolume() {
    if (!Capacitor.isNativePlatform()) throw new Error('Google Cast nécessite l\'application Android')
    return NativePlayer.getCastVolume()
  },
  async bosePlay(ip: string, url: string, title?: string, positionSeconds = 0) {
    if (!Capacitor.isNativePlatform()) throw new Error('Bose SoundTouch nécessite l’application Android')
    return NativePlayer.bosePlay({ ip, url: secureMediaUrl(url), title: title === undefined ? undefined : decodeTextEntities(title), positionSeconds })
  },
  async boseDiscover() {
    if (!Capacitor.isNativePlatform()) return { devices: [] as BoseDevice[] }
    return NativePlayer.boseDiscover()
  },
  async boseKey(ip: string, key: string) {
    if (!Capacitor.isNativePlatform()) throw new Error('Bose SoundTouch nécessite l’application Android')
    return NativePlayer.boseKey({ ip, key })
  },
  async boseSetVolume(ip: string, volume: number) {
    if (!Capacitor.isNativePlatform()) throw new Error('Bose SoundTouch nécessite l’application Android')
    return NativePlayer.boseSetVolume({ ip, volume })
  },
  async boseGetState(ip: string) {
    if (!Capacitor.isNativePlatform()) throw new Error('Bose SoundTouch nécessite l’application Android')
    const result = await NativePlayer.boseGetState({ ip })
    return { ...result, title: result.title === undefined ? undefined : decodeTextEntities(result.title) }
  },
  async fetchTracklist1001(url: string, address?: string) {
    if (!Capacitor.isNativePlatform()) throw new Error('La récupération 1001Tracklists directe nécessite Android')
    const result = await NativePlayer.fetchTracklist1001({ url, address })
    return { ...result, pageTitle: decodeTextEntities(result.pageTitle), tracks: result.tracks.map((track) => ({ ...track, artist: decodeTextEntities(track.artist), title: decodeTextEntities(track.title) })) }
  },
  async fetchPublishedTracklist(url: string) {
    if (!Capacitor.isNativePlatform()) throw new Error('La récupération des liens publiés nécessite Android')
    const result = await NativePlayer.fetchPublishedTracklist({ url })
    return { ...result, pageTitle: decodeTextEntities(result.pageTitle), tracks: result.tracks.map((track) => ({ ...track, artist: decodeTextEntities(track.artist), title: decodeTextEntities(track.title) })) }
  },
  async startWebTimestampWorker(apiUrl: string) {
    if (!Capacitor.isNativePlatform()) return { started: false }
    return NativePlayer.startWebTimestampWorker({ apiUrl, apiToken: getApiToken() })
  },
  async searchTracklists1001(query: string) {
    if (!Capacitor.isNativePlatform()) throw new Error('La recherche 1001Tracklists directe nécessite Android')
    const result = await NativePlayer.searchTracklists1001({ query })
    return { ...result, candidates: result.candidates.map((candidate) => ({ ...candidate, title: decodeTextEntities(candidate.title) })) }
  },
}
