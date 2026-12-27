<div align="center">

<img src="build/icon.png" width="112" alt="Modern Music icon" />

# Modern Music

**A multi-device YouTube Music player & ecosystem for Windows, macOS, Linux, and Android—with the queue, library, visualizer, and LAN handoff tools YouTube Music never built.**

Desktop (Electron + React) · Companion Android App (Kotlin + Jetpack Compose) · Browser Link Extensions (Chrome, Edge, Brave, Firefox)

[**Download the latest release**](https://github.com/JawshTheDark/modernmusic/releases/latest) · [**Wiki & Guides**](https://github.com/JawshTheDark/modernmusic/wiki)

</div>

---

Modern Music runs playback through YouTube's official signed-in player across desktop and Android. With **YouTube Music Premium**, playback is ad-free and every playlist edit, like, and history entry syncs directly with your Google account—while adding a real queue, folders, color tags, smart playlists, an experimental cross-playlist **Song List**, audio visualizers, Discord/Last.fm/ListenBrainz scrobbling, and seamless Wi-Fi handoff between your desktop PC, laptop/Surface, and Android phone or tablet.

> [!NOTE]
> Designed for **YouTube Music Premium**. The app never blocks or strips ads and never rips or downloads audio streams; free accounts play standard YouTube ads between tracks. This project is not affiliated with Google, YouTube, Spotify, or Discord.

## Contents

- [Features](#features)
- [Multi-Device & LAN Ecosystem](#multi-device--lan-ecosystem)
- [Android Companion App](#android-companion-app)
- [Install](#install)
- [Connect Your Account](#connect-your-account)
- [Opening Music Links in the App](#opening-music-links-in-the-app)
- [Listen Together](#listen-together)
- [Discord, Last.fm & ListenBrainz](#discord-lastfm--listenbrainz)
- [Spotify (Optional)](#spotify-optional)
- [Keyboard Shortcuts](#keyboard-shortcuts)
- [Firefox, macOS & Linux Notes](#firefox-macos--linux-notes)
- [Build From Source](#build-from-source)
- [Project Structure](#project-structure)

---

## Features

| Area | What it adds |
|---|---|
| **Home & Explore** | YouTube Music's own Home feed with mood chips, *Listen again*, recommendations, and new releases. |
| **Real Queue** | Play Next, Add to Queue, drag-and-drop reorder, save queue as a playlist, clear upcoming, `Ctrl+Z` queue undo, autoplay radio, and drag/paste link queueing. |
| **Playlist Power Tools** | Create, rename, edit, delete, reorder, remove duplicates, multi-select editing, and **Tidy up** (merge playlists with matching names or prune empty ones after verification). |
| **Search & Replacements** | Searches across YouTube Music and your own playlists (showing which playlists hold each track), detects overlap across playlists, and swaps pulled/unavailable tracks for their closest replacement. |
| **Experimental Song List** | Enable **Settings → Experimental → Song list view** on desktop (or open **Library → Song List** on Android) to flatten all selected playlists and history into one sortable song catalog. Filter or group by **Genre, Artist, Tag, Album, Source Playlist**, **Unheard gems** (`0` plays), **Liked**, or **Audio only**; launch a multi-seed **Mix** straight from the current view; and populate genres automatically in idle background or on demand. |
| **Folders, Tags & Smart Playlists** | Organize playlists into folders, label tracks with custom color tags, and build dynamic rules-based **Smart Playlists** (artist, tag, genre, play count, last played, duration, liked…) publishable to YouTube. |
| **Listening History & Takeout** | Searchable timestamped play history with date picker, live scrobble log, YouTube Music history sync, and full Google Takeout `watch-history.json` import. |
| **Lyrics** | Time-synced scrolling lyrics powered by [LRCLIB](https://lrclib.net) in the side panel, mini player, visualizer overlay, and Android **Lyrics** tab—click any line to seek. |
| **Crossfade, Gapless & Levelling** | Dual-deck playback for smooth 3–12s crossfades or zero-gap transitions, plus per-track loudness normalization using YouTube's published loudness metadata. |
| **8 Visualizers** | Real-time reactive visualizers (*Bars, Wave, Ring, Spectrogram,* and classic tunnel effects) driven by isolated per-app audio capture on Windows and Linux (and animated motion on macOS), with live FFT streaming over Wi-Fi. |
| **SponsorBlock Integration** | Optional skipping of non-music segments (intros, talking, skits) in music videos using community segments from [SponsorBlock](https://sponsor.ajay.app), including while controlling a paired device. |
| **Mini Player** | Always-on-top compact window with artwork, live synced lyric line, scroll-wheel volume/seek controls, and an active output target switcher pill. |
| **Sharing & Link Resolution** | Share Chrome/Spotify/YouTube/song.link URLs; paste links from Spotify, Apple Music, song.link, Tidal, Deezer, SoundCloud, or Bandcamp to match and queue the song cleanly. |

---

## Multi-Device & LAN Ecosystem

Pair any combination of **desktop PCs, laptops (such as a Surface), tablets, and Android phones** on the same Wi-Fi/LAN via automatic mDNS discovery (`_modernmusic._tcp.local.`), QR scan, or manual IP + 6-digit PIN:

- **Seamless Queue & Position Handoff:** Transfer playback—including the full queue, current track, and exact timestamp—between **This Computer**, connected remote computers (**Take over here / Relinquish**), and paired Android devices without restarting the song.
- **Simultaneous Multi-Device Control:** When your desktop plays music, every paired controller (phone, tablet, Surface) mirrors live playback state, accepts Play Next / Queue / transport / volume commands at the same time, and shows live lyrics and visualizers on whichever screen you're holding.
- **Quick Switching (`Ctrl+Shift+D` / `⌘+Shift+D`):** Toggle output devices with one shortcut on desktop or tap the cast pill in the Mini Player.
- **Party / Guest QR Mode (Queue-Only):** Enable **Party / Guest QR mode** in Connect settings to generate a separate Guest PIN and `modernmusic://remote?...&role=guest` QR code. Guests can search your library and use **Play Next / Add to Queue**, while pause/skip/seek/volume, target switching, library/playlist edits, and YouTube session import remain locked (`403` / command rejected).
- **Two-Way Metadata & Play-Stats Sync:** Play counts, track history, folders, placement, tags, smart playlists, hidden playlists, and genre edits stay synchronized across connected owner devices.
- **Wake-on-LAN:** Paired hosts advertise non-virtual NIC MAC addresses over `/api/ping` and pairing links so saved offline computers show a **Wake PC** button that broadcasts IEEE 802.3 magic packets on UDP ports 9 and 7.
- **Optional LAN Sign-In Import:** With owner approval (one-time prompt or saved preference), a secondary laptop or Android phone on your network can import your YouTube Music session cookies securely without typing passwords on every device.

---

## Android Companion App

The native Kotlin + Jetpack Compose app (`android/`, package `com.modernmusic.android`) runs standalone mobile playback as well as full desktop remote control:

- **Hardware Volume Buttons:** When remote-controlling a desktop inside the app, pressing your phone's physical Volume Up/Down keys adjusts the desktop volume with an on-screen HUD instead of changing your phone ringer volume.
- **Live Visualizer Tab:** Includes **Bars**, **Wave**, and **Ring** visualizer styles streamed directly from Desktop's live audio FFT when in remote mode (or smooth ambient beat animation during local phone playback).
- **Bluetooth Auto-Handoff & Resume Action:** Detects Bluetooth headsets/speakers (`A2DP`, `BLE`, `SCO`) connecting while you're remote-controlling Desktop and prompts to move playback to your phone—or switches automatically if **Auto-switch on Bluetooth** is enabled in Connect settings. Unplugging headphones while paired pauses cleanly and offers a **Resume on PC** notification action.
- **Android Auto Support:** Implements `MediaBrowserServiceCompat` with voice search (`onPlayFromSearch`) and a car browse tree (*Liked Music, Playlists, Song List, Most Played, Recently Played*).
- **Quick Settings Tile & Home Screen Widget:** Control Play/Pause, Previous, and Next and see the active track & output device from the notification shade tile or compact home screen widget.
- **Strict Single-Output Audio Guard:** WebView playback is silenced whenever output ownership is switched to Desktop or another device so audio never plays from two systems at once.

---

## Install

Download the release package for your platform from the [**latest GitHub Release**](https://github.com/JawshTheDark/modernmusic/releases/latest):

| Platform | Artifact | Install Notes |
|---|---|---|
| **Windows (Installer)** | `Modern-Music-…-x64.exe` | Standard Windows installer with auto-updates. |
| **Windows (Portable)** | `Modern-Music-…-portable.exe` | Run directly without installing. |
| **macOS (Universal/Intel/ARM)** | `Modern-Music-…-mac.dmg` | Drag to **Applications** (see [macOS notes](#firefox-macos--linux-notes)). |
| **Arch / EndeavourOS / Manjaro** | `modern-music-…-x64.pacman` | `sudo pacman -U modern-music-*.pacman` |
| **Ubuntu / Debian / Mint / Pop!_OS** | `modern-music-…-amd64.deb` | `sudo apt install ./modern-music-*.deb` |
| **Other Linux** | `modern-music-…-x86_64.AppImage` | `chmod +x` and run directly. |
| **Android (8.0+ / API 26+)** | `Modern-Music-…-android.apk` | Sideload APK on phone/tablet (Android Auto, Widget & QS Tile included). |

> [!IMPORTANT]
> **Windows SmartScreen:** Windows builds are unsigned; click **More info → Run anyway** on the first launch.
> **Auto-updates:** Desktop installer / `.deb` / `.pacman` builds check GitHub Releases for updates automatically; macOS and portable builds open the release page.

---

## Connect Your Account

Desktop uses your existing signed-in browser rather than asking for your Google password inside Electron:

1. Open Modern Music desktop and copy the **6-digit pairing code** shown on the welcome screen.
2. Install the companion extension from the app's Connect screen:
   - **Chrome / Edge / Brave / Chromium:** open `chrome://extensions`, enable **Developer mode**, click **Load unpacked**, and pick the `extension` folder (**Open that folder** / **Copy its path** buttons in the app take you right there).
   - **Firefox:** open `about:debugging#/runtime/this-firefox`, click **Load Temporary Add-on…**, and pick `modern-music-link-firefox.xpi`.
3. Make sure you are signed in to **music.youtube.com** in that browser.
4. Click the **Modern Music Link** extension icon, enter the 6-digit code, and press **Connect**.

On **Android**, open the **Connect** tab to either sign in via the in-app **Sign in on phone** WebView or tap **Import YouTube sign-in from Desktop** after pairing over Wi-Fi.

To explore first without signing in, choose **Browse without connecting** (search and standard playback work; personal library requires sign-in).

---

## Opening Music Links in the App

Once the browser extension is paired, links opened **in a new tab** (from Discord, chat apps, bookmarks, etc.) hand off cleanly to the desktop app and close the extra browser tab:

- `music.youtube.com` songs, albums, artists, and playlists
- `song.link` pages
- Plain `youtube.com` links that resolve to music tracks (regular non-music YouTube videos stay in your browser)

This can be toggled anytime in the extension popup. You can also launch links via `modernmusic://open?url=<link>` or CLI (`modern-music <link>` / `"Modern Music.exe" <link>`).

---

## Listen Together

Click the people icon in the title bar to host or join a synchronized listening room with friends anywhere:

- Share the invite link; guests paste it into the search bar (or click to join) and stay in sync with the host queue.
- Choose whether rooms route through the encrypted relay (`listen.irc.so`), stay **local to your Wi-Fi**, or point at a self-hosted instance of [`relay/`](relay).
- Optionally lock transport controls so only the host can pause, skip, seek, or reorder other people's songs.

---

## Discord, Last.fm & ListenBrainz

Configure all three under **Settings → Share what you play**:

- **Discord Rich Presence:** Create a free app named **Modern Music** at the Discord Developer Portal and paste its Application ID to display track title, artist, album art, and progress.
- **Last.fm & ListenBrainz:** Connect with your API key / user token. Offline plays are queued and scrobbled automatically when back online.

---

## Spotify (Optional)

Open **Spotify…** from the account menu to link your own Spotify Developer app (`Redirect URI: http://127.0.0.1:8798/callback`, **Web API** checked):

- **Share → Copy Spotify link** copies exact matched Spotify track URLs.
- **Copy playlists** migrates Liked Songs and playlists between Spotify and YouTube Music in either direction (matched on title, artist, and duration). Audio never streams through Spotify outside Spotify's rules.

---

## Keyboard Shortcuts

Press `?` anywhere inside the desktop app for the live list (`Cmd` replaces `Ctrl` on macOS, `Option` replaces `Alt`):

| Key | Action | Key | Action |
|---|---|---|---|
| `Space` | Play / Pause | `Ctrl + K` | Command palette |
| `Ctrl + →` / `Ctrl + ←` | Next / Previous track | `/` | Focus search |
| `→` / `←` | Seek +5s / -5s | `Q` | Toggle queue |
| `Ctrl + ↑` / `Ctrl + ↓` | Volume up / down | `Y` | Toggle lyrics panel |
| `M` | Mute | `V` | Toggle visualizer |
| `S` / `R` / `L` | Shuffle / Repeat / Like | `I` | Open mini player |
| `Ctrl + Shift + D` | Switch output device | `Ctrl + Z` | Restore last queue |

---

## Firefox, macOS & Linux Notes

<details>
<summary>Firefox temporary vs signed add-on details</summary>

Standard Firefox clears temporary add-ons loaded via `about:debugging` on restart. For a permanent install, sign `modern-music-link-firefox.xpi` for private self-distribution ("On your own") on addons.mozilla.org, or use Firefox Developer Edition / Nightly / ESR with `xpinstall.signatures.required = false`.

</details>

<details>
<summary>macOS first launch & audio visualizer behavior</summary>

- **Gatekeeper:** Unsigned `.dmg` builds trigger macOS quarantine on first launch. Open **System Settings → Privacy & Security → Open Anyway**, or run `xattr -cr "/Applications/Modern Music.app"`.
- **Closing window:** Pressing the red close button keeps music running in the background; click the Dock icon to reopen (`Cmd+Q` quits).
- **Visualizer:** Direct per-app CoreAudio capture isn't enabled on macOS yet, so the visualizer renders smooth motion rather than live PCM bins.

</details>

<details>
<summary>Linux packaging, visualizer & keyring notes</summary>

- **Ubuntu 24.04+:** Use the `.deb` package instead of `.AppImage` so Chrome's unprivileged namespace sandbox works properly.
- **Visualizer:** Uses `pactl` + `parec` (`pulseaudio-utils` / `libpulse`) to monitor only Modern Music's audio sink stream via PulseAudio/PipeWire (never opens any microphone).
- **Snap / Flatpak browsers:** Copy the unpacked `extension` folder to a non-hidden path such as `~/Documents` so sandboxed browsers can pick it.
- **Keyring & Tray:** GNOME Keyring / KWallet stores encrypted credentials cleanly; GNOME users need the AppIndicator extension for system tray icons.

</details>

---

## Build From Source

**Prerequisites:** Node.js 22+ (`npm`), plus Android SDK (API 36) & JDK 17–25 if building the Android APK. On Windows/Linux desktop visualizer native capture helpers live under [`native/`](native).

```bash
# Desktop
npm ci
npm run typecheck
npm run build
npm run dev          # run in dev mode

# Desktop packages
npm run dist         # Windows NSIS installer + portable exe
npm run dist:linux   # Linux AppImage, deb & pacman (or build-linux.ps1 with Docker)
npm run dist:mac     # macOS dmg

# Main process unit tests (Node 24 experimental TypeScript transform)
node --import ./.github/ts-hook.mjs --experimental-transform-types --test src/main/remote.test.ts src/main/genre.test.ts
```

```powershell
# Android (Windows PowerShell)
cd android
.\gradlew.bat testDebugUnitTest assembleDebug assembleRelease --no-daemon
```

Dev flags (ignored in packaged builds): `MYM_GUEST=1`, `MYM_MUTE=1`, `MYM_USER_DATA=<dir>`, `MYM_DEBUG_PORT=<port>`.

---

## Project Structure

| Path | Role |
|---|---|
| [`src/main`](src/main) | Electron main process: hidden YouTube Music host, InnerTube data bridge, LAN server & peer client (`RemoteServer`, `RemotePeerClient`, mDNS, Wake-on-LAN), scrobblers, Discord RPC, Spotify & Linux audio capture. |
| [`src/renderer`](src/renderer) | React 19 + TypeScript + Zustand UI, dual-deck player, visualizers, Song List, folders/tags/smart playlists & Mini Player. |
| [`src/preload`](src/preload) | Context-isolated IPC bridges (`index.ts`, `player.ts`). |
| [`src/shared`](src/shared) | Shared TypeScript interfaces & LAN protocol contracts. |
| [`android`](android) | Native Kotlin + Jetpack Compose Android client (`com.modernmusic.android`), WebView playback engine, LAN remote client, Android Auto `MediaBrowserServiceCompat`, Bluetooth handoff, Quick Settings tile, and Home Screen widget. |
| [`extension`](extension) | Companion Chromium & Firefox browser extension for session linking and link handoff. |
| [`relay`](relay) | WebSocket relay server for Listen Together rooms. |
| [`native`](native) | Windows WASAPI loopback visualizer helper capturing only this app's audio. |
