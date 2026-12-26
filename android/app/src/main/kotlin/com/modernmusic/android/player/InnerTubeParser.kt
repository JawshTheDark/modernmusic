package com.modernmusic.android.player

import com.modernmusic.android.model.Account
import com.modernmusic.android.model.AlbumDetail
import com.modernmusic.android.model.AlbumRef
import com.modernmusic.android.model.ArtistDetail
import com.modernmusic.android.model.ArtistRef
import com.modernmusic.android.model.Card
import com.modernmusic.android.model.HistorySection
import com.modernmusic.android.model.HomeChip
import com.modernmusic.android.model.HomePage
import com.modernmusic.android.model.PlaylistDetail
import com.modernmusic.android.model.PlaylistSummary
import com.modernmusic.android.model.SearchResults
import com.modernmusic.android.model.Shelf
import com.modernmusic.android.model.Track
import org.json.JSONArray
import org.json.JSONObject

/**
 * Parses YouTube Music InnerTube JSON responses into the app's models.
 * Mirrors the desktop client's `src/main/yt.ts`.
 */
object InnerTubeParser {
  private const val PAGE_ARTIST = "MUSIC_PAGE_TYPE_ARTIST"
  private const val PAGE_ALBUM = "MUSIC_PAGE_TYPE_ALBUM"
  private const val PAGE_PLAYLIST = "MUSIC_PAGE_TYPE_PLAYLIST"
  private const val PAGE_CHANNEL = "MUSIC_PAGE_TYPE_USER_CHANNEL"
  private const val AUDIO_TRACK = "MUSIC_VIDEO_TYPE_ATV"

  private val DURATION_REGEX = Regex("^(\\d+:)?\\d{1,2}:\\d{2}$")
  private val TYPE_LABEL = Regex("^(song|video|episode|single|ep|album|playlist|artist|podcast|profile|station|audiobook)$", RegexOption.IGNORE_CASE)
  private val STAT_REGEX = Regex("\\b(views?|plays?|likes?|subscribers?|monthly|listeners|audience|tracks?|songs?|episodes?)\\b", RegexOption.IGNORE_CASE)
  private val JOINER_REGEX = Regex("^(,|&|and|x|feat\\.?|ft\\.)$", RegexOption.IGNORE_CASE)

  val FILTER_PARAMS = mapOf(
    "songs" to "EgWKAQIIAWoSEAUQCRADEA4QChAEEBAQFRAR",
    "videos" to "EgWKAQIQAWoSEAUQCRADEA4QChAEEBAQFRAR",
    "albums" to "EgWKAQIYAWoSEAUQCRADEA4QChAEEBAQFRAR",
    "artists" to "EgWKAQIgAWoSEAUQCRADEA4QChAEEBAQFRAR",
    "playlists" to "EgeKAQQoAEABahIQBRAJEAMQDhAKEAQQEBAVEBE%3D"
  )

  fun findAll(node: Any?, key: String, out: MutableList<Any?> = mutableListOf()): List<Any?> {
    when (node) {
      is JSONArray -> for (i in 0 until node.length()) findAll(node.opt(i), key, out)
      is JSONObject -> {
        val keys = node.keys()
        while (keys.hasNext()) {
          val k = keys.next()
          if (k == key) out.add(node.opt(k)) else findAll(node.opt(k), key, out)
        }
      }
    }
    return out
  }

  fun findFirst(node: Any?, key: String): Any? {
    when (node) {
      is JSONArray -> {
        for (i in 0 until node.length()) {
          val hit = findFirst(node.opt(i), key)
          if (hit != null) return hit
        }
      }
      is JSONObject -> {
        if (node.has(key)) return node.opt(key)
        val keys = node.keys()
        while (keys.hasNext()) {
          val k = keys.next()
          val hit = findFirst(node.opt(k), key)
          if (hit != null) return hit
        }
      }
    }
    return null
  }

  private fun text(x: Any?): String {
    if (x == null || x == JSONObject.NULL) return ""
    if (x is String) return x
    if (x !is JSONObject) return ""
    if (x.has("simpleText")) return x.optString("simpleText", "")
    val runs = x.optJSONArray("runs")
    if (runs != null) {
      val sb = StringBuilder()
      for (i in 0 until runs.length()) sb.append(runs.optJSONObject(i)?.optString("text", "").orEmpty())
      return sb.toString()
    }
    if (x.has("content")) return x.optString("content", "")
    return ""
  }

