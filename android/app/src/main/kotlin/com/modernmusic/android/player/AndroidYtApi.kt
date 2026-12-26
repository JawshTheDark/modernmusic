package com.modernmusic.android.player

import com.modernmusic.android.model.Account
import com.modernmusic.android.model.AlbumDetail
import com.modernmusic.android.model.ArtistDetail
import com.modernmusic.android.model.HistorySection
import com.modernmusic.android.model.HomePage
import com.modernmusic.android.model.Lyrics
import com.modernmusic.android.model.PlaylistDetail
import com.modernmusic.android.model.PlaylistEntryRef
import com.modernmusic.android.model.PlaylistSummary
import com.modernmusic.android.model.RemoteLibrarySnapshot
import com.modernmusic.android.model.RemoteMetaSnapshot
import com.modernmusic.android.model.SearchResults
import com.modernmusic.android.model.SharedLinkInfo
import com.modernmusic.android.model.SmartPlaylist
import com.modernmusic.android.model.Track
import com.modernmusic.android.remote.DesktopRemoteClient
import org.json.JSONArray
import org.json.JSONObject

/**
 * Unified YouTube Music data client on Android.
 * Uses the phone's own signed-in YouTubeWebEngine whenever available, or proxies cleanly
 * through the paired Desktop when connected in Remote mode or before local sign-in.
 */
