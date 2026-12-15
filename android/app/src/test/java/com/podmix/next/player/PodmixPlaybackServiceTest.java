package com.podmix.next.player;

import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

import androidx.media3.common.C;
import androidx.media3.common.Player;

import org.junit.Test;

public class PodmixPlaybackServiceTest {
    @Test
    public void recoversOnlyARequestedPlaybackThatIsBufferingLongEnough() {
        assertTrue(PodmixPlaybackService.shouldRecoverPlayback(
            true, Player.STATE_BUFFERING, Player.PLAYBACK_SUPPRESSION_REASON_NONE, 35_000));
        assertFalse(PodmixPlaybackService.shouldRecoverPlayback(
            true, Player.STATE_BUFFERING, Player.PLAYBACK_SUPPRESSION_REASON_NONE, 34_999));
        assertFalse(PodmixPlaybackService.shouldRecoverPlayback(
            false, Player.STATE_BUFFERING, Player.PLAYBACK_SUPPRESSION_REASON_NONE, 30_000));
        assertFalse(PodmixPlaybackService.shouldRecoverPlayback(
            true, Player.STATE_READY, Player.PLAYBACK_SUPPRESSION_REASON_NONE, 30_000));
        assertFalse(PodmixPlaybackService.shouldRecoverPlayback(
            true, Player.STATE_BUFFERING, Player.PLAYBACK_SUPPRESSION_REASON_TRANSIENT_AUDIO_FOCUS_LOSS, 30_000));
    }

    @Test
    public void castPositionKeepsAbsoluteEpisodeTimeForContinuousEpisodes() {
        assertEquals(95_000, PodmixPlayerPlugin.localPositionForCastAbsolute(true, 95_000, 60_000));
        assertEquals(35_000, PodmixPlayerPlugin.localPositionForCastAbsolute(false, 95_000, 60_000));
        assertEquals(0, PodmixPlayerPlugin.localPositionForCastAbsolute(false, 10_000, 60_000));
    }

    @Test
    public void loopsOnlyTheRequestedContinuousTrackAtItsEnd() {
        assertTrue(PodmixPlaybackService.shouldLoopContinuousTrack(
            Player.REPEAT_MODE_ONE, true, 60_000, 90_000, 90_000));
        assertFalse(PodmixPlaybackService.shouldLoopContinuousTrack(
            Player.REPEAT_MODE_OFF, true, 60_000, 90_000, 90_000));
        assertFalse(PodmixPlaybackService.shouldLoopContinuousTrack(
            Player.REPEAT_MODE_ONE, false, 60_000, 90_000, 90_000));
        assertFalse(PodmixPlaybackService.shouldLoopContinuousTrack(
            Player.REPEAT_MODE_ONE, true, 60_000, 90_000, 89_999));
    }

    @Test
    public void onlyAnEstablishedLiveRadioIsReloadedWhenPlaybackResumes() {
        assertTrue(PodmixPlaybackService.shouldRestartLiveOnPlay(
            true, false, Player.STATE_READY));
        assertTrue(PodmixPlaybackService.shouldRestartLiveOnPlay(
            true, false, Player.STATE_IDLE));
        assertTrue(PodmixPlaybackService.shouldRestartLiveOnPlay(
            true, false, Player.STATE_ENDED));
        assertFalse(PodmixPlaybackService.shouldRestartLiveOnPlay(
            true, false, Player.STATE_BUFFERING));
        assertFalse(PodmixPlaybackService.shouldRestartLiveOnPlay(
            true, true, Player.STATE_READY));
        assertFalse(PodmixPlaybackService.shouldRestartLiveOnPlay(
            false, false, Player.STATE_READY));
    }

    @Test
    public void aBufferingStartNeverOverwritesAResumePosition() {
        assertFalse(PodmixPlaybackService.shouldSaveNativeResumePosition(0));
        assertFalse(PodmixPlaybackService.shouldSaveNativeResumePosition(4_999));
        assertTrue(PodmixPlaybackService.shouldSaveNativeResumePosition(5_000));
    }

    @Test
    public void anExplicitDatedZeroBeatsTheOlderResumePosition() {
        // resetNativeResume writes position 0 with a fresh timestamp, so
        // pausing within five seconds of "from the beginning" cannot
        // resurrect the WebView position from before it.
        assertEquals(C.TIME_UNSET, PodmixPlaybackService.chooseResumePosition(
            0, 2_000, false, 600_000, 1_000, false));
        // Listening again past five seconds saves a real position as usual.
        assertEquals(30_000, PodmixPlaybackService.chooseResumePosition(
            30_000, 3_000, false, 600_000, 1_000, false));
        // Without an explicit reset the older native position still loses
        // to a newer WebView one.
        assertEquals(600_000, PodmixPlaybackService.chooseResumePosition(
            0, 1_000, false, 600_000, 2_000, false));
    }

    @Test
    public void theLibraryIdentityIsItsSignatureWhenOneWasCommitted() {
        assertEquals("signature:abc", PodmixPlaybackService.libraryKey("abc", 42));
        // Re-committing the same library keeps the identity, so nothing is
        // parsed again even if a version moved.
        assertEquals(
            PodmixPlaybackService.libraryKey("abc", 42),
            PodmixPlaybackService.libraryKey("abc", 43));
        assertEquals("version:42", PodmixPlaybackService.libraryKey("", 42));
        assertEquals("version:42", PodmixPlaybackService.libraryKey(null, 42));
    }

    @Test
    public void decodesCompleteNestedEntitiesWithoutParsingTextAsMarkup() {
        assertEquals(
            "Mark Sherry, BiXX & Sue McLaren",
            PodmixPlaybackService.decodeHtmlEntities("Mark Sherry, BiXX &amp;amp; Sue McLaren")
        );
        assertEquals(
            "Kyros & KRPDS & Friends",
            PodmixPlaybackService.decodeHtmlEntities("Kyros &#38; KRPDS &#x26; Friends")
        );
        assertEquals(
            "<b>littéral</b>",
            PodmixPlaybackService.decodeHtmlEntities("<b>littéral</b>")
        );
        assertEquals(
            "Rock &amp sans point-virgule",
            PodmixPlaybackService.decodeHtmlEntities("Rock &amp sans point-virgule")
        );
        assertEquals(
            "&amp;",
            PodmixPlaybackService.decodeHtmlEntities("&amp;amp;amp;amp;amp;")
        );
    }

}