  private fun pageType(nav: JSONObject?): String? =
    nav?.optJSONObject("browseEndpoint")
      ?.optJSONObject("browseEndpointContextSupportedConfigs")
      ?.optJSONObject("browseEndpointContextMusicConfig")
      ?.optString("pageType", "")
      ?.ifBlank { null }

  private fun thumbOf(node: Any?): String? {
    val list = findFirst(node, "thumbnails") as? JSONArray ?: return null
    if (list.length() == 0) return null
    return list.optJSONObject(list.length() - 1)?.optString("url", "")?.ifBlank { null }
  }

  private fun stripVL(id: String): String = if (id.startsWith("VL")) id.drop(2) else id

  fun parseDuration(value: String): Int? {
    val s = value.trim()
    if (!DURATION_REGEX.matches(s)) return null
    return s.split(":").fold(0) { total, part -> total * 60 + (part.toIntOrNull() ?: 0) }
  }

  private fun segments(runs: JSONArray?): List<List<JSONObject>> {
    if (runs == null) return emptyList()
    val out = mutableListOf(mutableListOf<JSONObject>())
    for (i in 0 until runs.length()) {
      val run = runs.optJSONObject(i) ?: continue
      if (run.optString("text", "").trim() == "•") out.add(mutableListOf())
      else out.last().add(run)
    }
    return out.filter { it.isNotEmpty() }
  }

  private data class Meta(
    val artists: List<ArtistRef>,
    val album: AlbumRef?,
    val duration: Int?,
    val label: String?
  )

  private fun readMeta(runLists: List<JSONArray?>): Meta {
    val artists = mutableListOf<ArtistRef>()
    val plain = mutableListOf<String>()
    var album: AlbumRef? = null
    var duration: Int? = null
    var label: String? = null

    for (runs in runLists) {
      for (seg in segments(runs)) {
        val types = seg.map { pageType(it.optJSONObject("navigationEndpoint")) }
        if (types.contains(PAGE_ARTIST) || types.contains(PAGE_CHANNEL)) {
          for (run in seg) {
            val name = run.optString("text", "")
              .replace(Regex("^\\s*[,&]\\s*"), "")
              .replace(Regex("\\s*[,&]\\s*$"), "")
              .trim()
            if (name.isBlank() || JOINER_REGEX.matches(name)) continue
            val id = run.optJSONObject("navigationEndpoint")?.optJSONObject("browseEndpoint")?.optString("browseId", "")?.ifBlank { null }
            artists.add(ArtistRef(name = name, id = id))
          }
        } else if (types.contains(PAGE_ALBUM)) {
          val idx = types.indexOf(PAGE_ALBUM)
          val run = seg[idx]
          val id = run.optJSONObject("navigationEndpoint")?.optJSONObject("browseEndpoint")?.optString("browseId", "")?.ifBlank { null }
          album = AlbumRef(name = run.optString("text", ""), id = id)
        } else {
          val s = seg.joinToString("") { it.optString("text", "") }.trim()
          val d = parseDuration(s)
          if (d != null) duration = d
          else if (TYPE_LABEL.matches(s)) label = label ?: s.lowercase()
          else if (s.isNotBlank() && !STAT_REGEX.containsMatchIn(s) && !Regex("^\\d{4}$").matches(s)) plain.add(s)
        }
      }
    }
    if (artists.isEmpty() && plain.isNotEmpty()) artists.add(ArtistRef(name = plain[0]))
    return Meta(artists, album, duration, label)
  }

  sealed class ParsedItem {
    data class TrackItem(val track: Track) : ParsedItem()
    data class CardItem(val card: Card) : ParsedItem()
  }

