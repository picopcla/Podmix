import type { ListeningSession } from './history'
import type { NativeHistoryEntry } from './nativePlayer'

/**
 * Fusion du journal d'écoute natif (service de lecture : Android Auto,
 * boutons Bluetooth, écran éteint) dans l'« Historique » de l'app.
 *
 * - une session déjà fusionnée (même clé native) est mise à jour, jamais
 *   dupliquée ;
 * - une session déjà créée par l'app ouverte (même épisode, même plage de
 *   temps, règle des 30 minutes de updateListeningSessions) n'est pas
 *   dupliquée : elle est seulement prolongée si le natif va plus loin ;
 * - les métadonnées viennent du catalogue quand l'épisode y est encore,
 *   sinon du journal natif ;
 * - tri du plus récent au plus ancien, plafond de 2 000 sessions comme
 *   l'historique existant.
 */

export type NativeHistoryEpisodeInfo = { title: string; artist: string; url: string; duration?: number }

const SESSION_GAP_MS = 30 * 60 * 1_000
const LISTENING_SESSIONS_LIMIT = 2_000

export const nativeSessionId = (key: string) => `native-${key}`

const time = (value: string) => {
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) ? parsed : 0
}

const finiteMs = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0

export function isNativeHistoryEntry(value: unknown): value is NativeHistoryEntry {
  if (!value || typeof value !== 'object') return false
  const entry = value as Partial<NativeHistoryEntry>
  return typeof entry.key === 'string' && entry.key.length > 0
    && typeof entry.episodeId === 'string' && entry.episodeId.length > 0
    && finiteMs(entry.updatedAt) > 0
}

export function mergeNativeHistory(
  sessions: ListeningSession[],
  entries: readonly unknown[],
  resolveEpisode?: (episodeId: string) => NativeHistoryEpisodeInfo | undefined,
): ListeningSession[] {
  const valid = entries
    .filter(isNativeHistoryEntry)
    .slice()
    .sort((left, right) => (finiteMs(left.startedAt) || left.updatedAt) - (finiteMs(right.startedAt) || right.updatedAt))
  if (!valid.length) return sessions
  let next = sessions.slice()
  let changed = false

  for (const entry of valid) {
    const startedMs = finiteMs(entry.startedAt) || entry.updatedAt
    const updatedMs = Math.max(startedMs, entry.updatedAt)
    const info = resolveEpisode?.(entry.episodeId)
    const position = finiteMs(entry.positionMs) / 1_000
    const duration = finiteMs(entry.durationMs) / 1_000 || info?.duration || 0
    const sessionId = nativeSessionId(entry.key)

    const ownIndex = next.findIndex((session) => session.sessionId === sessionId)
    if (ownIndex >= 0) {
      const own = next[ownIndex]
      if (updatedMs <= time(own.updatedAt)) continue
      next[ownIndex] = {
        ...own,
        position,
        ...(duration > 0 ? { duration } : {}),
        ...(entry.completed ? { completed: true } : {}),
        playedAt: new Date(updatedMs).toISOString(),
        updatedAt: new Date(updatedMs).toISOString(),
      }
      changed = true
      continue
    }

    // Session déjà écrite par l'app (WebView au premier plan) pour la même
    // écoute : même épisode et plages de temps qui se recouvrent à 30 min près.
    const appIndex = next.findIndex((session) => session.id === entry.episodeId
      && !session.sessionId.startsWith('native-')
      && startedMs <= time(session.updatedAt) + SESSION_GAP_MS
      && time(session.startedAt) <= updatedMs + SESSION_GAP_MS)
    if (appIndex >= 0) {
      const app = next[appIndex]
      if (updatedMs > time(app.updatedAt) + 1_000) {
        next[appIndex] = {
          ...app,
          position,
          ...(duration > 0 && !app.duration ? { duration } : {}),
          ...(entry.completed ? { completed: true } : {}),
          playedAt: new Date(updatedMs).toISOString(),
          updatedAt: new Date(updatedMs).toISOString(),
        }
        changed = true
      }
      continue
    }

    const title = info?.title || entry.title || 'Épisode'
    const url = info?.url || entry.url || ''
    const session: ListeningSession = {
      id: entry.episodeId,
      title,
      artist: info?.artist || entry.artist || '',
      url,
      position,
      ...(duration > 0 ? { duration } : {}),
      ...(entry.completed ? { completed: true } : { completed: false }),
      playedAt: new Date(updatedMs).toISOString(),
      sessionId,
      startedAt: new Date(startedMs).toISOString(),
      updatedAt: new Date(updatedMs).toISOString(),
    }
    next.push(session)
    changed = true
  }

  if (!changed) return sessions
  next = next
    .sort((left, right) => time(right.updatedAt) - time(left.updatedAt))
    .slice(0, LISTENING_SESSIONS_LIMIT)
  return next
}
