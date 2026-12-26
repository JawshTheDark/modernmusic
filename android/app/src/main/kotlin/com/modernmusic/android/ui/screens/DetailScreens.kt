package com.modernmusic.android.ui.screens

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.automirrored.rounded.QueueMusic
import androidx.compose.material.icons.rounded.PlayArrow
import androidx.compose.material.icons.rounded.Radio
import androidx.compose.material.icons.rounded.Shuffle
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.modernmusic.android.model.AlbumDetail
import com.modernmusic.android.model.ArtistDetail
import com.modernmusic.android.model.Card
import com.modernmusic.android.model.PlaylistDetail
import com.modernmusic.android.model.Track
import com.modernmusic.android.player.PlayerCoordinator
import com.modernmusic.android.player.SmartEvaluator
import com.modernmusic.android.ui.components.EmptyBox
import com.modernmusic.android.ui.components.LoadingBox
import com.modernmusic.android.ui.components.ShelfRow
import com.modernmusic.android.ui.components.TrackArt
import com.modernmusic.android.ui.components.TrackRow
import com.modernmusic.android.ui.theme.AccentPink
import com.modernmusic.android.ui.theme.TextMuted
import com.modernmusic.android.ui.theme.TextPrimary

@Composable
fun PlaylistDetailScreen(
  id: String,
  coordinator: PlayerCoordinator,
  onBack: () -> Unit,
  onOpenAlbum: (String) -> Unit,
  onOpenArtist: (String) -> Unit
) {
  var detail by remember(id) { mutableStateOf<PlaylistDetail?>(null) }
  var loading by remember(id) { mutableStateOf(true) }
  var error by remember(id) { mutableStateOf<String?>(null) }

  LaunchedEffect(id) {
    loading = true
    error = null
    runCatching { coordinator.loadAndCachePlaylist(id) }
      .onSuccess { detail = it }
      .onFailure { error = it.message ?: "Could not load playlist" }
    loading = false
  }

  CollectionScaffold(
    title = detail?.title?.ifBlank { if (id == "LM") "Liked Music" else "Playlist" } ?: if (id == "LM") "Liked Music" else "Playlist",
    subtitle = detail?.let { listOfNotNull(it.author, "${it.tracks.size} songs").joinToString(" • ") },
    artUrl = detail?.thumb,
    tracks = detail?.tracks.orEmpty(),
    loading = loading && detail == null,
    error = error,
    coordinator = coordinator,
    onBack = onBack,
    onOpenAlbum = onOpenAlbum,
    onOpenArtist = onOpenArtist
  )
}

@Composable
fun AlbumDetailScreen(
  id: String,
  coordinator: PlayerCoordinator,
  onBack: () -> Unit,
  onOpenAlbum: (String) -> Unit,
  onOpenArtist: (String) -> Unit
) {
  var album by remember(id) { mutableStateOf<AlbumDetail?>(null) }
  var loading by remember(id) { mutableStateOf(true) }
  var error by remember(id) { mutableStateOf<String?>(null) }

  LaunchedEffect(id) {
    loading = true
    error = null
    runCatching { coordinator.yt.album(id) }
      .onSuccess { album = it }
      .onFailure { error = it.message ?: "Could not load album" }
    loading = false
  }

  CollectionScaffold(
    title = album?.title ?: "Album",
    subtitle = album?.let { a -> listOfNotNull(a.artists.joinToString(", ") { it.name }.ifBlank { null }, a.year, a.info).joinToString(" • ") },
    artUrl = album?.thumb,
    tracks = album?.tracks.orEmpty(),
    numbered = true,
    loading = loading && album == null,
    error = error,
    coordinator = coordinator,
    onBack = onBack,
    onOpenAlbum = onOpenAlbum,
    onOpenArtist = onOpenArtist
  )
}

