package com.modernmusic.android.player

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import java.util.concurrent.ConcurrentHashMap

object GenreClient {
  private val memoryCache = ConcurrentHashMap<String, String>()
  private val missingCache = ConcurrentHashMap.newKeySet<String>()

  private val NOISY_PAREN = Regex(
    """\((?:[^)]*(?:remaster|official|lyric|audio|video|version|edit|feat\.?|ft\.?|live|acoustic|deluxe)[^)]*)\)""",
    RegexOption.IGNORE_CASE
  )
  private val BRACKETS = Regex("""\[[^\]]*]""")
  private val FEAT = Regex("""\b(?:feat\.?|ft\.)\s+[^-,]+""", RegexOption.IGNORE_CASE)
  private val NON_ALNUM = Regex("""[^\p{L}\p{N}\s]""")
  private val MULTI_SPACE = Regex("""\s+""")

  fun cleanQuery(raw: String): String =
    raw
      .replace(NOISY_PAREN, " ")
      .replace(BRACKETS, " ")
      .replace(FEAT, " ")
      .replace(MULTI_SPACE, " ")
      .trim()

  private fun norm(raw: String): String =
    cleanQuery(raw)
      .lowercase()
      .replace(NON_ALNUM, " ")
      .replace(MULTI_SPACE, " ")
      .trim()

  fun pickBestGenre(title: String, artist: String, results: List<Triple<String, String, String>>): String? {
    val wantTitle = norm(title)
    val wantArtist = norm(artist.substringBefore(","))
    var bestScore = -1
    var bestGenre: String? = null

    for ((resArtist, resTitle, resGenre) in results) {
      val genre = resGenre.trim()
      if (genre.isEmpty()) continue
      val gotTitle = norm(resTitle)
      val gotArtist = norm(resArtist)
      var score = 0
      if (wantTitle.isNotEmpty() && gotTitle.isNotEmpty()) {
        if (gotTitle == wantTitle) score += 4
        else if (gotTitle.contains(wantTitle) || wantTitle.contains(gotTitle)) score += 2
      }
      if (wantArtist.isNotEmpty() && gotArtist.isNotEmpty()) {
        if (gotArtist == wantArtist) score += 4
        else if (gotArtist.contains(wantArtist) || wantArtist.contains(gotArtist)) score += 2
      }
      if (score < 2 && wantArtist.isNotEmpty()) continue
      if (!genre.equals("Music", ignoreCase = true)) score += 1
      if (score > bestScore) {
        bestScore = score
        bestGenre = genre
      }
    }
    return bestGenre
  }

  suspend fun lookup(title: String, artist: String): String? = withContext(Dispatchers.IO) {
    val cleanTitle = cleanQuery(title).ifBlank { title.trim() }
    if (cleanTitle.isBlank()) return@withContext null
    val primaryArtist = cleanQuery(artist.substringBefore(",")).ifBlank { artist.substringBefore(",").trim() }
    val key = "${norm(primaryArtist)}|${norm(cleanTitle)}"
    memoryCache[key]?.let { return@withContext it }
    if (missingCache.contains(key)) return@withContext null

    val term = listOf(primaryArtist, cleanTitle).filter { it.isNotBlank() }.joinToString(" ")
    val url = "https://itunes.apple.com/search?media=music&entity=song&limit=5&term=" +
      URLEncoder.encode(term, "UTF-8")

    runCatching {
      val conn = (URL(url).openConnection() as HttpURLConnection).apply {
        connectTimeout = 8000
        readTimeout = 8000
        setRequestProperty("Accept", "application/json")
      }
      if (conn.responseCode !in 200..299) {
        conn.disconnect()
        return@withContext null
      }
      val body = conn.inputStream.bufferedReader().use { it.readText() }
      conn.disconnect()

      val arr = JSONObject(body).optJSONArray("results") ?: return@withContext null
      val list = buildList {
        for (i in 0 until arr.length()) {
          val obj = arr.optJSONObject(i) ?: continue
          add(
            Triple(
              obj.optString("artistName", ""),
              obj.optString("trackName", ""),
              obj.optString("primaryGenreName", "")
            )
          )
        }
      }
      val genre = pickBestGenre(title, artist, list)
      if (genre != null) memoryCache[key] = genre else missingCache.add(key)
      genre
    }.getOrNull()
  }
}
