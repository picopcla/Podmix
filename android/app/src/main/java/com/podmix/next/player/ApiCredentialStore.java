package com.podmix.next.player;

import android.content.Context;
import android.content.SharedPreferences;

/**
 * The configured PodMix API URL and its token, kept in private preferences.
 *
 * Playback (Media3) and the offline download worker run long after, and
 * often without, the WebView that knows the configuration: an episode
 * started from Android Auto, or a download retried by WorkManager, has no
 * plugin call to carry the token. The frontend therefore hands it over once
 * through the plugin method {@code configureApiAuth} (the calls that already
 * carry an apiUrl and a token refresh it too) and the native side reads it
 * at request time, so a changed token applies without restarting anything.
 *
 * The token is never logged and is only ever sent to the API origin stored
 * next to it, see {@link ApiAuth#authorizationFor}.
 */
final class ApiCredentialStore {
    private static final String PREFERENCES = "podmix-api-auth";
    private static final String KEY_API_URL = "apiUrl";
    private static final String KEY_API_TOKEN = "apiToken";

    private ApiCredentialStore() {
    }

    static final class Credentials {
        final String apiUrl;
        final String apiToken;

        Credentials(String apiUrl, String apiToken) {
            this.apiUrl = apiUrl;
            this.apiToken = apiToken;
        }

        /** Authorization header for this URL, or null when it must not have one. */
        String authorizationFor(String url) {
            return ApiAuth.authorizationFor(url, apiUrl, apiToken);
        }
    }

    static Credentials load(Context context) {
        SharedPreferences preferences =
            context.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE);
        String apiUrl = preferences.getString(KEY_API_URL, "");
        String apiToken = preferences.getString(KEY_API_TOKEN, "");
        return new Credentials(apiUrl == null ? "" : apiUrl, apiToken == null ? "" : apiToken);
    }

    /** Stores the pair as given; an empty token clears the stored one. */
    static void save(Context context, String apiUrl, String apiToken) {
        context.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE)
            .edit()
            .putString(KEY_API_URL, apiUrl == null ? "" : apiUrl.trim().replaceAll("/+$", ""))
            .putString(KEY_API_TOKEN, apiToken == null ? "" : apiToken.trim())
            .apply();
    }

    /**
     * Refresh from a call that carries an API URL and a token. A call
     * without a token leaves the stored pair alone: it may simply be an
     * older frontend, and {@code configureApiAuth} is the call that clears.
     */
    static void rememberIfTokenPresent(Context context, String apiUrl, String apiToken) {
        if (apiToken == null || apiToken.isBlank() || apiUrl == null || apiUrl.isBlank()) return;
        save(context, apiUrl, apiToken);
    }
}
