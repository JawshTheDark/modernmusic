package com.modernmusic.android

import com.modernmusic.android.model.ArtistRef
import com.modernmusic.android.model.PlaylistDetail
import com.modernmusic.android.model.PlaylistSummary
import com.modernmusic.android.model.RemoteCommand
import com.modernmusic.android.model.RemoteLibrarySnapshot
import com.modernmusic.android.model.RemoteMetaSnapshot
import com.modernmusic.android.model.SmartPlaylist
import com.modernmusic.android.model.SmartRule
import com.modernmusic.android.model.Track
import com.modernmusic.android.model.TrackStat
import com.modernmusic.android.player.GenreClient
import com.modernmusic.android.player.LyricsClient
import com.modernmusic.android.player.SmartEvaluator
import com.modernmusic.android.remote.DesktopRemoteClient
import com.modernmusic.android.remote.RemoteReconnectPolicy
import com.modernmusic.android.remote.WakeOnLan
import com.modernmusic.android.ui.screens.NowPlayingSwipeGesture
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class CoreUnitTests {
  private val json = Json { ignoreUnknownKeys = true; encodeDefaults = true; classDiscriminator = "type" }

  @Test
  fun remoteCommandPolymorphicSerializationMatchesDesktop() {
    val seekJson = json.encodeToString<RemoteCommand>(RemoteCommand.Seek(42.5))
    assertTrue(seekJson.contains("\"type\":\"seek\""))
    assertTrue(seekJson.contains("\"time\":42.5"))

    val sleepNumJson = json.encodeToString<RemoteCommand>(RemoteCommand.Sleep(JsonPrimitive(30)))
    assertTrue(sleepNumJson.contains("\"type\":\"sleep\""))
    assertTrue(sleepNumJson.contains("\"spec\":30"))

    val decoded = json.decodeFromString<RemoteCommand>("{\"type\":\"playTracks\",\"tracks\":[{\"videoId\":\"dQw4w9WgXcQ\",\"title\":\"Song\"}],\"shuffle\":true}")
    assertTrue(decoded is RemoteCommand.PlayTracks)
    val play = decoded as RemoteCommand.PlayTracks
    assertEquals("dQw4w9WgXcQ", play.tracks[0].videoId)
    assertEquals(true, play.shuffle)
  }

  @Test
  fun lrcLyricsParseSortsTimestampsCorrectly() {
    val lrc = """
      [00:12.50] Second line
      [00:05.00] First line
      [00:20.00][00:30.00] Chorus
    """.trimIndent()
    val lines = LyricsClient.parseLrc(lrc)
    assertEquals(4, lines.size)
    assertEquals("First line", lines[0].text)
    assertEquals(5.0, lines[0].atSeconds, 0.01)
    assertEquals("Second line", lines[1].text)
    assertEquals("Chorus", lines[2].text)
    assertEquals(30.0, lines[3].atSeconds, 0.01)
  }

  @Test
  fun smartPlaylistEvaluatorFiltersAndSorts() {
    val t1 = Track(videoId = "id1", title = "Night Drive", artists = listOf(ArtistRef("Kavinsky")), duration = 220)
    val t2 = Track(videoId = "id2", title = "Ambient Morning", artists = listOf(ArtistRef("Tycho")), duration = 310)
    val library = RemoteLibrarySnapshot(
      playlists = listOf(PlaylistSummary("PL1", "Favorites")),
      details = mapOf("PL1" to PlaylistDetail(id = "PL1", title = "Favorites", tracks = listOf(t1, t2))),
      liked = listOf("id1")
    )
    val meta = RemoteMetaSnapshot(
      trackTags = mapOf("id1" to listOf("tag-synth")),
      stats = mapOf("id1" to TrackStat(plays = 5, last = System.currentTimeMillis())),
      known = mapOf("id1" to t1, "id2" to t2)
    )
    val smart = SmartPlaylist(
      id = "sm1",
      name = "Liked Synth",
      match = "all",
      rules = listOf(
        SmartRule("r1", "liked", "yes", ""),
        SmartRule("r2", "tag", "has", "tag-synth")
      ),
      sort = "title"
    )
    val out = SmartEvaluator.evaluate(smart, library, meta)
    assertEquals(1, out.size)
    assertEquals("id1", out[0].videoId)
  }

  @Test
  fun genreClientStripsTagsAndSelectsSpecificGenre() {
    assertEquals("Hey Jude", GenreClient.cleanQuery("Hey Jude (Remastered 2009) [Official Audio]"))
    val picked = GenreClient.pickBestGenre(
      title = "Bohemian Rhapsody",
      artist = "Queen",
      results = listOf(
        Triple("Someone Else", "Random Song", "Pop"),
        Triple("Queen", "Bohemian Rhapsody", "Music"),
        Triple("Queen", "Bohemian Rhapsody (Remastered)", "Rock")
      )
    )
    assertEquals("Rock", picked)
  }

  @Test
  fun wolPacketAndGuestQrPayloadParseCorrectly() {
    val pkt = WakeOnLan.buildMagicPacket("AA:BB:CC:DD:EE:FF")
    assertTrue(pkt != null && pkt.size == 102)
    assertEquals(0xFF.toByte(), pkt!![0])
    assertEquals(0xAA.toByte(), pkt[6])
    assertEquals(0xFF.toByte(), pkt[101])
    assertEquals(null, WakeOnLan.buildMagicPacket("00:00:00:00:00:00"))
    assertEquals(null, WakeOnLan.buildMagicPacket("not-a-mac"))

    val qr = DesktopRemoteClient.parseQrPayload(
      "modernmusic://remote?hosts=192.168.1.40&port=8810&code=654321&id=pc1&name=Studio&role=guest&macs=aa:bb:cc:dd:ee:ff"
    )
    assertTrue(qr != null)
    assertEquals("guest", qr!!.role)
    assertEquals(listOf("aa:bb:cc:dd:ee:ff"), qr.macs)
    assertEquals("654321", qr.code)
  }

  @Test
  fun reconnectPolicyBoundsRetriesAndRespectsExplicitDisconnect() {
    assertEquals(1, RemoteReconnectPolicy.INITIAL_PROBE_ATTEMPTS)
    assertTrue(RemoteReconnectPolicy.TRANSIENT_DROP_MAX_ATTEMPTS in 2..4)
    assertEquals(1000L, RemoteReconnectPolicy.nextBackoffMs(0))
    assertEquals(2000L, RemoteReconnectPolicy.nextBackoffMs(1))
    assertEquals(4000L, RemoteReconnectPolicy.nextBackoffMs(2))
    assertEquals(4000L, RemoteReconnectPolicy.nextBackoffMs(9))

    assertTrue(
      RemoteReconnectPolicy.shouldReconnectOnMdns(
        serverId = "pc-1",
        hasActiveWs = false,
        isConnecting = false,
        explicitDisconnect = false,
        pairedServerIds = listOf("pc-1")
      )
    )
    assertFalse(
      RemoteReconnectPolicy.shouldReconnectOnMdns(
        serverId = "pc-1",
        hasActiveWs = false,
        isConnecting = false,
        explicitDisconnect = true,
        pairedServerIds = listOf("pc-1")
      )
    )
    assertFalse(
      RemoteReconnectPolicy.shouldReconnectOnMdns(
        serverId = "unknown-pc",
        hasActiveWs = false,
        isConnecting = false,
        explicitDisconnect = false,
        pairedServerIds = listOf("pc-1")
      )
    )
  }

  @Test
  fun nowPlayingSwipeGestureResolvesNextAndPrevPastThreshold() {
    val threshold = 80f
    assertEquals(1, NowPlayingSwipeGesture.resolveDirection(-100f, threshold))
    assertEquals(1, NowPlayingSwipeGesture.resolveDirection(-80f, threshold))
    assertEquals(-1, NowPlayingSwipeGesture.resolveDirection(100f, threshold))
    assertEquals(-1, NowPlayingSwipeGesture.resolveDirection(80f, threshold))
    assertEquals(0, NowPlayingSwipeGesture.resolveDirection(-79.5f, threshold))
    assertEquals(0, NowPlayingSwipeGesture.resolveDirection(79.5f, threshold))
    assertEquals(0, NowPlayingSwipeGesture.resolveDirection(0f, threshold))
  }
}
