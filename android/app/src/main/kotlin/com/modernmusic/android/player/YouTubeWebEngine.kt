package com.modernmusic.android.player

import android.annotation.SuppressLint
import android.content.Context
import android.os.Handler
import android.os.Looper
import android.webkit.CookieManager
import android.webkit.JavascriptInterface
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import com.modernmusic.android.model.LinkCookie
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import org.json.JSONObject
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap

data class EnginePageState(
  val ready: Boolean = false,
  val loggedIn: Boolean = false
)

sealed class EngineEvent {
  data class State(val state: Int, val videoId: String?, val time: Double, val duration: Double) : EngineEvent()
  data class Tick(val state: Int, val time: Double, val duration: Double, val loaded: Double, val ad: Boolean, val videoId: String?) : EngineEvent()
  data class Ended(val videoId: String?) : EngineEvent()
  data class Error(val code: Int, val videoId: String?) : EngineEvent()
}

/**
 * Hidden Chromium WebView hosting https://music.youtube.com/ on the Android device.
 *
 * Uses the exact same player/InnerTube approach as the desktop app: playback goes through
 * YouTube Music's own `#movie_player` (so Premium ad-free audio and stream signatures just work),
 * while `document.hidden` is overridden to `false` so playback continues smoothly with the screen off
 * inside PlaybackService.
 */
