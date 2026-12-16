// The relay behind "Listen together". It passes messages between the people in a room and
// keeps nothing: rooms live in memory and are gone when the last person leaves.
//
// Messages arrive already encrypted with a key made from the invite, which is never sent here
// (it is in the part of the invite link after the #). So the relay sees how many people are in
// a room and their addresses, but not what they are playing or what they are called.
//
//   GET  /room/<id>/events?who=<member>   a stream of everything the others send
//   POST /room/<id>/send?who=<member>     send one message to the others
//   GET  /join                            the page an invite link opens in a browser
//
// Plain Node, nothing to install.

import { createServer } from 'node:http'

const MAX_BODY = 512 * 1024
const MAX_ROOM = 25
const MAX_PEOPLE = 2000
const MAX_WAITING = 4 * 1024 * 1024 // unsent bytes before a stalled listener is dropped

const JOIN_PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>Listen together on Modern Music</title>
<style>
body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0a0a0f;color:#f2f2f6;font:16px/1.5 system-ui,sans-serif}
main{max-width:420px;padding:24px;text-align:center}
a.go{display:inline-block;margin:18px 0;padding:12px 22px;border-radius:12px;background:#ff4d6d;color:#fff;font-weight:650;text-decoration:none}
a.go[hidden]{display:none}
p{color:#a4a4b3}p a{color:#f2f2f6}
</style></head><body><main>
<h1>Listen together</h1>
<p id="what">You have been invited to hear the same music at the same time in Modern Music.</p>
<a class="go" id="go" hidden>Open in Modern Music</a>
<p>Nothing happening? Copy this page's address and paste it into the app's search box.
Don't have it yet? <a href="https://github.com/JawshTheDark/modernmusic/releases/latest">Get Modern Music</a>.</p>
</main><script>
var code = location.hash.slice(1)
if (/^[\\w-]{22}$/.test(code)) {
  var go = document.getElementById('go')
  var relay = location.href.split('#')[0].replace(/\\/join\\/?(\\?.*)?$/, '')
  go.href = 'modernmusic://together?relay=' + encodeURIComponent(relay) + '&code=' + code
  go.hidden = false
} else document.getElementById('what').textContent = 'This invite link is incomplete. Ask for it again.'
</script></body></html>`

export function createRelay() {
  /** room id -> member id -> { res, tokens, at } */
  const rooms = new Map()
  let people = 0

  const tell = (member, event, data) => {
    if (member.res.writableLength > MAX_WAITING) member.res.destroy()
    else member.res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
  }
  const others = (room, who) => [...room].filter(([id]) => id !== who).map(([, member]) => member)

  const server = createServer((req, res) => {
    const reply = (status, text = '', headers = {}) => {
      res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', 'X-Content-Type-Options': 'nosniff', ...headers })
      res.end(text)
    }
    let url
    try {
      url = new URL(req.url ?? '/', 'http://relay')
    } catch {
      return reply(400)
    }
    if (req.method === 'GET' && /^\/join\/?$/.test(url.pathname)) {
      return reply(200, JOIN_PAGE, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'",
        'Referrer-Policy': 'no-referrer'
      })
    }
    if (req.method === 'GET' && url.pathname === '/') return reply(200, 'Modern Music relay\n')

    const path = url.pathname.match(/^\/room\/([0-9a-f]{32})\/(events|send)$/)
    const who = url.searchParams.get('who') ?? ''
    if (!path || !/^[0-9a-f]{16}$/.test(who)) return reply(404)
    const [, id, what] = path

    if (what === 'events' && req.method === 'GET') {
      let room = rooms.get(id)
      const returning = room?.get(who)
      if (!returning && ((room?.size ?? 0) >= MAX_ROOM || people >= MAX_PEOPLE)) return reply(503, 'Full')
      if (!room) rooms.set(id, (room = new Map()))
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' })
      const member = { res, tokens: 40, at: Date.now() }
      room.set(who, member)
      if (returning) returning.res.destroy() // the same person, back on a new connection
      else people++
      tell(member, 'ready', { others: room.size - 1 })
      // a line now and then, so nothing in between decides the connection is dead
      const beat = setInterval(() => res.write(': still here\n\n'), 15000)
      res.on('close', () => {
        clearInterval(beat)
        if (room.get(who) !== member) return
        room.delete(who)
        people--
        if (room.size === 0) rooms.delete(id)
        for (const other of others(room, who)) tell(other, 'left', { who })
      })
      return
    }

    if (what === 'send' && req.method === 'POST') {
      const room = rooms.get(id)
      const member = room?.get(who)
      if (!member) return reply(409, 'Not in that room')
      const now = Date.now()
      member.tokens = Math.min(40, member.tokens + ((now - member.at) / 1000) * 12)
      member.at = now
      if (member.tokens < 1) return reply(429, 'Too fast')
      member.tokens--
      const parts = []
      let size = 0
      req.on('data', (part) => {
        size += part.length
        if (size > MAX_BODY) {
          if (!res.headersSent) reply(413, 'Too large')
          req.destroy()
        } else parts.push(part)
      })
      req.on('end', () => {
        const data = Buffer.concat(parts).toString('latin1')
        if (!/^[\w+/=-]+$/.test(data)) return reply(400)
        for (const other of others(room, who)) tell(other, 'message', { who, data })
        reply(204)
      })
      return
    }
    reply(405)
  })
  server.headersTimeout = 15000
  return server
}
