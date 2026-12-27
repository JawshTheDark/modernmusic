package com.modernmusic.android.player

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.media.AudioDeviceCallback
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.net.Uri
import android.net.wifi.WifiManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.service.quicksettings.TileService
import android.support.v4.media.MediaBrowserCompat
import android.support.v4.media.MediaDescriptionCompat
import android.support.v4.media.MediaMetadataCompat
import android.support.v4.media.session.MediaSessionCompat
import android.support.v4.media.session.PlaybackStateCompat
import androidx.core.app.NotificationCompat
import androidx.media.MediaBrowserServiceCompat
import androidx.media.app.NotificationCompat.MediaStyle
import androidx.media.session.MediaButtonReceiver
import com.modernmusic.android.MainActivity
import com.modernmusic.android.ModernMusicApp
import com.modernmusic.android.R
import com.modernmusic.android.model.Track
import com.modernmusic.android.tile.ModernMusicTileService
import com.modernmusic.android.widget.ModernMusicWidgetProvider
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.net.URL

class PlaybackService : MediaBrowserServiceCompat() {
  companion object {
    private const val CHANNEL_ID = "modern_music_playback"
    private const val NOTIFICATION_ID = 1001
    private const val ACTION_START = "com.modernmusic.android.START_SERVICE"
    private const val ACTION_RESUME_DESKTOP = "com.modernmusic.android.RESUME_DESKTOP"

    private const val ROOT_ID = "root"
    private const val NODE_LIKED = "liked"
    private const val NODE_PLAYLISTS = "playlists"
    private const val NODE_SONGS = "songs"
    private const val NODE_TOP = "top"
    private const val NODE_RECENT = "recent"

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
  private var noisyDesktopOffer = false
  private var audioDeviceCallback: AudioDeviceCallback? = null

  private val noisyReceiver = object : BroadcastReceiver() {
    override fun onReceive(context: Context?, intent: Intent?) {
      if (intent?.action == AudioManager.ACTION_AUDIO_BECOMING_NOISY) {
        val app = application as ModernMusicApp
        if (app.coordinator.isPlayingOnPhoneNow()) {
          noisyDesktopOffer = app.coordinator.remote.isConnected() && app.coordinator.hostRole.value != "guest"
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
        override fun onPlayFromMediaId(mediaId: String?, extras: Bundle?) {
          if (!mediaId.isNullOrBlank()) handlePlayFromMediaId(mediaId)
        }
        override fun onPlayFromSearch(query: String?, extras: Bundle?) {
          handlePlayFromSearch(query.orEmpty())
        }
      })
      isActive = true
    }
    sessionToken = session.sessionToken

    registerReceiver(noisyReceiver, IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY))

    val am = getSystemService(AudioManager::class.java)
    if (am != null) {
      var suppressInitial = true
      Handler(Looper.getMainLooper()).post { suppressInitial = false }
      val cb = object : AudioDeviceCallback() {
        override fun onAudioDevicesAdded(addedDevices: Array<out AudioDeviceInfo>) {
          if (suppressInitial) return
          val bt = addedDevices.firstOrNull { d ->
            d.isSink && (
              d.type == AudioDeviceInfo.TYPE_BLUETOOTH_A2DP ||
              d.type == AudioDeviceInfo.TYPE_BLUETOOTH_SCO ||
              (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && (
                d.type == AudioDeviceInfo.TYPE_BLE_HEADSET ||
                d.type == AudioDeviceInfo.TYPE_BLE_SPEAKER
              ))
            )
          }
          if (bt != null) {
            (application as ModernMusicApp).coordinator.onBluetoothAudioConnected(bt.productName?.toString())
          }
        }
      }
      audioDeviceCallback = cb
      am.registerAudioDeviceCallback(cb, Handler(Looper.getMainLooper()))
    }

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
          noisyDesktopOffer = false
          acquireWakeLock()
        } else {
          releaseWakeLock()
        }
        if (coordinator.isRemoteMode()) noisyDesktopOffer = false

