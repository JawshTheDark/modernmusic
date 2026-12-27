package com.modernmusic.android.remote

import android.net.Uri
import android.util.Base64
import com.modernmusic.android.data.AppPreferences
import com.modernmusic.android.model.AlbumDetail
import com.modernmusic.android.model.ArtistDetail
import com.modernmusic.android.model.DiscoveredDesktop
import com.modernmusic.android.model.HistorySection
import com.modernmusic.android.model.HomePage
import com.modernmusic.android.model.LinkCookie
import com.modernmusic.android.model.Lyrics
import com.modernmusic.android.model.PairedDesktop
import com.modernmusic.android.model.PlaylistDetail
import com.modernmusic.android.model.PlaylistEntryRef
import com.modernmusic.android.model.RemoteCommand
import com.modernmusic.android.model.RemoteConnectionStatus
import com.modernmusic.android.model.RemoteLibrarySnapshot
import com.modernmusic.android.model.RemoteMetaSnapshot
import com.modernmusic.android.model.RemotePlaybackSnapshot
import com.modernmusic.android.model.SearchResults
import com.modernmusic.android.model.SharedLinkInfo
import com.modernmusic.android.model.Track
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONObject
import java.net.URLEncoder
import java.nio.charset.StandardCharsets
import java.util.UUID
import java.util.concurrent.TimeUnit
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec

data class QrPairInfo(
  val hosts: List<String>,
  val port: Int,
  val code: String,
  val serverId: String?,
  val serverName: String?
)

data class TargetChangedEvent(
  val activeTarget: String,
  val handoff: RemotePlaybackSnapshot?
)

@Serializable
private data class PingReply(
  val app: String = "",
  val v: Int = 1,
  val serverId: String = "",
  val serverName: String = "",
  val port: Int = 0,
  val nonce: String = ""
)

@Serializable
private data class ProveReply(val smac: String = "")

@Serializable
private data class ConfirmReply(
  val ok: Boolean = false,
  val token: String = "",
  val serverId: String = "",
  val serverName: String = "",
  val error: String? = null
)

@Serializable
private data class CookiesReply(
  val ok: Boolean = false,
  val cookies: List<LinkCookie> = emptyList(),
  val error: String? = null
)

@Serializable
private data class LyricsReply(val lyrics: Lyrics? = null)

class DesktopRemoteClient(private val prefs: AppPreferences) {
  companion object {
    private val JSON_MEDIA = "application/json; charset=utf-8".toMediaType()

    fun parseQrPayload(raw: String): QrPairInfo? {
      val trimmed = raw.trim()
      if (!trimmed.startsWith("modernmusic://remote")) return null
      return runCatching {
        val uri = Uri.parse(trimmed)
        val hosts = uri.getQueryParameter("hosts")
          ?.split(",")
          ?.map { it.trim() }
          ?.filter { it.isNotBlank() }
          .orEmpty()
        val port = uri.getQueryParameter("port")?.toIntOrNull() ?: return null
        val code = uri.getQueryParameter("code")?.trim().orEmpty()
        if (hosts.isEmpty() || port <= 0 || code.length != 6) return null
        QrPairInfo(
          hosts = hosts,
          port = port,
          code = code,
          serverId = uri.getQueryParameter("id")?.ifBlank { null },
          serverName = uri.getQueryParameter("name")?.ifBlank { null }
        )
      }.getOrNull()
    }
  }

  private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
  private val json = Json { ignoreUnknownKeys = true; encodeDefaults = true; classDiscriminator = "type" }
  private val http = OkHttpClient.Builder()
    .connectTimeout(4, TimeUnit.SECONDS)
    .readTimeout(20, TimeUnit.SECONDS)
    .writeTimeout(15, TimeUnit.SECONDS)
    .build()
  private val wsHttp = http.newBuilder()
    .connectTimeout(2500, TimeUnit.MILLISECONDS)
    .readTimeout(0, TimeUnit.MILLISECONDS)
    .pingInterval(8, TimeUnit.SECONDS)
    .build()