@Composable
fun ArtistDetailScreen(
  id: String,
  coordinator: PlayerCoordinator,
  onBack: () -> Unit,
  onOpenCard: (Card) -> Unit,
  onOpenAlbum: (String) -> Unit,
  onOpenArtist: (String) -> Unit
) {
  var artist by remember(id) { mutableStateOf<ArtistDetail?>(null) }
  var loading by remember(id) { mutableStateOf(true) }
  var error by remember(id) { mutableStateOf<String?>(null) }
  val playback by coordinator.playback.collectAsState()
  val likedIds by coordinator.likedIds.collectAsState()
  val playingId = playback.queue.getOrNull(playback.index)?.track?.videoId

  LaunchedEffect(id) {
    loading = true
    error = null
    runCatching { coordinator.yt.artist(id) }
      .onSuccess { artist = it }
      .onFailure { error = it.message ?: "Could not load artist" }
    loading = false
  }

  Column(modifier = Modifier.fillMaxSize()) {
    Row(modifier = Modifier.fillMaxWidth().padding(8.dp), verticalAlignment = Alignment.CenterVertically) {
      IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Rounded.ArrowBack, contentDescription = "Back", tint = TextPrimary) }
      Text(artist?.name ?: "Artist", style = MaterialTheme.typography.titleMedium, color = TextPrimary, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }

    when {
      loading && artist == null -> LoadingBox("Loading artist…")
      error != null && artist == null -> EmptyBox(error ?: "Failed to load artist")
      artist != null -> {
        val a = artist!!
        LazyColumn(modifier = Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 110.dp)) {
          item {
            Row(modifier = Modifier.fillMaxWidth().padding(16.dp), verticalAlignment = Alignment.CenterVertically) {
              TrackArt(url = a.thumb, size = 104.dp, round = true)
              Spacer(Modifier.width(16.dp))
              Column(modifier = Modifier.weight(1f)) {
                Text(a.name, style = MaterialTheme.typography.headlineSmall.copy(fontWeight = FontWeight.Bold), color = TextPrimary)
                a.audience?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = TextMuted) }
                Spacer(Modifier.height(10.dp))
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                  Button(
                    onClick = { coordinator.playTracks(a.topSongs) },
                    enabled = a.topSongs.isNotEmpty(),
                    colors = ButtonDefaults.buttonColors(containerColor = AccentPink, contentColor = Color.White)
                  ) {
                    Icon(Icons.Rounded.PlayArrow, null)
                    Text("Play")
                  }
                  a.topSongs.firstOrNull()?.let { first ->
                    OutlinedButton(onClick = { coordinator.startRadio(first) }) {
                      Icon(Icons.Rounded.Radio, null)
                      Text("Radio")
                    }
                  }
                }
              }
            }
          }

          if (a.topSongs.isNotEmpty()) {
            item {
              Text("Top songs", style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.Bold), color = TextPrimary, modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp))
            }
            itemsIndexed(a.topSongs, key = { idx, t -> "${t.videoId}:$idx" }) { idx, t ->
              TrackRow(
                track = t,
                isPlaying = t.videoId == playingId,
                isLiked = likedIds.contains(t.videoId),
                onClick = { coordinator.playTracks(a.topSongs, idx) },
                onPlayNext = { coordinator.playNext(listOf(t)) },
                onAddToQueue = { coordinator.addToQueue(listOf(t)) },
                onStartRadio = { coordinator.startRadio(t) },
                onToggleLike = { coordinator.toggleLike(t) },
                onOpenAlbum = onOpenAlbum,
                onOpenArtist = onOpenArtist
              )
            }
          }

          a.shelves.forEach { shelf ->
            item {
              ShelfRow(
                shelf = shelf,
                onOpenCard = onOpenCard,
                onPlayCard = { coordinator.playCard(it, "play") }
              )
            }
          }
        }
      }
    }
  }
}

@Composable
fun SmartPlaylistDetailScreen(
  id: String,
  coordinator: PlayerCoordinator,
  onBack: () -> Unit,
  onOpenAlbum: (String) -> Unit,
  onOpenArtist: (String) -> Unit
) {
  val meta by coordinator.meta.collectAsState()
  val lib by coordinator.remote.desktopLibrary.collectAsState()
  val smart = meta?.smart?.find { it.id == id }
  val tracks = remember(smart, meta, lib) {
    if (smart != null) SmartEvaluator.evaluate(smart, lib, meta) else emptyList()
  }
  CollectionScaffold(
    title = smart?.name ?: "Smart playlist",
    subtitle = "${tracks.size} songs • Synced from desktop",
    artUrl = tracks.firstOrNull()?.thumb,
    tracks = tracks,
    loading = false,
    error = if (smart == null) "Smart playlist not found" else null,
    coordinator = coordinator,
    onBack = onBack,
    onOpenAlbum = onOpenAlbum,
    onOpenArtist = onOpenArtist
  )
}

@Composable
fun TagDetailScreen(
  id: String,
  coordinator: PlayerCoordinator,
  onBack: () -> Unit,
  onOpenAlbum: (String) -> Unit,
  onOpenArtist: (String) -> Unit
) {
  val meta by coordinator.meta.collectAsState()
  val details by coordinator.playlistDetails.collectAsState()
  val tag = meta?.tags?.find { it.id == id }
  val tracks = remember(tag, meta, details) {
    val trackTags = meta?.trackTags.orEmpty()
    val byId = linkedMapOf<String, Track>()
    details.values.flatMap { it.tracks }.forEach { byId.putIfAbsent(it.videoId, it) }
    meta?.known?.values?.forEach { byId.putIfAbsent(it.videoId, it) }
    byId.values.filter { trackTags[it.videoId]?.contains(id) == true }.sortedBy { it.title.lowercase() }
  }
  CollectionScaffold(
    title = tag?.name ?: "Tag",
    subtitle = "${tracks.size} songs",
    artUrl = tracks.firstOrNull()?.thumb,
    tracks = tracks,
    loading = false,
    error = if (tag == null) "Tag not found" else null,
    coordinator = coordinator,
    onBack = onBack,
    onOpenAlbum = onOpenAlbum,
    onOpenArtist = onOpenArtist
  )
}

