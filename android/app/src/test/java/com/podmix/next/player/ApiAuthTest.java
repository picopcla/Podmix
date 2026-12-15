package com.podmix.next.player;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import java.net.HttpURLConnection;
import java.net.URL;

import org.junit.Test;

public class ApiAuthTest {
    @Test
    public void sendsABearerHeaderOnlyWhenATokenIsPresent() throws Exception {
        assertEquals("Bearer abc", ApiAuth.bearerHeader("abc"));
        assertEquals("Bearer abc", ApiAuth.bearerHeader("  abc  "));
        assertNull(ApiAuth.bearerHeader(null));
        assertNull(ApiAuth.bearerHeader(""));
        assertNull(ApiAuth.bearerHeader("   "));

        // Not connected: only the request properties are inspected.
        HttpURLConnection authenticated =
            (HttpURLConnection) new URL("https://example.com/v1/jobs").openConnection();
        ApiAuth.apply(authenticated, "abc");
        assertEquals("Bearer abc", authenticated.getRequestProperty("Authorization"));

        HttpURLConnection anonymous =
            (HttpURLConnection) new URL("https://example.com/v1/jobs").openConnection();
        ApiAuth.apply(anonymous, "");
        assertNull(anonymous.getRequestProperty("Authorization"));
    }

    @Test
    public void onlyTheConfiguredApiOriginReceivesTheToken() {
        String api = "https://api.example.com";
        assertEquals("Bearer abc", ApiAuth.authorizationFor(
            "https://api.example.com/v1/live-sets/stream?id=1", api, "abc"));
        // Default port and host case are the same origin.
        assertTrue(ApiAuth.isApiUrl("https://API.example.com:443/v1/jobs", api));
        // Third parties, look-alikes, downgrades and other ports are not.
        assertNull(ApiAuth.authorizationFor("https://cdn.example.com/a.mp3", api, "abc"));
        assertFalse(ApiAuth.isApiUrl("https://api.example.com.evil.com/v1/jobs", api));
        assertFalse(ApiAuth.isApiUrl("http://api.example.com/v1/jobs", api));
        assertFalse(ApiAuth.isApiUrl("https://api.example.com:8443/v1/jobs", api));
        assertFalse(ApiAuth.isApiUrl("https://user@api.example.com/v1/jobs", api));
        assertFalse(ApiAuth.isApiUrl("file:///data/a.mp3", api));
        assertFalse(ApiAuth.isApiUrl("not a url", api));
        assertNull(ApiAuth.authorizationFor("https://api.example.com/v1/jobs", api, ""));
        assertNull(ApiAuth.authorizationFor("https://api.example.com/v1/jobs", "", "abc"));
    }

    @Test
    public void anApiUnderABasePathDoesNotAuthenticateTheRestOfTheHost() {
        String api = "https://example.com/podmix/";
        assertTrue(ApiAuth.isApiUrl("https://example.com/podmix/v1/live-sets/stream", api));
        assertFalse(ApiAuth.isApiUrl("https://example.com/other/v1/live-sets/stream", api));
        assertFalse(ApiAuth.isApiUrl("https://example.com/podmix-other/v1/jobs", api));
    }
}
