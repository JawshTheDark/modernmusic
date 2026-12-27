@file:OptIn(kotlinx.serialization.ExperimentalSerializationApi::class)

package com.modernmusic.android.model

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonClassDiscriminator
import kotlinx.serialization.json.JsonPrimitive

@Serializable
data class ArtistRef(
  val name: String,
  val id: String? = null
)

@Serializable
data class AlbumRef(
  val name: String,
  val id: String? = null
)

@Serializable
data class Track(
  val videoId: String,
  val title: String,
  val artists: List<ArtistRef> = emptyList(),
  val album: AlbumRef? = null,
  val duration: Int? = null,
  val thumb: String? = null,
  val explicit: Boolean? = null,
  val isVideo: Boolean? = null,
  val setVideoId: String? = null,
  val unavailable: Boolean? = null
) {
  fun artistNames(): String = artists.joinToString(", ") { it.name }.ifBlank { "Unknown artist" }
}

@Serializable
data class Card(
  val kind: String,
  val id: String,
  val title: String,
  val subtitle: String? = null,
  val thumb: String? = null,
  val track: Track? = null
)

@Serializable
data class Shelf(
  val title: String,
  val items: List<Card> = emptyList(),
  val strapline: String? = null,
  val thumb: String? = null
)

@Serializable
data class HomeChip(
  val title: String,
  val params: String
)

@Serializable
data class HomePage(
  val chips: List<HomeChip> = emptyList(),
  val shelves: List<Shelf> = emptyList()
)

@Serializable
data class PlaylistSummary(
  val id: String,
  val title: String,
  val subtitle: String? = null,
  val thumb: String? = null
)

@Serializable
data class PlaylistDetail(
  val id: String,
  val title: String = "",
  val subtitle: String? = null,
  val thumb: String? = null,
  val description: String? = null,
  val author: String? = null,
  val info: String? = null,
  val editable: Boolean = false,
  val privacy: String? = null,
  val tracks: List<Track> = emptyList(),
  val fetchedAt: Long = 0L,
  val found: Boolean? = null
)

@Serializable
data class AlbumDetail(
  val id: String,
  val title: String,
  val artists: List<ArtistRef> = emptyList(),
  val year: String? = null,
  val kind: String? = null,
  val info: String? = null,
  val thumb: String? = null,
  val description: String? = null,
  val playlistId: String? = null,
  val tracks: List<Track> = emptyList()
)

@Serializable
data class ArtistDetail(
  val id: String,
  val name: String,
  val thumb: String? = null,
  val description: String? = null,
  val audience: String? = null,
  val topSongs: List<Track> = emptyList(),
  val songsPlaylistId: String? = null,
  val shelves: List<Shelf> = emptyList()
)

@Serializable
data class SearchResults(
  val top: Card? = null,
  val tracks: List<Track> = emptyList(),
  val videos: List<Track> = emptyList(),
  val albums: List<Card> = emptyList(),
  val artists: List<Card> = emptyList(),
  val playlists: List<Card> = emptyList()
)

@Serializable
data class Account(
  val signedIn: Boolean = false,
  val premium: Boolean = false,
  val name: String? = null,
  val handle: String? = null,
  val photo: String? = null
)

@Serializable
data class Lyrics(
  val synced: String? = null,
  val plain: String? = null,
  val instrumental: Boolean? = null
)

@Serializable
data class SharedLinkInfo(
  val host: String,
  val path: String,
  val title: String? = null,
  val description: String? = null,
  val type: String? = null
)

@Serializable
data class LinkCookie(
  val name: String,
  val value: String,
  val domain: String,
  val path: String? = null,
  val secure: Boolean? = null,
  val httpOnly: Boolean? = null,
  val hostOnly: Boolean? = null,
  val session: Boolean? = null,
  val expirationDate: Double? = null,
  val sameSite: String? = null
)

// ---------- Desktop Meta & Library Snapshots ----------

@Serializable
data class Folder(
  val id: String,
  val name: String,
  val open: Boolean = true
)

@Serializable
data class Tag(
  val id: String,
  val name: String,
  val color: String
)

@Serializable
data class SmartRule(
  val id: String,
  val field: String,
  val op: String,
  val value: String
)

@Serializable
data class SmartPlaylist(
  val id: String,
  val name: String,
  val match: String = "all",
  val rules: List<SmartRule> = emptyList(),
  val sort: String = "artist",
  val desc: Boolean = false,
  val limit: Int = 0,
  val linkedId: String? = null
)

@Serializable
data class TrackStat(
  val plays: Int = 0,
  val last: Long = 0L
)

@Serializable
data class RemoteLibrarySnapshot(
  val account: Account? = null,
  val playlists: List<PlaylistSummary> = emptyList(),
  val details: Map<String, PlaylistDetail> = emptyMap(),
  val liked: List<String> = emptyList(),
  val disliked: List<String> = emptyList()
)

