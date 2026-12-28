package com.modernmusic.android.player

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import com.modernmusic.android.data.AppPreferences
import com.modernmusic.android.model.Account
import com.modernmusic.android.model.Card
import com.modernmusic.android.model.OutputMode
import com.modernmusic.android.model.PairedDesktop
import com.modernmusic.android.model.PlaylistDetail
import com.modernmusic.android.model.PlaylistSummary
import com.modernmusic.android.model.RemoteCommand
import com.modernmusic.android.model.RemoteConnectionStatus
import com.modernmusic.android.model.RemoteLibrarySnapshot
import com.modernmusic.android.model.RemoteMetaSnapshot
import com.modernmusic.android.model.RemotePlaybackSnapshot
import com.modernmusic.android.model.RemoteQueueItem
import com.modernmusic.android.model.Track
import com.modernmusic.android.model.TrackStat
import com.modernmusic.android.model.VizFrame
import com.modernmusic.android.remote.DesktopRemoteClient
import com.modernmusic.android.remote.MdnsDiscovery
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull
import java.util.UUID

/**
 * Central brain coordinating:
 *   1. Local phone playback (`YouTubeWebEngine` + queue + background `PlaybackService`)
 *   2. Remote control mode (`OutputMode.DESKTOP`: phone controls the desktop)
 *   3. Desktop-driven phone playback (`OutputMode.PHONE` while paired: desktop can play & control audio on the phone)
 */