@SuppressLint("SetJavaScriptEnabled")
class YouTubeWebEngine(
  private val context: Context,
  private val onEvent: (EngineEvent) -> Unit
) {
  companion object {
    private const val HOME_URL = "https://music.youtube.com/"
    // Desktop Chrome UA ensures music.youtube.com always exposes #movie_player + WEB_REMIX ytcfg.
    private const val DESKTOP_UA =
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36"
    private val VIDEO_ID_REGEX = Regex("^[\\w-]{11}$")
    private val ENDPOINT_REGEX = Regex("^[a-z_]+(/[a-z_]+)?$")
  }

  private val mainHandler = Handler(Looper.getMainLooper())
  private val pendingRequests = ConcurrentHashMap<String, CompletableDeferred<String>>()
  private val readyWaiters = mutableListOf<CompletableDeferred<Unit>>()

  private val _pageState = MutableStateFlow(EnginePageState())
  val pageState: StateFlow<EnginePageState> = _pageState.asStateFlow()

  private var webView: WebView? = null
  private var probeSeq = 0

  fun start() {
    mainHandler.post {
      if (webView != null) return@post
      val cm = CookieManager.getInstance()
      cm.setAcceptCookie(true)

      val wv = WebView(context.applicationContext)
      cm.setAcceptThirdPartyCookies(wv, true)
      wv.settings.apply {
        javaScriptEnabled = true
        domStorageEnabled = true
        mediaPlaybackRequiresUserGesture = false
        userAgentString = DESKTOP_UA
        cacheMode = WebSettings.LOAD_DEFAULT
        mixedContentMode = WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE
      }
      wv.addJavascriptInterface(Bridge(), "__mymAndroidBridge")
      wv.webViewClient = object : WebViewClient() {
        override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean {
          val host = request?.url?.host.orEmpty()
          return !(host.endsWith("youtube.com") || host.endsWith("google.com") || host.endsWith("googleusercontent.com") || host.endsWith("gstatic.com"))
        }

        override fun onRenderProcessGone(view: WebView?, detail: RenderProcessGoneDetail?): Boolean {
          _pageState.value = EnginePageState(ready = false, loggedIn = false)
          if (webView === view) {
            webView = null
          }
          runCatching { view?.destroy() }
          mainHandler.postDelayed({ start() }, 500L)
          return true
        }

        override fun onPageFinished(view: WebView?, url: String?) {
          super.onPageFinished(view, url)
          if (url?.startsWith(HOME_URL) == true) {
            injectAndProbe(wv)
          }
        }
      }
      wv.onResume()
      wv.resumeTimers()
      webView = wv
      wv.loadUrl(HOME_URL)
    }
  }

  private fun injectAndProbe(wv: WebView) {
    val seq = ++probeSeq
    _pageState.value = _pageState.value.copy(ready = false)
    wv.evaluateJavascript(INJECT_SCRIPT, null)

    fun poll(attempt: Int) {
      if (seq != probeSeq || attempt > 80) return
      wv.evaluateJavascript("window.__mym ? JSON.stringify(window.__mym.info()) : ''") { raw ->
        if (seq != probeSeq) return@evaluateJavascript
        val parsed = decodeJsString(raw)
        if (parsed.isNotBlank()) {
          runCatching {
            val obj = JSONObject(parsed)
            if (obj.optBoolean("hasPlayer")) {
              val loggedIn = obj.optBoolean("loggedIn")
              _pageState.value = EnginePageState(ready = true, loggedIn = loggedIn)
              synchronized(readyWaiters) {
                readyWaiters.forEach { it.complete(Unit) }
                readyWaiters.clear()
              }
              return@evaluateJavascript
            }
          }
        }
        mainHandler.postDelayed({ poll(attempt + 1) }, 250L)
      }
    }
    mainHandler.postDelayed({ poll(0) }, 250L)
  }

  private suspend fun awaitReady() {
    if (_pageState.value.ready) return
    val d = CompletableDeferred<Unit>()
    synchronized(readyWaiters) {
      if (_pageState.value.ready) d.complete(Unit) else readyWaiters.add(d)
    }
    withTimeout(30_000L) { d.await() }
  }

  private suspend fun eval(script: String) {
    awaitReady()
    withContext(Dispatchers.Main) {
      webView?.onResume()
      webView?.resumeTimers()
      webView?.evaluateJavascript(script, null)
    }
  }

  @Volatile private var remoteSilenced = false

  fun setRemoteSilenced(silenced: Boolean) {
    remoteSilenced = silenced
    if (silenced) {
      mainHandler.post {
        webView?.evaluateJavascript("window.__mym && window.__mym.pause && window.__mym.pause()", null)
      }
    }
  }

  suspend fun load(videoId: String, startSeconds: Double, autoplay: Boolean) {
    if (remoteSilenced || !VIDEO_ID_REGEX.matches(videoId)) return
    val start = startSeconds.coerceAtLeast(0.0)
    eval("window.__mym && window.__mym.load(${JSONObject.quote(videoId)}, $start, $autoplay)")
  }

  suspend fun play() {
    if (remoteSilenced) return
    eval("window.__mym && window.__mym.play()")
  }
  suspend fun pause() = eval("window.__mym && window.__mym.pause()")
  suspend fun seek(seconds: Double) = eval("window.__mym && window.__mym.seek(${seconds.coerceAtLeast(0.0)})")
  suspend fun volume(percent: Int) = eval("window.__mym && window.__mym.volume(${percent.coerceIn(0, 100)})")
  suspend fun mute(muted: Boolean) = eval("window.__mym && window.__mym.mute($muted)")
  suspend fun rate(value: Double) = eval("window.__mym && window.__mym.rate(${value.coerceIn(0.25, 2.0)})")
  suspend fun stop() = eval("window.__mym && window.__mym.stop()")

  suspend fun request(endpoint: String, bodyJson: String = "{}", queryJson: String = "null"): String {
    require(ENDPOINT_REGEX.matches(endpoint)) { "Unexpected endpoint: $endpoint" }
    awaitReady()
    val reqId = UUID.randomUUID().toString()
    val deferred = CompletableDeferred<String>()
    pendingRequests[reqId] = deferred
    withContext(Dispatchers.Main) {
      val js = "window.__mym.request(${JSONObject.quote(reqId)}, ${JSONObject.quote(endpoint)}, $bodyJson, $queryJson)"
      webView?.evaluateJavascript(js, null) ?: deferred.completeExceptionally(IllegalStateException("WebView unavailable"))
    }
    return try {
      withTimeout(25_000L) { deferred.await() }
    } finally {
      pendingRequests.remove(reqId)
    }
  }

  fun reload() {
    mainHandler.post {
      _pageState.value = EnginePageState(ready = false, loggedIn = false)
      webView?.loadUrl(HOME_URL)
    }
  }

  fun applyCookies(cookies: List<LinkCookie>): Int {
    val cm = CookieManager.getInstance()
    cm.setAcceptCookie(true)
    var applied = 0
    for (c in cookies) {
      val host = c.domain.trimStart('.')
      if (!host.endsWith("youtube.com", ignoreCase = true) && !host.equals("youtube.com", ignoreCase = true)) continue
      val scheme = if (c.secure != false) "https" else "http"
      val url = "$scheme://$host${c.path ?: "/"}"
      val parts = mutableListOf("${c.name}=${c.value}")
      if (c.hostOnly != true) parts.add("Domain=${c.domain}")
      parts.add("Path=${c.path ?: "/"}")
      if (c.secure != false) parts.add("Secure")
      if (c.httpOnly == true) parts.add("HttpOnly")
      cm.setCookie(url, parts.joinToString("; "))
      applied++
    }
    cm.flush()
    reload()
    return applied
  }

  fun signOut() {
    mainHandler.post {
      _pageState.value = EnginePageState(ready = false, loggedIn = false)
      CookieManager.getInstance().removeAllCookies {
        CookieManager.getInstance().flush()
        webView?.clearCache(true)
        webView?.loadUrl(HOME_URL)
      }
    }
  }

  fun destroy() {
    mainHandler.post {
      webView?.destroy()
      webView = null
    }
  }

  private fun decodeJsString(raw: String?): String {
    if (raw == null || raw == "null") return ""
    return runCatching {
      val wrapped = JSONObject("{\"v\":$raw}")
      wrapped.optString("v", "")
    }.getOrDefault("")
  }

  private inner class Bridge {
    @JavascriptInterface
    fun emit(type: String, dataJson: String) {
      val obj = runCatching { JSONObject(dataJson) }.getOrNull() ?: return
      val videoId = obj.optString("videoId", "").ifBlank { null }
      val evt = when (type) {
        "state" -> EngineEvent.State(
          state = obj.optInt("state", -1),
          videoId = videoId,
          time = obj.optDouble("time", 0.0),
          duration = obj.optDouble("duration", 0.0)
        )
        "tick" -> EngineEvent.Tick(
          state = obj.optInt("state", -1),
          time = obj.optDouble("time", 0.0),
          duration = obj.optDouble("duration", 0.0),
          loaded = obj.optDouble("loaded", 0.0),
          ad = obj.optBoolean("ad", false),
          videoId = videoId
        )
        "ended" -> EngineEvent.Ended(videoId = videoId)
        "error" -> EngineEvent.Error(code = obj.optInt("code", 0), videoId = videoId)
        else -> null
      }
      if (evt != null) onEvent(evt)
    }

    @JavascriptInterface
    fun resolveRequest(reqId: String, ok: Boolean, payload: String) {
      val deferred = pendingRequests.remove(reqId) ?: return
      if (ok) deferred.complete(payload)
      else deferred.completeExceptionally(IllegalStateException(payload.ifBlank { "YouTube request failed" }))
    }
  }
}