class AndroidYtApi(
  private val engine: YouTubeWebEngine,
  private val remote: DesktopRemoteClient,
  private val isRemoteMode: () -> Boolean
) {
  private fun useRemoteData(): Boolean {
    val local = engine.pageState.value
    return remote.isConnected() && (isRemoteMode() || !local.loggedIn)
  }

  private suspend fun ytCall(endpoint: String, body: JSONObject = JSONObject(), query: JSONObject? = null): JSONObject {
    val raw = engine.request(endpoint, body.toString(), query?.toString() ?: "null")
    val res = JSONObject(raw)
    if (res.has("error")) {
      val err = res.optJSONObject("error")
      val code = err?.optInt("code") ?: 0
      val msg = err?.optString("message").orEmpty().ifBlank { "Request failed" }
      error(if (code == 401) "YouTube says you are signed out" else "YouTube: $msg")
    }
    return res
  }

  private suspend fun more(endpoint: String, token: InnerTubeParser.ContinuationToken): JSONObject =
    if (token.legacy) {
      ytCall(endpoint, JSONObject(), JSONObject().put("ctoken", token.token).put("continuation", token.token).put("type", "next"))
    } else {
      ytCall(endpoint, JSONObject().put("continuation", token.token))
    }

  suspend fun account(): Account {
    val res = ytCall("account/account_menu")
    return InnerTubeParser.parseAccount(res)
  }

  suspend fun home(params: String? = null): HomePage {
    if (useRemoteData()) return remote.home(params)
    val body = JSONObject().put("browseId", "FEmusic_home")
    if (!params.isNullOrBlank()) body.put("params", params)
    var res = ytCall("browse", body)
    val pages = mutableListOf(res)
    for (page in 0 until 6) {
      val token = InnerTubeParser.nextToken(res) ?: break
      res = more("browse", token)
      pages.add(res)
    }
    return InnerTubeParser.parseHome(pages)
  }

  suspend fun search(query: String, filter: String? = null): SearchResults {
    if (useRemoteData()) return remote.search(query, filter)
    val body = JSONObject().put("query", query)
    val param = filter?.let { InnerTubeParser.FILTER_PARAMS[it] }
    if (!param.isNullOrBlank()) body.put("params", param)
    return InnerTubeParser.parseSearch(ytCall("search", body))
  }

  suspend fun suggest(input: String): List<String> {
    if (input.isBlank()) return emptyList()
    if (useRemoteData()) return remote.suggest(input)
    return InnerTubeParser.parseSuggestions(ytCall("music/get_search_suggestions", JSONObject().put("input", input)))
  }

  suspend fun libraryPlaylists(): List<PlaylistSummary> {
    if (useRemoteData()) return remote.desktopLibrary.value?.playlists ?: emptyList()
    var res = ytCall("browse", JSONObject().put("browseId", "FEmusic_liked_playlists"))
    val pages = mutableListOf(res)
    for (page in 0 until 25) {
      val token = InnerTubeParser.nextToken(res) ?: break
      res = more("browse", token)
      pages.add(res)
    }
    return InnerTubeParser.parseLibraryPlaylists(pages)
  }

  suspend fun playlist(id: String): PlaylistDetail {
    if (useRemoteData()) return remote.playlist(id)
    val cleanId = if (id.startsWith("VL")) id.drop(2) else id
    val first = ytCall("browse", JSONObject().put("browseId", "VL$cleanId"))
    val extras = mutableListOf<JSONObject>()
    val shelf = InnerTubeParser.findFirst(first, "musicPlaylistShelfRenderer")
      ?: InnerTubeParser.findFirst(first, "musicShelfRenderer")
    var token = InnerTubeParser.nextToken(shelf)
    for (page in 0 until 80) {
      val t = token ?: break
      val next = more("browse", t)
      extras.add(next)
      val legacy = next.optJSONObject("continuationContents")?.optJSONObject("musicPlaylistShelfContinuation")
      val appended = next.optJSONArray("onResponseReceivedActions")?.optJSONObject(0)?.optJSONObject("appendContinuationItemsAction")?.optJSONArray("continuationItems")
      token = InnerTubeParser.nextToken(appended) ?: InnerTubeParser.nextToken(legacy)
    }
    return InnerTubeParser.parsePlaylistPages(cleanId, first, extras)
  }

  suspend fun album(id: String): AlbumDetail {
    if (useRemoteData()) return remote.album(id)
    return InnerTubeParser.parseAlbum(id, ytCall("browse", JSONObject().put("browseId", id)))
  }

  suspend fun artist(id: String): ArtistDetail {
    if (useRemoteData()) return remote.artist(id)
    return InnerTubeParser.parseArtist(id, ytCall("browse", JSONObject().put("browseId", id)))
  }

  suspend fun radio(videoId: String): List<Track> {
    if (useRemoteData()) return remote.radio(videoId)
    val res = ytCall(
      "next",
      JSONObject()
        .put("videoId", videoId)
        .put("playlistId", "RDAMVM$videoId")
        .put("isAudioOnly", true)
        .put("enablePersistentPlaylistPanel", true)
    )
    return InnerTubeParser.parseWatchQueue(res).filter { it.videoId != videoId }
  }

  suspend fun track(videoId: String): Track? {
    if (useRemoteData()) return remote.track(videoId)
    val res = ytCall(
      "next",
      JSONObject()
        .put("videoId", videoId)
        .put("playlistId", "RDAMVM$videoId")
        .put("isAudioOnly", true)
        .put("enablePersistentPlaylistPanel", true)
    )
    val queue = InnerTubeParser.parseWatchQueue(res)
    return queue.find { it.videoId == videoId } ?: queue.firstOrNull()
  }

  suspend fun history(): List<HistorySection> {
    if (useRemoteData()) return remote.history()
    return InnerTubeParser.parseHistory(ytCall("browse", JSONObject().put("browseId", "FEmusic_history")))
  }

  suspend fun like(videoId: String, liked: Boolean) {
    if (useRemoteData()) {
      remote.like(videoId, liked)
      return
    }
    ytCall(if (liked) "like/like" else "like/removelike", JSONObject().put("target", JSONObject().put("videoId", videoId)))
  }

  suspend fun dislike(videoId: String) {
    if (useRemoteData()) {
      remote.dislike(videoId)
      return
    }
    ytCall("like/dislike", JSONObject().put("target", JSONObject().put("videoId", videoId)))
  }

  suspend fun playlistAdd(id: String, videoIds: List<String>) {
    if (useRemoteData()) {
      remote.playlistAdd(id, videoIds)
      return
    }
    val cleanId = if (id.startsWith("VL")) id.drop(2) else id
    for (chunk in videoIds.chunked(50)) {
      val actions = JSONArray()
      for (vid in chunk) {
        actions.put(JSONObject().put("action", "ACTION_ADD_VIDEO").put("addedVideoId", vid).put("dedupeOption", "DEDUPE_OPTION_SKIP"))
      }
      ytCall("browse/edit_playlist", JSONObject().put("playlistId", cleanId).put("actions", actions))
    }
  }

  suspend fun playlistRemove(id: String, items: List<PlaylistEntryRef>) {
    if (useRemoteData()) {
      remote.playlistRemove(id, items)
      return
    }
    val cleanId = if (id.startsWith("VL")) id.drop(2) else id
    for (chunk in items.chunked(50)) {
      val actions = JSONArray()
      for (item in chunk) {
        actions.put(JSONObject().put("action", "ACTION_REMOVE_VIDEO").put("setVideoId", item.setVideoId).put("removedVideoId", item.videoId))
      }
      ytCall("browse/edit_playlist", JSONObject().put("playlistId", cleanId).put("actions", actions))
    }
  }

  suspend fun playlistCreate(title: String, description: String, privacy: String, videoIds: List<String>): String {
    if (useRemoteData()) return remote.playlistCreate(title, description, privacy, videoIds)
    val first = videoIds.take(50)
    val res = ytCall(
      "playlist/create",
      JSONObject()
        .put("title", title)
        .put("description", description)
        .put("privacyStatus", privacy)
        .put("videoIds", JSONArray(first))
    )
    val id = res.optString("playlistId", "").ifBlank { error("YouTube did not create the playlist") }
    val rest = videoIds.drop(50)
    if (rest.isNotEmpty()) playlistAdd(id, rest)
    return id
  }

  suspend fun lyrics(title: String, artist: String, album: String?, durationSec: Int?): Lyrics? {
    if (remote.isConnected()) {
      runCatching { remote.lyrics(title, artist, album, durationSec) }.getOrNull()?.let { return it }
    }
    return LyricsClient.lookup(title, artist, album, durationSec)
  }

  suspend fun shareLookup(url: String): SharedLinkInfo {
    if (remote.isConnected()) {
      return remote.shareLookup(url)
    }
    return ShareLookup.lookup(url)
  }
}