  fun parseListItem(r: JSONObject?): ParsedItem? {
    if (r == null) return null
    val flexCols = r.optJSONArray("flexColumns") ?: JSONArray()
    val flex = (0 until flexCols.length()).map { i ->
      flexCols.optJSONObject(i)
        ?.optJSONObject("musicResponsiveListItemFlexColumnRenderer")
        ?.optJSONObject("text")
        ?.optJSONArray("runs")
    }
    val title = buildString {
      val runs = flex.getOrNull(0)
      if (runs != null) for (i in 0 until runs.length()) append(runs.optJSONObject(i)?.optString("text", "").orEmpty())
    }
    val thumb = thumbOf(r.opt("thumbnail"))
    val videoId = r.optJSONObject("playlistItemData")?.optString("videoId", "")?.ifBlank { null }
      ?: (findFirst(flex.getOrNull(0), "videoId") as? String)?.ifBlank { null }
      ?: (findFirst(r.opt("overlay"), "videoId") as? String)?.ifBlank { null }

    if (!videoId.isNullOrBlank()) {
      val meta = readMeta(flex.drop(1))
      val fixed = text(r.optJSONArray("fixedColumns")?.optJSONObject(0)?.optJSONObject("musicResponsiveListItemFixedColumnRenderer")?.opt("text"))
      val videoType = (findFirst(flex.getOrNull(0), "musicVideoType") as? String)
        ?: (findFirst(r.opt("overlay"), "musicVideoType") as? String)
      val duration = parseDuration(fixed) ?: meta.duration
      val badges = r.optJSONArray("badges")
      var explicit: Boolean? = null
      if (badges != null) {
        for (i in 0 until badges.length()) {
          if (badges.optJSONObject(i)?.optJSONObject("musicInlineBadgeRenderer")?.optJSONObject("icon")?.optString("iconType") == "MUSIC_EXPLICIT_BADGE") {
            explicit = true
            break
          }
        }
      }
      val isVideo = when (meta.label) {
        "song" -> false
        "video" -> true
        else -> !videoType.isNullOrBlank() && videoType != AUDIO_TRACK
      }
      val setVideoId = r.optJSONObject("playlistItemData")?.optString("playlistSetVideoId", "")?.ifBlank { null }
      val unavailable = r.optString("musicItemRendererDisplayPolicy") == "MUSIC_ITEM_RENDERER_DISPLAY_POLICY_GREY_OUT"
      return ParsedItem.TrackItem(
        Track(
          videoId = videoId,
          title = title,
          artists = meta.artists,
          album = meta.album,
          duration = duration,
          thumb = thumb,
          explicit = explicit,
          isVideo = if (isVideo) true else null,
          setVideoId = setVideoId,
          unavailable = if (unavailable) true else null
        )
      )
    }

    val nav = r.optJSONObject("navigationEndpoint")
    val id = nav?.optJSONObject("browseEndpoint")?.optString("browseId", "")?.ifBlank { null } ?: return null
    if (title.isBlank()) return null
    val subtitle = buildString {
      val runs = flex.getOrNull(1)
      if (runs != null) for (i in 0 until runs.length()) append(runs.optJSONObject(i)?.optString("text", "").orEmpty())
    }.ifBlank { null }

    return when (pageType(nav)) {
      PAGE_ALBUM -> ParsedItem.CardItem(Card(kind = "album", id = id, title = title, subtitle = subtitle, thumb = thumb))
      PAGE_ARTIST -> ParsedItem.CardItem(Card(kind = "artist", id = id, title = title, subtitle = subtitle, thumb = thumb))
      PAGE_PLAYLIST -> ParsedItem.CardItem(Card(kind = "playlist", id = stripVL(id), title = title, subtitle = subtitle, thumb = thumb))
      else -> null
    }
  }

  fun parseTwoRow(r: JSONObject?): Card? {
    if (r == null) return null
    val nav = r.optJSONObject("navigationEndpoint")
    val title = text(r.opt("title"))
    val subtitle = text(r.opt("subtitle")).ifBlank { null }
    val thumb = thumbOf(r.opt("thumbnailRenderer"))
    val type = pageType(nav)
    val id = nav?.optJSONObject("browseEndpoint")?.optString("browseId", "")?.ifBlank { null }
    if (id != null && type == PAGE_ALBUM) return Card(kind = "album", id = id, title = title, subtitle = subtitle, thumb = thumb)
    if (id != null && type == PAGE_ARTIST) return Card(kind = "artist", id = id, title = title, subtitle = subtitle, thumb = thumb)
    if (id != null && type == PAGE_PLAYLIST) return Card(kind = "playlist", id = stripVL(id), title = title, subtitle = subtitle, thumb = thumb)

    val videoId = nav?.optJSONObject("watchEndpoint")?.optString("videoId", "")?.ifBlank { null } ?: return null
    val meta = readMeta(listOf(r.optJSONObject("subtitle")?.optJSONArray("runs")))
    val videoType = findFirst(nav, "musicVideoType") as? String
    val track = Track(
      videoId = videoId,
      title = title,
      artists = meta.artists,
      album = meta.album,
      thumb = thumb,
      isVideo = if (!videoType.isNullOrBlank() && videoType != AUDIO_TRACK) true else null
    )
    return Card(kind = "track", id = videoId, title = title, subtitle = subtitle, thumb = thumb, track = track)
  }

