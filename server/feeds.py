"""Import RSS/Atom minimal avec protections SSRF."""

from __future__ import annotations

import copy
import hashlib
import ipaddress
import socket
import threading
import xml.etree.ElementTree as ET
import zlib
from urllib.error import HTTPError
from urllib.parse import urlparse, urlunparse
from urllib.request import HTTPRedirectHandler, Request, build_opener

MAX_FEED_BYTES = 5_000_000
# Cache amont en mémoire, borné : validateurs (ETag / Last-Modified), empreinte
# du corps et résultat déjà parsé. Un refresh de tous les flux ne re-télécharge
# et ne re-parse que ce qui a changé ; rien n'est persisté, donc un redémarrage
# repart simplement d'un cache vide. Pas de catalogue incrémental serveur.
FEED_CACHE_MAX_ENTRIES = 32
_FEED_CACHE: dict[tuple[str, str, int], dict] = {}
_FEED_CACHE_LOCK = threading.Lock()

try:
    from .tracklist import align_tracklist, parse_tracklist
except ImportError:
    from tracklist import align_tracklist, parse_tracklist


def _text(node: ET.Element, names: tuple[str, ...]) -> str:
    for child in node.iter():
        if child.tag.split("}")[-1] in names and child.text:
            return child.text.strip()
    return ""


def _safe_url(value: str) -> str:
    parsed = urlparse(value)
    if parsed.scheme != "https" or not parsed.hostname or parsed.username or parsed.password:
        raise ValueError("Le flux doit utiliser une URL HTTPS publique")
    for result in socket.getaddrinfo(parsed.hostname, parsed.port or 443):
        if not ipaddress.ip_address(result[4][0]).is_global:
            raise ValueError("Adresse privée ou locale interdite")
    return value


class _SafeRedirects(HTTPRedirectHandler):
    def redirect_request(self, request, file_pointer, code, message, headers, new_url):
        return super().redirect_request(
            request, file_pointer, code, message, headers, _safe_url(new_url)
        )


def _cached_feed(key: tuple[str, str, int]) -> dict | None:
    with _FEED_CACHE_LOCK:
        entry = _FEED_CACHE.pop(key, None)
        if entry is not None:
            _FEED_CACHE[key] = entry  # le plus récemment utilisé en dernier
        return entry


def _store_feed(key: tuple[str, str, int], entry: dict) -> None:
    with _FEED_CACHE_LOCK:
        _FEED_CACHE.pop(key, None)
        _FEED_CACHE[key] = entry
        while len(_FEED_CACHE) > FEED_CACHE_MAX_ENTRIES:
            _FEED_CACHE.pop(next(iter(_FEED_CACHE)))


def import_feed(url: str, kind: str = "podcast", limit: int = 100) -> dict:
    if kind not in {"podcast", "show"}:
        raise ValueError("Type de flux invalide")
    safe_url = _safe_url(url)
    episode_limit = min(500, max(1, int(limit)))
    key = (safe_url, kind, episode_limit)
    cached = _cached_feed(key)
    headers = {"User-Agent": "Podmix/2.0", "Accept-Encoding": "gzip"}
    if cached:
        if cached.get("etag"):
            headers["If-None-Match"] = cached["etag"]
        if cached.get("lastModified"):
            headers["If-Modified-Since"] = cached["lastModified"]
    request = Request(safe_url, headers=headers)
    try:
        with build_opener(_SafeRedirects()).open(request, timeout=12) as response:
            payload = response.read(MAX_FEED_BYTES + 1)
            response_headers = getattr(response, "headers", None) or {}
            encoding = str(response_headers.get("Content-Encoding") or "").casefold()
            etag = response_headers.get("ETag")
            last_modified = response_headers.get("Last-Modified")
    except HTTPError as error:
        if error.code == 304 and cached:
            return copy.deepcopy(cached["feed"])
        raise
    if len(payload) > MAX_FEED_BYTES:
        raise ValueError("Flux trop volumineux")
    if encoding == "gzip":
        # Décompression bornée : un corps gzip piégé ne doit pas gonfler
        # au-delà de la limite déjà appliquée au flux en clair.
        payload = zlib.decompressobj(31).decompress(payload, MAX_FEED_BYTES + 1)
        if len(payload) > MAX_FEED_BYTES:
            raise ValueError("Flux trop volumineux")
    body_hash = hashlib.sha256(payload).hexdigest()
    if cached and cached.get("bodyHash") == body_hash:
        # L'amont n'a pas de validateurs (ou les ignore) mais le corps est
        # identique : garder le parsé, rafraîchir les validateurs reçus.
        _store_feed(key, {**cached, "etag": etag, "lastModified": last_modified})
        return copy.deepcopy(cached["feed"])
    feed = _parse_feed(payload, safe_url, kind, episode_limit)
    _store_feed(key, {
        "etag": etag, "lastModified": last_modified,
        "bodyHash": body_hash, "feed": copy.deepcopy(feed),
    })
    return feed


