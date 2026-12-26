package com.modernmusic.android.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.AutoAwesome
import androidx.compose.material.icons.rounded.ChevronRight
import androidx.compose.material.icons.rounded.ExpandMore
import androidx.compose.material.icons.rounded.Favorite
import androidx.compose.material.icons.rounded.Folder
import androidx.compose.material.icons.rounded.History
import androidx.compose.material.icons.rounded.QueueMusic
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.modernmusic.android.model.PlaylistSummary
import com.modernmusic.android.model.SmartPlaylist
import com.modernmusic.android.player.PlayerCoordinator
import com.modernmusic.android.ui.components.EmptyBox
import com.modernmusic.android.ui.components.TrackArt
import com.modernmusic.android.ui.theme.AccentOrange
import com.modernmusic.android.ui.theme.AccentPink
import com.modernmusic.android.ui.theme.RaisedDark
import com.modernmusic.android.ui.theme.TextMuted
import com.modernmusic.android.ui.theme.TextPrimary
import kotlinx.coroutines.launch

@Composable
fun LibraryScreen(
  coordinator: PlayerCoordinator,
  onOpenPlaylist: (String) -> Unit,
  onOpenSongs: () -> Unit,
  onOpenSmart: (String) -> Unit,
  onOpenTag: (String) -> Unit,
  onOpenRecent: () -> Unit
) {
  val playlists by coordinator.playlists.collectAsState()
  val meta by coordinator.meta.collectAsState()
  val scope = rememberCoroutineScope()

  val hidden = remember(meta) { meta?.hidden?.toSet().orEmpty() }
  val visiblePlaylists = remember(playlists, hidden) { playlists.filterNot { hidden.contains(it.id) } }
  val folders = meta?.folders.orEmpty()
  val placement = meta?.placement.orEmpty()
  val smart = meta?.smart.orEmpty()
  val tags = meta?.tags.orEmpty()
  val expandedFolders = remember { mutableStateMapOf<String, Boolean>() }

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
        Text("Library", style = MaterialTheme.typography.headlineSmall.copy(fontWeight = FontWeight.Bold), color = TextPrimary)
        IconButton(onClick = { scope.launch { coordinator.refreshLibrary() } }) {
          Icon(Icons.Rounded.Refresh, contentDescription = "Refresh library", tint = TextMuted)
        }
      }
    }

    // Quick access row: Liked Music + Recently played
    item {
      Row(
        modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp),
        horizontalArrangement = Arrangement.spacedBy(10.dp)
      ) {
        Surface(
          onClick = { onOpenPlaylist("LM") },
          color = RaisedDark,
          shape = RoundedCornerShape(14.dp),
          modifier = Modifier.weight(1f)
        ) {
          Row(modifier = Modifier.padding(14.dp), verticalAlignment = Alignment.CenterVertically) {
            Box(
              modifier = Modifier
                .size(38.dp)
                .clip(RoundedCornerShape(10.dp))
                .background(Brush.linearGradient(listOf(AccentPink, AccentOrange))),
              contentAlignment = Alignment.Center
            ) {
              Icon(Icons.Rounded.Favorite, null, tint = Color.White, modifier = Modifier.size(20.dp))
            }
            Spacer(Modifier.width(10.dp))
            Text("Liked Music", style = MaterialTheme.typography.titleSmall, color = TextPrimary, maxLines = 1, overflow = TextOverflow.Ellipsis)
          }
        }
        Surface(
          onClick = onOpenRecent,
          color = RaisedDark,
          shape = RoundedCornerShape(14.dp),
          modifier = Modifier.weight(1f)
        ) {
          Row(modifier = Modifier.padding(14.dp), verticalAlignment = Alignment.CenterVertically) {
            Box(
              modifier = Modifier
                .size(38.dp)
                .clip(RoundedCornerShape(10.dp))
                .background(Color(0xFF282838)),
              contentAlignment = Alignment.Center
            ) {
              Icon(Icons.Rounded.History, null, tint = AccentOrange, modifier = Modifier.size(20.dp))
            }
            Spacer(Modifier.width(10.dp))
            Text("Recent", style = MaterialTheme.typography.titleSmall, color = TextPrimary)
          }
        }
      }
    }

    // Experimental: extracted Song List ignoring playlist boundaries
    item {
      Surface(
        onClick = onOpenSongs,
        color = RaisedDark,
        shape = RoundedCornerShape(14.dp),
        modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 6.dp)
      ) {
        Row(
          modifier = Modifier.padding(horizontal = 14.dp, vertical = 12.dp),
          verticalAlignment = Alignment.CenterVertically
        ) {
          Box(
            modifier = Modifier
              .size(38.dp)
              .clip(RoundedCornerShape(10.dp))
              .background(Color(0xFF281D2B)),
            contentAlignment = Alignment.Center
          ) {
            Icon(Icons.Rounded.QueueMusic, null, tint = AccentPink, modifier = Modifier.size(20.dp))
          }
          Spacer(Modifier.width(12.dp))
          Column(modifier = Modifier.weight(1f)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
              Text("Song List", style = MaterialTheme.typography.titleSmall, color = TextPrimary)
              Surface(color = Color(0x33FF5C7A), shape = RoundedCornerShape(999.dp)) {
                Text(
                  "EXPERIMENTAL",
                  style = MaterialTheme.typography.labelSmall,
                  color = AccentPink,
                  modifier = Modifier.padding(horizontal = 7.dp, vertical = 1.dp)
                )
              }
            }
            Text("Extract songs across playlists • Sort by artist, genre, or category", style = MaterialTheme.typography.bodySmall, color = TextMuted)
          }
          Icon(Icons.Rounded.ChevronRight, null, tint = TextMuted)
        }
      }
    }

    // Tags synced from Desktop
    if (tags.isNotEmpty()) {
      item {
        Text(
          "Tags",
          style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.Bold),
          color = TextPrimary,
          modifier = Modifier.padding(horizontal = 16.dp, vertical = 10.dp)
        )
        LazyRow(
          contentPadding = PaddingValues(horizontal = 16.dp),
          horizontalArrangement = Arrangement.spacedBy(8.dp)
        ) {
          items(tags, key = { it.id }) { tag ->
            val tagColor = runCatching { Color(android.graphics.Color.parseColor(tag.color)) }.getOrDefault(AccentPink)
            Surface(
              onClick = { onOpenTag(tag.id) },
              color = RaisedDark,
              shape = RoundedCornerShape(999.dp)
            ) {
              Row(
                modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp)
              ) {
                Box(modifier = Modifier.size(9.dp).clip(CircleShape).background(tagColor))
                Text(tag.name, style = MaterialTheme.typography.bodyMedium, color = TextPrimary)
              }
            }
          }
        }
      }
    }

    // Desktop Folders
    if (folders.isNotEmpty()) {
      item {
        Text(
          "Folders",
          style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.Bold),
          color = TextPrimary,
          modifier = Modifier.padding(start = 16.dp, end = 16.dp, top = 16.dp, bottom = 4.dp)
        )
      }
      folders.forEach { folder ->
        val isOpen = expandedFolders[folder.id] ?: folder.open
        val folderSmart = smart.filter { placement["smart:${it.id}"] == folder.id }
        val folderPlaylists = visiblePlaylists.filter { it.id != "LM" && placement["pl:${it.id}"] == folder.id }
        item(key = "folder:${folder.id}") {
          Row(
            modifier = Modifier
              .fillMaxWidth()
              .clickable { expandedFolders[folder.id] = !isOpen }
              .padding(horizontal = 16.dp, vertical = 10.dp),
            verticalAlignment = Alignment.CenterVertically
          ) {
            Icon(
              imageVector = if (isOpen) Icons.Rounded.ExpandMore else Icons.Rounded.ChevronRight,
              contentDescription = null,
              tint = TextMuted
            )
            Spacer(Modifier.width(6.dp))
            Icon(Icons.Rounded.Folder, null, tint = AccentOrange, modifier = Modifier.size(20.dp))
            Spacer(Modifier.width(10.dp))
            Text(folder.name, style = MaterialTheme.typography.titleSmall, color = TextPrimary, modifier = Modifier.weight(1f))
            Text("${folderSmart.size + folderPlaylists.size}", style = MaterialTheme.typography.labelMedium, color = TextMuted)
          }
        }
        if (isOpen) {
          items(folderSmart, key = { "fs:${folder.id}:${it.id}" }) { sp ->
            SmartPlaylistRow(sp, indented = true) { onOpenSmart(sp.id) }
          }
          items(folderPlaylists, key = { "fp:${folder.id}:${it.id}" }) { p ->
            PlaylistItemRow(p, indented = true) { onOpenPlaylist(p.id) }
          }
        }
      }
    }

    // Loose smart playlists
    val folderIds = folders.map { it.id }.toSet()
    val looseSmart = smart.filter { placement["smart:${it.id}"]?.let(folderIds::contains) != true }
    if (looseSmart.isNotEmpty()) {
      item {
        Text(
          "Smart playlists",
          style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.Bold),
          color = TextPrimary,
          modifier = Modifier.padding(start = 16.dp, end = 16.dp, top = 16.dp, bottom = 4.dp)
        )
      }
      items(looseSmart, key = { "smart:${it.id}" }) { sp ->
        SmartPlaylistRow(sp, indented = false) { onOpenSmart(sp.id) }
      }
    }

    // Loose YouTube playlists
    val loosePlaylists = visiblePlaylists.filter { it.id != "LM" && placement["pl:${it.id}"]?.let(folderIds::contains) != true }
    item {
      Text(
        "Playlists",
        style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.Bold),
        color = TextPrimary,
        modifier = Modifier.padding(start = 16.dp, end = 16.dp, top = 16.dp, bottom = 4.dp)
      )
    }
    if (loosePlaylists.isEmpty()) {
      item {
        EmptyBox("Sign in or connect your desktop in Devices to load your YouTube Music playlists.")
      }
    } else {
      items(loosePlaylists, key = { "pl:${it.id}" }) { p ->
        PlaylistItemRow(p, indented = false) { onOpenPlaylist(p.id) }
      }
    }
  }
}