  private fun parsePanelVideo(v: JSONObject?): Track? {
    if (v == null) return null
    val videoId = v.optString("videoId", "").ifBlank { return null }
    val meta = readMeta(listOf(v.optJSONObject("longBylineText")?.optJSONArray("runs")))
    val duration = parseDuration(text(v.opt("lengthText")))
    val thumb = thumbOf(v.opt("thumbnail"))
    val videoType = findFirst(v.opt("navigationEndpoint"), "musicVideoType") as? String
    return Track(
      videoId = videoId,
      title = text(v.opt("title")),
      artists = meta.artists,
      album = meta.album,
      duration = duration,
      thumb = thumb,
      isVideo = if (!videoType.isNullOrBlank() && videoType != AUDIO_TRACK) true else null
    )
  }

  private fun parseShelves(node: Any?): List<Shelf> {
    val shelves = mutableListOf<Shelf>()
    for (raw in findAll(node, "musicCarouselShelfRenderer")) {
      val shelf = raw as? JSONObject ?: continue
      val head = shelf.optJSONObject("header")?.optJSONObject("musicCarouselShelfBasicHeaderRenderer")
      val title = text(head?.opt("title"))
      val items = mutableListOf<Card>()
      val contents = shelf.optJSONArray("contents") ?: continue
      for (i in 0 until contents.length()) {
        val entry = contents.optJSONObject(i) ?: continue
        if (entry.has("musicTwoRowItemRenderer")) {
          parseTwoRow(entry.optJSONObject("musicTwoRowItemRenderer"))?.let { items.add(it) }
        } else if (entry.has("musicResponsiveListItemRenderer")) {
          when (val parsed = parseListItem(entry.optJSONObject("musicResponsiveListItemRenderer"))) {
            is ParsedItem.CardItem -> items.add(parsed.card)
            is ParsedItem.TrackItem -> {
              val t = parsed.track
              items.add(Card(kind = "track", id = t.videoId, title = t.title, subtitle = t.artistNames(), thumb = t.thumb, track = t))
            }
            null -> {}
          }
        }
      }
      if (title.isNotBlank() && items.isNotEmpty()) {
        shelves.add(
          Shelf(
            title = title,
            items = items,
            strapline = text(head?.opt("strapline")).ifBlank { null },
            thumb = thumbOf(head?.opt("thumbnail"))
          )
        )
      }
    }
    return shelves
  }

  data class ContinuationToken(val token: String, val legacy: Boolean)

  fun nextToken(node: Any?): ContinuationToken? {
    val contItem = findFirst(node, "continuationItemRenderer") as? JSONObject
    val modern = contItem?.optJSONObject("continuationEndpoint")?.optJSONObject("continuationCommand")?.optString("token", "")?.ifBlank { null }
    if (modern != null) return ContinuationToken(modern, false)
    val nextCont = findFirst(node, "nextContinuationData") as? JSONObject
    val legacy = nextCont?.optString("continuation", "")?.ifBlank { null }
    if (legacy != null) return ContinuationToken(legacy, true)
    return null
  }

  fun parseAccount(res: JSONObject): Account {
    val header = findFirst(res, "activeAccountHeaderRenderer") as? JSONObject ?: return Account(signedIn = false)
    val premium = !res.toString().contains("SPunlimited")
    return Account(
      signedIn = true,
      premium = premium,
      name = text(header.opt("accountName")).ifBlank { null },
      handle = text(header.opt("channelHandle")).ifBlank { null },
      photo = thumbOf(header.opt("accountPhoto"))
    )
  }

