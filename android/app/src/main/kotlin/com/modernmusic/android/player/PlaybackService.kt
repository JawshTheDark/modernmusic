package com.modernmusic.android.player

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.media.AudioManager
import android.net.wifi.WifiManager
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import android.support.v4.media.MediaMetadataCompat
import android.support.v4.media.session.MediaSessionCompat
import android.support.v4.media.session.PlaybackStateCompat
import androidx.core.app.NotificationCompat
import androidx.media.app.NotificationCompat.MediaStyle
import androidx.media.session.MediaButtonReceiver
import com.modernmusic.android.MainActivity
import com.modernmusic.android.ModernMusicApp
import com.modernmusic.android.R
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.net.URL

class PlaybackService : Service() {
  companion object {
    private const val CHANNEL_ID = "modern_music_playback"
    private const val NOTIFICATION_ID = 1001
    private const val ACTION_START = "com.modernmusic.android.START_SERVICE"

    fun ensureStarted(context: Context) {
      val intent = Intent(context, PlaybackService::class.java).setAction(ACTION_START)
      runCatching {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
          context.startForegroundService(intent)
        } else {
          context.startService(intent)
        }
      }
    }
  }

  private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
  private lateinit var session: MediaSessionCompat
  private var wakeLock: PowerManager.WakeLock? = null
  private var wifiLock: WifiManager.WifiLock? = null
  private var foregroundStarted = false
  private var lastArtUrl: String? = null
  private var cachedArt: Bitmap? = null

  private val noisyReceiver = object : BroadcastReceiver() {
    override fun onReceive(context: Context?, intent: Intent?) {
      if (intent?.action == AudioManager.ACTION_AUDIO_BECOMING_NOISY) {
        val app = application as ModernMusicApp
        if (app.coordinator.isPlayingOnPhoneNow()) {
          app.coordinator.pause()
        }
      }
    }
  }

  override fun onCreate() {
    super.onCreate()
    createChannel()
    val pm = getSystemService(PowerManager::class.java)
    wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "ModernMusic::PlaybackWakeLock").apply {
      setReferenceCounted(false)
    }
    val wm = applicationContext.getSystemService(WifiManager::class.java)
    @Suppress("DEPRECATION")
    val wifiMode = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      WifiManager.WIFI_MODE_FULL_LOW_LATENCY
    } else {
      WifiManager.WIFI_MODE_FULL_HIGH_PERF
    }
    wifiLock = wm?.createWifiLock(wifiMode, "ModernMusic::PlaybackWifiLock")?.apply {
      setReferenceCounted(false)
    }

    session = MediaSessionCompat(this, "ModernMusicSession").apply {
      setCallback(object : MediaSessionCompat.Callback() {
        private val coord get() = (application as ModernMusicApp).coordinator
        override fun onPlay() = coord.play()
        override fun onPause() = coord.pause()
        override fun onSkipToNext() = coord.next()
        override fun onSkipToPrevious() = coord.prev()
        override fun onSeekTo(pos: Long) = coord.seek(pos / 1000.0)
        override fun onStop() = coord.pause()
      })
      isActive = true
    }

    registerReceiver(noisyReceiver, IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY))

    val coordinator = (application as ModernMusicApp).coordinator
    scope.launch {
      coordinator.playback.collectLatest { snap ->
        val item = snap.queue.getOrNull(snap.index)
        if (item == null) {
          releaseWakeLock()
          session.setPlaybackState(
            PlaybackStateCompat.Builder()
              .setState(PlaybackStateCompat.STATE_NONE, 0L, 1f)
              .build()
          )
          if (foregroundStarted) {
            stopForeground(STOP_FOREGROUND_REMOVE)
            foregroundStarted = false
          }
          return@collectLatest
        }

        val playingLocally = coordinator.isPlayingOnPhoneNow()
        val isPlaying = snap.status == "playing" || snap.status == "loading" || snap.status == "buffering"
        if (playingLocally && isPlaying) {
          acquireWakeLock()
        } else {
          releaseWakeLock()
        }

        val stateCode = when (snap.status) {
          "playing" -> PlaybackStateCompat.STATE_PLAYING
          "loading", "buffering" -> PlaybackStateCompat.STATE_BUFFERING
          "paused" -> PlaybackStateCompat.STATE_PAUSED
          else -> PlaybackStateCompat.STATE_STOPPED
        }
        val actions = PlaybackStateCompat.ACTION_PLAY or
          PlaybackStateCompat.ACTION_PAUSE or
          PlaybackStateCompat.ACTION_PLAY_PAUSE or
          PlaybackStateCompat.ACTION_SKIP_TO_NEXT or
          PlaybackStateCompat.ACTION_SKIP_TO_PREVIOUS or
          PlaybackStateCompat.ACTION_SEEK_TO or
          PlaybackStateCompat.ACTION_STOP

        session.setPlaybackState(
          PlaybackStateCompat.Builder()
            .setActions(actions)
            .setState(stateCode, (snap.time * 1000).toLong(), snap.rate.toFloat())
            .build()
        )

        val artUrl = item.track.thumb
        if (artUrl != lastArtUrl) {
          lastArtUrl = artUrl
          cachedArt = null
          if (!artUrl.isNullOrBlank()) {
            launch {
              val bmp = loadBitmap(artUrl)
              if (lastArtUrl == artUrl && bmp != null) {
                cachedArt = bmp
                updateMetadataAndNotification(item.track.title, item.track.artistNames(), item.track.album?.name, snap.duration, isPlaying, bmp)
              }
            }
          }
        }
        updateMetadataAndNotification(
          title = item.track.title,
          artist = if (coordinator.isRemoteMode()) "${item.track.artistNames()} • On ${coordinator.connectedDesktopName() ?: "Desktop"}" else item.track.artistNames(),
          album = item.track.album?.name,
          durationSec = snap.duration,
          isPlaying = isPlaying,
          art = cachedArt
        )
      }
    }
  }

  private fun updateMetadataAndNotification(
    title: String,
    artist: String,
    album: String?,
    durationSec: Double,
    isPlaying: Boolean,
    art: Bitmap?
  ) {
    val metaBuilder = MediaMetadataCompat.Builder()
      .putString(MediaMetadataCompat.METADATA_KEY_TITLE, title)
      .putString(MediaMetadataCompat.METADATA_KEY_ARTIST, artist)
      .putLong(MediaMetadataCompat.METADATA_KEY_DURATION, (durationSec * 1000).toLong().coerceAtLeast(0L))
    if (!album.isNullOrBlank()) metaBuilder.putString(MediaMetadataCompat.METADATA_KEY_ALBUM, album)
    if (art != null) metaBuilder.putBitmap(MediaMetadataCompat.METADATA_KEY_ALBUM_ART, art)
    session.setMetadata(metaBuilder.build())

    val notification = buildNotification(title, artist, isPlaying, art)
    if (!foregroundStarted) {
      startForeground(NOTIFICATION_ID, notification)
      foregroundStarted = true
    } else {
      getSystemService(NotificationManager::class.java).notify(NOTIFICATION_ID, notification)
    }
  }

  private fun buildNotification(title: String, artist: String, isPlaying: Boolean, art: Bitmap?): Notification {
    val openIntent = PendingIntent.getActivity(
      this,
      0,
      Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    )
    val prevIntent = MediaButtonReceiver.buildMediaButtonPendingIntent(this, PlaybackStateCompat.ACTION_SKIP_TO_PREVIOUS)
    val playPauseIntent = MediaButtonReceiver.buildMediaButtonPendingIntent(
      this,
      if (isPlaying) PlaybackStateCompat.ACTION_PAUSE else PlaybackStateCompat.ACTION_PLAY
    )
    val nextIntent = MediaButtonReceiver.buildMediaButtonPendingIntent(this, PlaybackStateCompat.ACTION_SKIP_TO_NEXT)

    return NotificationCompat.Builder(this, CHANNEL_ID)
      .setSmallIcon(R.drawable.ic_launcher_foreground)
      .setContentTitle(title)
      .setContentText(artist)
      .setLargeIcon(art)
      .setContentIntent(openIntent)
      .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
      .setOnlyAlertOnce(true)
      .setOngoing(isPlaying)
      .addAction(android.R.drawable.ic_media_previous, "Previous", prevIntent)
      .addAction(
        if (isPlaying) android.R.drawable.ic_media_pause else android.R.drawable.ic_media_play,
        if (isPlaying) "Pause" else "Play",
        playPauseIntent
      )
      .addAction(android.R.drawable.ic_media_next, "Next", nextIntent)
      .setStyle(
        MediaStyle()
          .setMediaSession(session.sessionToken)
          .setShowActionsInCompactView(0, 1, 2)
      )
      .build()
  }

  // Chromium's WebView owns AudioFocus via org.chromium.content.browser.AudioFocusDelegate
  // inside this same app UID/PID; requesting a second AudioFocusRequest here steals focus
  // between PlaybackService and WebView and immediately stops audio playback.
  private fun acquireWakeLock() {
    if (wakeLock?.isHeld == false) wakeLock?.acquire(60 * 60 * 1000L)
    if (wifiLock?.isHeld == false) runCatching { wifiLock?.acquire() }
  }

  private fun releaseWakeLock() {
    if (wakeLock?.isHeld == true) wakeLock?.release()
    if (wifiLock?.isHeld == true) runCatching { wifiLock?.release() }
  }

  private suspend fun loadBitmap(url: String): Bitmap? = withContext(Dispatchers.IO) {
    runCatching {
      URL(url).openStream().use { BitmapFactory.decodeStream(it) }
    }.getOrNull()
  }

  private fun createChannel() {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      val channel = NotificationChannel(CHANNEL_ID, "Playback", NotificationManager.IMPORTANCE_LOW).apply {
        description = "Music playback and remote controls"
        setShowBadge(false)
      }
      getSystemService(NotificationManager::class.java).createNotificationChannel(channel)
    }
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    MediaButtonReceiver.handleIntent(session, intent)
    if (!foregroundStarted && intent?.action == ACTION_START) {
      val item = (application as ModernMusicApp).coordinator.playback.value.let { it.queue.getOrNull(it.index) }
      if (item != null) {
        updateMetadataAndNotification(item.track.title, item.track.artistNames(), item.track.album?.name, 0.0, false, cachedArt)
      } else {
        startForeground(NOTIFICATION_ID, buildNotification("Modern Music", "Ready", false, null))
        foregroundStarted = true
      }
    }
    return START_STICKY
  }

  override fun onDestroy() {
    unregisterReceiver(noisyReceiver)
    releaseWakeLock()
    session.isActive = false
    session.release()
    scope.cancel()
    super.onDestroy()
  }

  override fun onBind(intent: Intent?): IBinder? = null
}