@Composable
fun RecentTracksScreen(
  coordinator: PlayerCoordinator,
  onBack: () -> Unit,
  onOpenAlbum: (String) -> Unit,
  onOpenArtist: (String) -> Unit
) {
  val meta by coordinator.meta.collectAsState()
  val tracks = remember(meta, coordinator.prefs.localStats) {
    val stats = meta?.stats?.takeIf { it.isNotEmpty() } ?: coordinator.prefs.localStats
    val known = meta?.known?.takeIf { it.isNotEmpty() } ?: coordinator.prefs.knownTracks
    stats.entries.sortedByDescending { it.value.last }.take(200).mapNotNull { known[it.key] }
  }
  CollectionScaffold(
    title = "Recently played",
    subtitle = "${tracks.size} songs",
    artUrl = tracks.firstOrNull()?.thumb,
    tracks = tracks,
    loading = false,
    error = null,
    coordinator = coordinator,
    onBack = onBack,
    onOpenAlbum = onOpenAlbum,
    onOpenArtist = onOpenArtist
  )
}

@Composable
private fun CollectionScaffold(
  title: String,
  subtitle: String?,
  artUrl: String?,
  tracks: List<Track>,
  numbered: Boolean = false,
  loading: Boolean,
  error: String?,
  coordinator: PlayerCoordinator,
  onBack: () -> Unit,
  onOpenAlbum: (String) -> Unit,
  onOpenArtist: (String) -> Unit
) {
  val playback by coordinator.playback.collectAsState()
  val likedIds by coordinator.likedIds.collectAsState()
  val playingId = playback.queue.getOrNull(playback.index)?.track?.videoId

  Column(modifier = Modifier.fillMaxSize()) {
    Row(modifier = Modifier.fillMaxWidth().padding(8.dp), verticalAlignment = Alignment.CenterVertically) {
      IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Rounded.ArrowBack, contentDescription = "Back", tint = TextPrimary) }
      Text(title, style = MaterialTheme.typography.titleMedium, color = TextPrimary, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }

    when {
      loading -> LoadingBox("Loading…")
      error != null && tracks.isEmpty() -> EmptyBox(error)
      else -> {
        LazyColumn(modifier = Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 110.dp)) {
          item {
            Column(modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp)) {
              Row(verticalAlignment = Alignment.CenterVertically) {
                TrackArt(url = artUrl, size = 104.dp, cornerRadius = 14.dp)
                Spacer(Modifier.width(16.dp))
                Column(modifier = Modifier.weight(1f)) {
                  Text(title, style = MaterialTheme.typography.titleLarge.copy(fontWeight = FontWeight.Bold), color = TextPrimary, maxLines = 2, overflow = TextOverflow.Ellipsis)
                  if (!subtitle.isNullOrBlank()) {
                    Spacer(Modifier.height(4.dp))
                    Text(subtitle, style = MaterialTheme.typography.bodySmall, color = TextMuted)
                  }
                }
              }
              Spacer(Modifier.height(14.dp))
              Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                Button(
                  onClick = { coordinator.playTracks(tracks) },
                  enabled = tracks.isNotEmpty(),
                  colors = ButtonDefaults.buttonColors(containerColor = AccentPink, contentColor = Color.White)
                ) {
                  Icon(Icons.Rounded.PlayArrow, null)
                  Spacer(Modifier.width(4.dp))
                  Text("Play")
                }
                OutlinedButton(
                  onClick = { coordinator.playTracks(tracks, 0, shuffle = true) },
                  enabled = tracks.isNotEmpty()
                ) {
                  Icon(Icons.Rounded.Shuffle, null)
                  Spacer(Modifier.width(4.dp))
                  Text("Shuffle")
                }
                OutlinedButton(
                  onClick = { coordinator.addToQueue(tracks) },
                  enabled = tracks.isNotEmpty()
                ) {
                  Icon(Icons.AutoMirrored.Rounded.QueueMusic, null)
                }
              }
              Spacer(Modifier.height(8.dp))
            }
          }

          if (tracks.isEmpty()) {
            item { EmptyBox("No songs here yet") }
          } else {
            itemsIndexed(tracks, key = { idx, t -> "${t.videoId}:${t.setVideoId ?: idx}" }) { idx, t ->
              TrackRow(
                track = t,
                isPlaying = t.videoId == playingId,
                isLiked = likedIds.contains(t.videoId),
                indexNumber = if (numbered) idx + 1 else null,
                onClick = { coordinator.playTracks(tracks, idx) },
                onPlayNext = { coordinator.playNext(listOf(t)) },
                onAddToQueue = { coordinator.addToQueue(listOf(t)) },
                onStartRadio = { coordinator.startRadio(t) },
                onToggleLike = { coordinator.toggleLike(t) },
                onOpenAlbum = onOpenAlbum,
                onOpenArtist = onOpenArtist
              )
            }
          }
        }
      }
    }
  }
}
