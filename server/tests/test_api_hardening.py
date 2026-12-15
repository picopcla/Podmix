"""Auth par jeton, 304 RSS, gzip JSON, cache pochettes et jobs en lot.

Le seul jeton présent ici est un jeton de test factice et évident.
"""

from __future__ import annotations

import gzip
import http.client
import json
import os
import sys
import tempfile
import threading
import unittest
from http.server import ThreadingHTTPServer
from pathlib import Path
from unittest.mock import patch
from urllib.error import HTTPError

SERVER_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SERVER_DIR))

import catalog
import dev_server
import feeds

FAKE_TOKEN = "jeton-de-test-factice-pas-un-secret"


class QuietHandler(dev_server.Handler):
    def log_message(self, fmt, *args):  # noqa: D102 - silence dans les tests
        pass


class ApiHardeningTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.database_patch = patch.object(
            dev_server, "DATABASE", Path(self.directory.name, "podmix.sqlite3")
        )
        self.database_patch.start()
        dev_server.initialize()
        feeds._FEED_CACHE.clear()
        self.environment = patch.dict(os.environ, {}, clear=False)
        self.environment.start()
        for variable in ("PODMIX_API_TOKEN", "PODMIX_VERSION", "PODMIX_COMMIT"):
            os.environ.pop(variable, None)
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), QuietHandler)
        self.port = self.server.server_address[1]
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.environment.stop()
        feeds._FEED_CACHE.clear()
        self.database_patch.stop()
        self.directory.cleanup()

    def request(self, method, path, body=None, headers=None):
        connection = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
        payload = json.dumps(body).encode() if body is not None else None
        all_headers = {"Content-Type": "application/json", **(headers or {})}
        connection.request(method, path, body=payload, headers=all_headers)
        response = connection.getresponse()
        data = response.read()
        result = (response.status, dict(response.getheaders()), data)
        connection.close()
        return result

    def bearer(self, token=FAKE_TOKEN):
        return {"Authorization": f"Bearer {token}"}

    def insert_job(self, job_id, status="queued"):
        created = dev_server.now()
        with dev_server.connect() as database:
            database.execute(
                """
                INSERT INTO jobs (
                  id, episode_id, status, stage, progress, tracks_json, error,
                  operation, context_json, request_key, created_at, updated_at, duration
                ) VALUES (?, ?, ?, 'Test', 25, '[]', NULL, 'research', '{}', NULL, ?, ?, 600)
                """,
                (job_id, f"episode-{job_id}", status, created, created),
            )

    # --- Authentification -------------------------------------------------
    def test_without_token_variable_behaviour_is_unchanged(self):
        status, _headers, data = self.request("GET", "/health")
        self.assertEqual(200, status)
        self.assertFalse(json.loads(data)["authRequired"])
        # Route API sans jeton : pas de 401, l'erreur métier habituelle.
        status, _headers, _data = self.request("GET", "/v1/detection-jobs")
        self.assertEqual(400, status)

    def test_token_required_everywhere_except_documented_public_routes(self):
        os.environ["PODMIX_API_TOKEN"] = FAKE_TOKEN
        for method, path, body in (
            ("GET", "/v1/detection-jobs", None),
            ("GET", "/v1/web-timestamp-jobs/next", None),
            ("GET", "/v1/live-sets/stream?url=https%3A%2F%2Fexample.test%2Fx", None),
            ("GET", "/v1/detection-jobs/job-1/events", None),
            ("POST", "/v1/episode-analysis", {}),
            ("POST", "/v1/cast/sessions", {}),
            ("POST", "/v1/shares", {}),
            ("POST", "/v1/music-recognition", {}),
            ("POST", "/v1/catalog/rss", {}),
            ("DELETE", "/v1/detection-jobs/job-1", None),
        ):
            status, headers, data = self.request(method, path, body)
            self.assertEqual(401, status, f"{method} {path}")
            self.assertEqual("unauthorized", json.loads(data)["error"])
            self.assertIn("Bearer", headers.get("WWW-Authenticate", ""))

        status, _h, _d = self.request("GET", "/v1/detection-jobs", headers=self.bearer("mauvais-jeton-de-test"))
        self.assertEqual(401, status)
        status, _h, _d = self.request("GET", "/v1/detection-jobs", headers={"Authorization": FAKE_TOKEN})
        self.assertEqual(401, status)  # schéma Bearer obligatoire
        status, _h, _d = self.request("GET", "/v1/detection-jobs", headers=self.bearer())
        self.assertEqual(400, status)  # autorisé, puis erreur métier

        # Publiques documentées : santé, partage à jeton imprévisible,
        # relais cast à jeton imprévisible, pré-vol CORS.
        status, _h, data = self.request("GET", "/health")
        self.assertEqual(200, status)
        self.assertTrue(json.loads(data)["authRequired"])
        status, _h, _d = self.request("GET", "/s/" + "a" * 32)
        self.assertEqual(410, status)
        status, _h, data = self.request("GET", "/v1/cast/" + "0" * 32)
        self.assertEqual(404, status)
        self.assertEqual("cast_session_not_found", json.loads(data)["error"])
        status, _h, _d = self.request("OPTIONS", "/v1/catalog/rss")
        self.assertEqual(204, status)

    def test_health_exposes_only_environment_version(self):
        _s, _h, data = self.request("GET", "/health")
        self.assertNotIn("version", json.loads(data))
        os.environ["PODMIX_VERSION"] = "1.2.3-test"
        os.environ["PODMIX_COMMIT"] = "abc1234"
        _s, _h, data = self.request("GET", "/health")
        payload = json.loads(data)
        self.assertEqual("1.2.3-test", payload["version"])
        self.assertEqual("abc1234", payload["commit"])

    # --- RSS : ETag / 304 / gzip -------------------------------------------
    def big_feed(self):
        return {
            "id": "https://podcast.example/feed.xml", "kind": "podcast",
            "title": "Flux de test", "episodes": [
                {"id": str(index), "title": f"Épisode {index}", "description": "description répétée " * 40}
                for index in range(30)
            ],
        }

    def test_rss_etag_then_304_without_body(self):
        with patch.object(dev_server, "import_feed", return_value=self.big_feed()):
            status, headers, data = self.request(
                "POST", "/v1/catalog/rss", {"url": "https://podcast.example/feed.xml"}
            )
            self.assertEqual(201, status)
            etag = headers["ETag"]
            self.assertTrue(etag.startswith('"') and etag.endswith('"'))
            self.assertEqual("Flux de test", json.loads(data)["title"])

            status, headers, data = self.request(
                "POST", "/v1/catalog/rss", {"url": "https://podcast.example/feed.xml"},
                headers={"If-None-Match": etag},
            )
            self.assertEqual(304, status)
            self.assertEqual(b"", data)
            self.assertEqual(etag, headers["ETag"])

            status, _h, _d = self.request(
                "POST", "/v1/catalog/rss", {"url": "https://podcast.example/feed.xml"},
                headers={"If-None-Match": '"autre-contenu"'},
            )
            self.assertEqual(201, status)

    def test_json_gzip_only_when_accepted_and_worth_it(self):
        with patch.object(dev_server, "import_feed", return_value=self.big_feed()):
            _s, headers, data = self.request(
                "POST", "/v1/catalog/rss", {"url": "https://podcast.example/feed.xml"},
                headers={"Accept-Encoding": "gzip"},
            )
            self.assertEqual("gzip", headers.get("Content-Encoding"))
            self.assertEqual("Flux de test", json.loads(gzip.decompress(data))["title"])
            self.assertLess(len(data), len(gzip.decompress(data)))

            _s, headers, _d = self.request(
                "POST", "/v1/catalog/rss", {"url": "https://podcast.example/feed.xml"},
                headers={"Accept-Encoding": "gzip;q=0"},
            )
            self.assertNotIn("Content-Encoding", headers)
        _s, headers, _d = self.request("GET", "/health", headers={"Accept-Encoding": "gzip"})
        self.assertNotIn("Content-Encoding", headers)  # trop petit

    def test_upstream_feed_cache_validators_and_body_hash(self):
        xml = (
            b'<?xml version="1.0"?><rss><channel><title>Cache</title>'
            b"<item><guid>1</guid><title>Un</title></item></channel></rss>"
        )

        class FakeResponse:
            def __init__(self, headers):
                self.headers = headers

            def __enter__(self):
                return self

            def __exit__(self, *_args):
                return False

            def read(self, _limit):
                return xml

        requests = []
        responses = [
            FakeResponse({"ETag": '"amont-1"', "Last-Modified": "Tue, 15 Dec 2026 00:00:00 GMT"}),
            HTTPError("https://podcast.example/feed.xml", 304, "Not Modified", None, None),
            FakeResponse({}),  # même corps, sans validateurs
        ]

        def fake_open(request, timeout=12):
            requests.append(request)
            outcome = responses.pop(0)
            if isinstance(outcome, Exception):
                raise outcome
            return outcome

        with (
            patch("feeds.socket.getaddrinfo", return_value=[(None, None, None, None, ("93.184.216.34", 443))]),
            patch("feeds.build_opener") as opener,
            patch("feeds._parse_feed", wraps=feeds._parse_feed) as parse,
        ):
            opener.return_value.open.side_effect = fake_open
            first = feeds.import_feed("https://podcast.example/feed.xml")
            second = feeds.import_feed("https://podcast.example/feed.xml")  # 304 amont
            third = feeds.import_feed("https://podcast.example/feed.xml")  # empreinte identique
        self.assertEqual(first, second)
        self.assertEqual(first, third)
        self.assertEqual('"amont-1"', requests[1].get_header("If-none-match"))
        self.assertEqual("Tue, 15 Dec 2026 00:00:00 GMT", requests[1].get_header("If-modified-since"))
        self.assertEqual("gzip", requests[0].get_header("Accept-encoding"))
        parse.assert_called_once()  # jamais re-parsé quand rien n'a changé

    # --- Pochettes ----------------------------------------------------------
    def test_deezer_artwork_is_bounded_not_xl(self):
        payload = {"data": [{
            "link": "https://www.deezer.com/track/1", "title": "Titre Exact",
            "artist": {"name": "Artiste Exact"}, "id": 1,
            "album": {
                "cover_xl": "https://cdn.example/xl.jpg",
                "cover_big": "https://cdn.example/big.jpg",
                "cover_medium": "https://cdn.example/medium.jpg",
            },
        }]}
        with patch.object(catalog, "_get_json", return_value=payload):
            result = catalog.search_deezer("Artiste Exact", "Titre Exact")
        self.assertEqual("https://cdn.example/medium.jpg", result["artworkUrl"])

    def test_artwork_cache_and_negative_ttl(self):
        match = {"url": "https://www.deezer.com/track/1", "artworkUrl": "https://cdn.example/medium.jpg"}
        with patch.object(dev_server, "search_deezer", return_value=match) as search:
            self.assertEqual(match["artworkUrl"], dev_server.resolve_catalog_artwork("A", "T"))
            self.assertEqual(match["artworkUrl"], dev_server.resolve_catalog_artwork("A", "T"))
        search.assert_called_once()

        with patch.object(dev_server, "search_deezer", return_value=None) as search:
            self.assertIsNone(dev_server.resolve_catalog_artwork("Inconnu", "Rien"))
            self.assertIsNone(dev_server.resolve_catalog_artwork("Inconnu", "Rien"))
        search.assert_called_once()  # échec mémorisé, pas de re-cherche

        # TTL expiré : on retente.
        with dev_server.connect() as database:
            row = database.execute(
                "SELECT response_json, deezer_url FROM catalog_cache WHERE cache_key = 'inconnu::rien'"
            ).fetchone()
            self.assertIsNone(row["deezer_url"])  # pas figé à vide pour les liens
            payload = json.loads(row["response_json"])
            payload["_artworkNegativeUntil"] = 0
            database.execute(
                "UPDATE catalog_cache SET response_json = ? WHERE cache_key = 'inconnu::rien'",
                (json.dumps(payload),),
            )
        with patch.object(dev_server, "search_deezer", side_effect=OSError("réseau")) as search:
            self.assertIsNone(dev_server.resolve_catalog_artwork("Inconnu", "Rien"))
            self.assertIsNone(dev_server.resolve_catalog_artwork("Inconnu", "Rien"))
        search.assert_called_once()  # erreur réseau aussi en cache négatif borné

    # --- Jobs ---------------------------------------------------------------
    def test_job_statuses_in_one_call(self):
        self.insert_job("job-1")
        self.insert_job("job-2", status="completed")
        status, _h, data = self.request(
            "POST", "/v1/detection-jobs/statuses", {"ids": ["job-2", "inconnu", "job-1", "job-2"]}
        )
        self.assertEqual(200, status)
        self.assertEqual(["job-2", "job-1"], [item["id"] for item in json.loads(data)["items"]])
        status, _h, _d = self.request(
            "POST", "/v1/detection-jobs/statuses", {"ids": [str(i) for i in range(101)]}
        )
        self.assertEqual(400, status)

    def test_sse_terminal_job_still_streams_one_event(self):
        self.insert_job("job-fini", status="completed")
        status, headers, data = self.request("GET", "/v1/detection-jobs/job-fini/events")
        self.assertEqual(200, status)
        self.assertEqual("text/event-stream", headers.get("Content-Type"))
        self.assertNotIn("Content-Encoding", headers)  # jamais de gzip sur le SSE
        self.assertIn(b"event: job.updated", data)

    def test_youtube_timestamp_fallback_from_vm_is_integrated(self):
        job = {"tracks": [{"artist": "A", "title": "Un"}, {"artist": "B", "title": "Deux"}], "duration": 600}
        context = {"title": "Épisode", "webQueue": True}
        candidates = [{"artist": "A", "title": "Un", "providedTime": 0},
                      {"artist": "B", "title": "Deux", "providedTime": 300}]
        with (
            patch.object(dev_server, "search_episode_tracklist_candidates", return_value=[
                {"url": "https://1001tracklists.com/x", "domain": "1001tracklists.com"},
                {"url": "https://www.youtube.com/watch?v=abc", "domain": "youtube.com"},
            ]),
            patch.object(dev_server, "discover_tracklist", return_value={
                "sourceUrl": "https://www.youtube.com/watch?v=abc", "candidates": candidates,
            }) as discover,
            patch.object(dev_server, "_authoritative_external_candidates", return_value=True),
        ):
            result = dev_server.youtube_timestamp_fallback(job, context)
        discover.assert_called_once_with("https://www.youtube.com/watch?v=abc")
        self.assertEqual(candidates, result["candidates"])


if __name__ == "__main__":
    unittest.main()
