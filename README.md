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

### Building the Linux packages

On a Linux machine:

```bash
npm ci
npm run dist:linux
```

From Windows, with Docker Desktop running (the build happens inside a Linux container):

```powershell
powershell -File build\build-linux.ps1
```

Either way this produces, in `dist/`:

- **modern-music-0.1.0-amd64.deb** — for Debian, Ubuntu, Mint and relatives. Install with
  `sudo apt install ./modern-music-0.1.0-amd64.deb`; it adds a launcher entry and pulls in
  what it needs.
- **modern-music-0.1.0-x64.pacman** — for Arch, EndeavourOS, CachyOS, Manjaro and relatives.
  Install with `sudo pacman -U modern-music-0.1.0-x64.pacman`.
- **modern-music-0.1.0-x86_64.AppImage** — runs on most other distributions with no install:
  `chmod +x modern-music-0.1.0-x86_64.AppImage`, then run it.

All three are for 64-bit Intel/AMD machines. The installed package is called `modern-music`
(`sudo apt remove modern-music`, `sudo pacman -R modern-music`). See
[Linux notes](#linux-notes) below.

### Connecting your account (one time)

1. In the app, note the **pairing code** on the "Connect your browser" screen.
2. Open `chrome://extensions` in Chrome, Edge or another Chromium-based browser, turn on
   **Developer mode**, click **Load unpacked**, and choose the `extension` folder in this
   project. (The app's "Open that folder" button jumps straight there, and "Copy its path"
   gives you the path to paste into the folder picker. On Linux the folder is
   `~/.config/Modern Music/extension`.)
   **Firefox instead:** open `about:debugging#/runtime/this-firefox`, click **Load Temporary
   Add-on…** and choose `modern-music-link-firefox.xpi` (the app's "Show that file" button
   finds it; it lives in the app's data folder under `firefox`). See
   [Firefox](#firefox) below for what "temporary" means.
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
- **Tidying the library**: in Library, **Select** (or Ctrl‑click, Shift‑click for a range) picks
  several playlists to delete or merge at once, and **Tidy up** merges playlists that share a
  name (every song kept once) or deletes the ones that are empty. Each playlist is read again
  from YouTube first, and the confirmation lists what each one holds.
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

## Opening YouTube Music links in the app

Windows and Linux don't let a desktop app claim one website's links: a link clicked anywhere
opens the browser. So the hand-over happens there. Once the companion extension is paired,
these links are passed to the app when they open **in a new tab** (which is how a link clicked
in Discord, a chat or another site arrives), and the tab closes:

- a YouTube Music song, album, artist or playlist;
- a **song.link** page (the "opens anywhere" link the app shares);
- a plain **youtube.com** video link when the video is a song. Discord's preview card for a
  YouTube Music link points at youtube.com, so a shared song often arrives this way. The app
  takes the ones YouTube Music files as audio tracks; real videos stay in the browser.

It can be switched off in the extension's popup.

What stays in the browser: anything you open from inside a YouTube or YouTube Music tab, their
home pages, links the app itself sends to the browser, and everything while the app isn't
running.

Two other ways in: `modernmusic://open?url=<link>` (the app registers that scheme with the
system when it is installed), and a link on the command line — `modern-music <link>` on Linux,
`"Modern Music.exe" <link>` on Windows. Both go to the copy that is already running.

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

## Firefox

The extension's scripts are the same for every browser. Firefox needs a slightly different
manifest, so the app builds a Firefox package from the bundled extension each time it starts
(`src/main/firefox.ts`) and puts it in its data folder as
`firefox/modern-music-link-firefox.xpi`. There is no second copy of the extension to keep in
step.

Ordinary Firefox only keeps add-ons that Mozilla has signed. An unsigned one can be loaded from
`about:debugging` as a **temporary** add-on, which works fully but is removed when Firefox
closes. The app keeps the session it was handed, so in practice: load the add-on, pair, and
load it again if the app asks you to connect again. How long the app stays signed in without
the add-on refreshing it has not been measured.

To make it permanent, get that same `.xpi` signed: sign in at addons.mozilla.org → Developer
Hub → Submit a New Add-on → **On your own**, upload the `.xpi`, and Mozilla returns a signed
copy that installs like any other add-on (and can be handed to someone else). Firefox
Developer Edition, Nightly and ESR can instead be told to accept unsigned add-ons
(`xpinstall.signatures.required` set to `false` in `about:config`).

If you keep YouTube Music in a container tab, have that container open when pairing: the
add-on looks through the open containers for the one that is signed in.

## Linux notes

- **Arch:** the `.pacman` package depends only on packages in the official repositories,
  including `libpulse` for the visualizer.
- **Ubuntu 24.04 and newer:** prefer the `.deb`. Ubuntu blocks the security sandbox that
  browser-based apps rely on unless the app is installed properly, so the AppImage is likely
  to stop at launch there with a message about the sandbox. The `.deb` sets this up on
  install.
- **Visualizer:** it listens to this app's own playback stream only, through the sound
  server's per-app recording (PulseAudio or PipeWire). That needs `pactl` and `parec` from the
  `pulseaudio-utils` package — installed alongside the `.deb` by default, and already present
  on most desktops. Without them the visualizer says "No signal". On GNOME the microphone
  indicator may light up while the visualizer is open, because the desktop shows it for any
  recording; no microphone is involved.
- **Media keys** go through the desktop's own media controls (MPRIS), so the keys and the
  desktop's media widget control the app's queue.
- **Tray icon:** GNOME needs the AppIndicator extension to show tray icons at all.
- **Browser installed as a Snap or Flatpak** (Ubuntu's Chromium, for one): those are usually
  not allowed to open hidden folders such as `~/.config`. If "Load unpacked" can't see the
  folder, copy the `extension` folder somewhere visible like `~/Documents` and load it from
  there, and copy it again after updating the app.
- **Spotify sign-in** is kept only if the desktop has a keyring (GNOME Keyring or KWallet);
  without one you'll be asked to connect again each time the app starts.

## Project layout

- `src/main` — Electron main process: the hidden YouTube Music page/controller (`player.ts`,
  `inject.js`), the YouTube data layer (`yt.ts`), and the loopback link server (`link.ts`).
- `native` — the Windows helper that captures only this app's audio for the visualizer;
  `src/main/viz-linux.ts` does the same job on Linux without a helper.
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
- `homepage` in `package.json` is a placeholder (`.invalid` never resolves): the `.deb` format
  insists on one. Point it at the project's real page if it ever gets one.
