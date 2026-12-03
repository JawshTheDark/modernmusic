const $ = (id) => document.getElementById(id)

const MESSAGES = {
  ok: ['ok', 'Connected', (s) => `Session sent to the app${s.port ? ` on port ${s.port}` : ''}.`],
  nocode: ['warn', 'Enter your pairing code', 'Copy it from the Modern Music app.'],
  signedout: ['warn', 'Sign in to YouTube Music first', 'Open music.youtube.com and sign in, then Sync.'],
  noapp: ['err', 'Can’t find the app', 'Is the Modern Music desktop app open?'],
  badcode: ['err', 'Pairing code doesn’t match', 'Check the code in the app and try again.'],
  unreachable: ['err', 'The app refused the connection', 'Try Sync again.'],
  rejected: ['err', 'The app rejected the session', 'Try Sync again.'],
  error: ['err', 'Something went wrong', (s) => s.message || 'Try Sync again.'],
  idle: ['', 'Not connected yet', 'Enter the code and press Connect.']
}

function render(status) {
  const [kind, text, sub] = MESSAGES[status.state] || MESSAGES.idle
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
  await chrome.storage.local.set({ code })
  $('statusText').textContent = 'Connecting…'
  $('statusSub').textContent = ''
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

refresh()