  private val _connectionStatus = MutableStateFlow(RemoteConnectionStatus.DISCONNECTED)
  val connectionStatus: StateFlow<RemoteConnectionStatus> = _connectionStatus.asStateFlow()

  private val _connectedDesktop = MutableStateFlow<PairedDesktop?>(null)
  val connectedDesktop: StateFlow<PairedDesktop?> = _connectedDesktop.asStateFlow()

  private val _activeHost = MutableStateFlow<String?>(null)

  private val _activeTarget = MutableStateFlow("desktop")
  val activeTarget: StateFlow<String> = _activeTarget.asStateFlow()

  private val _desktopPlayback = MutableStateFlow(RemotePlaybackSnapshot())
  val desktopPlayback: StateFlow<RemotePlaybackSnapshot> = _desktopPlayback.asStateFlow()

  private val _desktopLibrary = MutableStateFlow<RemoteLibrarySnapshot?>(null)
  val desktopLibrary: StateFlow<RemoteLibrarySnapshot?> = _desktopLibrary.asStateFlow()

  private val _desktopMeta = MutableStateFlow<RemoteMetaSnapshot?>(null)
  val desktopMeta: StateFlow<RemoteMetaSnapshot?> = _desktopMeta.asStateFlow()

  private val _lastError = MutableStateFlow<String?>(null)
  val lastError: StateFlow<String?> = _lastError.asStateFlow()

  private val _targetEvents = MutableSharedFlow<TargetChangedEvent>(extraBufferCapacity = 16)
  val targetEvents: SharedFlow<TargetChangedEvent> = _targetEvents.asSharedFlow()

  private val _phoneCommands = MutableSharedFlow<RemoteCommand>(extraBufferCapacity = 64)
  val phoneCommands: SharedFlow<RemoteCommand> = _phoneCommands.asSharedFlow()

  @Volatile private var desiredDesktop: PairedDesktop? = null
  @Volatile private var activeWs: WebSocket? = null
  private var connectJob: Job? = null
  private val reconnectWake = Channel<Unit>(Channel.CONFLATED)
  private val pendingLock = Any()
  private val pendingCommands = mutableListOf<RemoteCommand>()

  fun isConnected(): Boolean = _connectionStatus.value == RemoteConnectionStatus.CONNECTED && activeWs != null

  private fun hmacBase64Url(code: String, message: String): String {
    val mac = Mac.getInstance("HmacSHA256")
    mac.init(SecretKeySpec(code.toByteArray(StandardCharsets.UTF_8), "HmacSHA256"))
    val digest = mac.doFinal(message.toByteArray(StandardCharsets.UTF_8))
    return Base64.encodeToString(digest, Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)
  }

