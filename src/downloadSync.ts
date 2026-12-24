import type { OfflineEpisode } from './domain'

/**
 * Fusion de l'état des téléchargements natifs (listDownloads, source de
 * vérité) avec l'état React, plus le coordinateur qui sérialise les
 * rafraîchissements.
 *
 * Règles :
 * - `preparing` est un état actif comme les autres : un épisode en
 *   préparation est réconcilié dès que le natif le connaît, et une
 *   préparation restaurée du stockage que le natif ne connaît pas devient
 *   un échec relançable au lieu de rester bloquée à « Préparation… ».
 *   Seule exception : la demande encore en vol dans cette session
 *   (pendingIds), que le natif n'a pas forcément enregistrée.
 * - un `completed` confirmé (avec fichier local) ne régresse jamais sur la
 *   foi d'une liste : le fichier final fait foi, seule la suppression
 *   explicite par l'utilisateur retire l'entrée.
 * - `unknown` ne dit rien : on garde l'état courant.
 * - si rien ne change, le même tableau (et les mêmes objets) est renvoyé,
 *   pour ne déclencher ni re-rendu ni écriture disque.
 */

export type NativeDownloadState = {
  id: string
  status: 'queued' | 'downloading' | 'paused' | 'completed' | 'failed' | 'not_found' | 'unknown'
  bytesDownloaded?: number
  totalBytes?: number
  localUri?: string
}

/** Métadonnées catalogue permettant de restaurer un téléchargement natif inconnu de React. */
export type DownloadCatalogEntry = {
  id: string
  title: string
  artist: string
  remoteUrl: string
}

export function downloadIsActiveStatus(status: OfflineEpisode['status']): boolean {
  return status === 'preparing' || status === 'queued' || status === 'downloading' || status === 'paused'
}

function sameDownloadFields(item: OfflineEpisode, next: OfflineEpisode): boolean {
  return next.status === item.status
    && next.localUri === item.localUri
    && next.bytesDownloaded === item.bytesDownloaded
    && next.totalBytes === item.totalBytes
}

export function applyNativeDownloadState(
  item: OfflineEpisode,
  state: NativeDownloadState | undefined,
  pending = false,
): OfflineEpisode {
  if (state?.status === 'unknown') return item
  const confirmedCompleted = item.status === 'completed' && Boolean(item.localUri)
  if (!state || state.status === 'not_found') {
    // Absent de listDownloads : le natif ne connaît ni requête ni fichier.
    if (confirmedCompleted) return item
    if (pending) return item
    const next: OfflineEpisode = { ...item, status: 'failed', localUri: undefined, bytesDownloaded: 0, totalBytes: undefined }
    return sameDownloadFields(item, next) ? item : next
  }
  if (confirmedCompleted && state.status !== 'completed') return item
  const next: OfflineEpisode = {
    ...item,
    status: state.status,
    localUri: state.status === 'completed' ? state.localUri ?? item.localUri : undefined,
    bytesDownloaded: state.bytesDownloaded,
    totalBytes: state.totalBytes,
  }
  return sameDownloadFields(item, next) ? item : next
}

export function mergeNativeDownloads(
  current: OfflineEpisode[],
  states: NativeDownloadState[],
  catalogEntries: ReadonlyMap<string, DownloadCatalogEntry>,
  pendingIds: ReadonlySet<string> = new Set(),
  now = () => new Date().toISOString(),
): OfflineEpisode[] {
  const stateById = new Map(states.map((state) => [state.id, state]))
  let changed = false
  const next = current.map((item) => {
    const updated = applyNativeDownloadState(item, stateById.get(item.id), pendingIds.has(item.id))
    if (updated !== item) changed = true
    return updated
  })
  const knownIds = new Set(current.map((item) => item.id))
  for (const state of states) {
    if (knownIds.has(state.id) || state.status === 'not_found' || state.status === 'unknown') continue
    const entry = catalogEntries.get(state.id)
    // Sans épisode au catalogue on ne peut ni nommer ni relancer le fichier.
    if (!entry) continue
    knownIds.add(state.id)
    changed = true
    next.push({
      id: state.id,
      title: entry.title,
      artist: entry.artist,
      remoteUrl: entry.remoteUrl,
      localUri: state.status === 'completed' ? state.localUri : undefined,
      status: state.status,
      bytesDownloaded: state.bytesDownloaded,
      totalBytes: state.totalBytes,
      addedAt: now(),
    })
  }
  return changed ? next : current
}

/**
 * Signature de ce que la bibliothèque Android Auto voit des téléchargements :
 * uniquement les fichiers terminés et leur URI locale. La progression en
 * octets n'y figure pas, donc un téléchargement en cours ne reconstruit pas
 * les milliers d'entrées Auto toutes les 2 secondes ; une fin de
 * téléchargement ou une suppression, si.
 */
export function completedDownloadsSignature(items: OfflineEpisode[]): string {
  return items
    .filter((item) => item.status === 'completed' && item.localUri)
    .map((item) => `${item.id}\u0000${item.localUri}`)
    .sort()
    .join('\u0001')
}

/** Identité des téléchargements (sans les octets), pour la rétention du catalogue. */
export function offlineIdentitySignature(items: OfflineEpisode[]): string {
  return items.map((item) => `${item.id}\u0000${item.remoteUrl}`).sort().join('\u0001')
}

/**
 * Sérialise les rafraîchissements et les numérote. Un seul appel natif à la
 * fois ; si un rafraîchissement plus récent a été demandé pendant qu'un
 * appel était en vol, la réponse de l'ancien est jetée (elle peut décrire
 * un état déjà dépassé) et seul le plus récent relit le natif. Les demandes
 * intermédiaires en file sont coalescées. Une erreur n'empoisonne pas la
 * file : elle est renvoyée à l'appelant du rafraîchissement concerné.
 */
export function createDownloadRefresher<T>(
  fetchStates: () => Promise<T>,
  applyStates: (states: T) => void,
): () => Promise<boolean> {
  let generation = 0
  let chain: Promise<void> = Promise.resolve()
  return () => {
    const mine = ++generation
    const task = chain.then(async () => {
      if (mine !== generation) return false
      const states = await fetchStates()
      if (mine !== generation) return false
      applyStates(states)
      return true
    })
    chain = task.then(() => undefined, () => undefined)
    return task
  }
}

/**
 * Égalité de contenu sans tenir compte de l'ordre : les mêmes favoris rangés
 * autrement ne doivent pas créer un nouvel état ni réécrire le stockage natif.
 */
export function sameIdList(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) return false
  if (left.every((id, index) => id === right[index])) return true
  const sortedLeft = [...left].sort()
  const sortedRight = [...right].sort()
  return sortedLeft.every((id, index) => id === sortedRight[index])
}
