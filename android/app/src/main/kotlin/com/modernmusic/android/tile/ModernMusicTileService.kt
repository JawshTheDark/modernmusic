package com.modernmusic.android.tile

import android.content.Intent
import android.os.Build
import android.service.quicksettings.Tile
import android.service.quicksettings.TileService
import com.modernmusic.android.MainActivity
import com.modernmusic.android.ModernMusicApp
import com.modernmusic.android.model.OutputMode

/**
 * Quick Settings tile displaying the active track / output target and toggling playback cleanly.
 */
class ModernMusicTileService : TileService() {
  override fun onStartListening() {
    super.onStartListening()
    refreshTile()
  }

  override fun onClick() {
    super.onClick()
    val app = application as ModernMusicApp
    val snap = app.coordinator.playback.value
    if (snap.queue.getOrNull(snap.index) == null) {
      val launch = Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
        val pi = android.app.PendingIntent.getActivity(
          this,
          0,
          launch,
          android.app.PendingIntent.FLAG_UPDATE_CURRENT or android.app.PendingIntent.FLAG_IMMUTABLE
        )
        startActivityAndCollapse(pi)
      } else {
        @Suppress("DEPRECATION")
        startActivityAndCollapse(launch)
      }
      return
    }
    app.coordinator.toggle()
    refreshTile(toggledOptimistically = true)
  }

  private fun refreshTile(toggledOptimistically: Boolean = false) {
    val tile = qsTile ?: return
    val app = application as ModernMusicApp
    val snap = app.coordinator.playback.value
    val mode = app.coordinator.outputMode.value
    val item = snap.queue.getOrNull(snap.index)
    val wasPlaying = snap.status == "playing" || snap.status == "loading" || snap.status == "buffering"
    val playing = if (toggledOptimistically) !wasPlaying else wasPlaying

    if (item == null) {
      tile.label = "Modern Music"
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
        tile.subtitle = if (mode == OutputMode.DESKTOP) "Desktop connected" else "Open app"
      }
      tile.state = Tile.STATE_INACTIVE
    } else {
      tile.label = item.track.title
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
        val artist = item.track.artists.joinToString(", ") { it.name }.ifBlank { "Modern Music" }
        val targetTag = if (mode == OutputMode.DESKTOP) {
          app.coordinator.connectedDesktopName() ?: "Desktop"
        } else {
          "Phone"
        }
        tile.subtitle = "$artist • $targetTag"
      }
      tile.state = if (playing) Tile.STATE_ACTIVE else Tile.STATE_INACTIVE
    }
    tile.updateTile()
  }
}