        ModernMusicWidgetProvider.notifyPlaybackChanged(this@PlaybackService)
        runCatching {
          TileService.requestListeningState(this@PlaybackService, ComponentName(this@PlaybackService, ModernMusicTileService::class.java))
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
    val coord = (application as ModernMusicApp).coordinator

    val builder = NotificationCompat.Builder(this, CHANNEL_ID)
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

    if (noisyDesktopOffer && !isPlaying && !coord.isRemoteMode() && coord.remote.isConnected() && coord.hostRole.value != "guest") {
      val deskPi = PendingIntent.getService(
        this,
        42,
        Intent(this, PlaybackService::class.java).setAction(ACTION_RESUME_DESKTOP),
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
      )
      builder.addAction(android.R.drawable.ic_media_ff, "Resume on PC", deskPi)
    }

    return builder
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
    if (intent?.action == ACTION_RESUME_DESKTOP) {
      noisyDesktopOffer = false
      val coord = (application as ModernMusicApp).coordinator
      if (coord.remote.isConnected() && coord.hostRole.value != "guest") {
        coord.switchToDesktop(transferPlayback = true)
      }
      return START_STICKY
    }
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
    audioDeviceCallback?.let { cb ->
      getSystemService(AudioManager::class.java)?.unregisterAudioDeviceCallback(cb)
    }
    audioDeviceCallback = null
    releaseWakeLock()
    session.isActive = false
    session.release()
    scope.cancel()
    super.onDestroy()
  }

  // ---- Android Auto MediaBrowserServiceCompat ----

  override fun onGetRoot(clientPackageName: String, clientUid: Int, rootHints: Bundle?): BrowserRoot {
    return BrowserRoot(ROOT_ID, null)
  }

  override fun onLoadChildren(parentId: String, result: Result<MutableList<MediaBrowserCompat.MediaItem>>) {
    val coord = (application as ModernMusicApp).coordinator
    val children = mutableListOf<MediaBrowserCompat.MediaItem>()

    when {
      parentId == ROOT_ID -> {
        children.add(browsableItem(NODE_LIKED, "Liked Music", "Your liked tracks"))
        children.add(browsableItem(NODE_PLAYLISTS, "Playlists", "${coord.playlists.value.size} playlists"))
        children.add(browsableItem(NODE_SONGS, "Song List", "Extracted library tracks"))
        children.add(browsableItem(NODE_TOP, "Most Played", "Top tracks across devices"))
        children.add(browsableItem(NODE_RECENT, "Recently Played", "Latest listening history"))
      }
      parentId == NODE_PLAYLISTS -> {
        coord.playlists.value.take(60).forEach { pl ->
          val title = if (pl.id == "LM") "Liked Music" else pl.title
          val count = coord.playlistDetails.value[pl.id]?.tracks?.size
          val sub = if (count != null) "$count songs" else pl.subtitle?.ifBlank { null } ?: "Playlist"
          children.add(browsableItem("pl:${pl.id}", title, sub, pl.thumb))
        }
      }
      parentId == NODE_LIKED -> {
        val tracks = coord.playlistDetails.value["LM"]?.tracks.orEmpty()
        tracks.filter { it.unavailable != true }.take(80).forEach { t ->
          children.add(playableItem("trk:LM:${t.videoId}", t))
        }
      }
      parentId.startsWith("pl:") -> {
        val pid = parentId.removePrefix("pl:")
        val detail = coord.playlistDetails.value[pid]
        if (detail != null) {
          detail.tracks.filter { it.unavailable != true }.take(100).forEach { t ->
            children.add(playableItem("trk:$pid:${t.videoId}", t))
          }
        } else {
          result.detach()
          scope.launch {
            val loaded = runCatching { coord.loadAndCachePlaylist(pid) }.getOrNull()
            val list = loaded?.tracks.orEmpty()
              .filter { it.unavailable != true }
              .take(100)
              .mapTo(mutableListOf()) { t -> playableItem("trk:$pid:${t.videoId}", t) }
            result.sendResult(list)
          }
          return
        }
      }
      parentId == NODE_SONGS -> {
        val seen = HashSet<String>()
        val all = buildList {
          coord.playlistDetails.value.values.forEach { d ->
            d.tracks.forEach { t ->
              if (t.unavailable != true && seen.add(t.videoId)) add(t)
            }
          }
        }
        all.take(100).forEach { t -> children.add(playableItem("trk:songs:${t.videoId}", t)) }
      }
      parentId == NODE_TOP -> {
        val known = coord.knownTracks.value
        val stats = coord.stats.value
        val sorted = stats.entries
          .sortedByDescending { it.value.plays }
          .mapNotNull { known[it.key] }
          .filter { it.unavailable != true }
          .take(80)
        sorted.forEach { t -> children.add(playableItem("trk:top:${t.videoId}", t)) }
      }
      parentId == NODE_RECENT -> {
        val known = coord.knownTracks.value
        val stats = coord.stats.value
        val sorted = stats.entries
          .sortedByDescending { it.value.last }
          .mapNotNull { known[it.key] }
          .filter { it.unavailable != true }
          .take(80)
        sorted.forEach { t -> children.add(playableItem("trk:recent:${t.videoId}", t)) }
      }
    }

    result.sendResult(children)
  }

