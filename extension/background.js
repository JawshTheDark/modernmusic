// Modern Music Link — background script (a service worker in Chrome, an event page in Firefox).
//
// Reads the YouTube cookies from this browser (where the user is signed in to YouTube Music
// Premium) and hands them to the Modern Music desktop app over loopback. The app shows a
// 6-digit pairing code; the user types it into the popup. Before any cookies are sent, the
// worker checks that whoever is listening on the port actually knows that code, so the
// session is never handed to some other local program.
//
// Only youtube.com cookies are ever read or sent. Nothing else is touched.

const PORTS = [8799, 8800, 8801, 8802, 8803, 8804, 8805, 8806, 8807, 8808, 8809]

// The same files run in Chrome and in Firefox; the few places they differ check this.
const FIREFOX = typeof browser !== 'undefined' && !!(browser.runtime && browser.runtime.getBrowserInfo)

// The sites named in the manifest. Chrome grants them when the extension is installed;
// Firefox lets the user withhold them, so there the popup asks and this script checks.
const ACCESS = { origins: ['https://music.youtube.com/*', 'https://*.youtube.com/*', 'http://127.0.0.1/*'] }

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

const isSignInCookie = (c) => c.name === 'SAPISID' || c.name === '__Secure-3PAPISID' || c.name === 'SID'

async function hasAccess() {
  if (!FIREFOX) return true
  try {
    return await chrome.permissions.contains(ACCESS)
  } catch {
    return true
  }
}

// Firefox keeps a separate cookie jar for every container, so look through the jars and use
// the one that is signed in. (firstPartyDomain: null is required when someone has turned on
// first-party isolation, and harmless otherwise.)
async function firefoxCookies() {
  const stores = await chrome.cookies.getAllCookieStores()
  let first = null
  for (const store of stores) {
    const found = await chrome.cookies.getAll({ domain: 'youtube.com', storeId: store.id, firstPartyDomain: null })
    if (found.some(isSignInCookie)) return found
    if (!first) first = found
  }
  return first || []
}

async function collectCookies() {
  const cookies = FIREFOX ? await firefoxCookies() : await chrome.cookies.getAll({ domain: 'youtube.com' })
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
    if (!(await hasAccess())) return setStatus('noaccess')
    const cookies = await collectCookies()
    const signedIn = cookies.some(isSignInCookie)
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

// ---- music links open in the app ----
//
// No desktop system lets an app claim one website's links: a link clicked anywhere opens the
// browser. So this is where "open music links in the app" has to happen — when a NEW tab's
// first stop is one of the links below, it is passed to the app and the tab is closed.
//
//   - a YouTube Music song, album, artist or playlist;
//   - a song.link page (the "opens anywhere" links the app shares);
//   - a plain YouTube video link, which is how a shared song often arrives (Discord's preview
//     card links to youtube.com). The app takes those only when they are songs; real videos
//     stay in the browser.
//
// Browsing around inside an open YouTube or YouTube Music tab is left alone, and so are links
// the app itself opened in the browser (it marks those #in-browser). If the app is not
// running, or the popup's switch is off, the tab just loads as usual.

const DEEP_LINK = /^https:\/\/music\.youtube\.com\/(watch\?|playlist\?|browse\/|channel\/)/
const SONG_LINK = /^https:\/\/(song\.link|album\.link|odesli\.co)\/([a-z]{2}\/)?[a-z]{1,3}\/[\w-]+/
const VIDEO_LINK = /^https:\/\/(www\.|m\.)?youtube\.com\/watch\?/
const ON_YOUTUBE = /^https:\/\/([a-z0-9-]+\.)?youtube\.com\//
const linkKind = (url) => (!url ? null : DEEP_LINK.test(url) || SONG_LINK.test(url) ? 'music' : VIDEO_LINK.test(url) ? 'video' : null)

async function openInApp(url) {
  const code = await getCode()
  if (!code) return false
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
    const cnonce = crypto.randomUUID()
    // Signed with the pairing code, so the app only takes links from the extension it paired with.
    const cmac = await hmac(code, `open.${cnonce}.${ping.nonce}.${url}`)
    try {
      const res = await postJson(base + '/open', { nonce: ping.nonce, cnonce, cmac, url })
      return !!(res.data && res.data.ok) // the app answered: yes, or "not one of mine"
    } catch {
      /* try the next port */
    }
  }
  return false
}