def _parse_feed(payload: bytes, safe_url: str, kind: str, episode_limit: int) -> dict:
    root = ET.fromstring(payload)
    channel = next((node for node in root.iter() if node.tag.split("}")[-1] in {"channel", "feed"}), root)
    image = ""
    for node in channel.iter():
        if node.tag.split("}")[-1] in {"image", "logo"}:
            image = node.attrib.get("href") or _text(node, ("url",)) or (node.text or "").strip()
            if image:
                break
    episodes = []
    for index, item in enumerate(node for node in channel.iter() if node.tag.split("}")[-1] in {"item", "entry"}):
        enclosure = next((child for child in item.iter() if child.tag.split("}")[-1] == "enclosure" and child.attrib.get("url")), None)
        audio_url = enclosure.attrib["url"] if enclosure is not None else ""
        if not audio_url:
            link = next((child for child in item.iter() if child.tag.split("}")[-1] == "link" and child.attrib.get("rel") == "enclosure"), None)
            audio_url = link.attrib.get("href", "") if link is not None else ""
        audio_url = _secure_known_audio_url(audio_url)
        description = _text(item, ("description", "summary", "content"))
        duration = _text(item, ("duration",))
        candidates = parse_tracklist(description, structured_only=True)
        has_rss_timestamps = any(candidate.get("providedTime") is not None for candidate in candidates)
        tracks = (
            align_tracklist(candidates, [], _duration_seconds(duration))
            if len(candidates) >= 2 and has_rss_timestamps
            else []
        )
        for track in tracks:
            track["evidence"] = ["Tracklist publiée dans la description RSS", *track.get("evidence", [])]
        episodes.append({
            "id": _text(item, ("guid", "id")) or f"{safe_url}#{index}",
            "title": _text(item, ("title",)) or f"Épisode {index + 1}",
            "description": description,
            "publishedAt": _text(item, ("pubDate", "published", "updated")),
            "duration": duration,
            "audioUrl": audio_url,
            "artworkUrl": image,
            "tracks": tracks,
        })
        if len(episodes) >= episode_limit:
            break
    return {
        "id": safe_url, "kind": kind,
        "title": _text(channel, ("title",)) or urlparse(safe_url).hostname,
        "description": _text(channel, ("description", "subtitle")),
        "artworkUrl": image, "feedUrl": safe_url, "episodes": episodes,
    }
def _secure_known_audio_url(value: str) -> str:
    parsed = urlparse(value)
    if parsed.scheme == "http" and parsed.hostname == "audio.thisisdistorted.com":
        return urlunparse(parsed._replace(scheme="https"))
    return value


def _duration_seconds(value: str) -> float | None:
    parts = value.strip().split(":")
    try:
        numbers = [int(part) for part in parts]
    except ValueError:
        return None
    if len(numbers) == 3:
        return float(numbers[0] * 3600 + numbers[1] * 60 + numbers[2])
    if len(numbers) == 2:
        return float(numbers[0] * 60 + numbers[1])
    if len(numbers) == 1 and numbers[0] > 0:
        return float(numbers[0])
    return None