  fun parseHome(pages: List<JSONObject>): HomePage {
    val chips = mutableListOf<HomeChip>()
    val shelves = mutableListOf<Shelf>()
    val seenShelves = HashSet<String>()
    pages.firstOrNull()?.let { first ->
      for (raw in findAll(first, "chipCloudChipRenderer")) {
        val chip = raw as? JSONObject ?: continue
        val title = text(chip.opt("text"))
        val to = chip.optJSONObject("navigationEndpoint")?.optJSONObject("browseEndpoint")
        val params = to?.optString("params", "").orEmpty()
        if (title.isNotBlank() && to?.optString("browseId") == "FEmusic_home" && params.isNotBlank() && chips.none { it.title == title }) {
          chips.add(HomeChip(title, params))
        }
      }
    }
    for (p in pages) {
      for (s in parseShelves(p)) {
        if (seenShelves.add(s.title)) shelves.add(s)
      }
    }
    return HomePage(chips = chips, shelves = shelves)
  }

  fun parseSearch(res: JSONObject): SearchResults {
    var top: Card? = null
    val tracks = mutableListOf<Track>()
    val videos = mutableListOf<Track>()
    val albums = mutableListOf<Card>()
    val artists = mutableListOf<Card>()
    val playlists = mutableListOf<Card>()
    val seen = HashSet<String>()

    val card = findFirst(res, "musicCardShelfRenderer") as? JSONObject
    if (card != null) {
      val run = card.optJSONObject("title")?.optJSONArray("runs")?.optJSONObject(0)
      val nav = run?.optJSONObject("navigationEndpoint")
      val type = pageType(nav)
      val id = nav?.optJSONObject("browseEndpoint")?.optString("browseId", "")?.ifBlank { null }
      val title = text(card.opt("title"))
      val subtitle = text(card.opt("subtitle")).ifBlank { null }
      val thumb = thumbOf(card.opt("thumbnail"))
      val watchId = nav?.optJSONObject("watchEndpoint")?.optString("videoId", "")?.ifBlank { null }
      top = when {
        id != null && type == PAGE_ARTIST -> Card("artist", id, title, subtitle, thumb)
        id != null && type == PAGE_ALBUM -> Card("album", id, title, subtitle, thumb)
        id != null && type == PAGE_PLAYLIST -> Card("playlist", stripVL(id), title, subtitle, thumb)
        watchId != null -> {
          val meta = readMeta(listOf(card.optJSONObject("subtitle")?.optJSONArray("runs")))
          val t = Track(videoId = watchId, title = title, artists = meta.artists, album = meta.album, duration = meta.duration, thumb = thumb)
          Card("track", watchId, title, subtitle, thumb, t)
        }
        else -> null
      }
    }

    val cardItems = if (card != null) findAll(card.opt("contents"), "musicResponsiveListItemRenderer").toSet() else emptySet()
    for (raw in findAll(res, "musicResponsiveListItemRenderer")) {
      val obj = raw as? JSONObject ?: continue
      when (val parsed = parseListItem(obj)) {
        is ParsedItem.TrackItem -> {
          var track = parsed.track
          if (track.artists.isEmpty() && cardItems.contains(obj) && top?.kind == "artist") {
            track = track.copy(artists = listOf(ArtistRef(name = top.title, id = top.id)))
          }
          if (seen.add("t:${track.videoId}")) {
            if (track.isVideo == true) videos.add(track) else tracks.add(track)
          }
        }
        is ParsedItem.CardItem -> {
          val c = parsed.card
          if (seen.add("${c.kind}:${c.id}")) {
            when (c.kind) {
              "album" -> albums.add(c)
              "artist" -> artists.add(c)
              "playlist" -> playlists.add(c)
            }
          }
        }
        null -> {}
      }
    }
    return SearchResults(top, tracks, videos, albums, artists, playlists)
  }

  fun parseSuggestions(res: JSONObject): List<String> =
    findAll(res, "searchSuggestionRenderer")
      .mapNotNull { text((it as? JSONObject)?.opt("suggestion")).ifBlank { null } }
      .take(8)

