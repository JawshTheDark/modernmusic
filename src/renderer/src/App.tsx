import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowLeftRight, AudioLines, Blend, Check, ChevronLeft, ChevronRight, Copy, Download, ExternalLink, Globe, Link2, LogOut, Puzzle, RefreshCw, Search, Upload, User, X } from 'lucide-react'
import type { AppEvent, LinkInfo } from '../../shared/types'
import { ContextMenu, ScrollContext, Spinner, Toasts } from './components/Basics'
import { CommandPalette } from './components/CommandPalette'
import { askConfirm } from './components/Dialogs'
import { PlayerBar, QueuePanel } from './components/Player'
import { Sidebar } from './components/Sidebar'
import { openSpotify } from './components/Spotify'
import { Visualizer } from './components/Visualizer'
import { yt } from './lib/api'
import { cx, thumb } from './lib/util'
import { exportBackup, importBackup } from './lib/backup'
import { isMusicLink, openSharedLink } from './lib/share'
import { checkForUpdate } from './lib/update'
import { browseSignedOut, continueWithoutPremium, hydrateLibrary, onPageReady, refreshLibrary, showLink, signOut, useLibrary } from './state/library'
import { hydrateMeta } from './state/meta'
import { refreshSpotify, useSpotify } from './state/spotify'
import { handlePlayerEvent, hydratePlayer, next, prev, setBlend, setLevel, toggle, usePlayer } from './state/player'
import { goBack, goForward, navigate, openMenuAt, toast, togglePalette, useUI, type MenuItem, type Route } from './state/ui'
import { HomeView, LibraryView, SearchView } from './views/Browse'
import { AlbumView, ArtistView, PlaylistView } from './views/Collection'
import { SmartView, StatsView, TagView } from './views/Local'
import { DuplicatesView, HistoryView, RepairView } from './views/Tools'

// ---------- start-up ----------

let booting: Promise<void> | null = null

function boot(): Promise<void> {
  booting ??= (async () => {
    await Promise.all([hydrateMeta(), hydrateLibrary(), hydratePlayer()])
    void refreshSpotify()
    // A link from outside (the browser extension, a modernmusic:// link, the command line) is
    // opened once the app is past its sign-in screens; until then it waits in the main process.
    const takeLink = async (): Promise<void> => {
      if (useLibrary.getState().phase !== 'ready') return
      const link = await window.api.takeLink()
      // clicked somewhere outside the app, so they want to hear it now
      if (link) void openSharedLink(link, 'play')
    }
    useLibrary.subscribe((now, before) => {
      if (now.phase === before.phase) return
      // Links from the browser are only accepted while they can actually be opened.
      void window.api.linksReady(now.phase === 'ready')
      if (now.phase === 'ready') void takeLink()
    })
    const onEvent = (event: AppEvent): void => {
      handlePlayerEvent(event)
      if (event.type === 'open-link') {
        void takeLink()
        return
      }
      if (event.type === 'linked') {
        // The extension handed over a session; the page reload that follows will sign us in.
        toast('Browser connected — signing in…')
        return
      }
      if (event.type !== 'page' || !event.ready) return
      void onPageReady(event.loggedIn)
    }
    window.api.onEvent(onEvent)
    // The page may have finished loading before this listener existed.
    const state = (await window.api.auth('state')) as { ready: boolean; loggedIn: boolean; webVisible: boolean }
    useUI.setState({ webVisible: state.webVisible })
    if (state.ready && useLibrary.getState().phase === 'boot') onEvent({ type: 'page', ready: true, loggedIn: state.loggedIn })
    // a quiet look for a newer version, once things have settled
    setTimeout(() => void checkForUpdate(true), 8000)
    void window.api.linksReady(useLibrary.getState().phase === 'ready')
    void takeLink()
  })()
  return booting
}

// ---------- title bar ----------

