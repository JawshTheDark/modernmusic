// Modern Music Link — background service worker.
//
// Reads the YouTube cookies from this browser (where the user is signed in to YouTube Music
// Premium) and hands them to the Modern Music desktop app over loopback. The app shows a
// 6-digit pairing code; the user types it into the popup. Before any cookies are sent, the
// worker checks that whoever is listening on the port actually knows that code, so the
// session is never handed to some other local program.
//
// Only youtube.com cookies are ever read or sent. Nothing else is touched.

const PORTS = [8799, 8800, 8801, 8802, 8803, 8804, 8805, 8806, 8807, 8808, 8809]

const enc = new TextEncoder()

function b64url(buffer) {
  let binary = ''
  const bytes = new Uint8Array(buffer)
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i])
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

async function hmac(code, message) {
  const key = await crypto.subtle.importKey('raw', enc.encode(code), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return b64url(await crypto.subtle.sign('HMAC', key, enc.encode(message)))
}

async function getCode() {
  const { code } = await chrome.storage.local.get('code')
  return typeof code === 'string' && /^\d{6}$/.test(code) ? code : null
}

async function setStatus(state, extra) {
  const status = { state, at: Date.now(), ...extra }
  await chrome.storage.local.set({ status })
  return status
}

async function getStatus() {
  const { status } = await chrome.storage.local.get('status')
  return status || { state: 'idle' }
}

async function collectCookies() {
  const cookies = await chrome.cookies.getAll({ domain: 'youtube.com' })
  return cookies.map((c) => ({
    name: c.name,
    value: c.value,
    domain: c.domain,
    path: c.path,
    secure: c.secure,
    httpOnly: c.httpOnly,
    hostOnly: c.hostOnly,
    session: c.session,
    expirationDate: c.expirationDate,
    sameSite: c.sameSite
  }))
}

async function getJson(url) {
  const res = await fetch(url, { method: 'GET' })
  return res.json()
}

async function postJson(url, body) {
  const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  return { status: res.status, data: await res.json().catch(() => null) }
}

let running = false

async function sync(reason) {
  if (running) return getStatus()
  running = true
  try {
    const code = await getCode()
    if (!code) return setStatus('nocode')
    const cookies = await collectCookies()
    const signedIn = cookies.some((c) => c.name === 'SAPISID' || c.name === '__Secure-3PAPISID' || c.name === 'SID')
    if (!signedIn) return setStatus('signedout')

    let sawApp = false
    let lastError = null
    // Prefer the port that worked last time.
    const { port: known } = await chrome.storage.local.get('port')
    const order = typeof known === 'number' ? [known, ...PORTS.filter((p) => p !== known)] : PORTS

    for (const port of order) {
      const base = `http://127.0.0.1:${port}`
      let ping
      try {
        ping = await getJson(base + '/ping')
      } catch {
        continue // nothing listening here
      }
      if (!ping || ping.app !== 'modern-music' || typeof ping.nonce !== 'string') continue
      sawApp = true

      const cnonce = crypto.randomUUID()
      let prove
      try {
        prove = await postJson(base + '/prove', { nonce: ping.nonce, cnonce })
      } catch {
        lastError = 'unreachable'
        continue
      }
      const expected = await hmac(code, `${ping.nonce}.${cnonce}`)
      if (!prove.data || prove.data.smac !== expected) {
        // The app is there but it doesn't recognise this code — the code is wrong.
        lastError = 'badcode'
        continue
      }

      const cmac = await hmac(code, `${cnonce}.${ping.nonce}`)
      const link = await postJson(base + '/link', { nonce: ping.nonce, cnonce, cmac, cookies })
      if (link.data && link.data.ok) {
        await chrome.storage.local.set({ port })
        return setStatus('ok', { applied: link.data.applied, port, reason })
      }
      lastError = (link.data && link.data.error) || 'rejected'
    }

    return setStatus(sawApp ? lastError || 'rejected' : 'noapp')
  } catch (e) {
    return setStatus('error', { message: String(e && e.message ? e.message : e) })
  } finally {
    running = false
  }
}

// ---- triggers ----

let debounce = null
function scheduleSync(reason) {
  if (debounce) clearTimeout(debounce)
  debounce = setTimeout(() => sync(reason), 800)
}

chrome.cookies.onChanged.addListener((info) => {
  const host = (info.cookie.domain || '').replace(/^\./, '')
  if (/(^|\.)youtube\.com$/.test(host)) scheduleSync('cookie')
})

chrome.runtime.onInstalled.addListener(() => scheduleSync('install'))
chrome.runtime.onStartup.addListener(() => scheduleSync('startup'))

// YouTube's session tokens rotate; re-push regularly so the app stays signed in.
chrome.alarms.create('keepalive', { periodInMinutes: 10 })
chrome.alarms.onAlarm.addListener(() => sync('alarm'))

chrome.runtime.onMessage.addListener((message, _sender, reply) => {
  if (message === 'sync') {
    sync('manual').then(reply)
    return true
  }
  if (message === 'status') {
    getStatus().then(reply)
    return true
  }
  return false
})