  fun parseLibraryPlaylists(pages: List<JSONObject>): List<PlaylistSummary> {
    val out = mutableListOf<PlaylistSummary>()
    val seen = HashSet<String>()
    for (node in pages) {
      for (raw in findAll(node, "musicTwoRowItemRenderer")) {
        val card = parseTwoRow(raw as? JSONObject) ?: continue
        if (card.kind == "playlist" && seen.add(card.id)) {
          out.add(PlaylistSummary(id = card.id, title = card.title, subtitle = card.subtitle, thumb = card.thumb))
        }
      }
    }
    return out
  }

  fun parsePlaylistPages(id: String, firstPage: JSONObject, extraPages: List<JSONObject>): PlaylistDetail {
    val playlistId = stripVL(id)
    val tracks = mutableListOf<Track>()
    fun collect(items: JSONArray?) {
      if (items == null) return
      for (i in 0 until items.length()) {
        val item = items.optJSONObject(i) ?: continue
        val renderer = item.optJSONObject("musicResponsiveListItemRenderer") ?: continue
        val parsed = parseListItem(renderer) as? ParsedItem.TrackItem ?: continue
        tracks.add(parsed.track)
      }
    }
    val shelf = (findFirst(firstPage, "musicPlaylistShelfRenderer") as? JSONObject)
      ?: (findFirst(firstPage, "musicShelfRenderer") as? JSONObject)
    collect(shelf?.optJSONArray("contents"))
    for (next in extraPages) {
      val appended = next.optJSONArray("onResponseReceivedActions")?.optJSONObject(0)?.optJSONObject("appendContinuationItemsAction")?.optJSONArray("continuationItems")
      val legacy = next.optJSONObject("continuationContents")?.optJSONObject("musicPlaylistShelfContinuation")?.optJSONArray("contents")
      collect(appended ?: legacy)
    }

    val editableHeader = findFirst(firstPage, "musicEditablePlaylistDetailHeaderRenderer") as? JSONObject
    val header = (findFirst(firstPage, "musicResponsiveHeaderRenderer") as? JSONObject)
      ?: (findFirst(firstPage, "musicDetailHeaderRenderer") as? JSONObject)
      ?: JSONObject()
    val title = text(header.opt("title"))
    return PlaylistDetail(
      id = playlistId,
      title = title,
      subtitle = text(header.opt("subtitle")).ifBlank { null },
      info = text(header.opt("secondSubtitle")).ifBlank { null },
      author = text(header.opt("straplineTextOne")).ifBlank {
        text(header.optJSONObject("facepile")?.optJSONObject("avatarStackViewModel")?.opt("text")).ifBlank { null }
      },
      description = text(header.optJSONObject("description")?.optJSONObject("musicDescriptionShelfRenderer")?.opt("description")).ifBlank { null },
      thumb = thumbOf(header.opt("thumbnail")),
      editable = editableHeader != null,
      privacy = editableHeader?.optJSONObject("editHeader")?.optJSONObject("musicPlaylistEditHeaderRenderer")?.optString("privacy", "")?.ifBlank { null },
      tracks = tracks,
      fetchedAt = System.currentTimeMillis(),
      found = tracks.isNotEmpty() || title.isNotBlank()
    )
  }

  fun parseAlbum(id: String, res: JSONObject): AlbumDetail {
    val header = (findFirst(res, "musicResponsiveHeaderRenderer") as? JSONObject)
      ?: (findFirst(res, "musicDetailHeaderRenderer") as? JSONObject)
      ?: JSONObject()
    val shelf = findFirst(res, "musicShelfRenderer") as? JSONObject
    val title = text(header.opt("title"))
    val thumb = thumbOf(header.opt("thumbnail"))
    val artists = readMeta(listOf(header.optJSONObject("straplineTextOne")?.optJSONArray("runs"))).artists
    val subtitleParts = segments(header.optJSONObject("subtitle")?.optJSONArray("runs")).map { seg ->
      seg.joinToString("") { it.optString("text", "") }.trim()
    }
    val tracks = mutableListOf<Track>()
    val contents = shelf?.optJSONArray("contents")
    if (contents != null) {
      for (i in 0 until contents.length()) {
        val parsed = parseListItem(contents.optJSONObject(i)?.optJSONObject("musicResponsiveListItemRenderer")) as? ParsedItem.TrackItem ?: continue
        val t = parsed.track
        tracks.add(
          t.copy(
            album = AlbumRef(name = title, id = id),
            thumb = t.thumb ?: thumb,
            artists = t.artists.ifEmpty { artists },
            isVideo = null,
            setVideoId = null
          )
        )
      }
    }
    return AlbumDetail(
      id = id,
      title = title,
      artists = artists,
      kind = subtitleParts.firstOrNull(),
      year = subtitleParts.firstOrNull { Regex("^\\d{4}$").matches(it) },
      info = text(header.opt("secondSubtitle")).ifBlank { null },
      thumb = thumb,
      description = text(header.optJSONObject("description")?.optJSONObject("musicDescriptionShelfRenderer")?.opt("description")).ifBlank { null },
      playlistId = findFirst(shelf, "playlistId") as? String,
      tracks = tracks
    )
  }