  private fun browsableItem(id: String, title: String, subtitle: String, thumbUrl: String? = null): MediaBrowserCompat.MediaItem {
    val desc = MediaDescriptionCompat.Builder()
      .setMediaId(id)
      .setTitle(title)
      .setSubtitle(subtitle)
      .apply { if (!thumbUrl.isNullOrBlank()) setIconUri(Uri.parse(thumbUrl)) }
      .build()
    return MediaBrowserCompat.MediaItem(desc, MediaBrowserCompat.MediaItem.FLAG_BROWSABLE)
  }

  private fun playableItem(mediaId: String, track: Track): MediaBrowserCompat.MediaItem {
    val desc = MediaDescriptionCompat.Builder()
      .setMediaId(mediaId)
      .setTitle(track.title)
      .setSubtitle(track.artistNames())
      .setDescription(track.album?.name)
      .apply { if (!track.thumb.isNullOrBlank()) setIconUri(Uri.parse(track.thumb)) }
      .build()
    return MediaBrowserCompat.MediaItem(desc, MediaBrowserCompat.MediaItem.FLAG_PLAYABLE)
  }

  private fun handlePlayFromMediaId(mediaId: String) {
    val coord = (application as ModernMusicApp).coordinator
    if (!mediaId.startsWith("trk:")) return
    val rest = mediaId.removePrefix("trk:")
    val sep = rest.indexOf(':')
    if (sep <= 0) return
    val source = rest.substring(0, sep)
    val videoId = rest.substring(sep + 1)

    val tracks: List<Track> = when (source) {
      "songs" -> {
        val seen = HashSet<String>()
        buildList {
          coord.playlistDetails.value.values.forEach { d ->
            d.tracks.forEach { t -> if (t.unavailable != true && seen.add(t.videoId)) add(t) }
          }
        }
      }
      "top" -> coord.stats.value.entries.sortedByDescending { it.value.plays }.mapNotNull { coord.knownTracks.value[it.key] }
      "recent" -> coord.stats.value.entries.sortedByDescending { it.value.last }.mapNotNull { coord.knownTracks.value[it.key] }
      else -> coord.playlistDetails.value[source]?.tracks.orEmpty()
    }
    val idx = tracks.indexOfFirst { it.videoId == videoId }.coerceAtLeast(0)
    if (tracks.isNotEmpty()) {
      coord.playTracks(tracks, idx)
    }
  }

  private fun handlePlayFromSearch(query: String) {
    val coord = (application as ModernMusicApp).coordinator
    val q = query.trim()
    if (q.isEmpty()) {
      coord.play()
      return
    }
    scope.launch {
      val res = runCatching { coord.yt.search(q, "songs") }.getOrNull()
        ?: runCatching { coord.yt.search(q) }.getOrNull()
      val list = res?.tracks.orEmpty().ifEmpty { res?.videos.orEmpty() }
      if (list.isNotEmpty()) coord.playTracks(list, 0)
    }
  }
}
