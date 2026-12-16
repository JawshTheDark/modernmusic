// Starts a built Mac app and checks the things that differ from the other systems. Used by
// .github/workflows/mac.yml:  node build/smoke-mac.mjs "/path/to/Modern Music.app"

import { execFileSync, spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const bundle = process.argv[2]
const PORT = 9350
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const until = async (fn, ms = 30000) => {
  for (const end = Date.now() + ms; Date.now() < end; await wait(500)) {
    const v = await Promise.resolve(fn()).catch(() => null)
    if (v) return v
  }
  return null
}
let failed = false
const expect = (label, ok, detail) => {
  console.log((ok ? 'PASS ' : 'FAIL ') + label + (detail === undefined ? '' : '  ' + JSON.stringify(detail)))
  if (!ok) failed = true
}
mkdirSync('smoke', { recursive: true })

const app = spawn(join(bundle, 'Contents/MacOS/Modern Music'), [`--remote-debugging-port=${PORT}`], { stdio: ['ignore', 'inherit', 'inherit'] })
let exited = false
app.on('exit', () => (exited = true))

const targets = () => fetch(`http://127.0.0.1:${PORT}/json/list`).then((r) => r.json())
async function connect(target) {
  const ws = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((r) => (ws.onopen = r))
  let id = 0
  const pending = new Map()
  ws.onmessage = (m) => {
    const d = JSON.parse(m.data)
    pending.get(d.id)?.(d)
    pending.delete(d.id)
  }
  const send = (method, params = {}) => new Promise((r) => (pending.set(++id, r), ws.send(JSON.stringify({ id, method, params }))))
  const ev = async (expression) => {
    const r = (await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true })).result
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text)
    return r.result.value
  }
  const shot = async (name) => writeFileSync(`smoke/${name}.png`, Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).result.data, 'base64'))
  return { ev, shot }
}

try {
  const main = await until(async () => (await targets()).find((t) => t.url.endsWith('renderer/index.html')), 90000)
  expect('the app starts', !!main)
  const ui = await connect(main)
  expect('it knows it is on a Mac', (await ui.ev('window.api.platform')) === 'darwin', await ui.ev('window.api.info()'))
  const ready = await until(async () => (await ui.ev(`window.api.auth('state')`)).ready, 90000)
  expect('YouTube Music loads in it', !!ready)
  const skip = await until(() => ui.ev(`(() => { const b = [...document.querySelectorAll('button')].find((b) => /Browse without/i.test(b.textContent)); b?.click(); return !!b })()`), 30000)
  await ui.shot('connect')
  expect('the connect screen shows', !!skip)
  const info = await ui.ev(`window.api.link('info')`)
  expect('the extension is copied out of the app', !info.extensionPath.includes('.app/') && execFileSync('ls', [info.extensionPath]).includes('manifest.json'), info.extensionPath)
  await until(() => ui.ev(`!!document.querySelector('.playerbar')`))
  await wait(5000)
  await ui.shot('home')
  const left = await ui.ev(`document.querySelector('.brand').getBoundingClientRect().left`)
  expect('the title leaves room for the window buttons', left >= 76, left)
  const found = await ui.ev(`window.api.yt('search', 'never gonna give you up', 'songs').then((r) => r.tracks.length, (e) => e.message)`)
  expect('searching works', found > 0, found)
  await ui.ev(`window.api.mini('open')`)
  const mini = await until(async () => (await targets()).find((t) => t.url.endsWith('?mini')))
  expect('the mini player opens', !!mini)
  await wait(1500)
  await (await connect(mini)).shot('mini')
  await ui.ev(`window.api.mini('expand')`)
  const room = await ui.ev(`window.api.together.host('').then((r) => r.invite.split('#')[0], (e) => e.message)`)
  expect('a room opens on the relay', room === 'https://listen.irc.so/join', room)
  await ui.ev(`window.api.together.leave()`)
  try {
    execFileSync('screencapture', ['-x', 'smoke/screen.png'])
  } catch {
    console.log('(no picture of the whole screen on this machine)')
  }
} catch (err) {
  expect('the checks run through', false, String(err))
}
expect('it is still running', !exited)
app.kill()
expect('it quits when told to', !!(await until(() => exited, 10000)))
app.kill('SIGKILL')
process.exit(failed ? 1 : 0)
