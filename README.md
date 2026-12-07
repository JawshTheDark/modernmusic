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

### Building a Windows installer

```powershell
npm run dist
```

This produces, in `dist/`:

- **Modern Music-0.1.0-x64.exe** — an NSIS installer (Start-menu + desktop shortcuts, choose
  install location).
- **Modern Music-0.1.0-portable.exe** — a single portable executable, no install.

The companion extension is bundled into the app's `resources/extension`, and the app's
"Open that folder" button points there, so pairing works from an installed copy.
Use `npm run dist:dir` for an unpacked build under `dist/win-unpacked/` (faster, for testing).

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
- **Mixes**: start (or queue) a radio-style mix from a song, a selection, a playlist, an album
  or an artist.
- **Sharing**: copy a song.link, Spotify or YouTube Music link for a song; paste a link a friend
  sent (Spotify, Apple Music, song.link, Tidal, Deezer, SoundCloud, Bandcamp, YouTube) into the
  search box to open it here.
- **Visualizer** that reacts only to this app's audio, with several styles.
- **Spotify** (optional): exact Spotify links when sharing, and copying playlists between
  Spotify and YouTube Music in either direction.

## Spotify (optional)

Spotify only gives API access through a developer app that belongs to you (the owner needs
Spotify Premium). In the account menu choose **Spotify…** and follow the steps: create an app
at developer.spotify.com, add the redirect URI `http://127.0.0.1:8798/callback`, tick **Web
API**, and paste the app's Client ID. Sign-in happens in your browser; the sign-in is kept
encrypted on this computer and renews for six months before Spotify asks again.

What it is used for:

- **Share → Copy Spotify link** copies the exact track instead of a search link.
- **Copy playlists** (account menu → Spotify…, or Ctrl+K): Spotify → YouTube Music for your
  liked songs and the playlists you own, and YouTube Music → Spotify for any library playlist.
  Songs are matched one by one on title, artist and length; anything without a confident match
  is listed at the end rather than guessed.

Limits that come from Spotify's rules, not from this app: an app can only read playlists you
own or collaborate on (so a friend's playlist link can't be opened), search returns few results
per call (large playlists take a while), and Spotify's music may not be played or mixed inside
another service's player — so Spotify tracks are opened in Spotify, never played here.

## Project layout

- `src/main` — Electron main process: the hidden YouTube Music page/controller (`player.ts`,
  `inject.js`), the YouTube data layer (`yt.ts`), and the loopback link server (`link.ts`).
- `src/preload` — context‑bridge scripts.
- `src/renderer` — the React interface (state in `src/state`, screens in `src/views`).
- `extension` — the companion browser extension (load unpacked).

## Notes

- Dev switches (ignored in a packaged build): `MYM_GUEST=1` skip linking, `MYM_MUTE=1` mute,
  `MYM_USER_DATA=<dir>` use a separate profile, `MYM_DEBUG_PORT=<port>` enable remote debugging.
- The installer is unsigned, so Windows SmartScreen will show a "Windows protected your PC"
  prompt the first time — choose **More info → Run anyway**. Signing needs a code‑signing
  certificate, which isn't set up.
- The app icon is generated by `build/make-icon.mjs` (`node build/make-icon.mjs`).
