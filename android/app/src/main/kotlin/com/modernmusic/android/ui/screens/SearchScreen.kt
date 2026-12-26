package com.modernmusic.android.ui.screens

import androidx.compose.foundation.clickable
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
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.Search
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.FilterChip
import androidx.compose.material3.FilterChipDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.dp
import com.modernmusic.android.model.Card
import com.modernmusic.android.model.SearchResults
import com.modernmusic.android.model.Shelf
import com.modernmusic.android.player.PlayerCoordinator
import com.modernmusic.android.player.ShareLookup
import com.modernmusic.android.ui.components.EmptyBox
import com.modernmusic.android.ui.components.LoadingBox
import com.modernmusic.android.ui.components.ShelfRow
import com.modernmusic.android.ui.components.TrackArt
import com.modernmusic.android.ui.components.TrackRow
import com.modernmusic.android.ui.theme.AccentPink
import com.modernmusic.android.ui.theme.AccentSoft
import com.modernmusic.android.ui.theme.LineDark
import com.modernmusic.android.ui.theme.RaisedDark
import com.modernmusic.android.ui.theme.TextMuted
import com.modernmusic.android.ui.theme.TextPrimary
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

private val SEARCH_FILTERS = listOf(
  null to "All",
  "songs" to "Songs",
  "albums" to "Albums",
  "artists" to "Artists",
  "playlists" to "Playlists",
  "videos" to "Videos"
)

