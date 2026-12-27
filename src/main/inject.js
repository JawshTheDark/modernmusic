// Runs inside the hidden YouTube Music page (main world). It is the only code that touches
// YouTube's own player: it loads tracks on request, reports playback state back to the app,
// and performs signed-in API requests with the page's own session.
//
// Nothing here blocks, skips or alters ads. The app expects a Premium account, where
// YouTube serves none; on any other account they simply play.
(() => {
  if (window.__mym) return true

  const bridge = window.__mymBridge
  const emit = (type, data) => {
    try {
      bridge.emit(type, data || {})
    } catch (e) {
      /* bridge gone during navigation */
    }
  }

  const getPlayer = () => {
    const p = document.getElementById('movie_player')
    return p && typeof p.loadVideoById === 'function' ? p : null
  }
  const isAd = (p) => p.classList.contains('ad-showing') || p.classList.contains('ad-interrupting')
  const videoIdOf = (p) => {
    try {
      return (p.getVideoData() || {}).video_id
    } catch (e) {
      return undefined
    }
  }

  let hooked = null
  let current = null // video id the app asked for
  let loadSeq = 0
  let endedFor = -1
  let meta = null
  let wantPlay = false
  let lastTime = -1
  let lastAd = false
  let lastProgress = Date.now()
  let retries = 0
  let rate = 1
  let wantSeek = 0

  // ---- is it our song that is playing? ----
  // Usually the player says it is playing the id it was asked for. It can say another: YouTube
  // may answer with a different upload of the same song, or the page may put on something of
  // its own. The first is accepted and reported under the id the app knows; the second is undone.
  let alias = null // the other id accepted as our song
  let before = null // what was on when ours was asked for, which may linger a moment
  let seen = false // ours has been on
  let askedAt = 0
  let strayAt = 0
  let strayFixes = 0
  let goodTime = 0

  const plainText = (s) => String(s || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')
  const sameSong = (p) => {
    const want = plainText(meta && meta.title)
    let got = ''
    try {
      got = plainText(p.getVideoData().title)
    } catch (e) {
      /* no title to go by */
    }
    return !want || !got || want.includes(got) || got.includes(want)
  }
  /** The id to report: the app's own, when what is on is our song. */
  const reportId = (p) => {
    const id = videoIdOf(p)
    return id && id === alias ? current : id
  }
  function checkSong(p, state, time, ad) {
    const id = videoIdOf(p)
    if (!current || !id || ad) return
    if (id === current || id === alias) {
      seen = true
      strayAt = 0
      goodTime = time
      return
    }
    if (!wantPlay) {
      if (state === 1 && Date.now() - askedAt > 2000) p.pauseVideo() // the page started something by itself
      return
    }
    if (id === before && Date.now() - askedAt < 4000) return
    if (!strayAt) strayAt = Date.now()
    if (Date.now() - strayAt < 700) return
    strayAt = 0
    if ((!seen && id !== before && sameSong(p)) || strayFixes >= 2) {
      alias = id
      onState(state)
      return
    }
    strayFixes++
    before = id
    askedAt = Date.now()
    p.loadVideoById(current, seen && goodTime > 2 ? goodTime : 0)
  }

  // ---- volume levelling ----
  // YouTube tells the player how loud each song is. It already turns down songs louder than
  // its own target; with levelling on, this turns every song down to one quieter level
  // (LEVEL_LKFS, the level streaming services commonly settle on), so a loud modern master
  // and a quiet older one come out alike. A song can only be turned down, never boosted, so
  // ones quieter than that level stay as they are.
  const LEVEL_LKFS = -14
  let userVolume = null
  let levelOn = false
  // 0..1, used while one song fades into the next on a second player
  let fadeMult = 1

  function levelFactor() {
    if (!levelOn) return 1
    try {
      const p = getPlayer()
      const a = p.getPlayerResponse().playerConfig.audioConfig
      const target = typeof a.loudnessTargetLkfs === 'number' ? a.loudnessTargetLkfs : -7
      const track = typeof a.trackAbsoluteLoudnessLkfs === 'number' ? a.trackAbsoluteLoudnessLkfs : typeof a.loudnessDb === 'number' ? target + a.loudnessDb : null
      if (track === null) return 1
      const heard = Math.min(track, target) // after YouTube's own turning-down
      const gain = LEVEL_LKFS - heard
      return gain >= 0 ? 1 : Math.pow(10, gain / 20)
    } catch (e) {
      return 1
    }
  }

  function applyVolume() {
    const p = getPlayer()
    if (!p || userVolume === null) return
    p.setVolume(Math.max(0, Math.min(100, Math.round(userVolume * levelFactor() * fadeMult))))
  }

  // ---- audio spectrum (for the visualizer) ----
  // Taps the player's media element through Web Audio so the app can draw a real spectrum.
  // Only runs while the visualizer asks for it. DRM-protected audio is never tapped, because
  // routing it through Web Audio would silence it.
  let audioTap = null
  const tappedEls = new WeakSet()
  let specOn = false
  let specRaf = 0
  let specLast = 0
  const SPEC_BINS = 64
  const specOut = new Array(SPEC_BINS).fill(0)

  function ensureAudioTap() {
    if (audioTap && audioTap.src) return true
    const p = getPlayer()
    const video = (p && p.querySelector && p.querySelector('video')) || document.querySelector('video')
    if (!video) return false
    if (video.mediaKeys) return false // DRM: tapping would mute it
    try {
      if (!audioTap) {
        const Ctx = window.AudioContext || window.webkitAudioContext
        if (!Ctx) return false
        const ctx = new Ctx()
        const analyser = ctx.createAnalyser()
        analyser.fftSize = 2048
        analyser.smoothingTimeConstant = 0.82
        analyser.connect(ctx.destination)
        audioTap = { ctx, analyser, data: new Uint8Array(analyser.frequencyBinCount), src: null }
      }
      if (!tappedEls.has(video)) {
        const src = audioTap.ctx.createMediaElementSource(video)
        src.connect(audioTap.analyser)
        tappedEls.add(video)
        audioTap.src = src
      }
      if (audioTap.ctx.state === 'suspended') audioTap.ctx.resume()
      return true
    } catch (e) {
      return false
    }
  }

  function specLoop(now) {
    if (!specOn) return
    specRaf = requestAnimationFrame(specLoop)
    if (now - specLast < 33) return
    specLast = now
    if (!audioTap || !audioTap.src) {
      if (!ensureAudioTap()) {
        emit('audio', { bins: null }) // nothing to analyse (DRM, or no element yet)
        return
      }
    }
    const tap = audioTap
    if (!tap || !tap.src) return
    if (tap.ctx.state === 'suspended') tap.ctx.resume()
    tap.analyser.getByteFrequencyData(tap.data)
    const data = tap.data
    const len = data.length
    for (let i = 0; i < SPEC_BINS; i++) {
      const lo = Math.min(len - 1, Math.floor(Math.pow(len, i / SPEC_BINS)))
      const hi = Math.max(lo + 1, Math.min(len, Math.floor(Math.pow(len, (i + 1) / SPEC_BINS))))
      let max = 0
      for (let j = lo; j < hi; j++) if (data[j] > max) max = data[j]
      specOut[i] = max
    }
    emit('audio', { bins: specOut })
  }

  function applyMediaSession() {
    try {
      const ms = navigator.mediaSession
      if (!ms) return
      if (meta) {
        ms.metadata = new MediaMetadata({
          title: meta.title || '',
          artist: meta.artist || '',
          album: meta.album || '',
          artwork: meta.artwork ? [{ src: meta.artwork, sizes: '512x512' }] : []
        })
      }
      ms.setActionHandler('nexttrack', () => emit('media', { action: 'next' }))
      ms.setActionHandler('previoustrack', () => emit('media', { action: 'prev' }))
      ms.setActionHandler('play', () => emit('media', { action: 'play' }))
      ms.setActionHandler('pause', () => emit('media', { action: 'pause' }))
    } catch (e) {
      /* media session unavailable */
    }
  }

  function onState(state) {
    const p = getPlayer()
    if (!p) return
    const videoId = reportId(p)
    if (state === 1 && wantSeek > 2 && (!videoId || videoId === current || videoId === alias)) {
      const targetSeek = wantSeek
      wantSeek = 0
      const curPos = p.getCurrentTime() || 0
      if (Math.abs(curPos - targetSeek) > 3) {
        try {
          p.seekTo(targetSeek, true)
          lastTime = targetSeek
          lastProgress = Date.now()
        } catch (e) {
          /* ignore */
        }
      }
    }
    emit('state', { state, videoId, time: p.getCurrentTime() || 0, duration: p.getDuration() || 0 })
    if (state === 1) {
      retries = 0
      applyMediaSession()
      applyVolume() // each song has its own loudness
      // A fresh video resets the rate; reapply the chosen speed once it starts.
      if (rate !== 1) {
        try {
          p.setPlaybackRate(rate)
        } catch (e) {
          /* rate not accepted */
        }
      }
    }
    if (state === 0 && current && videoId === current && !isAd(p) && endedFor !== loadSeq) {
      endedFor = loadSeq
      wantPlay = false
      emit('ended', { videoId })
    }
  }

  function hook() {
    const p = getPlayer()
    if (!p) return false
    if (hooked !== p) {
      hooked = p
      p.addEventListener('onStateChange', onState)
      p.addEventListener('onError', (code) => emit('error', { code: Number(code) || 0, videoId: current }))
    }
    return true
  }

  setInterval(() => {
    if (!hook()) return
    const p = hooked
    const state = p.getPlayerState()
    const time = p.getCurrentTime() || 0
    const ad = isAd(p)
    checkSong(p, state, time, ad)
    if (!wantPlay && !current && (state === 1 || state === 3)) {
      try {
        p.pauseVideo()
        p.stopVideo()
      } catch (e) {
        /* ignore */
      }
    }
    if (!wantPlay && current && !ad && state === 1 && Date.now() - askedAt > 1500) {
      try {
        p.pauseVideo()
      } catch (e) {
        /* ignore */
      }
    }
    if (current && (state === 1 || state === 3 || time !== lastTime || ad !== lastAd)) {
      const shownTime = wantSeek > 2 && !ad && time < 2 && (state === -1 || state === 3 || state === 5) ? wantSeek : time
      emit('tick', {
        state,
        time: shownTime,
        duration: p.getDuration() || 0,
        loaded: p.getVideoLoadedFraction() || 0,
        ad,
        videoId: reportId(p)
      })
    }
    // Nudge playback that loaded but never started on its own. After a reload (e.g. right
    // after the session is linked) loadVideoById often leaves the track cued/unstarted rather
    // than playing; a direct playVideo() starts it. state 5 = cued, -1 = unstarted.
    if (wantPlay && current && !ad && (state === 5 || state === -1)) {
      try {
        p.playVideo()
      } catch (e) {
        /* player not ready yet */
      }
    }
    // Watchdog: a load that never starts, or buffering that never ends, gets retried twice.
    const stalled = wantPlay && !ad && time === lastTime && (state === 3 || state === -1 || state === 5)
    if (!stalled) {
      lastProgress = Date.now()
    } else if (Date.now() - lastProgress > 12000 && retries < 2 && current) {
      retries++
      lastProgress = Date.now()
      p.loadVideoById(current, wantSeek > 2 ? wantSeek : time > 2 ? time : 0)
    }
    lastTime = time
    lastAd = ad
  }, 250)

  const cookie = (name) => {
    const match = document.cookie.match(new RegExp('(?:^|; )' + name.replace(/[-.]/g, '\\$&') + '=([^;]*)'))
    return match ? match[1] : null
  }
  const sha1 = async (input) => {
    const digest = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(input))
    return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('')
  }

  const api = {
    info() {
      const cfg = window.ytcfg
      return { hasPlayer: !!getPlayer(), loggedIn: !!(cfg && cfg.get && cfg.get('LOGGED_IN')) }
    },
    load(videoId, start, autoplay, nowPlaying) {
      const p = getPlayer()
      if (!p) return false
      before = videoIdOf(p)
      if (before === videoId) before = null
      alias = null
      seen = false
      strayAt = 0
      strayFixes = 0
      goodTime = 0
      askedAt = Date.now()
      current = videoId
      loadSeq++
      meta = nowPlaying || null
      wantPlay = !!autoplay
      wantSeek = Number(start) || 0
      retries = 0
      lastProgress = Date.now()
      if (autoplay) p.loadVideoById(videoId, wantSeek)
      else p.cueVideoById(videoId, wantSeek)
      if (rate !== 1) {
        try {
          p.setPlaybackRate(rate)
        } catch (e) {
          /* rate not accepted */
        }
      }
      return true
    },
    play() {
      const p = getPlayer()
      if (!p) return
      wantPlay = true
      lastProgress = Date.now()
      p.playVideo()
    },
    pause() {
      const p = getPlayer()
      if (!p) return
      wantPlay = false
      askedAt = Date.now()
      p.pauseVideo()
    },
    seek(seconds) {
      const p = getPlayer()
      if (!p) return
      wantSeek = 0
      lastProgress = Date.now()
      p.seekTo(seconds, true)
    },
    volume(value) {
      const p = getPlayer()
      if (!p) return
      userVolume = value
      applyVolume()
      if (value > 0 && p.isMuted()) p.unMute()
    },
    mute(muted) {
      const p = getPlayer()
      if (!p) return
      if (muted) p.mute()
      else p.unMute()
    },
    fade(mult) {
      fadeMult = Math.max(0, Math.min(1, Number(mult)))
      if (userVolume === null) {
        const p = getPlayer()
        userVolume = p ? p.getVolume() : 80
      }
      applyVolume()
    },
    level(on) {
      levelOn = !!on
      applyVolume()
      return levelFactor()
    },
    rate(value) {
      rate = value || 1
      const p = getPlayer()
      if (!p) return
      try {
        p.setPlaybackRate(rate)
      } catch (e) {
        /* rate not accepted */
      }
    },
    spectrum(on) {
      specOn = !!on
      cancelAnimationFrame(specRaf)
      if (specOn) {
        specLast = 0
        ensureAudioTap()
        specRaf = requestAnimationFrame(specLoop)
      }
    },
    stop() {
      const p = getPlayer()
      current = null
      alias = null
      before = null
      strayAt = 0
      retries = 0
      wantSeek = 0
      wantPlay = false
      if (p) {
        try {
          p.pauseVideo()
        } catch (e) {
          /* ignore */
        }
        try {
          p.stopVideo()
        } catch (e) {
          /* ignore */
        }
      }
      try {
        if (navigator.mediaSession) navigator.mediaSession.playbackState = 'none'
      } catch (e) {
        /* ignore */
      }
    },
    async request(endpoint, body, query) {
      const cfg = window.ytcfg
      const context = JSON.parse(JSON.stringify(cfg.get('INNERTUBE_CONTEXT')))
      const headers = {
        'Content-Type': 'application/json',
        'X-Youtube-Client-Name': String(cfg.get('INNERTUBE_CONTEXT_CLIENT_NAME')),
        'X-Youtube-Client-Version': String(cfg.get('INNERTUBE_CLIENT_VERSION')),
        'X-Origin': location.origin
      }
      if (context.client && context.client.visitorData) headers['X-Goog-Visitor-Id'] = context.client.visitorData
      const sapisid = cookie('SAPISID') || cookie('__Secure-3PAPISID')
      if (sapisid) {
        const ts = Math.floor(Date.now() / 1000)
        headers['Authorization'] = 'SAPISIDHASH ' + ts + '_' + (await sha1(ts + ' ' + sapisid + ' ' + location.origin))
        const index = cfg.get('SESSION_INDEX')
        headers['X-Goog-AuthUser'] = String(index === undefined || index === null ? 0 : index)
        const pageId = cfg.get('DELEGATED_SESSION_ID')
        if (pageId) headers['X-Goog-PageId'] = String(pageId)
      }
      const qs = new URLSearchParams(Object.assign({ prettyPrint: 'false' }, query || {}))
      const res = await fetch('/youtubei/v1/' + endpoint + '?' + qs.toString(), {
        method: 'POST',
        credentials: 'include',
        headers,
        body: JSON.stringify(Object.assign({ context }, body || {}))
      })
      return res.text()
    }
  }

  window.__mym = api
  hook()
  return true
})()