class PlayerCoordinator(
  private val appContext: Context,
  val prefs: AppPreferences
) {
  private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)

  val engine = YouTubeWebEngine(appContext, ::onEngineEvent)
  val mdns = MdnsDiscovery(appContext)
  val remote = DesktopRemoteClient(prefs)
  val yt = AndroidYtApi(engine, remote) { isRemoteMode() }

  private val _outputMode = MutableStateFlow(OutputMode.PHONE)
  val outputMode: StateFlow<OutputMode> = _outputMode.asStateFlow()

  private val _phonePlayback = MutableStateFlow(prefs.lastSession ?: RemotePlaybackSnapshot())
  private val _playback = MutableStateFlow(_phonePlayback.value)
  val playback: StateFlow<RemotePlaybackSnapshot> = _playback.asStateFlow()

  private val _localAccount = MutableStateFlow<Account?>(null)
  private val _localPlaylists = MutableStateFlow<List<PlaylistSummary>>(emptyList())
  private val _localLiked = MutableStateFlow<Set<String>>(emptySet())
  private val _localDisliked = MutableStateFlow<Set<String>>(emptySet())
  private val _localDetails = MutableStateFlow<Map<String, PlaylistDetail>>(emptyMap())

  private val _account = MutableStateFlow<Account?>(null)
  val account: StateFlow<Account?> = _account.asStateFlow()

  private val _playlists = MutableStateFlow<List<PlaylistSummary>>(emptyList())
  val playlists: StateFlow<List<PlaylistSummary>> = _playlists.asStateFlow()

  private val _likedIds = MutableStateFlow<Set<String>>(emptySet())
  val likedIds: StateFlow<Set<String>> = _likedIds.asStateFlow()

  private val _dislikedIds = MutableStateFlow<Set<String>>(emptySet())
  val dislikedIds: StateFlow<Set<String>> = _dislikedIds.asStateFlow()

  private val _playlistDetails = MutableStateFlow<Map<String, PlaylistDetail>>(emptyMap())
  val playlistDetails: StateFlow<Map<String, PlaylistDetail>> = _playlistDetails.asStateFlow()

  private val _meta = MutableStateFlow<RemoteMetaSnapshot?>(null)
  val meta: StateFlow<RemoteMetaSnapshot?> = _meta.asStateFlow()

  private val _localGenres = MutableStateFlow(prefs.localGenres)
  private val _genres = MutableStateFlow(prefs.localGenres)
  val genres: StateFlow<Map<String, String>> = _genres.asStateFlow()

  private val _genreProgress = MutableStateFlow<Pair<Int, Int>?>(null)
  val genreProgress: StateFlow<Pair<Int, Int>?> = _genreProgress.asStateFlow()

  private val _extractProgress = MutableStateFlow<Pair<Int, Int>?>(null)
  val extractProgress: StateFlow<Pair<Int, Int>?> = _extractProgress.asStateFlow()

  private val _toasts = MutableSharedFlow<String>(extraBufferCapacity = 16)
  val toasts: SharedFlow<String> = _toasts.asSharedFlow()

  private val _remoteVolumeHud = MutableSharedFlow<Pair<Int, Boolean>>(extraBufferCapacity = 16)
  val remoteVolumeHud: SharedFlow<Pair<Int, Boolean>> = _remoteVolumeHud.asSharedFlow()

  private val _localStats = MutableStateFlow(prefs.localStats)
  private val _stats = MutableStateFlow(prefs.localStats)
  val stats: StateFlow<Map<String, TrackStat>> = _stats.asStateFlow()

  private val _localKnown = MutableStateFlow(prefs.knownTracks)
  private val _knownTracks = MutableStateFlow(prefs.knownTracks)
  val knownTracks: StateFlow<Map<String, Track>> = _knownTracks.asStateFlow()

  private val _bluetoothPrompt = MutableStateFlow<String?>(null)
  val bluetoothPrompt: StateFlow<String?> = _bluetoothPrompt.asStateFlow()

  val vizFrames: StateFlow<VizFrame?> get() = remote.vizFrames
  val hostRole: StateFlow<String> get() = remote.hostRole

  private var originalOrder = listOf<RemoteQueueItem>()
  private var countedUid: String? = null
  private var errorStreak = 0
  private var extending = false
  private var sleepJob: Job? = null
  private var genreJob: Job? = null
  private var extractJob: Job? = null
  private var phoneLoadJob: Job? = null
  private var lastStatePushAt = 0L
  private var lastNetworkNudgeAt = 0L
  private var remoteVolumeHoldUntil = 0L
  private var networkCallback: ConnectivityManager.NetworkCallback? = null

  init {
    engine.start()
    mdns.start()

    // Probe once quietly on startup ONLY when on a local LAN (Wi-Fi/Ethernet); stay standalone otherwise.
    if (isOnLocalLanNetwork()) {
      prefs.pairedDesktops.firstOrNull()?.let { remote.autoConnect(it) }
    }

    // Keep desktop host IPs up to date from mDNS and wake reconnect immediately when Wi-Fi returns.
    scope.launch {
      mdns.discovered.collect { list ->
        remote.onMdnsDiscovered(list)
      }
    }
    scope.launch {
      var prevConn = RemoteConnectionStatus.DISCONNECTED
      remote.connectionStatus.collect { conn ->
        if (conn == RemoteConnectionStatus.CONNECTED && prevConn != RemoteConnectionStatus.CONNECTED && _outputMode.value == OutputMode.PHONE) {
          pushPhoneState(force = true)
        } else if (conn == RemoteConnectionStatus.DISCONNECTED && prevConn != RemoteConnectionStatus.DISCONNECTED && _outputMode.value == OutputMode.DESKTOP) {
          engine.setRemoteSilenced(false)
          _outputMode.value = OutputMode.PHONE
        }
        prevConn = conn
      }
    }
    runCatching {
      val cm = appContext.getSystemService(ConnectivityManager::class.java)
      val cb = object : ConnectivityManager.NetworkCallback() {
        override fun onAvailable(network: Network) {
          onNetworkChanged()
        }
        override fun onLost(network: Network) {
          onNetworkChanged()
        }
        override fun onCapabilitiesChanged(network: Network, networkCapabilities: NetworkCapabilities) {
          onNetworkChanged()
        }
      }
      cm?.registerDefaultNetworkCallback(cb)
      networkCallback = cb
    }

    // Mirror active playback snapshot based on current OutputMode.
    scope.launch {
      combine(_outputMode, _phonePlayback, remote.desktopPlayback) { mode, phone, desktop ->
        if (mode == OutputMode.DESKTOP) {
          val cur = _playback.value
          if (System.currentTimeMillis() < remoteVolumeHoldUntil) {
            desktop.copy(volume = cur.volume, muted = cur.muted)
          } else {
            desktop
          }
        } else {
          phone
        }
      }.collect { snap ->
        _playback.value = snap
      }
    }

    // Mirror active library/account/meta based on remote connection & local login.
    scope.launch {
      combine(
        combine(_outputMode, _localAccount, _localPlaylists) { mode, acc, pls -> Triple(mode, acc, pls) },
        combine(_localLiked, _localDisliked, remote.desktopLibrary, remote.connectionStatus) { lik, dis, deskLib, conn ->
          listOf(lik, dis, deskLib, conn)
        }
      ) { left, right ->
        val (mode, localAcc, localPls) = left
        @Suppress("UNCHECKED_CAST")
        val localLik = right[0] as Set<String>
        @Suppress("UNCHECKED_CAST")
        val localDis = right[1] as Set<String>
        val deskLib = right[2] as RemoteLibrarySnapshot?
        val conn = right[3] as RemoteConnectionStatus

        val preferDesktopLib = (mode == OutputMode.DESKTOP || localAcc?.signedIn != true) && conn == RemoteConnectionStatus.CONNECTED && deskLib != null
        if (preferDesktopLib) {
          _account.value = deskLib.account ?: localAcc
          _playlists.value = deskLib.playlists
          _likedIds.value = deskLib.liked.toSet()
          _dislikedIds.value = deskLib.disliked.toSet()
          _playlistDetails.value = _localDetails.value + deskLib.details
        } else {
          _account.value = localAcc
          _playlists.value = localPls
          _likedIds.value = localLik
          _dislikedIds.value = localDis
          _playlistDetails.value = (deskLib?.details.orEmpty()) + _localDetails.value
        }
      }.collect {}
    }

    scope.launch {
      combine(_meta, _localGenres) { m, local ->
        local + m?.genres.orEmpty()
      }.collect { merged ->
        _genres.value = merged
      }
    }

    scope.launch {
      remote.desktopMeta.collect { m ->
        if (m != null) _meta.value = m
      }
    }

    scope.launch {
      combine(_localStats, remote.desktopMeta) { local, meta ->
        val merged = local.toMutableMap()
        meta?.stats?.forEach { (id, st) ->
          val prev = merged[id]
          merged[id] = if (prev == null) st else TrackStat(
            plays = maxOf(prev.plays, st.plays),
            last = maxOf(prev.last, st.last)
          )
        }
        merged.toMap()
      }.collect { _stats.value = it }
    }

    scope.launch {
      combine(_localKnown, remote.desktopMeta) { local, meta ->
        if (meta == null) local else local + meta.known
      }.collect { _knownTracks.value = it }
    }

    scope.launch {
      remote.serverNotices.collect { msg -> toast(msg) }
    }

    // Idle background auto-genre enrichment for extracted / playlist songs.
    scope.launch {
      delay(12_000L)
      val attempted = HashSet<String>()
      var sessionCount = 0
      while (sessionCount < 100) {
        delay(2_500L)
        if (genreJob?.isActive == true || remote.hostRole.value == "guest") continue
        val signedIn = _account.value?.signedIn == true || remote.isConnected()
        if (!signedIn) continue
        val knownGenres = _genres.value
        var pick: Track? = null
        for (detail in _playlistDetails.value.values) {
          pick = detail.tracks.firstOrNull {
            it.unavailable != true && !knownGenres.containsKey(it.videoId) && !attempted.contains(it.videoId)
          }
          if (pick != null) break
        }
        if (pick == null) continue
        attempted.add(pick.videoId)
        sessionCount++
        val found = GenreClient.lookup(pick.title, pick.artists.firstOrNull()?.name.orEmpty())
        if (!found.isNullOrBlank()) {
          val next = _localGenres.value.toMutableMap()
          next[pick.videoId] = found
          prefs.localGenres = next
          _localGenres.value = next
          if (remote.isConnected()) remote.sendMergeGenres(mapOf(pick.videoId to found))
        }
      }
    }

    // React to WebView login changes.
    scope.launch {
      engine.pageState.collect { page ->
        if (!page.ready) return@collect
        if (page.loggedIn) {
          runCatching { ytAccountRefresh() }
        } else {
          _localAccount.value = Account(signedIn = false)
        }
        val cur = _phonePlayback.value
        val item = cur.queue.getOrNull(cur.index)
        if (item != null && _outputMode.value == OutputMode.PHONE) {
          engine.setRemoteSilenced(false)
          phoneLoadJob?.cancel()
          phoneLoadJob = scope.launch {
            runCatching {
              if (_outputMode.value != OutputMode.PHONE) return@launch
              engine.volume(cur.volume)
              if (cur.muted) engine.mute(true)
              if (cur.rate != 1.0) engine.rate(cur.rate)
              val play = cur.status == "playing" || cur.status == "loading"
              engine.load(item.track.videoId, cur.time, play)
            }
          }
        } else if (_outputMode.value != OutputMode.PHONE) {
          engine.setRemoteSilenced(true)
        }
      }
    }

    // Handle target_changed events initiated from Desktop (or confirmed by Desktop).
    scope.launch {
      remote.targetEvents.collect { evt ->
        if (evt.activeTarget == prefs.deviceId) {
          engine.setRemoteSilenced(false)
          _outputMode.value = OutputMode.PHONE
          val handoff = evt.handoff
          if (handoff != null && handoff.queue.isNotEmpty()) {
            loadSnapshotOnPhone(handoff, handoff.status == "playing" || handoff.status == "loading")
            toast("Playing on ${prefs.deviceName}")
          }
          pushPhoneState(force = true)
        } else {
          pausePhoneSilently()
          if (_outputMode.value != OutputMode.DESKTOP) {
            _outputMode.value = OutputMode.DESKTOP
            toast(
              if (evt.activeTarget == "desktop") "Controlling ${remote.connectedDesktop.value?.serverName ?: "Desktop"}"
              else "Playing on another device"
            )
          }
        }
      }
    }

    // Handle commands sent from Desktop while Desktop is controlling the Phone!
    scope.launch {
      remote.phoneCommands.collect { cmd ->
        executeCommandOnPhone(cmd)
      }
    }

    // Push live Phone state updates to Desktop while connected.
    scope.launch {
      _phonePlayback.collect { snap ->
        prefs.lastSession = snap
        if (remote.isConnected() && _outputMode.value == OutputMode.PHONE) {
          val now = System.currentTimeMillis()
          if (now - lastStatePushAt >= 750L || snap.status != "playing") {
            lastStatePushAt = now
            remote.pushPhoneState(snap)
          }
        }
      }
    }

    // Periodically sync playing position every second when in Phone mode and connected.
    scope.launch {
      while (true) {
        delay(1000L)
        if (remote.isConnected() && _outputMode.value == OutputMode.PHONE && _phonePlayback.value.status == "playing") {
          pushPhoneState(force = true)
        }
      }
    }

    // Smooth 250ms UI/lyrics progress while controlling Desktop between 1s desktop state broadcasts.
    scope.launch {
      while (true) {
        delay(250L)
        if (isRemoteMode()) {
          val cur = _playback.value
          if (cur.status == "playing" && !cur.ad && cur.index >= 0) {
            val step = 0.25 * (cur.rate.takeIf { it > 0 } ?: 1.0)
            val nextTime = if (cur.duration > 0) minOf(cur.duration, cur.time + step) else cur.time + step
            if (nextTime != cur.time) {
              _playback.value = cur.copy(time = nextTime)
            }
          }
        }
      }
    }
  }

  fun isRemoteMode(): Boolean = _outputMode.value == OutputMode.DESKTOP && remote.isConnected()
  fun isPlayingOnPhoneNow(): Boolean = _outputMode.value == OutputMode.PHONE
  fun connectedDesktopName(): String? = remote.connectedDesktop.value?.serverName

  fun toast(message: String) {
    _toasts.tryEmit(message)
  }

  fun pushPhoneState(force: Boolean = false) {
    if (!remote.isConnected()) return
    if (force) lastStatePushAt = System.currentTimeMillis()
    remote.pushPhoneState(_phonePlayback.value)
  }

  suspend fun refreshLibrary() {
    val page = engine.pageState.value
    if (page.ready && page.loggedIn) {
      ytAccountRefresh()
    } else if (remote.isConnected()) {
      toast("Synced library from ${remote.connectedDesktop.value?.serverName ?: "desktop"}")
    }
  }

  private suspend fun ytAccountRefresh() {
    val acc = runCatching {
      val raw = engine.request("account/account_menu", "{}")
      InnerTubeParser.parseAccount(org.json.JSONObject(raw))
    }.getOrNull() ?: return
    _localAccount.value = acc
    if (!acc.signedIn) return
    val playlists = runCatching {
      var res = org.json.JSONObject(engine.request("browse", org.json.JSONObject().put("browseId", "FEmusic_liked_playlists").toString()))
      val pages = mutableListOf(res)
      for (i in 0 until 15) {
        val tok = InnerTubeParser.nextToken(res) ?: break
        res = org.json.JSONObject(
          if (tok.legacy) engine.request("browse", "{}", org.json.JSONObject().put("ctoken", tok.token).put("continuation", tok.token).put("type", "next").toString())
          else engine.request("browse", org.json.JSONObject().put("continuation", tok.token).toString())
        )
        pages.add(res)
      }
      InnerTubeParser.parseLibraryPlaylists(pages)
    }.getOrDefault(emptyList())
    _localPlaylists.value = playlists

    // Refresh Liked Music (LM) so heart icons are accurate standalone too.
    runCatching {
      val lm = yt.playlist("LM")
      _localLiked.value = lm.tracks.map { it.videoId }.toSet()
      _localDetails.value = _localDetails.value + ("LM" to lm)
    }
  }

  suspend fun importSessionFromDesktop() {
    if (!remote.isConnected()) error("Connect to your desktop first")
    toast("Check your computer screen to approve if prompted…")
    val cookies = remote.requestSessionCookies()
    val count = engine.applyCookies(cookies)
    if (count > 0) toast("Signed in using desktop session ($count cookies)")
    else toast("No YouTube cookies found on desktop")
  }

  // ---- Switching between Phone & Desktop ----

  fun switchToDesktop(transferPlayback: Boolean = true) {
    if (!remote.isConnected()) {
      toast("Connect to a desktop first")
      return
    }
    if (remote.hostRole.value == "guest") {
      toast("Guest mode: only adding songs to the queue is allowed")
      return
    }
    val handoff = if (transferPlayback && _phonePlayback.value.queue.isNotEmpty()) _phonePlayback.value else null
    pausePhoneSilently()
    _outputMode.value = OutputMode.DESKTOP
    remote.requestTarget("desktop", handoff = handoff, transfer = transferPlayback)
    toast("Remote controlling ${remote.connectedDesktop.value?.serverName ?: "Desktop"}")
  }

  fun switchToPhone(transferPlayback: Boolean = true) {
    if (remote.isConnected() && remote.hostRole.value == "guest") {
      toast("Guest mode cannot pull playback off the host")
      return
    }
    _bluetoothPrompt.value = null
    engine.setRemoteSilenced(false)
    if (!remote.isConnected()) {
      _outputMode.value = OutputMode.PHONE
      return
    }
    _outputMode.value = OutputMode.PHONE
    remote.requestTarget("phone", transfer = transferPlayback)
    if (!transferPlayback) {
      pushPhoneState(force = true)
    }
  }

  private fun pausePhoneSilently() {
    phoneLoadJob?.cancel()
    phoneLoadJob = null
    val cur = _phonePlayback.value
    if (cur.status == "playing" || cur.status == "loading" || cur.status == "buffering") {
      _phonePlayback.value = cur.copy(status = "paused", updatedAt = System.currentTimeMillis())
    }
    engine.setRemoteSilenced(true)
    scope.launch { runCatching { engine.pause() } }
  }

  // ---- Public Playback Actions (routes to Desktop OR Phone seamlessly!) ----

  fun playTracks(tracks: List<Track>, startIndex: Int = 0, shuffle: Boolean = false) {
    val playable = tracks.filter { it.unavailable != true }
    if (playable.isEmpty()) {
      toast("Nothing playable here")
      return
    }
    if (isRemoteMode()) {
      val wanted = tracks.getOrNull(startIndex)
      val idx = wanted?.let { playable.indexOf(it).coerceAtLeast(0) } ?: 0
      remote.sendDesktopCommand(RemoteCommand.PlayTracks(playable, idx, shuffle))
      return
    }
    playTracksOnPhone(playable, tracks.getOrNull(startIndex), shuffle)
  }

  fun playNext(tracks: List<Track>) {
    val list = tracks.filter { it.unavailable != true }
    if (list.isEmpty()) return
    if (isRemoteMode()) {
      remote.sendDesktopCommand(RemoteCommand.PlayNext(list))
      toast(if (list.size == 1) "“${list[0].title}” plays next on desktop" else "${list.size} songs play next on desktop")
      return
    }
    val cur = _phonePlayback.value
    if (cur.queue.isEmpty()) return playTracksOnPhone(list, list.firstOrNull(), false)
    val items = list.map { RemoteQueueItem(UUID.randomUUID().toString(), it) }
    val nextQueue = cur.queue.toMutableList().apply { addAll((cur.index + 1).coerceIn(0, size), items) }
    originalOrder = originalOrder + items
    _phonePlayback.value = cur.copy(queue = nextQueue, updatedAt = System.currentTimeMillis())
    toast(if (list.size == 1) "“${list[0].title}” plays next" else "${list.size} songs play next")
  }

  fun addToQueue(tracks: List<Track>) {
    val list = tracks.filter { it.unavailable != true }
    if (list.isEmpty()) return
    if (isRemoteMode()) {
      remote.sendDesktopCommand(RemoteCommand.AddToQueue(list))
      toast(if (list.size == 1) "Added “${list[0].title}” to desktop queue" else "Added ${list.size} songs to desktop queue")
      return
    }
    val cur = _phonePlayback.value
    if (cur.queue.isEmpty()) return playTracksOnPhone(list, list.firstOrNull(), false)
    val items = list.map { RemoteQueueItem(UUID.randomUUID().toString(), it) }
    originalOrder = originalOrder + items
    _phonePlayback.value = cur.copy(queue = cur.queue + items, updatedAt = System.currentTimeMillis())
    toast(if (list.size == 1) "Added “${list[0].title}” to queue" else "Added ${list.size} songs to queue")
  }

  fun playNow(tracks: List<Track>) {
    val list = tracks.filter { it.unavailable != true }
    if (list.isEmpty()) return
    if (isRemoteMode()) {
      remote.sendDesktopCommand(RemoteCommand.PlayNow(list))
      return
    }
    val cur = _phonePlayback.value
    if (cur.queue.isEmpty()) return playTracksOnPhone(list, list.firstOrNull(), false)
    val items = list.map { RemoteQueueItem(UUID.randomUUID().toString(), it) }
    val at = (cur.index + 1).coerceIn(0, cur.queue.size)
    val nextQueue = cur.queue.toMutableList().apply { addAll(at, items) }
    originalOrder = originalOrder + items
    errorStreak = 0
    startPhoneIndex(nextQueue, at)
  }

  fun startRadio(track: Track) {
    if (isRemoteMode()) {
      remote.sendDesktopCommand(RemoteCommand.StartMix(listOf(track), append = false))
      return
    }
    playTracksOnPhone(listOf(track), track, false)
    scope.launch {
      val more = runCatching { yt.radio(track.videoId) }.getOrDefault(emptyList())
      val cur = _phonePlayback.value
      if (cur.queue.getOrNull(cur.index)?.track?.videoId != track.videoId) return@launch
      val seen = cur.queue.map { it.track.videoId }.toHashSet()
      val fresh = more.filter { seen.add(it.videoId) }.map { RemoteQueueItem(UUID.randomUUID().toString(), it, auto = true) }
      if (fresh.isNotEmpty()) {
        originalOrder = originalOrder + fresh
        _phonePlayback.value = cur.copy(queue = cur.queue + fresh, updatedAt = System.currentTimeMillis())
      }
    }
  }

  fun startMix(seeds: List<Track>, append: Boolean = false) {
    val pool = seeds.filter { it.unavailable != true }
    if (pool.isEmpty()) {
      toast("Nothing here to build a mix from")
      return
    }
    if (isRemoteMode()) {
      remote.sendDesktopCommand(RemoteCommand.StartMix(pool.take(16), append = append))
      return
    }
    if (pool.size == 1 && !append) {
      startRadio(pool[0])
      return
    }
    val picks = pool.shuffled().take(4)
    val anchor = picks.first()
    if (!append) playTracksOnPhone(listOf(anchor), anchor, false)
    else toast("Building mix…")
    scope.launch {
      val seen = _phonePlayback.value.queue.map { it.track.videoId }.toHashSet()
      val extra = mutableListOf<RemoteQueueItem>()
      for (seed in picks.drop(1)) {
        if (seen.add(seed.videoId)) extra.add(RemoteQueueItem(UUID.randomUUID().toString(), seed, auto = true))
      }
      for (seed in picks.take(3)) {
        val radio = runCatching { yt.radio(seed.videoId) }.getOrDefault(emptyList())
        for (t in radio.take(12)) {
          if (seen.add(t.videoId)) extra.add(RemoteQueueItem(UUID.randomUUID().toString(), t, auto = true))
        }
      }
      val cur = _phonePlayback.value
      if (extra.isNotEmpty() && (append || cur.queue.getOrNull(cur.index)?.track?.videoId == anchor.videoId)) {
        originalOrder = originalOrder + extra
        _phonePlayback.value = cur.copy(queue = cur.queue + extra.shuffled(), updatedAt = System.currentTimeMillis())
      }
    }
  }

  fun playCard(card: Card, mode: String = "play") {
    if (isRemoteMode()) {
      remote.sendDesktopCommand(RemoteCommand.PlayCard(card, mode))
      return
    }
    scope.launch {
      runCatching {
        val tracks = when (card.kind) {
          "track" -> listOfNotNull(card.track)
          "album" -> yt.album(card.id).tracks
          "artist" -> yt.artist(card.id).topSongs
          else -> yt.playlist(card.id).tracks
        }
        when (mode) {
          "shuffle" -> playTracks(tracks, 0, shuffle = true)
          "next" -> playNext(tracks)
          "queue" -> addToQueue(tracks)
          else -> playTracks(tracks, 0, shuffle = false)
        }
      }.onFailure { toast(it.message ?: "Could not load tracks") }
    }
  }

  fun toggle() {
    if (isRemoteMode()) {
      remote.sendDesktopCommand(RemoteCommand.Toggle)
      return
    }
    val cur = _phonePlayback.value
    if (cur.queue.getOrNull(cur.index) == null) return
    if (cur.status == "playing" || cur.status == "loading" || cur.status == "buffering") pause() else play()
  }

  fun play() {
    if (isRemoteMode()) {
      remote.sendDesktopCommand(RemoteCommand.Play)
      return
    }
    val cur = _phonePlayback.value
    if (cur.queue.getOrNull(cur.index) == null) return
    engine.setRemoteSilenced(false)
    PlaybackService.ensureStarted(appContext)
    if (cur.duration > 0 && cur.time >= cur.duration - 0.5) {
      startPhoneIndex(cur.queue, cur.index)
    } else {
      _phonePlayback.value = cur.copy(status = "loading", updatedAt = System.currentTimeMillis())
      scope.launch { runCatching { engine.play() } }
    }
  }

  fun pause() {
    if (isRemoteMode()) {
      remote.sendDesktopCommand(RemoteCommand.Pause)
      return
    }
    val cur = _phonePlayback.value
    _phonePlayback.value = cur.copy(status = "paused", updatedAt = System.currentTimeMillis())
    scope.launch { runCatching { engine.pause() } }
  }

  fun next(auto: Boolean = false) {
    if (isRemoteMode()) {
      if (!auto) remote.sendDesktopCommand(RemoteCommand.Next)
      return
    }
    val cur = _phonePlayback.value
    if (cur.queue.isEmpty()) return
    if (cur.index < cur.queue.lastIndex) {
      startPhoneIndex(cur.queue, cur.index + 1)
      return
    }
    if (cur.repeat == "all") {
      startPhoneIndex(cur.queue, 0)
      return
    }
    if (cur.autoplay) {
      extendPhoneWithRadio(auto)
      return
    }
    if (auto) {
      _phonePlayback.value = cur.copy(status = "paused", time = cur.duration, updatedAt = System.currentTimeMillis())
    }
  }

  fun prev() {
    if (isRemoteMode()) {
      remote.sendDesktopCommand(RemoteCommand.Prev)
      return
    }
    val cur = _phonePlayback.value
    if (cur.queue.isEmpty()) return
    if (cur.time > 4.0 || cur.index <= 0) seek(0.0)
    else startPhoneIndex(cur.queue, cur.index - 1)
  }

  fun seek(seconds: Double) {
    if (isRemoteMode()) {
      remote.sendDesktopCommand(RemoteCommand.Seek(seconds))
      return
    }
    val cur = _phonePlayback.value
    val target = seconds.coerceIn(0.0, (cur.duration - 0.25).coerceAtLeast(seconds))
    _phonePlayback.value = cur.copy(time = target, updatedAt = System.currentTimeMillis())
    scope.launch { runCatching { engine.seek(target) } }
  }

  fun setVolume(volume: Int) {
    val v = volume.coerceIn(0, 100)
    if (isRemoteMode()) {
      val cur = _playback.value
      val nextMuted = if (v > 0) false else cur.muted
      remoteVolumeHoldUntil = System.currentTimeMillis() + 1200L
      _playback.value = cur.copy(volume = v, muted = nextMuted)
      remote.applyOptimisticDesktopVolume(v, nextMuted)
      remote.sendDesktopCommand(RemoteCommand.Volume(v))
      return
    }
    val cur = _phonePlayback.value
    _phonePlayback.value = cur.copy(volume = v, muted = if (v > 0) false else cur.muted, updatedAt = System.currentTimeMillis())
    scope.launch {
      runCatching {
        engine.volume(v)
        if (v > 0 && cur.muted) engine.mute(false)
      }
    }
  }

  fun adjustRemoteVolume(delta: Int): Boolean {
    if (!isRemoteMode()) return false
    val cur = _playback.value
    val base = if (cur.muted && cur.volume == 0) 0 else cur.volume
    val next = if (delta > 0 && cur.muted) (base + delta).coerceIn(5, 100) else (base + delta).coerceIn(0, 100)
    setVolume(next)
    _remoteVolumeHud.tryEmit(next to (next == 0 && cur.muted))
    return true
  }

  fun toggleMute() {
    if (isRemoteMode()) {
      val cur = _playback.value
      val nextMuted = !cur.muted
      remoteVolumeHoldUntil = System.currentTimeMillis() + 1200L
      _playback.value = cur.copy(muted = nextMuted)
      remote.applyOptimisticDesktopVolume(cur.volume, nextMuted)
      remote.sendDesktopCommand(RemoteCommand.Mute(nextMuted))
      _remoteVolumeHud.tryEmit(cur.volume to nextMuted)
      return
    }
    val cur = _phonePlayback.value
    val nextMuted = !cur.muted
    _phonePlayback.value = cur.copy(muted = nextMuted, updatedAt = System.currentTimeMillis())
    scope.launch { runCatching { engine.mute(nextMuted) } }
  }

  fun toggleShuffle() {
    if (isRemoteMode()) {
      remote.sendDesktopCommand(RemoteCommand.Shuffle)
      return
    }
    val cur = _phonePlayback.value
    val head = cur.queue.take((cur.index + 1).coerceAtLeast(0))
    val tail = cur.queue.drop(head.size)
    val nextQueue = if (!cur.shuffle) {
      head + tail.shuffled()
    } else {
      val orderIdx = originalOrder.withIndex().associate { it.value.uid to it.index }
      head + tail.sortedBy { orderIdx[it.uid] ?: Int.MAX_VALUE }
    }
    _phonePlayback.value = cur.copy(shuffle = !cur.shuffle, queue = nextQueue, updatedAt = System.currentTimeMillis())
  }

  fun cycleRepeat() {
    if (isRemoteMode()) {
      remote.sendDesktopCommand(RemoteCommand.Repeat)
      return
    }
    val cur = _phonePlayback.value
    val nextRepeat = when (cur.repeat) {
      "off" -> "all"
      "all" -> "one"
      else -> "off"
    }
    _phonePlayback.value = cur.copy(repeat = nextRepeat, updatedAt = System.currentTimeMillis())
  }

  fun toggleAutoplay() {
    if (isRemoteMode()) {
      remote.sendDesktopCommand(RemoteCommand.Autoplay)
      return
    }
    val cur = _phonePlayback.value
    _phonePlayback.value = cur.copy(autoplay = !cur.autoplay, updatedAt = System.currentTimeMillis())
  }

  fun setRate(rate: Double) {
    val r = rate.coerceIn(0.25, 2.0)
    if (isRemoteMode()) {
      remote.sendDesktopCommand(RemoteCommand.Rate(r))
      return
    }
    _phonePlayback.value = _phonePlayback.value.copy(rate = r, updatedAt = System.currentTimeMillis())
    scope.launch { runCatching { engine.rate(r) } }
  }

  fun setSleep(spec: String?) {
    if (isRemoteMode()) {
      val jsonSpec = when {
        spec == null -> null
        spec == "track" -> JsonPrimitive("track")
        else -> spec.toIntOrNull()?.let { JsonPrimitive(it) } ?: JsonPrimitive(spec)
      }
      remote.sendDesktopCommand(RemoteCommand.Sleep(jsonSpec))
      return
    }
    sleepJob?.cancel()
    sleepJob = null
    val cur = _phonePlayback.value
    if (spec == null) {
      _phonePlayback.value = cur.copy(sleepUntil = null, sleepTrackEnd = false, updatedAt = System.currentTimeMillis())
      return
    }
    if (spec == "track") {
      _phonePlayback.value = cur.copy(sleepUntil = null, sleepTrackEnd = true, updatedAt = System.currentTimeMillis())
      return
    }
    val minutes = spec.toLongOrNull() ?: return
    val until = System.currentTimeMillis() + minutes * 60_000L
    _phonePlayback.value = cur.copy(sleepUntil = until, sleepTrackEnd = false, updatedAt = System.currentTimeMillis())
    sleepJob = scope.launch {
      delay(minutes * 60_000L)
      _phonePlayback.value = _phonePlayback.value.copy(sleepUntil = null)
      pause()
    }
  }

  fun jumpTo(uid: String) {
    val cur = _playback.value
    val idx = cur.queue.indexOfFirst { it.uid == uid }
    if (idx < 0) return
    if (isRemoteMode()) {
      remote.sendDesktopCommand(RemoteCommand.Jump(uid = uid, index = idx))
      return
    }
    startPhoneIndex(_phonePlayback.value.queue, idx)
  }

  fun removeFromQueue(uids: List<String>) {
    if (isRemoteMode()) {
      remote.sendDesktopCommand(RemoteCommand.RemoveFromQueue(uids))
      return
    }
    val gone = uids.toSet()
    val cur = _phonePlayback.value
    val current = cur.queue.getOrNull(cur.index)
    val nextQueue = cur.queue.filterNot { gone.contains(it.uid) }
    if (current != null && !gone.contains(current.uid)) {
      _phonePlayback.value = cur.copy(queue = nextQueue, index = nextQueue.indexOf(current), updatedAt = System.currentTimeMillis())
      return
    }
    val removedBefore = cur.queue.take(cur.index.coerceAtLeast(0)).count { gone.contains(it.uid) }
    val nextIdx = (cur.index - removedBefore).coerceAtMost(nextQueue.lastIndex)
    if (nextIdx < 0) {
      _phonePlayback.value = cur.copy(queue = emptyList(), index = -1, status = "idle", time = 0.0, duration = 0.0, updatedAt = System.currentTimeMillis())
      scope.launch { runCatching { engine.stop() } }
    } else {
      val wasPlaying = cur.status != "paused" && cur.status != "idle"
      startPhoneIndex(nextQueue, nextIdx, autoplay = wasPlaying)
    }
  }

  fun moveInQueue(uids: List<String>, beforeUid: String?) {
    if (isRemoteMode()) {
      remote.sendDesktopCommand(RemoteCommand.MoveInQueue(uids, beforeUid))
      return
    }
    val moving = uids.toSet()
    val cur = _phonePlayback.value
    val current = cur.queue.getOrNull(cur.index)
    val moved = cur.queue.filter { moving.contains(it.uid) }
    val rest = cur.queue.filterNot { moving.contains(it.uid) }
    val at = if (beforeUid == null) -1 else rest.indexOfFirst { it.uid == beforeUid }
    val nextQueue = if (at < 0) rest + moved else rest.take(at) + moved + rest.drop(at)
    val nextIdx = if (current != null) nextQueue.indexOf(current) else cur.index
    _phonePlayback.value = cur.copy(queue = nextQueue, index = nextIdx, updatedAt = System.currentTimeMillis())
  }

  fun clearUpcoming() {
    if (isRemoteMode()) {
      remote.sendDesktopCommand(RemoteCommand.ClearUpcoming)
      return
    }
    val cur = _phonePlayback.value
    if (cur.index < 0) return
    _phonePlayback.value = cur.copy(queue = cur.queue.take(cur.index + 1), updatedAt = System.currentTimeMillis())
  }

  fun clearQueue() {
    if (isRemoteMode()) {
      remote.sendDesktopCommand(RemoteCommand.ClearQueue)
      return
    }
    _phonePlayback.value = _phonePlayback.value.copy(queue = emptyList(), index = -1, status = "idle", time = 0.0, duration = 0.0, loaded = 0.0, updatedAt = System.currentTimeMillis())
    scope.launch { runCatching { engine.stop() } }
  }

  fun toggleLike(track: Track) {
    val liked = !_likedIds.value.contains(track.videoId)
    if (isRemoteMode() || (remote.isConnected() && _localAccount.value?.signedIn != true)) {
      remote.sendDesktopCommand(RemoteCommand.SetLiked(track, liked))
      return
    }
    val before = _localLiked.value
    _localLiked.value = if (liked) before + track.videoId else before - track.videoId
    scope.launch {
      runCatching { yt.like(track.videoId, liked) }.onFailure {
        _localLiked.value = before
        toast(it.message ?: "Could not update like")
      }
    }
  }

  // ---- Phone Internal Queue & Engine Execution ----

  private fun playTracksOnPhone(playable: List<Track>, wanted: Track?, shuffle: Boolean) {
    var items = playable.map { RemoteQueueItem(UUID.randomUUID().toString(), it) }
    originalOrder = items
    var first = wanted?.let { playable.indexOf(it).coerceAtLeast(0) } ?: 0
    if (shuffle && items.isNotEmpty()) {
      val head = items[first]
      items = listOf(head) + items.filterNot { it == head }.shuffled()
      first = 0
    }
    errorStreak = 0
    _phonePlayback.value = _phonePlayback.value.copy(shuffle = shuffle)
    startPhoneIndex(items, first)
  }

  private fun startPhoneIndex(
    queue: List<RemoteQueueItem>,
    index: Int,
    autoplay: Boolean = true,
    atSeconds: Double = 0.0,
    hintDuration: Double = 0.0
  ) {
    if (_outputMode.value != OutputMode.PHONE) return
    val item = queue.getOrNull(index) ?: return
    countedUid = null
    engine.setRemoteSilenced(false)
    if (autoplay) PlaybackService.ensureStarted(appContext)
    val dur = (item.track.duration?.toDouble() ?: 0.0).takeIf { it > 0 } ?: hintDuration
    _phonePlayback.value = _phonePlayback.value.copy(
      queue = queue,
      index = index,
      status = if (autoplay) "loading" else "paused",
      time = atSeconds,
      duration = dur,
      loaded = 0.0,
      ad = false,
      updatedAt = System.currentTimeMillis()
    )
    phoneLoadJob?.cancel()
    phoneLoadJob = scope.launch {
      runCatching {
        if (_outputMode.value != OutputMode.PHONE) return@launch
        engine.load(item.track.videoId, atSeconds, autoplay)
      }.onFailure {
        toast(it.message ?: "Could not play track")
      }
    }
  }

  private fun loadSnapshotOnPhone(snapshot: RemotePlaybackSnapshot, autoplay: Boolean) {
    val items = snapshot.queue
    originalOrder = items
    val idx = if (items.isEmpty()) -1 else snapshot.index.coerceIn(0, items.lastIndex)
    _phonePlayback.value = snapshot.copy(
      index = idx,
      status = if (idx < 0) "idle" else if (autoplay) "loading" else "paused",
      updatedAt = System.currentTimeMillis()
    )
    if (idx >= 0) {
      startPhoneIndex(items, idx, autoplay = autoplay, atSeconds = snapshot.time.coerceAtLeast(0.0), hintDuration = snapshot.duration)
      scope.launch {
        runCatching {
          engine.volume(snapshot.volume)
          engine.mute(snapshot.muted)
          engine.rate(snapshot.rate)
        }
      }
    } else {
      scope.launch { runCatching { engine.stop() } }
    }
  }

  private fun extendPhoneWithRadio(autoStart: Boolean) {
    if (extending) return
    val cur = _phonePlayback.value
    val seed = cur.queue.getOrNull(cur.index)?.track ?: return
    extending = true
    scope.launch {
      try {
        val more = runCatching { yt.radio(seed.videoId) }.getOrDefault(emptyList())
        val now = _phonePlayback.value
        val seen = now.queue.map { it.track.videoId }.toHashSet()
        val added = more.filter { seen.add(it.videoId) }.take(25).map { RemoteQueueItem(UUID.randomUUID().toString(), it, auto = true) }
        if (added.isNotEmpty()) {
          originalOrder = originalOrder + added
          val nextQueue = now.queue + added
          _phonePlayback.value = now.copy(queue = nextQueue)
          if (now.index == cur.index) startPhoneIndex(nextQueue, now.index + 1)
        } else if (autoStart) {
          _phonePlayback.value = now.copy(status = "paused", updatedAt = System.currentTimeMillis())
        }
      } finally {
        extending = false
      }
    }
  }

  private fun executeCommandOnPhone(cmd: RemoteCommand) {
    if (_outputMode.value != OutputMode.PHONE) {
      if (cmd is RemoteCommand.LoadSnapshot) {
        engine.setRemoteSilenced(false)
        _outputMode.value = OutputMode.PHONE
      } else {
        return
      }
    } else {
      engine.setRemoteSilenced(false)
    }
    when (cmd) {
      is RemoteCommand.Toggle -> {
        val cur = _phonePlayback.value
        if (cur.status == "playing" || cur.status == "loading" || cur.status == "buffering") pause() else play()
      }
      is RemoteCommand.Play -> play()
      is RemoteCommand.Pause -> pause()
      is RemoteCommand.Next -> next()
      is RemoteCommand.Prev -> prev()
      is RemoteCommand.Seek -> seek(cmd.time)
      is RemoteCommand.Volume -> setVolume(cmd.volume)
      is RemoteCommand.Mute -> {
        val targetMute = cmd.muted ?: !_phonePlayback.value.muted
        _phonePlayback.value = _phonePlayback.value.copy(muted = targetMute, updatedAt = System.currentTimeMillis())
        scope.launch { runCatching { engine.mute(targetMute) } }
      }
      is RemoteCommand.Shuffle -> toggleShuffle()
      is RemoteCommand.Repeat -> cycleRepeat()
      is RemoteCommand.Autoplay -> toggleAutoplay()
      is RemoteCommand.Rate -> setRate(cmd.rate)
      is RemoteCommand.Sleep -> setSleep(cmd.spec?.intOrNull?.toString() ?: cmd.spec?.contentOrNull)
      is RemoteCommand.Jump -> {
        val cur = _phonePlayback.value
        val idx = cmd.uid?.let { id -> cur.queue.indexOfFirst { it.uid == id } }?.takeIf { it >= 0 }
          ?: cmd.index?.takeIf { it in cur.queue.indices }
        if (idx != null) startPhoneIndex(cur.queue, idx)
      }
      is RemoteCommand.PlayTracks -> playTracksOnPhone(cmd.tracks.filter { it.unavailable != true }, cmd.tracks.getOrNull(cmd.startIndex ?: 0), cmd.shuffle == true)
      is RemoteCommand.PlayNext -> playNext(cmd.tracks)
      is RemoteCommand.AddToQueue -> addToQueue(cmd.tracks)
      is RemoteCommand.PlayNow -> playNow(cmd.tracks)
      is RemoteCommand.RemoveFromQueue -> removeFromQueue(cmd.uids)
      is RemoteCommand.MoveInQueue -> moveInQueue(cmd.uids, cmd.beforeUid)
      is RemoteCommand.ClearUpcoming -> clearUpcoming()
      is RemoteCommand.ClearQueue -> clearQueue()
      is RemoteCommand.LoadSnapshot -> loadSnapshotOnPhone(cmd.snapshot, cmd.autoplay != false)
      is RemoteCommand.StartMix -> startMix(cmd.seeds, append = cmd.append == true)
      is RemoteCommand.PlayCard -> playCard(cmd.card, cmd.mode)
      is RemoteCommand.SetLiked -> toggleLike(cmd.track)
      is RemoteCommand.SetDisliked -> Unit
    }
    pushPhoneState(force = true)
  }

  private fun onEngineEvent(event: EngineEvent) {
    scope.launch {
      if (_outputMode.value != OutputMode.PHONE) return@launch
      val cur = _phonePlayback.value
      val item = cur.queue.getOrNull(cur.index) ?: return@launch

      when (event) {
        is EngineEvent.State -> {
          if (event.videoId != null && event.videoId != item.track.videoId) return@launch
          val nextStatus = when (event.state) {
            1 -> {
              errorStreak = 0
              "playing"
            }
            2 -> "paused"
            3 -> if (cur.status == "paused") "paused" else if (cur.status == "loading") "loading" else "buffering"
            else -> cur.status
          }
          _phonePlayback.value = cur.copy(
            status = nextStatus,
            duration = if (event.duration > 0) event.duration else cur.duration,
            updatedAt = System.currentTimeMillis()
          )
        }
        is EngineEvent.Tick -> {
          if (event.videoId != null && event.videoId != item.track.videoId) return@launch
          val nextStatus = if (event.state == 1 && (cur.status == "loading" || cur.status == "buffering")) "playing" else cur.status
          _phonePlayback.value = cur.copy(
            status = nextStatus,
            time = event.time,
            duration = if (event.duration > 0) event.duration else cur.duration,
            loaded = event.loaded,
            ad = event.ad,
            updatedAt = System.currentTimeMillis()
          )
          if (!event.ad && countedUid != item.uid && event.duration > 0 && event.time >= minOf(30.0, event.duration / 2.0)) {
            countedUid = item.uid
            val at = System.currentTimeMillis()
            prefs.recordLocalPlay(item.track)
            _localStats.value = prefs.localStats
            _localKnown.value = prefs.knownTracks
            if (remote.isConnected()) remote.sendRecordPlay(item.track, at)
          }
        }
        is EngineEvent.Ended -> {
          if (event.videoId != null && event.videoId != item.track.videoId) return@launch
          if (cur.sleepTrackEnd) {
            _phonePlayback.value = cur.copy(sleepTrackEnd = false, status = "paused", updatedAt = System.currentTimeMillis())
            return@launch
          }
          if (cur.repeat == "one") startPhoneIndex(cur.queue, cur.index)
          else next(auto = true)
        }
        is EngineEvent.Error -> {
          toast("Can't play “${item.track.title}” (code ${event.code})")
          errorStreak++
          if (errorStreak < 4 && cur.index < cur.queue.lastIndex) startPhoneIndex(cur.queue, cur.index + 1)
          else _phonePlayback.value = cur.copy(status = "paused", updatedAt = System.currentTimeMillis())
        }
      }
    }
  }

  suspend fun loadAndCachePlaylist(id: String, force: Boolean = false): PlaylistDetail {
    if (!force) {
      _playlistDetails.value[id]?.let { if (it.found != false) return it }
    }
    val detail = yt.playlist(id)
    if (detail.found != false) {
      _localDetails.value = _localDetails.value + (id to detail)
      _playlistDetails.value = _playlistDetails.value + (id to detail)
    }
    return detail
  }

  fun extractPlaylists(ids: List<String>) {
    if (ids.isEmpty() || extractJob?.isActive == true) return
    extractJob = scope.launch {
      _extractProgress.value = 0 to ids.size
      var done = 0
      for (id in ids) {
        runCatching { loadAndCachePlaylist(id) }
        done++
        _extractProgress.value = done to ids.size
      }
      _extractProgress.value = null
      toast("Extracted songs from $done playlists")
    }
  }

  fun stopExtractingPlaylists() {
    extractJob?.cancel()
    extractJob = null
    _extractProgress.value = null
  }

  fun setTrackGenre(track: Track, genre: String?) {
    val clean = genre?.trim()?.take(48).orEmpty()
    val next = _localGenres.value.toMutableMap()
    if (clean.isEmpty()) next.remove(track.videoId)
    else next[track.videoId] = clean
    prefs.localGenres = next
    _localGenres.value = next
    if (remote.isConnected()) remote.sendSetGenre(listOf(track), clean.ifEmpty { null })
  }

  fun fetchGenresForTracks(tracks: List<Track>) {
    if (genreJob?.isActive == true) return
    val current = _genres.value
    val todo = tracks.filter { !current.containsKey(it.videoId) }
    if (todo.isEmpty()) {
      toast("All extracted songs already have a genre")
      return
    }
    genreJob = scope.launch {
      _genreProgress.value = 0 to todo.size
      var done = 0
      var found = 0
      val next = _localGenres.value.toMutableMap()
      val delta = mutableMapOf<String, String>()
      try {
        for (track in todo) {
          val genre = GenreClient.lookup(track.title, track.artists.firstOrNull()?.name.orEmpty())
          if (!genre.isNullOrBlank()) {
            next[track.videoId] = genre
            delta[track.videoId] = genre
            found++
            if (found % 6 == 0) {
              prefs.localGenres = next.toMap()
              _localGenres.value = next.toMap()
              if (remote.isConnected() && delta.isNotEmpty()) {
                remote.sendMergeGenres(delta.toMap())
                delta.clear()
              }
            }
          }
          done++
          _genreProgress.value = done to todo.size
          delay(250L)
        }
        prefs.localGenres = next.toMap()
        _localGenres.value = next.toMap()
        if (remote.isConnected() && delta.isNotEmpty()) remote.sendMergeGenres(delta.toMap())
        toast("Identified genres for $found songs")
      } finally {
        prefs.localGenres = next.toMap()
        _localGenres.value = next.toMap()
        _genreProgress.value = null
      }
    }
  }

  fun setVisualizerActive(enabled: Boolean) {
    remote.setVizSubscribed(enabled)
  }

  suspend fun wakeDesktop(desktop: PairedDesktop): Int {
    val sent = remote.wakeDesktop(desktop)
    toast(if (sent > 0) "Sent Wake-on-LAN packet to ${desktop.serverName}" else "No MAC address stored")
    return sent
  }

  fun onBluetoothAudioConnected(deviceName: String?) {
    if (!isRemoteMode() || remote.hostRole.value == "guest") return
    val label = deviceName?.trim()?.takeIf { it.isNotBlank() } ?: "Bluetooth headphones"
    if (prefs.autoBluetoothHandoff) {
      switchToPhone(transferPlayback = true)
      toast("Switched playback to $label")
    } else {
      _bluetoothPrompt.value = label
    }
  }

  fun acceptBluetoothPrompt() {
    val label = _bluetoothPrompt.value
    _bluetoothPrompt.value = null
    if (isRemoteMode() && remote.hostRole.value != "guest") {
      switchToPhone(transferPlayback = true)
      if (!label.isNullOrBlank()) toast("Switched playback to $label")
    }
  }

  fun dismissBluetoothPrompt() {
    _bluetoothPrompt.value = null
  }

  fun stopGenreFetch() {
    genreJob?.cancel()
    genreJob = null
  }

  private fun isOnLocalLanNetwork(): Boolean {
    val cm = runCatching { appContext.getSystemService(ConnectivityManager::class.java) }.getOrNull() ?: return false
    val net = cm.activeNetwork ?: return false
    val caps = cm.getNetworkCapabilities(net) ?: return false
    return caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) ||
      caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET)
  }

  private fun onNetworkChanged() {
    val now = System.currentTimeMillis()
    if (now - lastNetworkNudgeAt < 1500L) return
    lastNetworkNudgeAt = now
    if (isOnLocalLanNetwork()) {
      mdns.refresh()
      prefs.pairedDesktops.firstOrNull()?.let { latest ->
        if (!remote.isConnected()) remote.autoConnect(latest)
      }
    } else {
      remote.onLeftLanNetwork()
    }
  }

  fun shutdown() {
    networkCallback?.let { cb ->
      runCatching { appContext.getSystemService(ConnectivityManager::class.java)?.unregisterNetworkCallback(cb) }
    }
    networkCallback = null
    mdns.stop()
    remote.disconnect()
    engine.destroy()
  }
}
