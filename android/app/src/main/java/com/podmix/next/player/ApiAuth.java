package com.podmix.next.player;

import java.net.HttpURLConnection;
import java.net.URI;
import java.util.Locale;

/**
 * Authentication header for the PodMix backend API.
 *
 * Frozen contract: when the server defines PODMIX_API_TOKEN, every API
 * call (except /health) must carry "Authorization: Bearer <token>",
 * including GET /v1/live-sets/stream. The token is supplied by the
 * frontend together with the API URL, is never hard-coded and must never
 * be logged. An absent or blank token sends no header at all, which keeps
 * a server without a token working unchanged.
 *
 * Playback and offline downloads fetch plenty of third-party URLs (RSS
 * enclosures, CDNs, extracted streams), so for those the header is only
 * ever produced for a URL of the configured API itself.
 */
final class ApiAuth {
    private ApiAuth() {
    }

    /** Header value, or null when there is no token to send. */
    static String bearerHeader(String apiToken) {
        if (apiToken == null) return null;
        String token = apiToken.trim();
        return token.isEmpty() ? null : "Bearer " + token;
    }

    static void apply(HttpURLConnection connection, String apiToken) {
        String header = bearerHeader(apiToken);
        if (header != null) {
            connection.setRequestProperty("Authorization", header);
        }
    }

    /**
     * Header for a URL that may or may not belong to the API: null unless
     * there is a token and the URL is on the configured API.
     */
    static String authorizationFor(String url, String apiUrl, String apiToken) {
        String header = bearerHeader(apiToken);
        return header == null || !isApiUrl(url, apiUrl) ? null : header;
    }

    /**
     * Same origin as the configured API (scheme, host and effective port),
     * and under its base path when it has one. Anything unparsable, any
     * other host, any downgrade to http and any URL carrying user info is
     * not the API, so it never receives the token.
     */
    static boolean isApiUrl(String url, String apiUrl) {
        URI target = parse(url);
        URI api = parse(apiUrl);
        if (target == null || api == null) return false;
        String scheme = target.getScheme().toLowerCase(Locale.ROOT);
        if (!scheme.equals(api.getScheme().toLowerCase(Locale.ROOT))
            || !target.getHost().equalsIgnoreCase(api.getHost())
            || effectivePort(target, scheme) != effectivePort(api, scheme)) {
            return false;
        }
        String basePath = api.getPath() == null ? "" : api.getPath().replaceAll("/+$", "");
        if (basePath.isEmpty()) return true;
        String path = target.getPath() == null ? "" : target.getPath();
        return path.equals(basePath) || path.startsWith(basePath + "/");
    }

    private static URI parse(String value) {
        if (value == null || value.isBlank()) return null;
        try {
            URI uri = new URI(value.trim());
            String scheme = uri.getScheme();
            if (scheme == null
                || !("https".equalsIgnoreCase(scheme) || "http".equalsIgnoreCase(scheme))
                || uri.getHost() == null
                || uri.getUserInfo() != null) {
                return null;
            }
            return uri;
        } catch (Exception error) {
            return null;
        }
    }

    private static int effectivePort(URI uri, String scheme) {
        return uri.getPort() >= 0 ? uri.getPort() : ("https".equals(scheme) ? 443 : 80);
    }
}