function SearchBox(): ReactNode {
  const routeQuery = useUI((s) => (s.route.name === 'search' ? s.route.q : null))
  const [value, setValue] = useState('')
  const [suggestions, setSuggestions] = useState<string[]>([])
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(-1)
  const input = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (routeQuery !== null) setValue(routeQuery)
  }, [routeQuery])

  useEffect(() => {
    const q = value.trim()
    if (!q || !open) {
      setSuggestions([])
      return
    }
    let live = true
    const timer = setTimeout(() => {
      yt.suggest(q)
        .then((list) => live && setSuggestions(list))
        .catch(() => undefined)
    }, 160)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [value, open])

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const typing = (e.target as HTMLElement).closest('input, textarea, select')
      if (e.key === '/' && !typing) {
        e.preventDefault()
        input.current?.focus()
        input.current?.select()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const submit = (q: string): void => {
    const query = q.trim()
    if (!query) return
    // A pasted link from a friend (Spotify, Apple Music, YouTube…) opens instead of searching.
    if (isMusicLink(query)) {
      setValue('')
      setOpen(false)
      setActive(-1)
      input.current?.blur()
      void openSharedLink(query)
      return
    }
    setValue(query)
    setOpen(false)
    setActive(-1)
    navigate({ name: 'search', q: query })
    input.current?.blur()
  }

  return (
    <div className="search">
      <Search size={16} />
      <input
        ref={input}
        value={value}
        placeholder="Search, or paste a Spotify / Apple Music / YouTube link"
        spellCheck={false}
        onChange={(e) => {
          setValue(e.target.value)
          setOpen(true)
          setActive(-1)
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 120)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') submit(active >= 0 ? suggestions[active] : value)
          else if (e.key === 'Escape') input.current?.blur()
          else if (e.key === 'ArrowDown' && suggestions.length) {
            e.preventDefault()
            setActive((active + 1) % suggestions.length)
          } else if (e.key === 'ArrowUp' && suggestions.length) {
            e.preventDefault()
            setActive(active <= 0 ? suggestions.length - 1 : active - 1)
          }
        }}
      />
      {value && (
        <button
          className="icon-btn small"
          aria-label="Clear search"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            setValue('')
            input.current?.focus()
          }}
        >
          <X size={14} />
        </button>
      )}
      {open && suggestions.length > 0 && (
        <div className="suggestions">
          {suggestions.map((s, i) => (
            <button key={s} className={cx('suggestion', i === active && 'active')} onMouseDown={(e) => e.preventDefault()} onClick={() => submit(s)}>
              <Search size={14} /> {s}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

function AccountButton(): ReactNode {
  const account = useLibrary((s) => s.account)
  const spotifyOn = useSpotify((s) => !!s.status?.connected)
  const level = usePlayer((s) => s.level)
  const blend = usePlayer((s) => s.blend)
  const dataItems: MenuItem[] = [
    { label: 'Spotify…', icon: <ArrowLeftRight size={15} />, hint: spotifyOn ? 'connected' : 'links, playlists', onClick: openSpotify },
    { separator: true },
    { label: 'Back up to a file…', icon: <Download size={15} />, onClick: () => void exportBackup() },
    { label: 'Restore from a file…', icon: <Upload size={15} />, onClick: () => void importBackup() },
    { separator: true },
    { label: 'Volume levelling', icon: <AudioLines size={15} />, hint: 'same loudness for every song', checked: level, onClick: () => setLevel(!level) },
    {
      label: 'Between songs',
      icon: <Blend size={15} />,
      hint: blend < 0 ? 'plain' : blend === 0 ? 'gapless' : blend + ' s crossfade',
      children: [
        { label: 'Plain', hint: 'one stops, the next starts', checked: blend < 0, onClick: () => setBlend(-1) },
        { label: 'Gapless', hint: 'no pause between songs', checked: blend === 0, onClick: () => setBlend(0) },
        { separator: true },
        ...[3, 6, 9, 12].map((n) => ({ label: `Crossfade ${n} seconds`, checked: blend === n, onClick: () => setBlend(n) }))
      ]
    },
    { label: 'Check for updates', icon: <Download size={15} />, onClick: () => void checkForUpdate() }
  ]
  const menu = (): MenuItem[] => {
    if (!account?.signedIn) return [{ label: 'Connect your browser', icon: <Link2 size={15} />, onClick: showLink }, { separator: true }, ...dataItems]
    return [
      { label: account.name ?? 'Signed in', heading: true },
      { label: 'Open YouTube Music', icon: <ExternalLink size={15} />, hint: 'settings, account', onClick: () => void window.api.auth('showWeb') },
      { label: 'Refresh library', icon: <RefreshCw size={15} />, onClick: () => void refreshLibrary(true) },
      { separator: true },
      ...dataItems,
      { separator: true },
      {
        label: 'Disconnect',
        icon: <LogOut size={15} />,
        onClick: async () => {
          const ok = await askConfirm({
            title: 'Disconnect your account?',
            body: 'The app forgets your YouTube session. Your folders, tags and smart playlists stay on this computer.',
            confirm: 'Disconnect'
          })
          if (ok) await signOut()
        }
      }
    ]
  }
  return (
    <button className="account" title={account?.name ?? 'Account'} onClick={(e) => openMenuAt(e.currentTarget, menu())}>
      {account?.photo ? <img src={thumb(account.photo, 28)} alt="" referrerPolicy="no-referrer" /> : <User size={16} />}
    </button>
  )
}

function Titlebar(props: { bare?: boolean }): ReactNode {
  const canBack = useUI((s) => s.back.length > 0)
  const canForward = useUI((s) => s.forward.length > 0)
  return (
    <header className="titlebar">
      <div className="brand">
        <span className="logo" />
        Modern Music
      </div>
      {!props.bare && (
        <>
          <div className="arrows">
            <button className="icon-btn" aria-label="Back" disabled={!canBack} onClick={goBack}>
              <ChevronLeft size={20} />
            </button>
            <button className="icon-btn" aria-label="Forward" disabled={!canForward} onClick={goForward}>
              <ChevronRight size={20} />
            </button>
          </div>
          <SearchBox />
          <div className="grow" />
          <AccountButton />
        </>
      )}
    </header>
  )
}

// ---------- screens shown instead of the app ----------

function Gate(props: { children: ReactNode }): ReactNode {
  return (
    <div className="app gate-layout">
      <Titlebar bare />
      <div className="gate">{props.children}</div>
      <Toasts />
    </div>
  )
}

function Connecting(): ReactNode {
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), 20000)
    return () => clearTimeout(timer)
  }, [])
  return (
    <Gate>
      <span className="logo big" />
      <Spinner label="Connecting to YouTube Music…" />
      {slow && (
        <>
          <p className="gate-note">This is taking longer than usual. Check your connection, then try again.</p>
          <button
            className="btn"
            onClick={() => {
              setSlow(false)
              void window.api.auth('reload')
            }}
          >
            Try again
          </button>
        </>
      )}
    </Gate>
  )
}

function LinkScreen(): ReactNode {
  const [info, setInfo] = useState<LinkInfo | null>(null)
  const [copied, setCopied] = useState(false)
  const [pathCopied, setPathCopied] = useState<'chromium' | 'firefox' | null>(null)
  const copyPath = (which: 'chromium' | 'firefox', path: string): void => {
    void navigator.clipboard.writeText(path)
    setPathCopied(which)
    setTimeout(() => setPathCopied(null), 1500)
  }
  useEffect(() => {
    let live = true
    void window.api.link('info').then((i) => live && setInfo(i as LinkInfo))
    return () => {
      live = false
    }
  }, [])
  const code = info?.code ?? '······'
  const port = info?.port ?? 0

  return (
    <div className="app gate-layout">
      <Titlebar bare />
      <div className="gate link-gate">
        <span className="logo big" />
        <h1>Connect your browser to sign in</h1>
        <p className="gate-note">
          Google won’t let you sign in inside a desktop app. Instead, stay signed in to YouTube Music in your normal browser and install the small Modern Music
          Link extension — it hands this app your own session, so your Premium library and ad-free playback work here. Your password never touches this app.
        </p>

        <div className="link-code-card">
          <div className="link-code-label">Your pairing code</div>
          <div className="link-code">{code}</div>
          <button
            className="btn small"
            onClick={() => {
              void navigator.clipboard.writeText(code)
              setCopied(true)
              setTimeout(() => setCopied(false), 1500)
            }}
          >
            {copied ? <Check size={14} /> : <Copy size={14} />} {copied ? 'Copied' : 'Copy'}
          </button>
        </div>

        <ol className="link-steps">
          <li>
            <Puzzle size={16} />
            <div>
              <strong>Load the extension once.</strong> Open <code>chrome://extensions</code> in Chrome, Edge or another Chromium-based browser, turn on{' '}
              <em>Developer mode</em>, choose <em>Load unpacked</em> and pick the <code>extension</code> folder.
              <button className="link-inline" onClick={() => void window.api.link('openFolder')}>
                <ExternalLink size={13} /> Open that folder
              </button>
              {info?.extensionPath && (
                <button className="link-inline" title={info.extensionPath} onClick={() => copyPath('chromium', info.extensionPath)}>
                  {pathCopied === 'chromium' ? <Check size={13} /> : <Copy size={13} />} {pathCopied === 'chromium' ? 'Path copied' : 'Copy its path'}
                </button>
              )}
              <div className="link-alt">
                <strong>Using Firefox?</strong> Open <code>about:debugging#/runtime/this-firefox</code>, choose <em>Load Temporary Add-on…</em> and pick{' '}
                <code>modern-music-link-firefox.xpi</code>.
                <button className="link-inline" onClick={() => void window.api.link('showFirefox')}>
                  <ExternalLink size={13} /> Show that file
                </button>
                {info?.firefoxPath && (
                  <button className="link-inline" title={info.firefoxPath} onClick={() => copyPath('firefox', info.firefoxPath)}>
                    {pathCopied === 'firefox' ? <Check size={13} /> : <Copy size={13} />} {pathCopied === 'firefox' ? 'Path copied' : 'Copy its path'}
                  </button>
                )}
                <div className="link-alt-note">Firefox forgets a temporary add-on when it closes. Load it again if this app ever asks you to connect.</div>
              </div>
            </div>
          </li>
          <li>
            <Globe size={16} />
            <div>
              <strong>Sign in to YouTube Music</strong> in that browser if you aren’t already, at{' '}
              <button className="link-inline" onClick={() => void window.api.openExternal('https://music.youtube.com/')}>
                music.youtube.com
              </button>
              .
            </div>
          </li>
          <li>
            <Link2 size={16} />
            <div>
              <strong>Open the extension</strong> and enter the code above. It connects to this app on <code>127.0.0.1:{port || '····'}</code> and this screen
              moves on by itself.
            </div>
          </li>
        </ol>

        <button className="btn big" onClick={browseSignedOut}>
          Browse without connecting
        </button>
        <p className="gate-fine">Without connecting you can search and play, but with YouTube’s ads and no personal library.</p>
      </div>
      <Toasts />
    </div>
  )
}

function NotPremium(): ReactNode {
  const account = useLibrary((s) => s.account)
  return (
    <Gate>
      <span className="logo big" />
      <h1>This account doesn’t have Premium</h1>
      <p className="gate-note">
        {account?.name ? `“${account.name}” is` : 'You are'} signed in, but YouTube shows it a Premium upgrade offer. This player is built for Premium accounts: it does
        nothing about ads, so YouTube would play them between songs.
      </p>
      <div className="gate-actions">
        <button className="btn primary big" onClick={() => void signOut()}>
          Connect a different account
        </button>
        <button className="btn big" onClick={continueWithoutPremium}>
          Continue anyway
        </button>
      </div>
    </Gate>
  )
}

function WebStrip(): ReactNode {
  return (
    <div className="app gate-layout">
      <Titlebar bare />
      <div className="web-strip">
        <span>You’re looking at YouTube Music itself. Anything you start playing here is reset when you go back.</span>
        <button className="btn primary" onClick={() => void window.api.auth('hideWeb')}>
          Back to Modern Music
        </button>
      </div>
    </div>
  )
}

// ---------- the app ----------

function RouteView(props: { route: Route }): ReactNode {
  const r = props.route
  switch (r.name) {
    case 'home':
      return <HomeView />
    case 'library':
      return <LibraryView />
    case 'recent':
      return <HistoryView />
    case 'dupes':
      return <DuplicatesView />
    case 'repair':
      return <RepairView />
    case 'stats':
      return <StatsView />
    case 'search':
      return <SearchView key={r.q} q={r.q} />
    case 'playlist':
      return <PlaylistView key={r.id} id={r.id} />
    case 'album':
      return <AlbumView key={r.id} id={r.id} />
    case 'artist':
      return <ArtistView key={r.id} id={r.id} />
    case 'smart':
      return <SmartView key={r.id} id={r.id} />
    case 'tag':
      return <TagView key={r.id} id={r.id} />
  }
}

function Ambient(): ReactNode {
  const art = usePlayer((s) => s.queue[s.index]?.track.thumb)
  const url = thumb(art, 120)
  return <div className="ambient" style={url ? { backgroundImage: `url("${url}")` } : undefined} />
}

export function App(): ReactNode {
  const [hydrated, setHydrated] = useState(false)
  const [scroller, setScroller] = useState<HTMLElement | null>(null)
  const phase = useLibrary((s) => s.phase)
  const route = useUI((s) => s.route)
  const queueOpen = useUI((s) => s.queueOpen)
  const webVisible = useUI((s) => s.webVisible)
  const paletteOpen = useUI((s) => s.paletteOpen)
  const visualOpen = useUI((s) => s.visualOpen)
  const modal = useUI((s) => s.modal)

  useEffect(() => {
    void boot().then(() => setHydrated(true))
  }, [])

  useEffect(() => {
    if (scroller) scroller.scrollTop = 0
  }, [route, scroller])

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const target = e.target as HTMLElement
      const typing = !!target.closest('input, textarea, select, [contenteditable]')
      if (e.ctrlKey && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        togglePalette()
        return
      }
      if (e.code === 'Space' && !typing && !target.closest('button')) {
        e.preventDefault()
        toggle()
      } else if (e.ctrlKey && e.key === 'ArrowRight' && !typing) next()
      else if (e.ctrlKey && e.key === 'ArrowLeft' && !typing) prev()
      else if (e.altKey && e.key === 'ArrowLeft') goBack()
      else if (e.altKey && e.key === 'ArrowRight') goForward()
    }
    const onMouse = (e: MouseEvent): void => {
      if (e.button === 3) goBack()
      else if (e.button === 4) goForward()
    }
    window.addEventListener('keydown', onKey)
    window.addEventListener('mouseup', onMouse)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('mouseup', onMouse)
    }
  }, [])

  if (webVisible) return <WebStrip />
  if (!hydrated || phase === 'boot') return <Connecting />
  if (phase === 'needsLink') return <LinkScreen />
  if (phase === 'notPremium') return <NotPremium />

  return (
    <div className={cx('app', queueOpen && 'with-queue')}>
      <Ambient />
      <Titlebar />
      <Sidebar />
      <main className="main">
        <div className="scroll" ref={setScroller}>
          <ScrollContext.Provider value={scroller}>
            <RouteView route={route} />
          </ScrollContext.Provider>
        </div>
      </main>
      {queueOpen && <QueuePanel />}
      <PlayerBar />
      <ContextMenu />
      <Toasts />
      {paletteOpen && <CommandPalette />}
      {visualOpen && <Visualizer />}
      {modal}
    </div>
  )
}
