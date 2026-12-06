export type ResumePoint = { position: number; duration?: number; at: number; completed?: boolean }

export function selectPlaybackResume(points: Array<ResumePoint | undefined>, durationHint = 0) {
  let latest: ResumePoint | undefined
  for (const point of points) {
    if (!point || !Number.isFinite(point.at) || !Number.isFinite(point.position) || point.position < 0) continue
    // A verified newer backward seek wins; end wins a timestamp tie.
    if (!latest || point.at > latest.at || (point.at === latest.at && point.completed)) latest = point
  }
  const position = latest?.position ?? 0
  const duration = latest?.duration && latest.duration > 0 ? latest.duration : durationHint
  const completed = Boolean(latest?.completed || (duration > 0 && position >= duration * 0.98))
  return {
    completed,
    at: latest?.at ?? 0,
    position: completed ? 0 : position,
    duration,
  }
}

export function barePlaybackEpisodeId(mediaId: string) {
  let episodeId = mediaId
  for (let i = 0; i < 4; i++) {
    const next = episodeId.replace(/^(?:resume::|episode-resume::|episode-start::|episode::)/, '')
    if (episodeId === next) break
    episodeId = next
  }
  return episodeId
}

export function trackIndexAtPosition(tracks: ReadonlyArray<{ time: number }>, seconds: number) {
  return tracks.reduce((index, item, candidate) => seconds >= item.time ? candidate : index, 0)
}

// Keep the Web player and Android Media3 on the same contract. HTML's
// HAVE_ENOUGH_DATA is numerically 4, but is not Media3's STATE_ENDED.
export function webPlaybackState(readyState: number, ended: boolean, hasSource: boolean, hasError: boolean) {
  if (!hasSource || hasError) return 1
  if (ended) return 4
  return readyState >= 2 ? 3 : 2
}

export function canPersistResumeProgress(position: number, playbackState: number, confirmed = false, error?: string) {
  if (error || !Number.isFinite(position) || position < 0) return false
  if (playbackState === 4) return true
  return playbackState === 3 && (confirmed || position >= 5)
}
