# Modern Music

A modern desktop player for **YouTube Music Premium** with much better playlisting — folders,
tags, smart playlists, a real queue, and bulk editing. Playback happens through YouTube's own
player (signed in as you), so with Premium it's ad‑free, and every playlist change is written
straight to your YouTube account.

Built for Premium: the app does nothing about ads, so on a non‑Premium account YouTube would
play them between songs.

## How sign‑in works

Google refuses to show its sign‑in page inside a desktop app window ("This browser or app may
not be secure"). So instead of signing in *inside* the app, you stay signed in to YouTube Music
in your normal browser and a tiny companion extension hands this app your own session over
loopback (`127.0.0.1`). Your password never touches the app, and only `youtube.com` cookies are
ever read.

The hand‑off is gated by a 6‑digit pairing code the app shows you. Before any cookies are sent,
the extension checks that whatever is listening on the port actually knows that code, so your
session can't be grabbed by another local program.

## Running it

```powershell
npm install
npm run dev
```

Or build and run the production bundle:

```powershell
npm run build
npx electron .
```

### Connecting your account (one time)

1. In the app, note the **pairing code** on the "Connect your browser" screen.
2. Open `chrome://extensions` in Chrome or Edge, turn on **Developer mode**, click
   **Load unpacked**, and choose the `extension` folder in this project. (The app's
   "Open that folder" button jumps straight there.)
3. Make sure you're signed in to **music.youtube.com** in that browser.
4. Click the **Modern Music Link** extension, type the pairing code, and press **Connect**.

The app signs in by itself and loads your library. The extension keeps the session fresh in the
background (YouTube rotates its tokens), so you normally only pair once — the app stays signed in
across restarts.

To browse without connecting, choose **Browse without connecting**: search and playback work,
but with YouTube's ads and no personal library.

## Features

- **Playback** through YouTube's player: play/pause, seek, next/previous, shuffle, repeat,
  volume, media keys, and autoplay radio that extends the queue when it runs dry.
- **Queue** you control: play next, add to queue, drag to reorder, remove, clear upcoming, and
  save the queue as a playlist.
- **Playlists** edited live on YouTube: create, rename, delete, add/remove, drag‑reorder (with
  "save this order to YouTube"), remove duplicates, multi‑select bulk actions.
- **Folders** to group playlists, **tags** to label songs, and **smart playlists** that fill
  themselves from rules (artist, tag, playlist membership, play count, last played, length, …)
  and can be published to a real YouTube playlist.
- Search, albums, artists, home recommendations, and local listening history.

## Project layout

- `src/main` — Electron main process: the hidden YouTube Music page/controller (`player.ts`,
  `inject.js`), the YouTube data layer (`yt.ts`), and the loopback link server (`link.ts`).
- `src/preload` — context‑bridge scripts.
- `src/renderer` — the React interface (state in `src/state`, screens in `src/views`).
- `extension` — the companion browser extension (load unpacked).

## Notes

- Dev switches (ignored in a packaged build): `MYM_GUEST=1` skip linking, `MYM_MUTE=1` mute,
  `MYM_USER_DATA=<dir>` use a separate profile, `MYM_DEBUG_PORT=<port>` enable remote debugging.
- Packaging (electron‑builder) isn't set up yet; a packaged build also needs to ship the
  `extension` folder under its resources.
