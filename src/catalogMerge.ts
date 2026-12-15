import { normalizeCatalogSourceText } from './text'
import type { CatalogSource, Episode, Track } from './domain'

/**
 * Une tracklist analysée ou enrichie localement vaut plus que les repères
 * bruts qu'un flux RSS republie : timestamps vérifiés (1001TL, YouTube,
 * audio, manuel), analyse attachée, ou enrichissements par morceau
 * (pochette, liens Deezer/Spotify/YouTube, validation catalogue).
 * Des tracks RSS nues, elles, restent remplaçables par le flux frais.
 */
export function tracksAreAnalyzedOrEnriched(episode: Episode): boolean {
  const tracks = episode.tracks ?? []
  if (!tracks.length) return false
  if (episode.analysis) return true
  return tracks.some((track: Track) => (
    track.source === 'manual'
    || (track.timestampSource !== undefined && track.timestampSource !== 'rss' && track.timestampSource !== 'provisional')
    || track.timestampStatus === 'verified'
    || track.timestampStatus === 'manual'
    || track.verified === true
    || track.catalogValidated === true
    || Boolean(track.mbid || track.artworkUrl || track.spotifyUrl || track.deezerUrl || track.youtubeUrl)
    // `evidence` seul ne protège pas : les repères provisoires estimés en
    // portent aussi, et des timestamps RSS fournis valent mieux.
  ))
}

export function mergeEpisode(previous: Episode | undefined, fresh: Episode): Episode {
  if (!previous) return fresh
  // Le RSS frais écrasait les tracks analysées/enrichies dès qu'il en
  // contenait : on garde la tracklist locale entière (enrichissements
  // compris) et l'analyse qui va avec. Le reste des champs du flux
  // (titre, description, durée, jaquette) continue de se mettre à jour.
  const keepPreviousTracks = tracksAreAnalyzedOrEnriched(previous) || !fresh.tracks?.length
  return {
    ...previous,
    ...fresh,
    audioUrl: fresh.audioUrl || previous.audioUrl,
    sourceUrl: fresh.sourceUrl || previous.sourceUrl,
    webTracklistUrl: fresh.webTracklistUrl || previous.webTracklistUrl,
    liveSetTracklistUrl: previous.liveSetTracklistUrl || fresh.liveSetTracklistUrl,
    liveSetTracklistOrigin: previous.liveSetTracklistOrigin || fresh.liveSetTracklistOrigin,
    tracks: keepPreviousTracks ? previous.tracks : fresh.tracks,
    analysis: keepPreviousTracks
      ? previous.analysis ?? fresh.analysis
      : fresh.analysis ?? previous.analysis,
  }
}

function sameText(left: string | undefined, right: string | undefined) {
  return Boolean(left && right && left.trim().toLocaleLowerCase('fr') === right.trim().toLocaleLowerCase('fr'))
}

function matchingPreviousEpisode(previousEpisodes: Episode[], fresh: Episode): Episode | undefined {
  const sameId = previousEpisodes.filter((episode) => episode.id === fresh.id)
  // A formerly truncated RSS ID can belong to many episodes. In that case
  // match stable feed fields instead of transferring one episode's metadata
  // (tracks, timestamps, progress) to every other episode.
  if (sameId.length === 1) return sameId[0]
  return previousEpisodes.find((episode) => Boolean(episode.audioUrl) && episode.audioUrl === fresh.audioUrl)
    ?? previousEpisodes.find((episode) => sameText(episode.title, fresh.title) && sameText(episode.publishedAt, fresh.publishedAt))
}

/** Épisodes réellement entrés depuis la dernière lecture du flux. */
export function newEpisodesFromFeed(previous: CatalogSource, fresh: CatalogSource): Episode[] {
  return fresh.episodes.filter((episode) => !matchingPreviousEpisode(previous.episodes, episode))
}

export function mergeCatalogSource(previous: CatalogSource, fresh: CatalogSource): CatalogSource {
  return normalizeCatalogSourceText({
    ...previous,
    ...fresh,
    id: previous.id,
    episodes: fresh.episodes.map((episode) => mergeEpisode(matchingPreviousEpisode(previous.episodes, episode), episode)),
  })
}