private const val INJECT_SCRIPT = """
(() => {
  // Keep YouTube Music believing the tab is visible even with the screen off.
  try {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
  } catch (e) {}

  if (window.__mym) return true;
  const bridge = window.__mymAndroidBridge;
  const emit = (type, data) => {
    try { bridge.emit(type, JSON.stringify(data || {})); } catch (e) {}
  };

  const getPlayer = () => {
    const p = document.getElementById('movie_player');
    return p && typeof p.loadVideoById === 'function' ? p : null;
  };
  const isAd = (p) => p.classList.contains('ad-showing') || p.classList.contains('ad-interrupting');
  const videoIdOf = (p) => { try { return (p.getVideoData() || {}).video_id; } catch (e) { return undefined; } };

  let hooked = null;
  let current = null;
  let loadSeq = 0;
  let endedFor = -1;
  let wantPlay = false;
  let lastTime = -1;
  let lastAd = false;
  let lastProgress = Date.now();
  let retries = 0;
  let rate = 1;
  let wantSeek = 0;
  let alias = null;
  let before = null;
  let seen = false;
  let askedAt = 0;
  let strayAt = 0;
  let strayFixes = 0;
  let goodTime = 0;

  const reportId = (p) => {
    const id = videoIdOf(p);
    return id && id === alias ? current : id;
  };

  function checkSong(p, state, time, ad) {
    const id = videoIdOf(p);
    if (!current || !id || ad) return;
    if (id === current || id === alias) {
      seen = true;
      strayAt = 0;
      goodTime = time;
      return;
    }
    if (!wantPlay) {
      if (state === 1 && Date.now() - askedAt > 2000) p.pauseVideo();
      return;
    }
    if (id === before && Date.now() - askedAt < 4000) return;
    if (!strayAt) strayAt = Date.now();
    if (Date.now() - strayAt < 700) return;
    strayAt = 0;
    if ((!seen && id !== before) || strayFixes >= 2) {
      alias = id;
      onState(state);
      return;
    }
    strayFixes++;
    before = id;
    askedAt = Date.now();
    p.loadVideoById(current, seen && goodTime > 2 ? goodTime : 0);
  }

  function onState(state) {
    const p = getPlayer();
    if (!p) return;
    const videoId = reportId(p);
    if (state === 1 && wantSeek > 2 && (!videoId || videoId === current || videoId === alias)) {
      const targetSeek = wantSeek;
      wantSeek = 0;
      const curPos = p.getCurrentTime() || 0;
      if (Math.abs(curPos - targetSeek) > 3) {
        try {
          p.seekTo(targetSeek, true);
          lastTime = targetSeek;
          lastProgress = Date.now();
        } catch (e) {}
      }
    }
    emit('state', { state, videoId, time: p.getCurrentTime() || 0, duration: p.getDuration() || 0 });
    if (state === 1) {
      retries = 0;
      if (rate !== 1) { try { p.setPlaybackRate(rate); } catch (e) {} }
    }
    if (state === 0 && current && videoId === current && !isAd(p) && endedFor !== loadSeq) {
      endedFor = loadSeq;
      wantPlay = false;
      emit('ended', { videoId });
    }
  }

  function hook() {
    const p = getPlayer();
    if (!p) return false;
    if (hooked !== p) {
      hooked = p;
      p.addEventListener('onStateChange', onState);
      p.addEventListener('onError', (code) => emit('error', { code: Number(code) || 0, videoId: current }));
    }
    return true;
  }

  setInterval(() => {
    if (!hook()) return;
    const p = hooked;
    const state = p.getPlayerState();
    const time = p.getCurrentTime() || 0;
    const ad = isAd(p);
    checkSong(p, state, time, ad);
    if (!wantPlay && !current && (state === 1 || state === 3)) {
      try { p.pauseVideo(); p.stopVideo(); } catch (e) {}
    }
    if (!wantPlay && current && !ad && state === 1 && Date.now() - askedAt > 1500) {
      try { p.pauseVideo(); } catch (e) {}
    }
    if (current && (state === 1 || state === 3 || time !== lastTime || ad !== lastAd)) {
      const shownTime = wantSeek > 2 && !ad && time < 2 && (state === -1 || state === 3 || state === 5) ? wantSeek : time;
      emit('tick', {
        state,
        time: shownTime,
        duration: p.getDuration() || 0,
        loaded: p.getVideoLoadedFraction() || 0,
        ad,
        videoId: reportId(p)
      });
    }
    if (wantPlay && current && !ad && (state === 5 || state === -1)) {
      try { p.playVideo(); } catch (e) {}
    }
    const stalled = wantPlay && !ad && time === lastTime && (state === 3 || state === -1 || state === 5);
    if (!stalled) {
      lastProgress = Date.now();
    } else if (Date.now() - lastProgress > 12000 && retries < 2 && current) {
      retries++;
      lastProgress = Date.now();
      p.loadVideoById(current, wantSeek > 2 ? wantSeek : (time > 2 ? time : 0));
    }
    lastTime = time;
    lastAd = ad;
  }, 250);

  const cookie = (name) => {
    const match = document.cookie.match(new RegExp('(?:^|; )' + name.replace(/[-.]/g, '\\$&') + '=([^;]*)'));
    return match ? match[1] : null;
  };
  const sha1 = async (input) => {
    const digest = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(input));
    return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
  };

  window.__mym = {
    info() {
      const cfg = window.ytcfg;
      return { hasPlayer: !!getPlayer(), loggedIn: !!(cfg && cfg.get && cfg.get('LOGGED_IN')) };
    },
    load(videoId, start, autoplay) {
      const p = getPlayer();
      if (!p) return false;
      before = videoIdOf(p);
      if (before === videoId) before = null;
      alias = null;
      seen = false;
      strayAt = 0;
      strayFixes = 0;
      goodTime = 0;
      askedAt = Date.now();
      current = videoId;
      loadSeq++;
      wantPlay = !!autoplay;
      wantSeek = Number(start) || 0;
      retries = 0;
      lastProgress = Date.now();
      if (autoplay) p.loadVideoById(videoId, wantSeek);
      else p.cueVideoById(videoId, wantSeek);
      if (rate !== 1) { try { p.setPlaybackRate(rate); } catch (e) {} }
      return true;
    },
    play() {
      const p = getPlayer();
      if (!p) return;
      wantPlay = true;
      lastProgress = Date.now();
      p.playVideo();
    },
    pause() {
      const p = getPlayer();
      if (!p) return;
      wantPlay = false;
      askedAt = Date.now();
      p.pauseVideo();
    },
    seek(seconds) {
      const p = getPlayer();
      if (!p) return;
      wantSeek = 0;
      lastProgress = Date.now();
      p.seekTo(seconds, true);
    },
    volume(value) {
      const p = getPlayer();
      if (!p) return;
      p.setVolume(value);
      if (value > 0 && p.isMuted()) p.unMute();
    },
    mute(muted) {
      const p = getPlayer();
      if (!p) return;
      if (muted) p.mute();
      else p.unMute();
    },
    rate(value) {
      rate = value || 1;
      const p = getPlayer();
      if (!p) return;
      try { p.setPlaybackRate(rate); } catch (e) {}
    },
    stop() {
      const p = getPlayer();
      current = null;
      alias = null;
      before = null;
      strayAt = 0;
      retries = 0;
      wantSeek = 0;
      wantPlay = false;
      if (p) {
        try { p.pauseVideo(); } catch (e) {}
        try { p.stopVideo(); } catch (e) {}
      }
    },
    async request(reqId, endpoint, body, query) {
      try {
        const cfg = window.ytcfg;
        const context = JSON.parse(JSON.stringify(cfg.get('INNERTUBE_CONTEXT')));
        const headers = {
          'Content-Type': 'application/json',
          'X-Youtube-Client-Name': String(cfg.get('INNERTUBE_CONTEXT_CLIENT_NAME')),
          'X-Youtube-Client-Version': String(cfg.get('INNERTUBE_CLIENT_VERSION')),
          'X-Origin': location.origin
        };
        if (context.client && context.client.visitorData) headers['X-Goog-Visitor-Id'] = context.client.visitorData;
        const sapisid = cookie('SAPISID') || cookie('__Secure-3PAPISID');
        if (sapisid) {
          const ts = Math.floor(Date.now() / 1000);
          headers['Authorization'] = 'SAPISIDHASH ' + ts + '_' + (await sha1(ts + ' ' + sapisid + ' ' + location.origin));
          const index = cfg.get('SESSION_INDEX');
          headers['X-Goog-AuthUser'] = String(index === undefined || index === null ? 0 : index);
          const pageId = cfg.get('DELEGATED_SESSION_ID');
          if (pageId) headers['X-Goog-PageId'] = String(pageId);
        }
        const qs = new URLSearchParams(Object.assign({ prettyPrint: 'false' }, query || {}));
        const res = await fetch('/youtubei/v1/' + endpoint + '?' + qs.toString(), {
          method: 'POST',
          credentials: 'include',
          headers,
          body: JSON.stringify(Object.assign({ context }, body || {}))
        });
        const text = await res.text();
        bridge.resolveRequest(reqId, true, text);
      } catch (e) {
        bridge.resolveRequest(reqId, false, String(e && e.message ? e.message : e));
      }
    }
  };
  hook();
  return true;
})();
"""