@Composable
fun SearchScreen(
  coordinator: PlayerCoordinator,
  onOpenCard: (Card) -> Unit,
  onOpenAlbum: (String) -> Unit,
  onOpenArtist: (String) -> Unit
) {
  val focus = LocalFocusManager.current
  val scope = rememberCoroutineScope()
  val playback by coordinator.playback.collectAsState()
  val likedIds by coordinator.likedIds.collectAsState()
  val playingId = playback.queue.getOrNull(playback.index)?.track?.videoId

  var input by remember { mutableStateOf("") }
  var submittedQuery by remember { mutableStateOf("") }
  var selectedFilter by remember { mutableStateOf<String?>(null) }
  var suggestions by remember { mutableStateOf<List<String>>(emptyList()) }
  var results by remember { mutableStateOf<SearchResults?>(null) }
  var loading by remember { mutableStateOf(false) }
  var error by remember { mutableStateOf<String?>(null) }

  LaunchedEffect(input) {
    val q = input.trim()
    if (q.isBlank() || q == submittedQuery || ShareLookup.isMusicUrl(q)) {
      suggestions = emptyList()
      return@LaunchedEffect
    }
    delay(200)
    suggestions = runCatching { coordinator.yt.suggest(q) }.getOrDefault(emptyList())
  }

  fun runSearch(raw: String, filter: String? = selectedFilter) {
    val q = raw.trim()
    if (q.isBlank()) return
    focus.clearFocus()
    suggestions = emptyList()

    if (ShareLookup.isMusicUrl(q)) {
      scope.launch {
        loading = true
        runCatching {
          val vid = Regex("(?:[?&]v=|youtu\\.be/)([\\w-]{11})").find(q)?.groupValues?.getOrNull(1)
          if (vid != null) {
            val t = coordinator.yt.track(vid)
            if (t != null) coordinator.playNow(listOf(t))
            else coordinator.toast("Could not load YouTube track")
          } else {
            val info = coordinator.yt.shareLookup(q)
            val queryText = listOfNotNull(info.title, info.description?.take(60)).joinToString(" ").trim()
            if (queryText.isNotBlank()) {
              submittedQuery = queryText
              input = queryText
              results = coordinator.yt.search(queryText, null)
            }
          }
        }.onFailure {
          coordinator.toast(it.message ?: "Could not open shared link")
        }
        loading = false
      }
      return
    }

    input = q
    submittedQuery = q
    scope.launch {
      loading = true
      error = null
      runCatching { coordinator.yt.search(q, filter) }
        .onSuccess { results = it }
        .onFailure { error = it.message ?: "Search failed" }
      loading = false
    }
  }

  Column(modifier = Modifier.fillMaxSize()) {
    OutlinedTextField(
      value = input,
      onValueChange = { input = it },
      placeholder = { Text("Search songs, albums, or paste a music link") },
      leadingIcon = { Icon(Icons.Rounded.Search, null, tint = TextMuted) },
      trailingIcon = {
        if (input.isNotBlank()) {
          IconButton(onClick = {
            input = ""
            suggestions = emptyList()
          }) {
            Icon(Icons.Rounded.Close, contentDescription = "Clear", tint = TextMuted)
          }
        }
      },
      singleLine = true,
      keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
      keyboardActions = KeyboardActions(onSearch = { runSearch(input) }),
      shape = RoundedCornerShape(14.dp),
      colors = OutlinedTextFieldDefaults.colors(
        focusedContainerColor = RaisedDark,
        unfocusedContainerColor = RaisedDark,
        focusedBorderColor = AccentPink,
        unfocusedBorderColor = LineDark,
        focusedTextColor = TextPrimary,
        unfocusedTextColor = TextPrimary
      ),
      modifier = Modifier
        .fillMaxWidth()
        .padding(horizontal = 16.dp, vertical = 10.dp)
    )

    if (suggestions.isNotEmpty()) {
      LazyColumn(modifier = Modifier.fillMaxWidth().weight(1f)) {
        items(suggestions) { s ->
          Row(
            modifier = Modifier
              .fillMaxWidth()
              .clickable { runSearch(s) }
              .padding(horizontal = 20.dp, vertical = 12.dp),
            verticalAlignment = Alignment.CenterVertically
          ) {
            Icon(Icons.Rounded.Search, null, tint = TextMuted)
            Spacer(Modifier.width(12.dp))
            Text(s, color = TextPrimary, style = MaterialTheme.typography.bodyLarge)
          }
        }
      }
      return@Column
    }

    if (submittedQuery.isNotBlank()) {
      LazyRow(
        contentPadding = PaddingValues(horizontal = 16.dp, vertical = 4.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp)
      ) {
        items(SEARCH_FILTERS) { (id, label) ->
          val on = selectedFilter == id
          FilterChip(
            selected = on,
            onClick = {
              selectedFilter = id
              runSearch(submittedQuery, id)
            },
            label = { Text(label) },
            colors = FilterChipDefaults.filterChipColors(
              selectedContainerColor = AccentSoft,
              selectedLabelColor = AccentPink,
              containerColor = RaisedDark,
              labelColor = TextPrimary
            )
          )
        }
      }
    }

    LazyColumn(
      modifier = Modifier.weight(1f).fillMaxWidth(),
      contentPadding = PaddingValues(bottom = 110.dp)
    ) {
      if (loading) {
        item { LoadingBox("Searching…") }
      } else if (error != null) {
        item { EmptyBox(error ?: "Search failed") }
      } else if (results == null) {
        item { EmptyBox("Search YouTube Music or paste a Spotify, Apple Music, or YouTube link") }
      } else {
        val data = results!!
        data.top?.let { top ->
          item {
            Surface(
              color = RaisedDark,
              shape = RoundedCornerShape(16.dp),
              modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp, vertical = 8.dp)
                .clip(RoundedCornerShape(16.dp))
                .clickable { onOpenCard(top) }
            ) {
              Row(
                modifier = Modifier.padding(14.dp),
                verticalAlignment = Alignment.CenterVertically
              ) {
                TrackArt(url = top.thumb, size = 76.dp, round = top.kind == "artist", cornerRadius = 10.dp)
                Spacer(Modifier.width(14.dp))
                Column(modifier = Modifier.weight(1f)) {
                  Text("TOP RESULT", style = MaterialTheme.typography.labelSmall, color = AccentPink)
                  Text(top.title, style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.Bold), color = TextPrimary)
                  if (!top.subtitle.isNullOrBlank()) {
                    Text(top.subtitle, style = MaterialTheme.typography.bodySmall, color = TextMuted)
                  }
                }
                Button(
                  onClick = { coordinator.playCard(top, "play") },
                  colors = ButtonDefaults.buttonColors(containerColor = AccentPink, contentColor = Color.White)
                ) {
                  Text("Play")
                }
              }
            }
          }
        }

        if (data.tracks.isNotEmpty()) {
          item {
            Text(
              "Songs",
              style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.Bold),
              color = TextPrimary,
              modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp)
            )
          }
          items(data.tracks, key = { "tr:${it.videoId}" }) { t ->
            TrackRow(
              track = t,
              isPlaying = t.videoId == playingId,
              isLiked = likedIds.contains(t.videoId),
              onClick = { coordinator.playTracks(data.tracks, data.tracks.indexOf(t)) },
              onPlayNext = { coordinator.playNext(listOf(t)) },
              onAddToQueue = { coordinator.addToQueue(listOf(t)) },
              onStartRadio = { coordinator.startRadio(t) },
              onToggleLike = { coordinator.toggleLike(t) },
              onOpenAlbum = onOpenAlbum,
              onOpenArtist = onOpenArtist
            )
          }
        }

        if (data.albums.isNotEmpty()) {
          item {
            ShelfRow(
              shelf = Shelf("Albums", data.albums),
              onOpenCard = onOpenCard,
              onPlayCard = { coordinator.playCard(it, "play") }
            )
          }
        }
        if (data.artists.isNotEmpty()) {
          item {
            ShelfRow(
              shelf = Shelf("Artists", data.artists),
              onOpenCard = onOpenCard,
              onPlayCard = { coordinator.playCard(it, "play") }
            )
          }
        }
        if (data.playlists.isNotEmpty()) {
          item {
            ShelfRow(
              shelf = Shelf("Playlists", data.playlists),
              onOpenCard = onOpenCard,
              onPlayCard = { coordinator.playCard(it, "play") }
            )
          }
        }
        if (data.videos.isNotEmpty()) {
          item {
            Text(
              "Videos",
              style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.Bold),
              color = TextPrimary,
              modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp)
            )
          }
          items(data.videos, key = { "vid:${it.videoId}" }) { t ->
            TrackRow(
              track = t,
              isPlaying = t.videoId == playingId,
              isLiked = likedIds.contains(t.videoId),
              onClick = { coordinator.playTracks(data.videos, data.videos.indexOf(t)) },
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
