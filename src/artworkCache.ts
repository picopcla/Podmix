import { safeSetItem } from './safeStorage'

/**
 * Planification du cache des jaquettes de sources.
 *
 * Avant, chaque changement de catalogue redemandait au natif les jaquettes
 * de toutes les sources, toutes en parallèle, et un échec était redemandé à
 * chaque session. Ici on ne demande que ce qui manque vraiment (URL pas
 * encore résolue pour cette source, pas déjà en vol, pas en échec récent),
 * les échecs sont persistés avec un délai de réessai, et les demandes
 * concurrentes sont bornées.
 */

export const ARTWORK_FAILURES_KEY = 'podmix-artwork-failures-v1'
export const ARTWORK_FAILURE_TTL_MS = 24 * 60 * 60 * 1000
export const ARTWORK_CONCURRENCY = 4
const MAX_REMEMBERED_FAILURES = 500

export type ArtworkRequest = { sourceId: string; url: string }
export type ArtworkFailures = Record<string, number>

export function loadArtworkFailures(now = Date.now()): ArtworkFailures {
  try {
    const parsed = JSON.parse(localStorage.getItem(ARTWORK_FAILURES_KEY) ?? '{}') as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const failures: ArtworkFailures = {}
    for (const [url, failedAt] of Object.entries(parsed)) {
      if (typeof failedAt === 'number' && Number.isFinite(failedAt) && now - failedAt < ARTWORK_FAILURE_TTL_MS) {
        failures[url] = failedAt
      }
    }
    return failures
  } catch {
    return {}
  }
}

export function saveArtworkFailures(failures: ArtworkFailures): void {
  const entries = Object.entries(failures)
    .sort((left, right) => right[1] - left[1])
    .slice(0, MAX_REMEMBERED_FAILURES)
  safeSetItem(ARTWORK_FAILURES_KEY, JSON.stringify(Object.fromEntries(entries)))
}

/**
 * Jaquettes à demander : URL présente, différente de celle déjà résolue
 * pour la source, absente des demandes en vol et hors délai d'échec.
 * Deux sources partageant la même URL en échec sont toutes deux écartées.
 */
export function selectArtworkRequests(
  sources: ReadonlyArray<{ id: string; artworkUrl: string }>,
  resolvedUrlBySource: ReadonlyMap<string, string>,
  inFlight: ReadonlySet<string>,
  failures: ArtworkFailures,
  now = Date.now(),
): ArtworkRequest[] {
  const requests: ArtworkRequest[] = []
  for (const source of sources) {
    const url = source.artworkUrl
    if (!url || resolvedUrlBySource.get(source.id) === url) continue
    if (inFlight.has(artworkRequestKey(source.id, url))) continue
    const failedAt = failures[url]
    if (failedAt !== undefined && now - failedAt < ARTWORK_FAILURE_TTL_MS) continue
    requests.push({ sourceId: source.id, url })
  }
  return requests
}

export function artworkRequestKey(sourceId: string, url: string): string {
  return `${sourceId}\u0000${url}`
}

/** Exécute les tâches avec au plus `limit` en vol ; une tâche qui échoue n'arrête pas les autres. */
export async function runBounded<T>(
  items: readonly T[],
  limit: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  let index = 0
  const runners = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    while (index < items.length) {
      const item = items[index]
      index += 1
      try {
        await worker(item)
      } catch {
        // Le worker gère ses propres échecs ; la file continue.
      }
    }
  })
  await Promise.all(runners)
}
