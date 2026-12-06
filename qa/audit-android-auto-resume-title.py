"""Run actual Android Auto track lookup code against an isolated Java fixture."""
from pathlib import Path
import subprocess
import tempfile

root = Path(__file__).resolve().parents[1]
src = (root / "android/app/src/main/java/com/podmix/next/player/PodmixPlaybackService.java").read_text()
def snippet(start, end):
    return src[src.index(start):src.index(end, src.index(start))].replace("@Nullable", "")
logic = (
    snippet("    static String plainEpisodeId(", "    private String durableEpisodeId(")
    + snippet("    static long chooseResumePosition(", "    private long getResumePosition(")
    + snippet("    private LibraryEntry episodeContainerFor(", "    private List<MediaItem> pagedItems")
    + snippet("    private TrackPresentation currentTrackPresentation()", "    private void refreshTrackPresentation()")
)
assert 'entry.put("id", RESUME_PREFIX + episodeId)' in src
assert '.setMediaId(entry.optString("id", RESUME_PREFIX + lastId))' in src
with tempfile.TemporaryDirectory(prefix="podmix-resume-title-") as tmp:
    test = Path(tmp) / "Audit.java"
    test.write_text("""import java.util.*;
class Audit {
 static class C { static final long TIME_UNSET=-9223372036854775807L; }
 static final String RESUME_PREFIX="resume::", EPISODE_RESUME_PREFIX="episode-resume::", EPISODE_START_PREFIX="episode-start::";
 record MediaMetadata(Boolean isBrowsable){}
 record Clip(long startPositionMs){}
 static class MediaItem {
  String mediaId; MediaMetadata mediaMetadata; Clip clippingConfiguration;
  MediaItem(String id, boolean browsable, long start) {
   mediaId=id; mediaMetadata=new MediaMetadata(browsable); clippingConfiguration=new Clip(start);
  }
 }
 record TrackPresentation(MediaItem item,String favoriteId){}
 static class LibraryEntry {
  MediaItem item; String favoriteId;
  LibraryEntry(MediaItem i,String f){item=i;favoriteId=f;}
 }
 static class Player {MediaItem item; long pos; MediaItem getCurrentMediaItem(){return item;} long getCurrentPosition(){return pos;}}
 final Player player=new Player();
 final Map<String,LibraryEntry> cachedEntriesByMediaId=new HashMap<>();
 final Map<String,List<LibraryEntry>> cachedTracksByEpisodeId=new HashMap<>();
 List<LibraryEntry> libraryEntries(){return List.copyOf(cachedEntriesByMediaId.values());}
""" + logic + """
 void expectTrack(String id,long time,String expect){
  player.item=new MediaItem(id,false,0); player.pos=time;
  var p=currentTrackPresentation();
  String actual=p==null?null:p.item().mediaId;
  if(!Objects.equals(expect,actual))throw new AssertionError(id+" at "+time+" expected "+expect+" got "+actual);
 }
 public static void main(String[] args) {
  Audit q=new Audit();
  var episode=new MediaItem("episode::audit-id",true,0);
  q.cachedEntriesByMediaId.put(episode.mediaId,new LibraryEntry(episode,""));
  var first=new LibraryEntry(new MediaItem("track1",false,0),"favorite1");
  var second=new LibraryEntry(new MediaItem("track2",false,30000),"favorite2");
  q.cachedTracksByEpisodeId.put(episode.mediaId,List.of(first,second));
  q.cachedEntriesByMediaId.put("track2",second);
  q.expectTrack("episode::audit-id",40000,"track2");
  q.expectTrack("audit-id",40000,"track2");
  q.expectTrack("track2",40000,"track2");
  q.expectTrack("resume::audit-id",20000,"track1");
  q.expectTrack("resume::audit-id",40000,"track2");
  q.expectTrack("resume::episode::audit-id",40000,"track2");
  q.expectTrack("episode-resume::audit-id",40000,"track2");
  q.expectTrack("resume::other-id",40000,null);
  q.cachedTracksByEpisodeId.clear();
  q.expectTrack("resume::audit-id",40000,null);
  if (chooseResumePosition(4000000,200,false,568000,100,false)!=4000000) throw new AssertionError("car position lost");
  if (chooseResumePosition(4000000,100,false,568000,200,false)!=568000) throw new AssertionError("backward seek lost");
  if (chooseResumePosition(0,200,true,568000,100,false)!=C.TIME_UNSET) throw new AssertionError("completed car episode resurrected");
  if (chooseResumePosition(4000000,100,false,0,200,true)!=C.TIME_UNSET) throw new AssertionError("completed phone episode resurrected");
  if (chooseResumePosition(4000000,200,false,0,200,true)!=C.TIME_UNSET) throw new AssertionError("completion did not break tie");
  if (chooseResumePosition(0,100,true,568000,200,false)!=568000) throw new AssertionError("new replay was erased");
  System.out.println("9 Android Auto title and 6 resume cases passed");
 }
}
""")
    subprocess.run(["java", str(test)], check=True)
