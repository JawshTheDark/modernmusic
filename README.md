<div align="center">

<img src="build/icon.png" width="112" alt="Modern Music icon" />

# Modern Music

**A desktop player for YouTube Music Premium, with the playlist tools YouTube Music never built.**

Windows · macOS · Linux · Chrome, Edge, Brave and Firefox

[**Download the latest release**](https://github.com/JawshTheDark/modernmusic/releases/latest)

</div>

---

Modern Music plays through YouTube's own player, signed in as you. With Premium that means no
ads, and every playlist change is written straight to your YouTube account. On top of that it
adds a real queue, folders, tags, smart playlists, bulk editing, visualizers, and sharing that
works with friends who use Spotify or Apple Music.

> [!NOTE]
> Built for **YouTube Music Premium**. The app does nothing about ads, so on a free account
> YouTube plays them between songs. This project is not affiliated with Google, YouTube or
> Spotify.

## Contents

- [Features](#features)
- [Install](#install)
- [Connect your account](#connect-your-account)
- [Opening music links in the app](#opening-music-links-in-the-app)
- [Listen together](#listen-together)
- [Android app & remote control](#android-app--remote-control)
- [Discord, Last.fm and ListenBrainz](#discord-lastfm-and-listenbrainz)
- [Spotify (optional)](#spotify-optional)
- [Firefox](#firefox)
- [Mac notes](#mac-notes)
- [Linux notes](#linux-notes)
- [Build it yourself](#build-it-yourself)
- [How it works](#how-it-works)

## Features

| | |
|---|---|
| **Home** | YouTube Music's own home page: mood buttons, Listen again, recommendations, new releases and the rest of its rows. |
| **Queue** | Play next, add to queue, drag to reorder, save the queue as a playlist. Paste or drag a link in and it joins the queue. Autoplay radio keeps it going. |
| **Playlists** | Create, rename, delete, drag to reorder, remove duplicates, multi-select. Every edit lands on YouTube. |
| **Tidy up** | Select several playlists to delete or merge. Merge playlists that share a name (every song kept once), or delete the empty ones. Each playlist is re-read from YouTube first and the confirmation lists what it holds. |
| **Find anything** | Search covers your own playlists and says which ones hold each song. See every song that sits in more than one playlist, and swap songs YouTube has pulled for their closest replacement. |
| **Sort and filter** | Any playlist by title, artist, album, length, most played or recently played; show only liked, never-played or unavailable songs. Nothing changes on YouTube unless you save the order. |
| **History** | Every play with its day and time, searchable, with a date picker. Import the rest from YouTube Music's own history, or your whole account's record from a Google Takeout file. |
| **Folders, tags, smart playlists** | Group playlists into folders, label songs with tags, and build playlists from rules (artist, tag, play count, last played, length…) that can be published to YouTube. |
| **Mixes** | Start a radio-style mix from a song, a selection, a playlist, an album or an artist. |
| **Likes** | Heart and thumbs-down, both sent to YouTube. |
| **Lyrics** | Synced lyrics that follow the song, in a side panel or over the visualizer; click a line to jump to it. From [LRCLIB](https://lrclib.net), an open lyrics database. |
| **Crossfade and gapless** | Fade one song into the next over 3 to 12 seconds, or run them together with no pause. A second hidden player starts the next song while the current one finishes. |
| **Volume by mouse wheel** | Scroll anywhere on the player bar, or on the visualizer. Scroll on the seek bar to move through the song. |
| **Mini player** | A small window that stays on top, with the picture, controls and the line being sung. |
| **Listen together** | Hear the same song at the same moment as your friends, from one shared queue. [How it works](#listen-together). |
| **Android app & remote** | Native Android APK (`android/`) with full mobile YouTube Music playback and two-way Wi-Fi remote control between phone and desktop. |
| **Discord status** | Optional: "Listening to…" on your profile, with the song's picture and progress. |
| **Scrobbling** | Optional: Last.fm and ListenBrainz. Listens made offline are sent later. |
| **Skip what isn't music** | Optional: jumps over the talking and skits in music videos, as marked by volunteers at [SponsorBlock](https://sponsor.ajay.app). |
| **Bring back the last queue** | Replaced or cleared it by accident? Ctrl+Z. |
| **Volume levelling** | Every song at the same loudness, using the loudness figure YouTube publishes for each one. |
| **Visualizer** | Eight styles, from bars and a spectrogram to Windows Media Player style tunnels. It hears only this app's audio, never the rest of your system. |
| **Sharing** | Copy a song.link, Spotify or YouTube Music link. Paste a link a friend sent (Spotify, Apple Music, song.link, Tidal, Deezer, SoundCloud, Bandcamp, YouTube) and the app finds the song. |
| **Links open in the app** | Click a YouTube Music or song.link link anywhere and it plays here instead of in a browser tab. |
| **Spotify** | Optional: exact Spotify links, and copying playlists between Spotify and YouTube Music in either direction. |
| **Extras** | Command palette (Ctrl+K), keyboard shortcuts (press `?`), listening stats, playback speed, sleep timer, media keys, taskbar and tray controls, song-change notifications, starting with the computer, backup and restore, and one-click updates. |

## Install

Get the file for your system from the [latest release](https://github.com/JawshTheDark/modernmusic/releases/latest).

| System | File | How |
|---|---|---|
| **Windows** | `Modern-Music-…-x64.exe` | Run the installer. |
| **Windows, no install** | `Modern-Music-…-portable.exe` | Just run it. |
| **macOS** | `Modern-Music-…-mac.dmg` | Open it and drag the app to Applications, then see [Mac notes](#mac-notes) for the first start. |
| **Arch, EndeavourOS, CachyOS, Manjaro** | `modern-music-…-x64.pacman` | `sudo pacman -U modern-music-*.pacman` |
| **Ubuntu, Debian, Mint, Pop!_OS** | `modern-music-…-amd64.deb` | `sudo apt install ./modern-music-*.deb` |
| **Other Linux** | `modern-music-…-x86_64.AppImage` | `chmod +x` it, then run it. |

The Windows and Linux builds are for 64-bit Intel/AMD machines. The Mac build runs on Apple's own
chips and on Intel.

**Updates:** press **Update** in the app when it says there is a new version. It downloads and
installs it, and the `.deb` and Arch packages ask for your password to do so. The Mac and portable
versions link to the release instead.

> [!IMPORTANT]
> The Windows builds are unsigned, so SmartScreen shows "Windows protected your PC" the first
> time. Choose **More info → Run anyway**.

## Connect your account

Google refuses to show its sign-in page inside a desktop app. So instead of signing in *inside*
the app, you stay signed in to YouTube Music in your normal browser, and a small companion
extension hands the app your session over `127.0.0.1`. Your password never touches the app, and
only `youtube.com` cookies are ever read.

1. Open the app and note the **6-digit pairing code** on the connect screen.
2. Load the extension:
   - **Chrome, Edge, Brave, Chromium:** open `chrome://extensions`, turn on **Developer mode**,
     click **Load unpacked** and choose the `extension` folder. The app's **Open that folder**
     and **Copy its path** buttons take you to it.
   - **Firefox:** open `about:debugging#/runtime/this-firefox`, click **Load Temporary
     Add-on…** and choose `modern-music-link-firefox.xpi`. The app's **Show that file** button
     finds it. See [Firefox](#firefox) for what "temporary" means.
3. Be signed in at **music.youtube.com** in that browser.
4. Click the **Modern Music Link** extension, type the code and press **Connect**.

The app signs in by itself and loads your library. Before any cookies are sent, the extension
checks that whatever is listening actually knows the pairing code, so another program on your
computer can't grab your session.

To look around first, choose **Browse without connecting**: search and playback work, with
YouTube's ads and no personal library.

## Opening music links in the app

Windows and Linux don't let a desktop app claim one website's links: a link clicked anywhere
opens the browser. So the hand-over happens there. Once the extension is paired, these links
go to the app when they open **in a new tab** (which is how a link clicked in Discord, a chat or
another site arrives), and the tab closes:

- a YouTube Music song, album, artist or playlist;
- a **song.link** page;
- a plain **youtube.com** link when the video is a song. Discord's preview card for a YouTube
  Music link points at youtube.com, so shared songs often arrive this way. Real videos stay in
  the browser.

It can be switched off in the extension's popup. Anything you open from inside a YouTube tab
stays in the browser, and so does everything while the app isn't running.

Two other ways in: `modernmusic://open?url=<link>`, and a link on the command line
(`modern-music <link>` on Linux, `"Modern Music.exe" <link>` on Windows).

## Listen together

Press the people icon in the title bar. One person opens a room and sends the invite link; the
others paste it into the search box (or open it and press the button). Everyone plays the songs
from their own YouTube Music, kept in step with the host.

Guests can put songs anywhere in the queue, and move or remove the ones they added. Unless the host
turns it off, they also share the controls: pause, skip, seek, shuffle, and moving or removing any
song. The queue shows who added what.

Rooms go through `listen.irc.so`, a small relay that passes encrypted messages along. It can't read
what you play or what you're called, but it does see the IP addresses of the people in a room. You
can also open a room **on your own computer**, for people on the same network, or run
[the relay](relay) yourself.

## Android app & remote control

The `android/` folder contains a native Kotlin + Jetpack Compose Android app (`com.modernmusic.android`)
that works both as a standalone YouTube Music client on your phone and as a two-way remote over Wi-Fi:

- **Control your desktop from your phone:** browse your desktop library (including folders, tags, and
  smart playlists), search, manage the queue, adjust volume, and view synced lyrics.
- **Control your phone from your desktop:** click the phone icon in the desktop player bar (or open
  **Connect & Phone Remote**) and switch playback to your paired Android device — the desktop UI
  drives playback directly on the phone with queue hand-off.
- **Automatic discovery & pairing:** the desktop advertises `_modernmusic._tcp.local.` via mDNS on
  Wi-Fi and shows a QR code and 6-digit pairing PIN. You can also import your desktop YouTube Music
  sign-in to a paired phone with one tap (after approving on the desktop).

To build a debug APK on Windows (with Java 17–25 and Android SDK installed):

```powershell
cd android
.\gradlew.bat assembleDebug
```

The APK is output to `android/app/build/outputs/apk/debug/app-debug.apk`.

## Discord, Last.fm and ListenBrainz

All three are off until you connect them, in **Settings → Share what you play**.

- **Discord** needs an application ID, which is free: create an application named "Modern Music" at
  discord.com/developers and copy its ID. The name is what friends see after "Listening to".
- **Last.fm** needs an API key of your own from last.fm/api/account/create.
- **ListenBrainz** needs the token from your settings page there.

Keys and tokens are kept encrypted on your computer.

## Spotify (optional)

Spotify only gives API access through a developer app that belongs to you, and its owner needs
Spotify Premium. In the account menu choose **Spotify…** and follow the steps: create an app at
developer.spotify.com, add the redirect URI `http://127.0.0.1:8798/callback`, tick **Web API**,
and paste the app's Client ID. The sign-in is kept encrypted on your computer.

- **Share → Copy Spotify link** copies the exact track instead of a search link.
- **Copy playlists** moves your liked songs and your own playlists from Spotify to YouTube
  Music, or any library playlist the other way. Songs are matched on title, artist and length;
  anything without a confident match is listed rather than guessed.

<details>
<summary>Limits that come from Spotify's rules</summary>

- An app can only read playlists you own or collaborate on, so a friend's playlist link can't
  be opened.
- Search returns few results per call, so large playlists take a while.
- Spotify's music may not be played or mixed inside another service's player, so Spotify
  tracks open in Spotify and are never played here.

</details>

## Firefox

The extension's scripts are the same for every browser. Firefox needs a slightly different
manifest, so the app builds the Firefox package from the bundled extension each time it starts.

Ordinary Firefox only keeps add-ons that Mozilla has signed. An unsigned one loads from
`about:debugging` as a **temporary** add-on, which works fully but is removed when Firefox
closes. In practice: load it, pair, and load it again if the app asks you to connect again.

<details>
<summary>Making it permanent</summary>

Get that same `.xpi` signed: sign in at addons.mozilla.org, go to Developer Hub → Submit a New
Add-on → **On your own**, and upload it. Mozilla returns a signed copy that installs like any
other add-on. Firefox Developer Edition, Nightly and ESR can instead accept unsigned add-ons
with `xpinstall.signatures.required` set to `false` in `about:config`.

If you keep YouTube Music in a container tab, have that container open when pairing.

</details>

## Mac notes

- **The first start:** the app isn't signed with a paid Apple certificate, so macOS refuses to open
  it at first. Try to open it once, then go to **System Settings → Privacy & Security**, scroll down
  and press **Open Anyway**. Or run `xattr -cr "/Applications/Modern Music.app"` in Terminal.
- **The red button** puts the window away and the music plays on. Click the Dock icon to bring it
  back; Cmd+Q quits.
- **Shortcuts** use Cmd where the other systems use Ctrl. Press `?` for the list.
- **Visualizer:** it can't hear the app's audio on a Mac yet, so it moves by itself.
- After an update macOS may ask again for access to the keychain, where your sign-ins are kept.

## Linux notes

- **Ubuntu 24.04 and newer:** prefer the `.deb`. Ubuntu blocks the sandbox that browser-based
  apps rely on unless the app is installed properly, so the AppImage is likely to stop at
  launch there.
- **Visualizer:** it records this app's own playback stream through PulseAudio or PipeWire,
  using `pactl` and `parec` (`pulseaudio-utils`, or `libpulse` on Arch). Without them it says
  "No signal". On GNOME the microphone indicator may light up while it is open; no microphone
  is involved.
- **Media keys** go through the desktop's own media controls (MPRIS).
- **Tray icon:** GNOME needs the AppIndicator extension to show tray icons.
- **Snap or Flatpak browsers** usually can't open hidden folders such as `~/.config`. Copy the
  `extension` folder somewhere visible, like `~/Documents`, and load it from there.
- **Spotify sign-in** is only remembered if the desktop has a keyring (GNOME Keyring or
  KWallet).

## Build it yourself

```bash
npm ci
npm run dev          # run from source
npm run dist         # Windows installer and portable build
npm run dist:linux   # AppImage, .deb and .pacman (on Linux)
npm run dist:mac     # .dmg (on a Mac, or by running the "Mac app" workflow on GitHub)
```

From Windows, the Linux packages can be built in a container with Docker Desktop running:

```powershell
powershell -File build\build-linux.ps1
```

<details>
<summary>Development switches</summary>

Ignored in a packaged build: `MYM_GUEST=1` skips linking, `MYM_MUTE=1` mutes,
`MYM_USER_DATA=<dir>` uses a separate profile, `MYM_DEBUG_PORT=<port>` enables remote
debugging.

The app icon is generated by `node build/make-icon.mjs`.

</details>

<details>
<summary>Making a release</summary>

Installed copies update from the files on the latest GitHub release, so besides the installers it
has to carry what the build writes next to them: `latest.yml`, `latest-linux.yml` and the
`.exe.blockmap`. Upload the files under the names the build gave them.

</details>

## How it works

The app hosts the real YouTube Music page in a hidden view. Playback happens in YouTube's own
player on that page, and the same page makes the data requests, so the app never handles your
credentials and never touches the audio stream.

| Folder | What is in it |
|---|---|
| `src/main` | Electron main process: the hidden page and its controller, the YouTube data layer, the loopback link server, Spotify, and the Linux audio capture. |
| `src/renderer` | The React interface. |
| `src/preload` | The bridge between the two. |
| `extension` | The companion browser extension. |
| `android` | Native Kotlin + Jetpack Compose Android app (APK) with two-way remote control. |
| `relay` | The program that connects people listening together. |
| `native` | The Windows helper that captures only this app's audio for the visualizer. |

Built with Electron, React, TypeScript and zustand.