  suspend fun pairAndConnect(hosts: List<String>, port: Int, pin: String): PairedDesktop = withContext(Dispatchers.IO) {
    val cleanPin = pin.trim()
    require(cleanPin.length == 6 && cleanPin.all { it.isDigit() }) { "Enter the 6-digit PIN shown on your computer" }
    val cleanHosts = hosts.map { it.trim() }.filter { it.isNotBlank() }.distinct()
    require(cleanHosts.isNotEmpty()) { "Enter your computer's local IP address" }

    var lastErr: Throwable? = null
    for (host in cleanHosts) {
      val base = "http://$host:$port"
      try {
        val pingRaw = http.newCall(Request.Builder().url("$base/api/ping").get().build()).execute().use { res ->
          if (!res.isSuccessful) error("Desktop returned HTTP ${res.code}")
          res.body?.string().orEmpty()
        }
        val ping = json.decodeFromString<PingReply>(pingRaw)
        if (ping.app != "modern-music" || ping.nonce.isBlank()) {
          error("That address is not running Modern Music")
        }

        val cnonce = UUID.randomUUID().toString()
        val proveBody = JSONObject().put("nonce", ping.nonce).put("cnonce", cnonce).toString().toRequestBody(JSON_MEDIA)
        val proveRaw = http.newCall(Request.Builder().url("$base/api/pair/prove").post(proveBody).build()).execute().use { res ->
          if (!res.isSuccessful) error("Challenge failed (${res.code})")
          res.body?.string().orEmpty()
        }
        val prove = json.decodeFromString<ProveReply>(proveRaw)
        val expectedSmac = hmacBase64Url(cleanPin, "${ping.nonce}.$cnonce")
        if (prove.smac != expectedSmac) {
          error("Pairing PIN does not match that computer")
        }

        val cmac = hmacBase64Url(cleanPin, "$cnonce.${ping.nonce}")
        val confirmJson = JSONObject()
          .put("nonce", ping.nonce)
          .put("cnonce", cnonce)
          .put("cmac", cmac)
          .put("deviceId", prefs.deviceId)
          .put("deviceName", prefs.deviceName)
          .put("platform", "android")
          .toString()

        val confirmRaw = http.newCall(Request.Builder().url("$base/api/pair/confirm").post(confirmJson.toRequestBody(JSON_MEDIA)).build()).execute().use { res ->
          val text = res.body?.string().orEmpty()
          if (!res.isSuccessful) {
            val msg = runCatching { JSONObject(text).optString("error") }.getOrNull()?.ifBlank { null }
            error(msg ?: "Pairing rejected (${res.code})")
          }
          text
        }
        val confirm = json.decodeFromString<ConfirmReply>(confirmRaw)
        if (!confirm.ok || confirm.token.isBlank()) {
          error(confirm.error ?: "Pairing failed")
        }

        val desktop = PairedDesktop(
          serverId = confirm.serverId.ifBlank { ping.serverId },
          serverName = confirm.serverName.ifBlank { ping.serverName.ifBlank { host } },
          hosts = (listOf(host) + cleanHosts).distinct(),
          port = port,
          token = confirm.token,
          lastConnectedAt = System.currentTimeMillis()
        )
        prefs.savePairedDesktop(desktop)
        connect(desktop)
        return@withContext desktop
      } catch (t: Throwable) {
        lastErr = t
      }
    }
    throw (lastErr ?: IllegalStateException("Could not reach Modern Music on your network"))
  }

  fun connect(desktop: PairedDesktop) {
    desiredDesktop = desktop
    _lastError.value = null
    connectJob?.cancel()
    activeWs?.close(1000, "reconnecting")
    activeWs = null

    connectJob = scope.launch {
      var attempt = 0
      while (isActive && desiredDesktop?.serverId == desktop.serverId) {
        val current = desiredDesktop ?: break
        _connectedDesktop.value = current
        _connectionStatus.value = if (attempt == 0) RemoteConnectionStatus.CONNECTING else RemoteConnectionStatus.RECONNECTING
        val connected = openFirstReachableWs(current)
        if (!connected && isActive && desiredDesktop?.serverId == desktop.serverId) {
          attempt++
          val backoff = (1000L * (1L shl minOf(attempt, 3))).coerceAtMost(8000L)
          withTimeoutOrNull(backoff) { reconnectWake.receive() }
        } else {
          break
        }
      }
    }
  }

  fun nudgeReconnect() {
    reconnectWake.trySend(Unit)
    val desktop = desiredDesktop ?: return
    if (activeWs == null && connectJob?.isActive != true) {
      connect(desktop)
    }
  }

  fun onMdnsDiscovered(list: List<DiscoveredDesktop>) {
    val target = desiredDesktop ?: return
    val hit = list.find { it.serverId == target.serverId } ?: return
    val alreadyPrimary = target.hosts.firstOrNull() == hit.host && target.port == hit.port
    if (!alreadyPrimary) {
      val updated = updateDesktopHosts(target, hit.host, hit.port)
      desiredDesktop = updated
      if (_connectedDesktop.value?.serverId == updated.serverId) {
        _connectedDesktop.value = updated
      }
    }
    if (activeWs == null) {
      nudgeReconnect()
    }
  }