// Tabs created in the last few seconds that have not yet settled on a page, with the tab that
// opened each (if any) and when. Only these are candidates: a link someone clicked arrives as
// a new tab, whereas a tab that has been sitting on YouTube is someone using the site.
const newTabs = new Map()
const passing = new Set()
const NEW_FOR_MS = 10000

// The tabs a browser reopens when it starts are not links someone just clicked.
let quietUntil = 0
chrome.runtime.onStartup.addListener(() => {
  quietUntil = Date.now() + 20000
})

async function considerTab(tabId, url) {
  if (url && url.includes('#in-browser')) {
    // The app sent this one to the browser on purpose. Forget the tab altogether: YouTube
    // Music rewrites the address as the page loads, and the mark goes with it.
    newTabs.delete(tabId)
    return
  }
  const kind = linkKind(url)
  if (!kind || passing.has(tabId) || !newTabs.has(tabId)) return
  passing.add(tabId)
  let muted = false
  try {
    const { openInApp: wanted } = await chrome.storage.local.get('openInApp')
    if (wanted === false) return
    const born = newTabs.get(tabId)
    if (!born) return
    // A link opened from inside a YouTube tab stays in the browser: whoever did that is using
    // the website on purpose.
    if (born.opener !== undefined) {
      const from = await chrome.tabs.get(born.opener).catch(() => null)
      if (from && typeof from.url === 'string' && ON_YOUTUBE.test(from.url)) {
        newTabs.delete(tabId)
        return
      }
    }
    // One try per tab, whatever the answer.
    newTabs.delete(tabId)
    if (kind === 'video') {
      // The app has to look this one up before it can say. Keep the tab quiet meanwhile, so a
      // song the app takes does not start playing in both places.
      muted = await chrome.tabs.update(tabId, { muted: true }).then(() => true, () => false)
    }
    if (await openInApp(url)) {
      muted = false
      await chrome.tabs.remove(tabId)
    }
  } catch {
    /* the tab is already gone, or the app is not there: nothing to do */
  } finally {
    if (muted) chrome.tabs.update(tabId, { muted: false }).catch(() => {})
    passing.delete(tabId)
  }
}

chrome.tabs.onCreated.addListener((tab) => {
  if (Date.now() < quietUntil || tab.discarded) return
  newTabs.set(tab.id, { opener: tab.openerTabId, at: Date.now() })
  considerTab(tab.id, tab.pendingUrl || tab.url)
})
chrome.tabs.onUpdated.addListener((tabId, change, tab) => {
  const born = newTabs.get(tabId)
  if (!born) return
  if (Date.now() - born.at > NEW_FOR_MS) {
    newTabs.delete(tabId)
    return
  }
  if (change.url) {
    if (linkKind(change.url)) considerTab(tabId, change.url)
    // Landed somewhere else on YouTube (a home page, say): from here on it is someone
    // browsing the site, and what they click there belongs in that tab.
    else if (ON_YOUTUBE.test(change.url)) newTabs.delete(tabId)
  }
  // A page whose address is visible here finished loading in it without being a link to pass on.
  if (change.status === 'complete' && tab && typeof tab.url === 'string' && tab.url.startsWith('https://') && !passing.has(tabId)) newTabs.delete(tabId)
})
chrome.tabs.onRemoved.addListener((tabId) => newTabs.delete(tabId))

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

// Firefox closes the popup while it asks for site access, so carry on from here once the
// answer is yes.
if (FIREFOX && chrome.permissions && chrome.permissions.onAdded) {
  chrome.permissions.onAdded.addListener(() => scheduleSync('access'))
}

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
