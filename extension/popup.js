const $ = (id) => document.getElementById(id)

// Firefox lets people withhold an add-on's site access and only shows the request during a
// click. Chrome grants the manifest's sites at install, so there is nothing to ask there.
const FIREFOX = typeof browser !== 'undefined' && !!(browser.runtime && browser.runtime.getBrowserInfo)
const ACCESS = { origins: ['https://music.youtube.com/*', 'https://*.youtube.com/*', 'http://127.0.0.1/*'] }
async function askAccess() {
  if (!FIREFOX) return true
  // The request must start right here, while the click is still being handled.
  const asked = chrome.permissions.request(ACCESS).catch(() => false)
  if (await asked) return true
  // Firefox can refuse to ask at all; that is fine if access was already there.
  return chrome.permissions.contains(ACCESS).catch(() => false)
}

const MESSAGES = {
  ok: ['ok', 'Connected', (s) => `Session sent to the app${s.port ? ` on port ${s.port}` : ''}.`],
  nocode: ['warn', 'Enter your pairing code', 'Copy it from the Modern Music app.'],
  noaccess: ['warn', 'Allow access to YouTube Music', 'Press Connect and allow the request.'],
  signedout: ['warn', 'Sign in to YouTube Music first', 'Open music.youtube.com and sign in, then Sync.'],
  noapp: ['err', 'Can’t find the app', 'Is the Modern Music desktop app open?'],
  badcode: ['err', 'Pairing code doesn’t match', 'Check the code in the app and try again.'],
  unreachable: ['err', 'The app refused the connection', 'Try Sync again.'],
  rejected: ['err', 'The app rejected the session', 'Try Sync again.'],
  error: ['err', 'Something went wrong', (s) => s.message || 'Try Sync again.'],
  idle: ['', 'Not connected yet', 'Enter the code and press Connect.']
}

function render(status) {
  // A reason this popup has no wording for still gets shown, rather than passing as "not yet".
  const [kind, text, sub] = MESSAGES[status.state] || (status.state ? ['err', 'The app rejected the session', String(status.state)] : MESSAGES.idle)
  $('dot').className = 'dot' + (kind ? ' ' + kind : '')
  $('statusText').textContent = text
  $('statusSub').textContent = typeof sub === 'function' ? sub(status) : sub
}

async function refresh() {
  const { code } = await chrome.storage.local.get('code')
  if (code && !$('code').value) $('code').value = code
  chrome.runtime.sendMessage('status', (status) => render(status || { state: 'idle' }))
}

$('save').addEventListener('click', async () => {
  const code = $('code').value.replace(/\D/g, '').slice(0, 6)
  if (code.length !== 6) {
    render({ state: 'nocode' })
    return
  }
  // Start both before waiting on either: the access request has to begin inside this click,
  // and if Firefox closes the popup to show it, the code must already be on its way to
  // storage for the background script to finish the job.
  const saved = chrome.storage.local.set({ code })
  const access = askAccess()
  await saved
  $('statusText').textContent = 'Connecting…'
  $('statusSub').textContent = ''
  if (!(await access)) {
    render({ state: 'noaccess' })
    return
  }
  chrome.runtime.sendMessage('sync', (status) => render(status || { state: 'error' }))
})

$('code').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') $('save').click()
})

$('sync').addEventListener('click', () => {
  $('statusText').textContent = 'Syncing…'
  chrome.runtime.sendMessage('sync', (status) => render(status || { state: 'error' }))
})

$('open').addEventListener('click', () => chrome.tabs.create({ url: 'https://music.youtube.com/' }))

// Sending YouTube Music links to the app is on unless it has been switched off here.
chrome.storage.local.get('openInApp').then(({ openInApp }) => {
  $('openInApp').checked = openInApp !== false
})
$('openInApp').addEventListener('change', (e) => chrome.storage.local.set({ openInApp: e.target.checked }))

refresh()
