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
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.FilterChip
import androidx.compose.material3.FilterChipDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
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
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.modernmusic.android.model.Card
import com.modernmusic.android.model.HomeChip
import com.modernmusic.android.model.HomePage
import com.modernmusic.android.model.Shelf
import com.modernmusic.android.player.PlayerCoordinator
import com.modernmusic.android.ui.components.EmptyBox
import com.modernmusic.android.ui.components.LoadingBox
import com.modernmusic.android.ui.components.ShelfRow
import com.modernmusic.android.ui.theme.AccentPink
import com.modernmusic.android.ui.theme.AccentSoft
import com.modernmusic.android.ui.theme.RaisedDark
import com.modernmusic.android.ui.theme.TextMuted
import com.modernmusic.android.ui.theme.TextPrimary
import kotlinx.coroutines.launch
import java.util.Calendar

@Composable
fun HomeScreen(
  coordinator: PlayerCoordinator,
  onOpenCard: (Card) -> Unit,
  onOpenConnect: () -> Unit
) {
  val account by coordinator.account.collectAsState()
  val playlists by coordinator.playlists.collectAsState()
  val meta by coordinator.meta.collectAsState()
  val engineReady by coordinator.engine.pageState.collectAsState()
  val remoteConn by coordinator.remote.connectionStatus.collectAsState()

  var selectedMood by remember { mutableStateOf<String?>(null) }
  var chips by remember { mutableStateOf<List<HomeChip>>(emptyList()) }
  var homePage by remember { mutableStateOf<HomePage?>(null) }
  var loading by remember { mutableStateOf(false) }
  var error by remember { mutableStateOf<String?>(null) }
  val scope = rememberCoroutineScope()

  fun reload() {
    scope.launch {
      loading = true
      error = null
      runCatching { coordinator.yt.home(selectedMood) }
        .onSuccess { res ->
          homePage = res
          if (res.chips.isNotEmpty()) chips = res.chips
        }
        .onFailure { err ->
          error = err.message ?: "Could not load recommendations"
        }
      loading = false
    }
  }

  LaunchedEffect(account?.name, selectedMood, engineReady.ready, remoteConn) {
    if (engineReady.ready || coordinator.remote.isConnected()) {
      reload()
    }
  }

  val hour = Calendar.getInstance().get(Calendar.HOUR_OF_DAY)
  val greeting = when {
    hour < 5 -> "Late night listening"
    hour < 12 -> "Good morning"
    hour < 18 -> "Good afternoon"
    else -> "Good evening"
  }
  val firstName = account?.name?.split(" ")?.firstOrNull()

  val recentCards = remember(meta, coordinator.prefs.localStats) {
    val stats = (meta?.stats?.takeIf { it.isNotEmpty() } ?: coordinator.prefs.localStats)
    val known = (meta?.known?.takeIf { it.isNotEmpty() } ?: coordinator.prefs.knownTracks)
    stats.entries
      .sortedByDescending { it.value.last }
      .take(12)
      .mapNotNull { known[it.key] }
      .map { t -> Card(kind = "track", id = t.videoId, title = t.title, subtitle = t.artistNames(), thumb = t.thumb, track = t) }
  }

  LazyColumn(
    modifier = Modifier.fillMaxSize(),
    contentPadding = PaddingValues(bottom = 110.dp)
  ) {
    item {
      Row(
        modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 10.dp),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically
      ) {
        Column(modifier = Modifier.weight(1f)) {
          Text(
            text = if (!firstName.isNullOrBlank()) "$greeting, $firstName" else greeting,
            style = MaterialTheme.typography.headlineSmall.copy(fontWeight = FontWeight.Bold),
            color = TextPrimary
          )
          if (account?.signedIn != true && !coordinator.remote.isConnected()) {
            Text(
              text = "Browsing as guest — sign in or connect to desktop in Remote",
              style = MaterialTheme.typography.bodySmall,
              color = TextMuted
            )
          }
        }
        IconButton(onClick = { reload() }) {
          Icon(Icons.Rounded.Refresh, contentDescription = "Refresh", tint = TextMuted)
        }
      }
    }

    if (account?.signedIn != true && !coordinator.remote.isConnected()) {
      item {
        Row(
          modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp),
          horizontalArrangement = Arrangement.spacedBy(8.dp)
        ) {
          Button(
            onClick = onOpenConnect,
            colors = ButtonDefaults.buttonColors(containerColor = AccentPink)
          ) {
            Text("Connect Desktop / Sign In")
          }
        }
      }
    }

    if (chips.isNotEmpty()) {
      item {
        LazyRow(
          contentPadding = PaddingValues(horizontal = 16.dp, vertical = 6.dp),
          horizontalArrangement = Arrangement.spacedBy(8.dp)
        ) {
          items(chips, key = { it.title }) { chip ->
            val selected = selectedMood == chip.params
            FilterChip(
              selected = selected,
              onClick = { selectedMood = if (selected) null else chip.params },
              label = { Text(chip.title) },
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
    }

    if (selectedMood == null && recentCards.isNotEmpty()) {
      item {
        ShelfRow(
          shelf = Shelf(title = "Jump back in", items = recentCards),
          onOpenCard = onOpenCard,
          onPlayCard = { coordinator.playCard(it, "play") }
        )
      }
    }

    if (selectedMood == null && playlists.isNotEmpty()) {
      val hidden = meta?.hidden?.toSet().orEmpty()
      val visible = playlists.filterNot { hidden.contains(it.id) }.take(14)
      if (visible.isNotEmpty()) {
        item {
          ShelfRow(
            shelf = Shelf(
              title = "Your playlists",
              items = visible.map { p -> Card(kind = "playlist", id = p.id, title = if (p.id == "LM") "Liked Music" else p.title, subtitle = p.subtitle, thumb = p.thumb) }
            ),
            onOpenCard = onOpenCard,
            onPlayCard = { coordinator.playCard(it, "play") }
          )
        }
      }
    }

    if (loading && homePage == null) {
      item { LoadingBox("Loading YouTube Music…") }
    } else if (error != null && homePage == null) {
      item {
        Column(modifier = Modifier.fillMaxWidth().padding(20.dp), horizontalAlignment = Alignment.CenterHorizontally) {
          EmptyBox(error ?: "Could not load home")
          Spacer(Modifier.height(8.dp))
          Button(onClick = { reload() }) { Text("Try again") }
        }
      }
    }

    homePage?.let { page ->
      items(page.shelves, key = { it.title }) { shelf ->
        ShelfRow(
          shelf = shelf,
          onOpenCard = onOpenCard,
          onPlayCard = { coordinator.playCard(it, "play") }
        )
      }
    }
  }
}