@Composable
private fun PlaylistItemRow(
  playlist: PlaylistSummary,
  indented: Boolean,
  onClick: () -> Unit
) {
  Row(
    modifier = Modifier
      .fillMaxWidth()
      .clickable(onClick = onClick)
      .padding(start = if (indented) 36.dp else 16.dp, end = 16.dp, top = 8.dp, bottom = 8.dp),
    verticalAlignment = Alignment.CenterVertically
  ) {
    TrackArt(url = playlist.thumb, size = 50.dp, cornerRadius = 8.dp)
    Spacer(Modifier.width(12.dp))
    Column(modifier = Modifier.weight(1f)) {
      Text(playlist.title, style = MaterialTheme.typography.bodyLarge.copy(fontWeight = FontWeight.Medium), color = TextPrimary, maxLines = 1, overflow = TextOverflow.Ellipsis)
      if (!playlist.subtitle.isNullOrBlank()) {
        Text(playlist.subtitle, style = MaterialTheme.typography.bodySmall, color = TextMuted, maxLines = 1, overflow = TextOverflow.Ellipsis)
      }
    }
  }
}

@Composable
private fun SmartPlaylistRow(
  smart: SmartPlaylist,
  indented: Boolean,
  onClick: () -> Unit
) {
  Row(
    modifier = Modifier
      .fillMaxWidth()
      .clickable(onClick = onClick)
      .padding(start = if (indented) 36.dp else 16.dp, end = 16.dp, top = 8.dp, bottom = 8.dp),
    verticalAlignment = Alignment.CenterVertically
  ) {
    Box(
      modifier = Modifier
        .size(50.dp)
        .clip(RoundedCornerShape(8.dp))
        .background(RaisedDark),
      contentAlignment = Alignment.Center
    ) {
      Icon(Icons.Rounded.AutoAwesome, null, tint = AccentPink)
    }
    Spacer(Modifier.width(12.dp))
    Column(modifier = Modifier.weight(1f)) {
      Text(smart.name, style = MaterialTheme.typography.bodyLarge.copy(fontWeight = FontWeight.Medium), color = TextPrimary, maxLines = 1, overflow = TextOverflow.Ellipsis)
      Text("Smart playlist", style = MaterialTheme.typography.bodySmall, color = TextMuted)
    }
  }
}
