package com.podmix.next.player;

import android.content.Context;
import android.net.Uri;

import androidx.annotation.Nullable;
import androidx.annotation.OptIn;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.datasource.DataSource;
import androidx.media3.datasource.DataSpec;
import androidx.media3.datasource.DefaultHttpDataSource;
import androidx.media3.datasource.HttpDataSource;
import androidx.media3.datasource.TransferListener;

import java.io.IOException;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Map;

/**
 * HTTP data source for playback that authenticates PodMix API streams and
 * nothing else.
 *
 * The player fetches RSS enclosures, CDNs and extracted streams as well as
 * the protected GET /v1/live-sets/stream, so the decision is taken per
 * request, from the URI actually opened and the credentials stored at that
 * moment: a URL of the configured API gets the Bearer header, every other
 * URL is fetched exactly as before, with no header.
 *
 * Authenticated requests deliberately use a second factory without
 * cross-protocol redirects. With them enabled, DefaultHttpDataSource
 * follows redirects itself and re-applies every request property to each
 * hop, which would hand the token to whatever host a Location header names.
 * Left to HttpURLConnection, redirects keep Android's own behaviour, which
 * drops Authorization when the host changes, and a cross-protocol redirect
 * of the API is simply not followed. Ordinary streams keep the
 * cross-protocol redirects they rely on.
 */
@OptIn(markerClass = UnstableApi.class)
final class ApiHttpDataSourceFactory implements DataSource.Factory {
    private final Context context;
    private final DefaultHttpDataSource.Factory ordinaryFactory;
    private final DefaultHttpDataSource.Factory apiFactory;

    ApiHttpDataSourceFactory(
        Context context,
        DefaultHttpDataSource.Factory ordinaryFactory,
        DefaultHttpDataSource.Factory apiFactory
    ) {
        this.context = context.getApplicationContext();
        this.ordinaryFactory = ordinaryFactory;
        this.apiFactory = apiFactory;
    }

    @Override
    public DataSource createDataSource() {
        return new ApiHttpDataSource();
    }

    private final class ApiHttpDataSource implements DataSource {
        private final List<TransferListener> transferListeners = new ArrayList<>();
        @Nullable private HttpDataSource delegate;

        @Override
        public void addTransferListener(TransferListener transferListener) {
            transferListeners.add(transferListener);
            if (delegate != null) delegate.addTransferListener(transferListener);
        }

        @Override
        public long open(DataSpec dataSpec) throws IOException {
            String authorization = ApiCredentialStore.load(context)
                .authorizationFor(dataSpec.uri.toString());
            HttpDataSource source = authorization == null
                ? ordinaryFactory.createDataSource()
                : apiFactory.createDataSource();
            if (authorization != null) {
                source.setRequestProperty("Authorization", authorization);
            }
            for (TransferListener listener : transferListeners) {
                source.addTransferListener(listener);
            }
            delegate = source;
            return source.open(dataSpec);
        }

        @Override
        public int read(byte[] buffer, int offset, int length) throws IOException {
            if (delegate == null) throw new IOException("Source HTTP non ouverte");
            return delegate.read(buffer, offset, length);
        }

        @Nullable
        @Override
        public Uri getUri() {
            return delegate == null ? null : delegate.getUri();
        }

        @Override
        public Map<String, List<String>> getResponseHeaders() {
            return delegate == null ? Collections.emptyMap() : delegate.getResponseHeaders();
        }

        @Override
        public void close() throws IOException {
            // Must be callable after a failed open, and the source may be
            // opened again for a completely different URL afterwards.
            HttpDataSource source = delegate;
            delegate = null;
            if (source != null) source.close();
        }
    }
}
