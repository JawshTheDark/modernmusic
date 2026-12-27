package com.modernmusic.android.widget

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.widget.RemoteViews
import com.modernmusic.android.MainActivity
import com.modernmusic.android.ModernMusicApp
import com.modernmusic.android.R
import com.modernmusic.android.model.OutputMode

/**
 * Compact Home Screen widget displaying current track & output target with transport buttons.
 */
class ModernMusicWidgetProvider : AppWidgetProvider() {
  companion object {
    const val ACTION_PREV = "com.modernmusic.android.widget.PREV"
    const val ACTION_TOGGLE = "com.modernmusic.android.widget.TOGGLE"
    const val ACTION_NEXT = "com.modernmusic.android.widget.NEXT"

    fun notifyPlaybackChanged(context: Context) {
      val manager = AppWidgetManager.getInstance(context) ?: return
      val component = ComponentName(context, ModernMusicWidgetProvider::class.java)
      val ids = manager.getAppWidgetIds(component)
      if (ids.isEmpty()) return
      for (id in ids) {
        manager.updateAppWidget(id, buildViews(context))
      }
    }

    private fun actionPendingIntent(context: Context, action: String, code: Int): PendingIntent {
      val intent = Intent(context, ModernMusicWidgetProvider::class.java).setAction(action)
      return PendingIntent.getBroadcast(
        context,
        code,
        intent,
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
      )
    }

    private fun buildViews(context: Context): RemoteViews {
      val app = context.applicationContext as ModernMusicApp
      val snap = app.coordinator.playback.value
      val mode = app.coordinator.outputMode.value
      val item = snap.queue.getOrNull(snap.index)
      val isPlaying = snap.status == "playing" || snap.status == "loading" || snap.status == "buffering"

      val views = RemoteViews(context.packageName, R.layout.widget_modern_music)
      if (item == null) {
        views.setTextViewText(R.id.widget_title, "Modern Music")
        views.setTextViewText(
          R.id.widget_subtitle,
          if (mode == OutputMode.DESKTOP) "Connected to ${app.coordinator.connectedDesktopName() ?: "Desktop"}"
          else "Tap to browse library"
        )
        views.setImageViewResource(R.id.widget_toggle, android.R.drawable.ic_media_play)
      } else {
        val artist = item.track.artists.joinToString(", ") { it.name }.ifBlank { "Modern Music" }
        val target = if (mode == OutputMode.DESKTOP) {
          app.coordinator.connectedDesktopName() ?: "Desktop"
        } else {
          "Phone"
        }
        views.setTextViewText(R.id.widget_title, item.track.title)
        views.setTextViewText(R.id.widget_subtitle, "$artist • $target")
        views.setImageViewResource(
          R.id.widget_toggle,
          if (isPlaying) android.R.drawable.ic_media_pause else android.R.drawable.ic_media_play
        )
      }

      val openIntent = Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP)
      val openPi = PendingIntent.getActivity(
        context,
        10,
        openIntent,
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
      )
      views.setOnClickPendingIntent(R.id.widget_text_area, openPi)
      views.setOnClickPendingIntent(R.id.widget_icon, openPi)
      views.setOnClickPendingIntent(R.id.widget_prev, actionPendingIntent(context, ACTION_PREV, 11))
      views.setOnClickPendingIntent(R.id.widget_toggle, actionPendingIntent(context, ACTION_TOGGLE, 12))
      views.setOnClickPendingIntent(R.id.widget_next, actionPendingIntent(context, ACTION_NEXT, 13))
      return views
    }
  }

  override fun onUpdate(context: Context, appWidgetManager: AppWidgetManager, appWidgetIds: IntArray) {
    for (id in appWidgetIds) {
      appWidgetManager.updateAppWidget(id, buildViews(context))
    }
  }

  override fun onReceive(context: Context, intent: Intent) {
    super.onReceive(context, intent)
    val app = context.applicationContext as ModernMusicApp
    when (intent.action) {
      ACTION_PREV -> app.coordinator.prev()
      ACTION_TOGGLE -> app.coordinator.toggle()
      ACTION_NEXT -> app.coordinator.next()
    }
  }
}
