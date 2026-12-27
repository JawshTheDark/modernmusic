package com.modernmusic.android.data

import android.content.Context
import android.os.Build
import com.modernmusic.android.model.PairedDesktop
import com.modernmusic.android.model.RemotePlaybackSnapshot
import com.modernmusic.android.model.Track
import com.modernmusic.android.model.TrackStat
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import java.util.UUID

class AppPreferences(context: Context) {
  private val prefs = context.getSharedPreferences("modern_music_prefs", Context.MODE_PRIVATE)
  private val json = Json { ignoreUnknownKeys = true; encodeDefaults = true }

  val deviceId: String
    get() {
      val existing = prefs.getString("device_id", null)
      if (!existing.isNullOrBlank()) return existing
      val created = UUID.randomUUID().toString()
      prefs.edit().putString("device_id", created).apply()
      return created
    }

  var deviceName: String
    get() {
      val stored = prefs.getString("device_name", null)
      if (!stored.isNullOrBlank()) return stored
      val model = Build.MODEL?.trim().orEmpty()
      val manufacturer = Build.MANUFACTURER?.trim().orEmpty()
      val label = when {
        model.isBlank() -> "Android Phone"
        manufacturer.isNotBlank() && !model.startsWith(manufacturer, ignoreCase = true) -> "$manufacturer $model"
        else -> model
      }
      return label.take(50)
    }
    set(value) {
      prefs.edit().putString("device_name", value.trim().take(50)).apply()
    }

  var allowGuest: Boolean
    get() = prefs.getBoolean("allow_guest", false)
    set(value) = prefs.edit().putBoolean("allow_guest", value).apply()

  var autoBluetoothHandoff: Boolean
    get() = prefs.getBoolean("auto_bluetooth_handoff", false)
    set(value) = prefs.edit().putBoolean("auto_bluetooth_handoff", value).apply()

  var pairedDesktops: List<PairedDesktop>
    get() {
      val raw = prefs.getString("paired_desktops", null) ?: return emptyList()
      return runCatching { json.decodeFromString<List<PairedDesktop>>(raw) }.getOrDefault(emptyList())
    }
    set(value) {
      prefs.edit().putString("paired_desktops", json.encodeToString(value)).apply()
    }

  fun savePairedDesktop(desktop: PairedDesktop) {
    val next = pairedDesktops.filterNot { it.serverId == desktop.serverId } + desktop
    pairedDesktops = next.sortedByDescending { it.lastConnectedAt }
  }

  fun removePairedDesktop(serverId: String) {
    pairedDesktops = pairedDesktops.filterNot { it.serverId == serverId }
  }

  var lastSession: RemotePlaybackSnapshot?
    get() {
      val raw = prefs.getString("last_session", null) ?: return null
      return runCatching { json.decodeFromString<RemotePlaybackSnapshot>(raw) }.getOrNull()
    }
    set(value) {
      if (value == null) prefs.edit().remove("last_session").apply()
      else prefs.edit().putString("last_session", json.encodeToString(value)).apply()
    }

  var localStats: Map<String, TrackStat>
    get() {
      val raw = prefs.getString("local_stats", null) ?: return emptyMap()
      return runCatching { json.decodeFromString<Map<String, TrackStat>>(raw) }.getOrDefault(emptyMap())
    }
    set(value) {
      prefs.edit().putString("local_stats", json.encodeToString(value)).apply()
    }

  var knownTracks: Map<String, Track>
    get() {
      val raw = prefs.getString("known_tracks", null) ?: return emptyMap()
      return runCatching { json.decodeFromString<Map<String, Track>>(raw) }.getOrDefault(emptyMap())
    }
    set(value) {
      prefs.edit().putString("known_tracks", json.encodeToString(value)).apply()
    }

  var localGenres: Map<String, String>
    get() {
      val raw = prefs.getString("local_genres", null) ?: return emptyMap()
      return runCatching { json.decodeFromString<Map<String, String>>(raw) }.getOrDefault(emptyMap())
    }
    set(value) {
      prefs.edit().putString("local_genres", json.encodeToString(value)).apply()
    }

  fun recordLocalPlay(track: Track) {
    val curStats = localStats.toMutableMap()
    val prev = curStats[track.videoId]
    curStats[track.videoId] = TrackStat(plays = (prev?.plays ?: 0) + 1, last = System.currentTimeMillis())
    localStats = curStats

    val curKnown = knownTracks.toMutableMap()
    curKnown[track.videoId] = track.copy(setVideoId = null)
    if (curKnown.size > 600) {
      val oldest = curStats.entries.sortedBy { it.value.last }.take(curKnown.size - 500).map { it.key }
      oldest.forEach { curKnown.remove(it) }
    }
    knownTracks = curKnown
  }
}