@Serializable
data class RemoteMetaSnapshot(
  val folders: List<Folder> = emptyList(),
  val placement: Map<String, String> = emptyMap(),
  val tags: List<Tag> = emptyList(),
  val trackTags: Map<String, List<String>> = emptyMap(),
  val smart: List<SmartPlaylist> = emptyList(),
  val stats: Map<String, TrackStat> = emptyMap(),
  val known: Map<String, Track> = emptyMap(),
  val hidden: List<String> = emptyList(),
  val genres: Map<String, String> = emptyMap()
)

// ---------- Playback & Remote Protocol ----------

@Serializable
data class RemoteQueueItem(
  val uid: String,
  val track: Track,
  val auto: Boolean? = null
)

@Serializable
data class RemotePlaybackSnapshot(
  val status: String = "idle",
  val queue: List<RemoteQueueItem> = emptyList(),
  val index: Int = -1,
  val time: Double = 0.0,
  val duration: Double = 0.0,
  val loaded: Double = 0.0,
  val volume: Int = 80,
  val muted: Boolean = false,
  val shuffle: Boolean = false,
  val repeat: String = "off",
  val autoplay: Boolean = true,
  val rate: Double = 1.0,
  val ad: Boolean = false,
  val sleepUntil: Long? = null,
  val sleepTrackEnd: Boolean = false,
  val updatedAt: Long = 0L
)

@Serializable
@JsonClassDiscriminator("type")
sealed class RemoteCommand {
  @Serializable @SerialName("toggle") data object Toggle : RemoteCommand()
  @Serializable @SerialName("play") data object Play : RemoteCommand()
  @Serializable @SerialName("pause") data object Pause : RemoteCommand()
  @Serializable @SerialName("next") data object Next : RemoteCommand()
  @Serializable @SerialName("prev") data object Prev : RemoteCommand()
  @Serializable @SerialName("seek") data class Seek(val time: Double) : RemoteCommand()
  @Serializable @SerialName("volume") data class Volume(val volume: Int) : RemoteCommand()
  @Serializable @SerialName("mute") data class Mute(val muted: Boolean? = null) : RemoteCommand()
  @Serializable @SerialName("shuffle") data object Shuffle : RemoteCommand()
  @Serializable @SerialName("repeat") data object Repeat : RemoteCommand()
  @Serializable @SerialName("autoplay") data object Autoplay : RemoteCommand()
  @Serializable @SerialName("rate") data class Rate(val rate: Double) : RemoteCommand()
  @Serializable @SerialName("sleep") data class Sleep(val spec: JsonPrimitive? = null) : RemoteCommand()
  @Serializable @SerialName("jump") data class Jump(val uid: String? = null, val index: Int? = null) : RemoteCommand()
  @Serializable @SerialName("playTracks") data class PlayTracks(val tracks: List<Track>, val startIndex: Int? = null, val shuffle: Boolean? = null) : RemoteCommand()
  @Serializable @SerialName("playNext") data class PlayNext(val tracks: List<Track>) : RemoteCommand()
  @Serializable @SerialName("addToQueue") data class AddToQueue(val tracks: List<Track>) : RemoteCommand()
  @Serializable @SerialName("playNow") data class PlayNow(val tracks: List<Track>) : RemoteCommand()
  @Serializable @SerialName("removeFromQueue") data class RemoveFromQueue(val uids: List<String>) : RemoteCommand()
  @Serializable @SerialName("moveInQueue") data class MoveInQueue(val uids: List<String>, val beforeUid: String? = null) : RemoteCommand()
  @Serializable @SerialName("clearUpcoming") data object ClearUpcoming : RemoteCommand()
  @Serializable @SerialName("clearQueue") data object ClearQueue : RemoteCommand()
  @Serializable @SerialName("startMix") data class StartMix(val seeds: List<Track>, val append: Boolean? = null) : RemoteCommand()
  @Serializable @SerialName("playCard") data class PlayCard(val card: Card, val mode: String) : RemoteCommand()
  @Serializable @SerialName("setLiked") data class SetLiked(val track: Track, val liked: Boolean) : RemoteCommand()
  @Serializable @SerialName("setDisliked") data class SetDisliked(val track: Track, val disliked: Boolean) : RemoteCommand()
  @Serializable @SerialName("loadSnapshot") data class LoadSnapshot(val snapshot: RemotePlaybackSnapshot, val autoplay: Boolean? = null) : RemoteCommand()
}

@Serializable
data class PairedDesktop(
  val serverId: String,
  val serverName: String,
  val hosts: List<String>,
  val port: Int,
  val token: String,
  val lastConnectedAt: Long = 0L,
  val macs: List<String> = emptyList(),
  val role: String = "owner"
)

data class VizFrame(
  val bins: List<Double> = emptyList(),
  val wave: List<Double> = emptyList()
)

data class DiscoveredDesktop(
  val serviceName: String,
  val serverId: String?,
  val displayName: String,
  val host: String,
  val port: Int
)

enum class RemoteConnectionStatus {
  DISCONNECTED,
  CONNECTING,
  CONNECTED,
  RECONNECTING
}

enum class OutputMode {
  PHONE,
  DESKTOP
}

@Serializable
data class HistorySection(
  val heading: String,
  val tracks: List<Track> = emptyList()
)

@Serializable
data class PlaylistEntryRef(
  val videoId: String,
  val setVideoId: String
)