  fun parseArtist(id: String, res: JSONObject): ArtistDetail {
    val headerObj = res.optJSONObject("header")
    val header = headerObj?.optJSONObject("musicImmersiveHeaderRenderer")
      ?: headerObj?.optJSONObject("musicVisualHeaderRenderer")
      ?: headerObj?.optJSONObject("musicHeaderRenderer")
      ?: JSONObject()
    val shelf = findFirst(res.opt("contents"), "musicShelfRenderer") as? JSONObject
    val topSongs = mutableListOf<Track>()
    val contents = shelf?.optJSONArray("contents")
    if (contents != null) {
      for (i in 0 until contents.length()) {
        val parsed = parseListItem(contents.optJSONObject(i)?.optJSONObject("musicResponsiveListItemRenderer")) as? ParsedItem.TrackItem ?: continue
        topSongs.add(parsed.track)
      }
    }
    val allSongs = shelf?.optJSONObject("bottomEndpoint")?.optJSONObject("browseEndpoint")?.optString("browseId", "")?.ifBlank { null }
      ?: shelf?.optJSONObject("title")?.optJSONArray("runs")?.optJSONObject(0)?.optJSONObject("navigationEndpoint")?.optJSONObject("browseEndpoint")?.optString("browseId", "")?.ifBlank { null }
    return ArtistDetail(
      id = id,
      name = text(header.opt("title")),
      thumb = thumbOf(header.opt("thumbnail") ?: header.opt("foregroundThumbnail")),
      description = text(header.opt("description")).ifBlank { null },
      audience = text(header.opt("monthlyListenerCount")).ifBlank { null },
      topSongs = topSongs,
      songsPlaylistId = allSongs?.let { stripVL(it) },
      shelves = parseShelves(res.opt("contents"))
    )
  }

  fun parseWatchQueue(res: JSONObject): List<Track> {
    val panels = mutableListOf<JSONObject>()
    fun walk(node: Any?) {
      when (node) {
        is JSONArray -> for (i in 0 until node.length()) walk(node.opt(i))
        is JSONObject -> {
          val keys = node.keys()
          while (keys.hasNext()) {
            val k = keys.next()
            if (k == "counterpart") continue
            if (k == "playlistPanelVideoRenderer") node.optJSONObject(k)?.let { panels.add(it) }
            else walk(node.opt(k))
          }
        }
      }
    }
    walk(res)
    val tracks = mutableListOf<Track>()
    val seen = HashSet<String>()
    for (v in panels) {
      val t = parsePanelVideo(v) ?: continue
      if (seen.add(t.videoId)) tracks.add(t)
    }
    return tracks
  }

  fun parseHistory(res: JSONObject): List<HistorySection> {
    val sections = mutableListOf<HistorySection>()
    for (raw in findAll(res, "musicShelfRenderer")) {
      val shelf = raw as? JSONObject ?: continue
      val heading = text(shelf.opt("title"))
      val tracks = mutableListOf<Track>()
      val contents = shelf.optJSONArray("contents") ?: continue
      for (i in 0 until contents.length()) {
        val parsed = parseListItem(contents.optJSONObject(i)?.optJSONObject("musicResponsiveListItemRenderer")) as? ParsedItem.TrackItem ?: continue
        tracks.add(parsed.track)
      }
      if (heading.isNotBlank() && tracks.isNotEmpty()) sections.add(HistorySection(heading, tracks))
    }
    return sections
  }
}
