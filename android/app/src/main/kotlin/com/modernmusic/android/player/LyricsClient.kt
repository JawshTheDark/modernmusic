package com.modernmusic.android.player

import com.modernmusic.android.model.Lyrics
import com.modernmusic.android.model.SharedLinkInfo
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.TimeUnit
import kotlin.math.abs

data class LrcLine(val atSeconds: Double, val text: String)

object LyricsClient {
  private val http = OkHttpClient.Builder()
    .connectTimeout(10, TimeUnit.SECONDS)
    .readTimeout(12, TimeUnit.SECONDS)
    .build()

  private val LRC_TAG = Regex("\\[(\\d+):(\\d+(?:\\.\\d+)?)\\]")
  private val ANY_TAG = Regex("\\[[^\\]]*\\]")

  fun parseLrc(synced: String): List<LrcLine> {
    val out = mutableListOf<LrcLine>()
    for (raw in synced.lines()) {
      val matches = LRC_TAG.findAll(raw).toList()
      if (matches.isEmpty()) continue
      val words = raw.replace(ANY_TAG, "").trim()
      for (m in matches) {
        val min = m.groupValues[1].toDoubleOrNull() ?: continue
        val sec = m.groupValues[2].toDoubleOrNull() ?: continue
        out.add(LrcLine(min * 60.0 + sec, words))
      }
    }
    return out.sortedBy { it.atSeconds }
  }

  suspend fun lookup(title: String, artist: String, album: String?, durationSec: Int?): Lyrics? = withContext(Dispatchers.IO) {
    if (title.isBlank()) return@withContext null
    if (artist.isNotBlank() && durationSec != null && durationSec > 0) {
      val url = "https://lrclib.net/api/get".toHttpUrl().newBuilder()
        .addQueryParameter("track_name", title.take(200))
        .addQueryParameter("artist_name", artist.take(200))
        .addQueryParameter("duration", durationSec.toString())
        .apply { if (!album.isNullOrBlank()) addQueryParameter("album_name", album.take(200)) }
        .build()
      val hit = fetchJson(url.toString())?.let { pick(JSONObject(it)) }
      if (hit != null) return@withContext hit
    }
    val searchUrl = "https://lrclib.net/api/search".toHttpUrl().newBuilder()
      .addQueryParameter("track_name", title.take(200))
      .apply { if (artist.isNotBlank()) addQueryParameter("artist_name", artist.take(200)) }
      .build()
    val raw = fetchJson(searchUrl.toString()) ?: return@withContext null
    val arr = runCatching { JSONArray(raw) }.getOrNull() ?: return@withContext null
    if (arr.length() == 0) return@withContext null
    val want = durationSec?.toDouble() ?: 0.0
    var best: JSONObject? = null
    var bestScore = Double.MAX_VALUE
    for (i in 0 until arr.length()) {
      val row = arr.optJSONObject(i) ?: continue
      val d = row.optDouble("duration", -1.0)
      val synced = row.optString("syncedLyrics", "").isNotBlank()
      val score = (if (want > 0 && d > 0) abs(d - want) else 5.0) + (if (synced) 0.0 else 3.0)
      if (score < bestScore) {
        bestScore = score
        best = row
      }
    }
    return@withContext best?.let { pick(it) }
  }

  private fun pick(row: JSONObject): Lyrics? {
    val synced = row.optString("syncedLyrics", "").trim().ifBlank { null }
    val plain = row.optString("plainLyrics", "").trim().ifBlank { null }
    val inst = row.optBoolean("instrumental", false)
    return if (synced != null || plain != null || inst) Lyrics(synced, plain, if (inst) true else null) else null
  }

  private fun fetchJson(url: String): String? {
    val req = Request.Builder()
      .url(url)
      .header("User-Agent", "ModernMusic-Android (https://github.com/JawshTheDark/modernmusic)")
      .build()
    return runCatching {
      http.newCall(req).execute().use { res -> if (res.isSuccessful) res.body?.string() else null }
    }.getOrNull()
  }
}

object ShareLookup {
  private val http = OkHttpClient.Builder()
    .followRedirects(true)
    .connectTimeout(10, TimeUnit.SECONDS)
    .readTimeout(12, TimeUnit.SECONDS)
    .build()

  private val ALLOWED_HOSTS = listOf(
    "open.spotify.com", "spotify.link", "music.apple.com",
    "song.link", "album.link", "odesli.co",
    "tidal.com", "deezer.com", "deezer.page.link", "soundcloud.com", "bandcamp.com"
  )

  fun isMusicUrl(text: String): Boolean {
    val t = text.trim()
    return t.startsWith("https://") && (
      t.contains("youtube.com") || t.contains("youtu.be") ||
        ALLOWED_HOSTS.any { t.contains(it) }
      )
  }

  suspend fun lookup(raw: String): SharedLinkInfo = withContext(Dispatchers.IO) {
    val req = Request.Builder()
      .url(raw.trim())
      .header("User-Agent", "Mozilla/5.0 (compatible; ModernMusic link preview)")
      .build()
    http.newCall(req).execute().use { res ->
      if (!res.isSuccessful) error("Link returned ${res.code}")
      val finalUrl = res.request.url
      val html = res.body?.string()?.take(400_000).orEmpty()
      fun meta(prop: String): String? {
        val r1 = Regex("<meta[^>]*(?:property|name)=[\"']$prop[\"'][^>]*content=\"([^\"]*)\"", RegexOption.IGNORE_CASE)
        val r2 = Regex("<meta[^>]*content=\"([^\"]*)\"[^>]*(?:property|name)=[\"']$prop[\"']", RegexOption.IGNORE_CASE)
        return (r1.find(html)?.groupValues?.getOrNull(1) ?: r2.find(html)?.groupValues?.getOrNull(1))?.trim()?.ifBlank { null }
      }
      val titleTag = Regex("<title[^>]*>([^<]*)</title>", RegexOption.IGNORE_CASE).find(html)?.groupValues?.getOrNull(1)?.trim()
      SharedLinkInfo(
        host = finalUrl.host,
        path = finalUrl.encodedPath + (finalUrl.encodedQuery?.let { "?$it" } ?: ""),
        title = meta("og:title") ?: meta("twitter:title") ?: titleTag,
        description = meta("og:description") ?: meta("twitter:description"),
        type = meta("og:type")
      )
    }
  }
}
