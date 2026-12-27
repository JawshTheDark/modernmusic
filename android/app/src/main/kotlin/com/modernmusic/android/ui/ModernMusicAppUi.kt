package com.modernmusic.android.ui

import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.VolumeOff
import androidx.compose.material.icons.automirrored.rounded.VolumeUp
import androidx.compose.material.icons.rounded.BluetoothAudio
import androidx.compose.material.icons.rounded.Devices
import androidx.compose.material.icons.rounded.Home
import androidx.compose.material.icons.rounded.Laptop
import androidx.compose.material.icons.rounded.LibraryMusic
import androidx.compose.material.icons.rounded.PlayArrow
import androidx.compose.material.icons.rounded.Search
import androidx.compose.material.icons.rounded.Smartphone
import androidx.compose.material3.Icon
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.NavigationBarItemDefaults
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.modernmusic.android.model.Card
import com.modernmusic.android.model.OutputMode
import com.modernmusic.android.model.RemoteConnectionStatus
import com.modernmusic.android.player.PlayerCoordinator
import com.modernmusic.android.remote.QrPairInfo
import com.modernmusic.android.ui.screens.AlbumDetailScreen
import com.modernmusic.android.ui.screens.ArtistDetailScreen
import com.modernmusic.android.ui.screens.ConnectScreen
import com.modernmusic.android.ui.screens.HomeScreen
import com.modernmusic.android.ui.screens.LibraryScreen
import com.modernmusic.android.ui.screens.MiniPlayerBar
import com.modernmusic.android.ui.screens.NowPlayingSheet
import com.modernmusic.android.ui.screens.PlaylistDetailScreen
import com.modernmusic.android.ui.screens.RecentTracksScreen
import com.modernmusic.android.ui.screens.SearchScreen
import com.modernmusic.android.ui.screens.SmartPlaylistDetailScreen
import com.modernmusic.android.ui.screens.SongListScreen
import com.modernmusic.android.ui.screens.TagDetailScreen
import com.modernmusic.android.ui.theme.AccentOrange
import com.modernmusic.android.ui.theme.AccentPink
import com.modernmusic.android.ui.theme.AccentSoft
import com.modernmusic.android.ui.theme.BgDark
import com.modernmusic.android.ui.theme.PanelDark
import com.modernmusic.android.ui.theme.RaisedDark
import com.modernmusic.android.ui.theme.TextMuted
import com.modernmusic.android.ui.theme.TextPrimary
import kotlinx.coroutines.delay

sealed class DetailRoute {
  data class Playlist(val id: String) : DetailRoute()
  data class Album(val id: String) : DetailRoute()
  data class Artist(val id: String) : DetailRoute()
  data class Smart(val id: String) : DetailRoute()
  data class Tag(val id: String) : DetailRoute()
  data object Songs : DetailRoute()
  data object Recent : DetailRoute()
}

