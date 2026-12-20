/** Formatage des durées audio, partagé par le lecteur et les listes. */

export function formatTime(seconds: number) {
  const safe = Number.isFinite(seconds) ? Math.max(0, seconds) : 0
  const hours = Math.floor(safe / 3600)
  const minutes = Math.floor((safe % 3600) / 60)
  const secs = Math.floor(safe % 60)
  return hours > 0 ? `${hours}:${minutes.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}` : `${minutes}:${secs.toString().padStart(2, '0')}`
}

/**
 * Libellé d'affichage d'une durée d'épisode stockée dans le catalogue.
 * Le RSS (voir rss.ts) stocke les durées en secondes brutes ("3540"),
 * tandis que d'autres sources les stockent déjà formatées ("59:00",
 * "1:56:09"). Les secondes brutes sont converties, les durées déjà
 * formatées sont affichées telles quelles, et une durée vide ou
 * inconnue reste vide.
 */
export function formatDurationLabel(value: string): string {
  const raw = value.trim()
  if (!raw) return ''
  if (/^\d+$/.test(raw)) return formatTime(Number(raw))
  return raw
}