  fun updateDesktopHosts(desktop: PairedDesktop, discoveredHost: String, port: Int): PairedDesktop {
    val merged = desktop.copy(
      hosts = (listOf(discoveredHost) + desktop.hosts).distinct(),
      port = port,
      lastConnectedAt = System.currentTimeMillis()
    )
    prefs.savePairedDesktop(merged)
    return merged
  }

  private suspend fun openFirstReachableWs(desktop: PairedDesktop): Boolean {
    val ordered = (listOfNotNull(_activeHost.value) + desktop.hosts).distinct()
    for (host in ordered) {
      val ok = tryConnectWs(desktop, host)
      if (ok) return true
    }
    return false
  }

  private suspend fun tryConnectWs(desktop: PairedDesktop, host: String): Boolean = withContext(Dispatchers.IO) {
    val wsUrl = "ws://$host:${desktop.port}/ws?deviceId=${enc(prefs.deviceId)}&token=${enc(desktop.token)}"
    val req = Request.Builder().url(wsUrl).build()
    val gate = Object()
    var settled = false
    var opened = false
    var unauthorized = false

    val ws = wsHttp.newWebSocket(req, object : WebSocketListener() {
      override fun onOpen(webSocket: WebSocket, response: Response) {
        opened = true
        activeWs = webSocket
        _activeHost.value = host
        _connectedDesktop.value = desktop.copy(lastConnectedAt = System.currentTimeMillis())
        _connectionStatus.value = RemoteConnectionStatus.CONNECTED
        _lastError.value = null
        prefs.savePairedDesktop(desktop.copy(hosts = (listOf(host) + desktop.hosts).distinct(), lastConnectedAt = System.currentTimeMillis()))
        synchronized(gate) { settled = true; gate.notifyAll() }
      }

      override fun onMessage(webSocket: WebSocket, text: String) {
        handleWsMessage(text)
      }

      override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
        if (response?.code == 401) {
          unauthorized = true
          _lastError.value = "Desktop unpaired this phone. Pair again."
        } else {
          _lastError.value = t.message
        }
        val wasActive = activeWs == webSocket
        if (wasActive) {
          activeWs = null
          _activeHost.value = null
          _connectionStatus.value =
            if (!unauthorized && desiredDesktop?.serverId == desktop.serverId) RemoteConnectionStatus.RECONNECTING
            else RemoteConnectionStatus.DISCONNECTED
        }
        synchronized(gate) { settled = true; gate.notifyAll() }
        if (wasActive && !unauthorized && desiredDesktop?.serverId == desktop.serverId) {
          scheduleReconnect(desiredDesktop ?: desktop)
        }
      }

      override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
        webSocket.close(1000, null)
        if (code == 4001) {
          unauthorized = true
          desiredDesktop = null
          prefs.removePairedDesktop(desktop.serverId)
          _lastError.value = "Removed from desktop"
        }
      }

      override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
        val wasActive = activeWs == webSocket
        if (wasActive) {
          activeWs = null
          _activeHost.value = null
          _connectionStatus.value =
            if (!unauthorized && code != 1000 && desiredDesktop?.serverId == desktop.serverId) RemoteConnectionStatus.RECONNECTING
            else RemoteConnectionStatus.DISCONNECTED
        }
        synchronized(gate) { settled = true; gate.notifyAll() }
        if (wasActive && !unauthorized && code != 1000 && desiredDesktop?.serverId == desktop.serverId) {
          scheduleReconnect(desiredDesktop ?: desktop)
        }
      }
    })

    synchronized(gate) {
      if (!settled) gate.wait(3000L)
    }
    if (!opened) {
      ws.cancel()
      if (unauthorized) {
        desiredDesktop = null
        synchronized(pendingLock) { pendingCommands.clear() }
        _connectedDesktop.value = null
        _connectionStatus.value = RemoteConnectionStatus.DISCONNECTED
        return@withContext true
      }
    }
    return@withContext opened
  }

  private fun scheduleReconnect(desktop: PairedDesktop) {
    connectJob?.cancel()
    connectJob = scope.launch {
      withTimeoutOrNull(1200L) { reconnectWake.receive() }
      val latest = desiredDesktop ?: return@launch
      if (isActive && latest.serverId == desktop.serverId && activeWs == null) {
        connect(latest)
      }
    }
  }

  fun disconnect() {
    desiredDesktop = null
    synchronized(pendingLock) { pendingCommands.clear() }
    connectJob?.cancel()
    activeWs?.close(1000, "user disconnected")
    activeWs = null
    _activeHost.value = null
    _connectedDesktop.value = null
    _connectionStatus.value = RemoteConnectionStatus.DISCONNECTED
    _activeTarget.value = "desktop"
  }

  private fun handleWsMessage(raw: String) {
    val obj = runCatching { json.parseToJsonElement(raw).jsonObject }.getOrNull() ?: return
    when (obj["type"]?.jsonPrimitive?.content) {
      "hello" -> {
        obj["activeTarget"]?.jsonPrimitive?.content?.let { _activeTarget.value = it }
        obj["desktopState"]?.takeIf { it !is kotlinx.serialization.json.JsonNull }?.let { el ->
          runCatching { json.decodeFromJsonElement<RemotePlaybackSnapshot>(el) }.getOrNull()?.let { _desktopPlayback.value = it }
        }
        obj["library"]?.takeIf { it !is kotlinx.serialization.json.JsonNull }?.let { el ->
          runCatching { json.decodeFromJsonElement<RemoteLibrarySnapshot>(el) }.getOrNull()?.let { _desktopLibrary.value = it }
        }
        obj["meta"]?.takeIf { it !is kotlinx.serialization.json.JsonNull }?.let { el ->
          runCatching { json.decodeFromJsonElement<RemoteMetaSnapshot>(el) }.getOrNull()?.let { _desktopMeta.value = it }
        }
        flushPendingCommands()
      }
      "desktop_state" -> {
        obj["state"]?.let { el ->
          runCatching { json.decodeFromJsonElement<RemotePlaybackSnapshot>(el) }.getOrNull()?.let { _desktopPlayback.value = it }
        }
      }
      "library" -> {
        obj["library"]?.let { el ->
          runCatching { json.decodeFromJsonElement<RemoteLibrarySnapshot>(el) }.getOrNull()?.let { _desktopLibrary.value = it }
        }
      }
      "meta" -> {
        obj["meta"]?.let { el ->
          runCatching { json.decodeFromJsonElement<RemoteMetaSnapshot>(el) }.getOrNull()?.let { _desktopMeta.value = it }
        }
      }
      "target_changed" -> {
        val target = obj["activeTarget"]?.jsonPrimitive?.content ?: "desktop"
        _activeTarget.value = target
        val handoff = obj["handoff"]?.takeIf { it !is kotlinx.serialization.json.JsonNull }?.let {
          runCatching { json.decodeFromJsonElement<RemotePlaybackSnapshot>(it) }.getOrNull()
        }
        _targetEvents.tryEmit(TargetChangedEvent(target, handoff))
      }
      "phone_command" -> {
        obj["command"]?.let { el ->
          runCatching { json.decodeFromJsonElement<RemoteCommand>(el) }.getOrNull()?.let { cmd ->
            _phoneCommands.tryEmit(cmd)
          }
        }
      }
    }
  }

  fun applyOptimisticDesktopVolume(volume: Int, muted: Boolean) {
    val cur = _desktopPlayback.value
    _desktopPlayback.value = cur.copy(
      volume = volume.coerceIn(0, 100),
      muted = muted,
      updatedAt = System.currentTimeMillis()
    )
  }

  fun sendDesktopCommand(command: RemoteCommand): Boolean {
    val ws = activeWs
    if (ws != null) {
      val cmdEl = json.encodeToString(command)
      val payload = "{\"type\":\"desktop_command\",\"command\":$cmdEl}"
      if (ws.send(payload)) return true
    }
    if (desiredDesktop != null) {
      enqueuePendingCommand(command)
      nudgeReconnect()
      return true
    }
    return false
  }

  private fun enqueuePendingCommand(command: RemoteCommand) {
    synchronized(pendingLock) {
      if (command is RemoteCommand.ClearQueue) {
        pendingCommands.clear()
        pendingCommands.add(command)
        return
      }
      val last = pendingCommands.lastOrNull()
      val coalesce = (command is RemoteCommand.Seek && last is RemoteCommand.Seek) ||
        (command is RemoteCommand.Volume && last is RemoteCommand.Volume) ||
        (command is RemoteCommand.Rate && last is RemoteCommand.Rate)
      if (coalesce) {
        pendingCommands[pendingCommands.lastIndex] = command
      } else {
        pendingCommands.add(command)
        if (pendingCommands.size > 16) pendingCommands.removeAt(0)
      }
    }
  }

  private fun flushPendingCommands() {
    val ws = activeWs ?: return
    val batch = synchronized(pendingLock) {
      if (pendingCommands.isEmpty()) emptyList()
      else pendingCommands.toList().also { pendingCommands.clear() }
    }
    for (cmd in batch) {
      val cmdEl = json.encodeToString(cmd)
      if (!ws.send("{\"type\":\"desktop_command\",\"command\":$cmdEl}")) {
        enqueuePendingCommand(cmd)
        break
      }
    }
  }

  fun pushPhoneState(snapshot: RemotePlaybackSnapshot) {
    val ws = activeWs ?: return
    val snapJson = json.encodeToString(snapshot)
    ws.send("{\"type\":\"phone_state\",\"state\":$snapJson}")
  }

  fun requestTarget(target: String, handoff: RemotePlaybackSnapshot? = null, transfer: Boolean = true): Boolean {
    val ws = activeWs ?: return false
    val sb = StringBuilder("{\"type\":\"request_target\",\"target\":${JSONObject.quote(target)},\"transfer\":$transfer")
    if (handoff != null) {
      sb.append(",\"handoff\":${json.encodeToString(handoff)}")
    }
    sb.append("}")
    return ws.send(sb.toString())
  }

  // ---- Authenticated REST proxy endpoints on Desktop ----

  private fun baseUrl(): String {
    val desktop = _connectedDesktop.value ?: error("Not connected to desktop")
    val host = _activeHost.value ?: desktop.hosts.firstOrNull() ?: error("No desktop address")
    return "http://$host:${desktop.port}"
  }

  private fun authHeaders(builder: Request.Builder): Request.Builder {
    val desktop = _connectedDesktop.value ?: error("Not connected to desktop")
    return builder
      .header("Authorization", "Bearer ${desktop.token}")
      .header("X-Device-Id", prefs.deviceId)
  }

  private suspend fun getAuth(pathWithQuery: String): String = withContext(Dispatchers.IO) {
    val req = authHeaders(Request.Builder().url(baseUrl() + pathWithQuery).get()).build()
    http.newCall(req).execute().use { res ->
      val body = res.body?.string().orEmpty()
      if (!res.isSuccessful) {
        val msg = runCatching { JSONObject(body).optString("error") }.getOrNull()?.ifBlank { null }
        error(msg ?: "Desktop error (${res.code})")
      }
      body
    }
  }

  private suspend fun postAuth(path: String, jsonBody: String): String = withContext(Dispatchers.IO) {
    val req = authHeaders(Request.Builder().url(baseUrl() + path).post(jsonBody.toRequestBody(JSON_MEDIA))).build()
    http.newCall(req).execute().use { res ->
      val body = res.body?.string().orEmpty()
      if (!res.isSuccessful) {
        val msg = runCatching { JSONObject(body).optString("error") }.getOrNull()?.ifBlank { null }
        error(msg ?: "Desktop error (${res.code})")
      }
      body
    }
  }

  suspend fun home(params: String? = null): HomePage {
    val url = if (!params.isNullOrBlank()) "/api/yt/home?params=${enc(params)}" else "/api/yt/home"
    return json.decodeFromString(getAuth(url))
  }

  suspend fun search(query: String, filter: String? = null): SearchResults {
    val url = buildString {
      append("/api/yt/search?q=").append(enc(query))
      if (!filter.isNullOrBlank()) append("&filter=").append(enc(filter))
    }
    return json.decodeFromString(getAuth(url))
  }

  suspend fun suggest(input: String): List<String> = json.decodeFromString(getAuth("/api/yt/suggest?input=${enc(input)}"))
  suspend fun playlist(id: String): PlaylistDetail = json.decodeFromString(getAuth("/api/yt/playlist/${enc(id)}"))
  suspend fun album(id: String): AlbumDetail = json.decodeFromString(getAuth("/api/yt/album/${enc(id)}"))
  suspend fun artist(id: String): ArtistDetail = json.decodeFromString(getAuth("/api/yt/artist/${enc(id)}"))
  suspend fun radio(videoId: String): List<Track> = json.decodeFromString(getAuth("/api/yt/radio/${enc(videoId)}"))
  suspend fun track(videoId: String): Track? = json.decodeFromString(getAuth("/api/yt/track/${enc(videoId)}"))
  suspend fun history(): List<HistorySection> = json.decodeFromString(getAuth("/api/yt/history"))

  suspend fun like(videoId: String, liked: Boolean) {
    postAuth("/api/yt/like", JSONObject().put("videoId", videoId).put("liked", liked).toString())
  }

  suspend fun dislike(videoId: String) {
    postAuth("/api/yt/dislike", JSONObject().put("videoId", videoId).toString())
  }

  suspend fun playlistAdd(id: String, videoIds: List<String>) {
    val arr = org.json.JSONArray(videoIds)
    postAuth("/api/yt/playlist/add", JSONObject().put("id", id).put("videoIds", arr).toString())
  }

  suspend fun playlistRemove(id: String, items: List<PlaylistEntryRef>) {
    val arr = org.json.JSONArray()
    for (i in items) arr.put(JSONObject().put("videoId", i.videoId).put("setVideoId", i.setVideoId))
    postAuth("/api/yt/playlist/remove", JSONObject().put("id", id).put("items", arr).toString())
  }

  suspend fun playlistCreate(title: String, description: String, privacy: String, videoIds: List<String>): String {
    val body = JSONObject()
      .put("title", title)
      .put("description", description)
      .put("privacy", privacy)
      .put("videoIds", org.json.JSONArray(videoIds))
      .toString()
    val raw = postAuth("/api/yt/playlist/create", body)
    return JSONObject(raw).getString("id")
  }

  suspend fun lyrics(title: String, artist: String, album: String?, durationSec: Int?): Lyrics? {
    val qs = buildString {
      append("?title=").append(enc(title))
      append("&artist=").append(enc(artist))
      if (!album.isNullOrBlank()) append("&album=").append(enc(album))
      if (durationSec != null && durationSec > 0) append("&duration=").append(durationSec)
    }
    return json.decodeFromString<LyricsReply>(getAuth("/api/lyrics$qs")).lyrics
  }

  suspend fun shareLookup(url: String): SharedLinkInfo =
    json.decodeFromString(postAuth("/api/share/lookup", JSONObject().put("url", url).toString()))

  suspend fun requestSessionCookies(): List<LinkCookie> {
    val reply = json.decodeFromString<CookiesReply>(postAuth("/api/session-cookies", "{}"))
    if (!reply.ok) error(reply.error ?: "Session sync failed")
    return reply.cookies
  }

  private fun enc(value: String): String = URLEncoder.encode(value, StandardCharsets.UTF_8.name())
}