@Composable
fun ModernMusicRoot(
  coordinator: PlayerCoordinator,
  pendingQr: QrPairInfo?,
  onConsumePendingQr: () -> Unit
) {
  var tab by remember { mutableIntStateOf(0) } // 0=Home, 1=Search, 2=Library, 3=Devices
  val stack = remember { mutableStateListOf<DetailRoute>() }
  var nowPlayingExpanded by remember { mutableStateOf(false) }
  var volumeHud by remember { mutableStateOf<Pair<Int, Boolean>?>(null) }
  val snackbars = remember { SnackbarHostState() }

  val outputMode by coordinator.outputMode.collectAsState()
  val connStatus by coordinator.remote.connectionStatus.collectAsState()
  val desktop by coordinator.remote.connectedDesktop.collectAsState()

  LaunchedEffect(pendingQr) {
    if (pendingQr != null) {
      stack.clear()
      tab = 3
    }
  }

  LaunchedEffect(Unit) {
    coordinator.toasts.collect { msg ->
      snackbars.showSnackbar(msg)
    }
  }

  LaunchedEffect(Unit) {
    coordinator.remoteVolumeHud.collect { hud ->
      volumeHud = hud
    }
  }

  LaunchedEffect(volumeHud) {
    if (volumeHud != null) {
      delay(1400L)
      volumeHud = null
    }
  }

  fun openCard(card: Card) {
    when (card.kind) {
      "album" -> stack.add(DetailRoute.Album(card.id))
      "artist" -> stack.add(DetailRoute.Artist(card.id))
      "playlist" -> stack.add(DetailRoute.Playlist(card.id))
      else -> coordinator.playCard(card, "play")
    }
  }

  fun popBack() {
    if (stack.isNotEmpty()) stack.removeAt(stack.lastIndex)
  }

  BackHandler(enabled = !nowPlayingExpanded && stack.isNotEmpty()) {
    popBack()
  }

  Box(modifier = Modifier.fillMaxSize()) {
  Scaffold(
    containerColor = BgDark,
    snackbarHost = { SnackbarHost(hostState = snackbars) },
    topBar = {
      Surface(color = BgDark, modifier = Modifier.statusBarsPadding()) {
        Row(
          modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 10.dp),
          horizontalArrangement = Arrangement.SpaceBetween,
          verticalAlignment = Alignment.CenterVertically
        ) {
          Row(verticalAlignment = Alignment.CenterVertically) {
            Box(
              modifier = Modifier
                .size(28.dp)
                .clip(RoundedCornerShape(8.dp))
                .background(Brush.linearGradient(listOf(AccentPink, AccentOrange))),
              contentAlignment = Alignment.Center
            ) {
              Icon(Icons.Rounded.PlayArrow, null, tint = Color.White, modifier = Modifier.size(18.dp))
            }
            Spacer(Modifier.width(9.dp))
            Text(
              "Modern Music",
              style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.Bold),
              color = TextPrimary
            )
          }

          val isRemote = outputMode == OutputMode.DESKTOP && connStatus == RemoteConnectionStatus.CONNECTED
          Surface(
            onClick = {
              stack.clear()
              tab = 3
            },
            shape = RoundedCornerShape(999.dp),
            color = if (isRemote || connStatus == RemoteConnectionStatus.CONNECTED) AccentSoft else RaisedDark
          ) {
            Row(
              modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
              verticalAlignment = Alignment.CenterVertically,
              horizontalArrangement = Arrangement.spacedBy(5.dp)
            ) {
              Icon(
                imageVector = if (isRemote) Icons.Rounded.Laptop else Icons.Rounded.Smartphone,
                contentDescription = null,
                tint = if (isRemote || connStatus == RemoteConnectionStatus.CONNECTED) AccentPink else TextMuted,
                modifier = Modifier.size(15.dp)
              )
              Text(
                text = when {
                  isRemote -> "Remote: ${desktop?.serverName ?: "PC"}"
                  connStatus == RemoteConnectionStatus.CONNECTED -> "On Phone (${desktop?.serverName ?: "PC"} linked)"
                  connStatus == RemoteConnectionStatus.RECONNECTING -> "Reconnecting…"
                  else -> "Connect PC"
                },
                style = MaterialTheme.typography.labelMedium,
                color = if (isRemote || connStatus == RemoteConnectionStatus.CONNECTED) AccentPink else TextMuted
              )
            }
          }
        }
      }
    },
    bottomBar = {
      Column(modifier = Modifier.fillMaxWidth().background(BgDark).navigationBarsPadding()) {
        MiniPlayerBar(
          coordinator = coordinator,
          onExpand = { nowPlayingExpanded = true }
        )
        NavigationBar(containerColor = PanelDark) {
          val navColors = NavigationBarItemDefaults.colors(
            selectedIconColor = AccentPink,
            selectedTextColor = AccentPink,
            indicatorColor = AccentSoft,
            unselectedIconColor = TextMuted,
            unselectedTextColor = TextMuted
          )
          NavigationBarItem(
            selected = tab == 0 && stack.isEmpty(),
            onClick = { stack.clear(); tab = 0 },
            icon = { Icon(Icons.Rounded.Home, null) },
            label = { Text("Home") },
            colors = navColors
          )
          NavigationBarItem(
            selected = tab == 1 && stack.isEmpty(),
            onClick = { stack.clear(); tab = 1 },
            icon = { Icon(Icons.Rounded.Search, null) },
            label = { Text("Search") },
            colors = navColors
          )
          NavigationBarItem(
            selected = tab == 2 && stack.isEmpty(),
            onClick = { stack.clear(); tab = 2 },
            icon = { Icon(Icons.Rounded.LibraryMusic, null) },
            label = { Text("Library") },
            colors = navColors
          )
          NavigationBarItem(
            selected = tab == 3 && stack.isEmpty(),
            onClick = { stack.clear(); tab = 3 },
            icon = { Icon(Icons.Rounded.Devices, null) },
            label = { Text("Remote") },
            colors = navColors
          )
        }
      }
    }
  ) { innerPadding ->
    Box(modifier = Modifier.fillMaxSize().padding(innerPadding)) {
      val currentRoute = stack.lastOrNull()
      if (currentRoute != null) {
        when (currentRoute) {
          is DetailRoute.Playlist -> PlaylistDetailScreen(
            id = currentRoute.id,
            coordinator = coordinator,
            onBack = ::popBack,
            onOpenAlbum = { stack.add(DetailRoute.Album(it)) },
            onOpenArtist = { stack.add(DetailRoute.Artist(it)) }
          )
          is DetailRoute.Album -> AlbumDetailScreen(
            id = currentRoute.id,
            coordinator = coordinator,
            onBack = ::popBack,
            onOpenAlbum = { stack.add(DetailRoute.Album(it)) },
            onOpenArtist = { stack.add(DetailRoute.Artist(it)) }
          )
          is DetailRoute.Artist -> ArtistDetailScreen(
            id = currentRoute.id,
            coordinator = coordinator,
            onBack = ::popBack,
            onOpenCard = ::openCard,
            onOpenAlbum = { stack.add(DetailRoute.Album(it)) },
            onOpenArtist = { stack.add(DetailRoute.Artist(it)) }
          )
          is DetailRoute.Smart -> SmartPlaylistDetailScreen(
            id = currentRoute.id,
            coordinator = coordinator,
            onBack = ::popBack,
            onOpenAlbum = { stack.add(DetailRoute.Album(it)) },
            onOpenArtist = { stack.add(DetailRoute.Artist(it)) }
          )
          is DetailRoute.Tag -> TagDetailScreen(
            id = currentRoute.id,
            coordinator = coordinator,
            onBack = ::popBack,
            onOpenAlbum = { stack.add(DetailRoute.Album(it)) },
            onOpenArtist = { stack.add(DetailRoute.Artist(it)) }
          )
          is DetailRoute.Recent -> RecentTracksScreen(
            coordinator = coordinator,
            onBack = ::popBack,
            onOpenAlbum = { stack.add(DetailRoute.Album(it)) },
            onOpenArtist = { stack.add(DetailRoute.Artist(it)) }
          )
          is DetailRoute.Songs -> SongListScreen(
            coordinator = coordinator,
            onBack = ::popBack,
            onOpenAlbum = { stack.add(DetailRoute.Album(it)) },
            onOpenArtist = { stack.add(DetailRoute.Artist(it)) }
          )
        }
      } else {
        when (tab) {
          0 -> HomeScreen(
            coordinator = coordinator,
            onOpenCard = ::openCard,
            onOpenConnect = { tab = 3 }
          )
          1 -> SearchScreen(
            coordinator = coordinator,
            onOpenCard = ::openCard,
            onOpenAlbum = { stack.add(DetailRoute.Album(it)) },
            onOpenArtist = { stack.add(DetailRoute.Artist(it)) }
          )
          2 -> LibraryScreen(
            coordinator = coordinator,
            onOpenPlaylist = { stack.add(DetailRoute.Playlist(it)) },
            onOpenSongs = { stack.add(DetailRoute.Songs) },
            onOpenSmart = { stack.add(DetailRoute.Smart(it)) },
            onOpenTag = { stack.add(DetailRoute.Tag(it)) },
            onOpenRecent = { stack.add(DetailRoute.Recent) }
          )
          3 -> ConnectScreen(
            coordinator = coordinator,
            pendingQr = pendingQr,
            onConsumePendingQr = onConsumePendingQr
          )
        }
      }
    }
  }

  AnimatedVisibility(
    visible = nowPlayingExpanded,
    enter = slideInVertically { it },
    exit = slideOutVertically { it }
  ) {
    NowPlayingSheet(
      coordinator = coordinator,
      onOpenConnect = {
        nowPlayingExpanded = false
        stack.clear()
        tab = 3
      },
      onOpenAlbum = { albumId ->
        nowPlayingExpanded = false
        stack.add(DetailRoute.Album(albumId))
      },
      onOpenArtist = { artistId ->
        nowPlayingExpanded = false
        stack.add(DetailRoute.Artist(artistId))
      },
      onDismiss = { nowPlayingExpanded = false }
    )
  }

  val btPromptOverlay by coordinator.bluetoothPrompt.collectAsState()

  AnimatedVisibility(
    visible = btPromptOverlay != null,
    enter = fadeIn() + slideInVertically { -it },
    exit = fadeOut() + slideOutVertically { -it },
    modifier = Modifier.align(Alignment.TopCenter).statusBarsPadding().padding(top = 56.dp, start = 16.dp, end = 16.dp)
  ) {
    btPromptOverlay?.let { devName ->
      Surface(
        color = RaisedDark.copy(alpha = 0.97f),
        shape = RoundedCornerShape(16.dp),
        tonalElevation = 8.dp
      ) {
        Row(
          modifier = Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 8.dp),
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.spacedBy(8.dp)
        ) {
          Icon(Icons.Rounded.BluetoothAudio, null, tint = AccentPink, modifier = Modifier.size(20.dp))
          Column(modifier = Modifier.weight(1f)) {
            Text("$devName connected", style = MaterialTheme.typography.labelLarge.copy(fontWeight = FontWeight.SemiBold), color = TextPrimary, maxLines = 1)
            Text("Switch desktop playback to phone?", style = MaterialTheme.typography.bodySmall, color = TextMuted)
          }
          TextButton(onClick = { coordinator.acceptBluetoothPrompt() }) {
            Text("Switch", color = AccentPink)
          }
          TextButton(onClick = { coordinator.dismissBluetoothPrompt() }) {
            Text("Stay", color = TextMuted)
          }
        }
      }
    }
  }

  AnimatedVisibility(
    visible = volumeHud != null,
    enter = fadeIn(),
    exit = fadeOut(),
    modifier = Modifier.align(Alignment.TopCenter).statusBarsPadding().padding(top = 58.dp)
  ) {
    volumeHud?.let { (vol, isMuted) ->
      Surface(
        color = RaisedDark.copy(alpha = 0.96f),
        shape = RoundedCornerShape(999.dp),
        tonalElevation = 8.dp
      ) {
        Row(
          modifier = Modifier.padding(horizontal = 16.dp, vertical = 10.dp),
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.spacedBy(10.dp)
        ) {
          Icon(
            imageVector = if (isMuted || vol == 0) Icons.AutoMirrored.Rounded.VolumeOff else Icons.AutoMirrored.Rounded.VolumeUp,
            contentDescription = null,
            tint = AccentPink,
            modifier = Modifier.size(18.dp)
          )
          Text(
            text = "${desktop?.serverName ?: "Desktop"}: ${if (isMuted) "Muted" else "$vol%"}",
            style = MaterialTheme.typography.labelLarge.copy(fontWeight = FontWeight.SemiBold),
            color = TextPrimary
          )
          LinearProgressIndicator(
            progress = { if (isMuted) 0f else (vol / 100f).coerceIn(0f, 1f) },
            color = AccentPink,
            trackColor = BgDark,
            modifier = Modifier.width(72.dp).clip(RoundedCornerShape(999.dp))
          )
        }
      }
    }
  }
  }
}