/** Evaluates Desktop smart playlists locally on Android from the synced Library + Meta snapshot. */
object SmartEvaluator {
  private const val DAY_MS = 24L * 60 * 60 * 1000

  fun evaluate(
    playlist: SmartPlaylist,
    library: RemoteLibrarySnapshot?,
    meta: RemoteMetaSnapshot?
  ): List<Track> {
    if (meta == null) return emptyList()
    val byId = linkedMapOf<String, Track>()
    val membership = HashMap<String, MutableSet<String>>()

    for (p in library?.playlists.orEmpty()) {
      for (t in library?.details?.get(p.id)?.tracks.orEmpty()) {
        if (t.unavailable == true) continue
        val prev = byId[t.videoId]
        if (prev == null || (prev.duration == null && t.duration != null)) {
          byId[t.videoId] = t.copy(setVideoId = null)
        }
        membership.getOrPut(t.videoId) { HashSet() }.add(p.id)
      }
    }
    for (t in meta.known.values) {
      byId.putIfAbsent(t.videoId, t)
    }

    val likedSet = library?.liked?.toSet().orEmpty()
    val now = System.currentTimeMillis()

    val filtered = byId.values.filter { track ->
      if (playlist.rules.isEmpty()) return@filter true
      val check: (com.modernmusic.android.model.SmartRule) -> Boolean = { rule ->
        val value = rule.value.trim().lowercase()
        val num = rule.value.toDoubleOrNull() ?: 0.0
        fun textMatch(haystack: String): Boolean {
          val h = haystack.lowercase()
          return when (rule.op) {
            "is" -> h == value
            "notContains" -> value.isEmpty() || !h.contains(value)
            else -> value.isEmpty() || h.contains(value)
          }
        }
        when (rule.field) {
          "title" -> textMatch(track.title)
          "artist" -> textMatch(track.artistNames())
          "album" -> textMatch(track.album?.name.orEmpty())
          "tag" -> {
            val tags = meta.trackTags[track.videoId].orEmpty()
            when (rule.op) {
              "any" -> tags.isNotEmpty()
              "none" -> tags.isEmpty()
              "hasNot" -> !tags.contains(rule.value)
              else -> tags.contains(rule.value)
            }
          }
          "playlist" -> {
            val lists = membership[track.videoId]
            when (rule.op) {
              "none" -> lists.isNullOrEmpty()
              "notIn" -> lists == null || !lists.contains(rule.value)
              else -> lists != null && lists.contains(rule.value)
            }
          }
          "liked" -> if (rule.op == "no") !likedSet.contains(track.videoId) else likedSet.contains(track.videoId)
          "plays" -> {
            val plays = meta.stats[track.videoId]?.plays ?: 0
            when (rule.op) {
              "never" -> plays == 0
              "lt" -> plays < num
              else -> plays > num
            }
          }
          "lastPlayed" -> {
            val last = meta.stats[track.videoId]?.last ?: 0L
            val recent = last > 0 && (now - last) <= num * DAY_MS
            if (rule.op == "notWithin") !recent else recent
          }
          "duration" -> {
            val d = track.duration
            if (d == null) false else if (rule.op == "gt") d > num * 60 else d < num * 60
          }
          "explicit" -> if (rule.op == "no") track.explicit != true else track.explicit == true
          else -> true
        }
      }
      if (playlist.match == "any") playlist.rules.any(check) else playlist.rules.all(check)
    }.toMutableList()

    when (playlist.sort) {
      "title" -> filtered.sortBy { it.title.lowercase() }
      "artist" -> filtered.sortWith(compareBy({ it.artistNames().lowercase() }, { it.album?.name?.lowercase().orEmpty() }, { it.title.lowercase() }))
      "album" -> filtered.sortWith(compareBy({ it.album?.name?.lowercase().orEmpty() }, { it.title.lowercase() }))
      "duration" -> filtered.sortBy { it.duration ?: 0 }
      "plays" -> filtered.sortBy { meta.stats[it.videoId]?.plays ?: 0 }
      "lastPlayed" -> filtered.sortBy { meta.stats[it.videoId]?.last ?: 0L }
      "random" -> filtered.sortBy { it.videoId.hashCode() }
    }
    if (playlist.desc) filtered.reverse()
    return if (playlist.limit > 0) filtered.take(playlist.limit) else filtered
  }
}
