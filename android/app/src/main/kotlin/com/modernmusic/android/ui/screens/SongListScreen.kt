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
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.automirrored.rounded.Sort
import androidx.compose.material.icons.rounded.AutoAwesome
import androidx.compose.material.icons.rounded.Clear
import androidx.compose.material.icons.rounded.Download
import androidx.compose.material.icons.rounded.FilterList
import androidx.compose.material.icons.rounded.PlayArrow
import androidx.compose.material.icons.rounded.Radio
import androidx.compose.material.icons.rounded.Search
import androidx.compose.material.icons.rounded.Shuffle
import androidx.compose.material.icons.rounded.Stop
import androidx.compose.material.icons.rounded.SwapVert
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Checkbox
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.FilterChip
import androidx.compose.material3.FilterChipDefaults
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.modernmusic.android.model.Track
import com.modernmusic.android.player.PlayerCoordinator
import com.modernmusic.android.ui.components.EmptyBox
import com.modernmusic.android.ui.components.TrackRow
import com.modernmusic.android.ui.components.fmtTime
import com.modernmusic.android.ui.theme.AccentPink
import com.modernmusic.android.ui.theme.AccentSoft
import com.modernmusic.android.ui.theme.LineDark
import com.modernmusic.android.ui.theme.RaisedDark
import com.modernmusic.android.ui.theme.SurfaceDark
import com.modernmusic.android.ui.theme.TextMuted
import com.modernmusic.android.ui.theme.TextPrimary

private enum class SongSortField(val label: String) {
  ARTIST("Artist"),
  GENRE("Genre"),
  TAG("Tag"),
  TITLE("Title"),
  ALBUM("Album"),
  PLAYS("Most played"),
  DURATION("Duration"),
  PLAYLISTS("Playlist count")
}

private enum class SongCategoryMode(val label: String) {
  NONE("All"),
  GENRE("Genre"),
  ARTIST("Artist"),
  TAG("Tag"),
  ALBUM("Album"),
  PLAYLIST("Playlist")
}

private data class CategoryBucket(
  val key: String,
  val label: String,
  val count: Int,
  val color: Color? = null
)

private const val UNCATEGORIZED_KEY = "__none__"

@Composable
fun SongListScreen(
  coordinator: PlayerCoordinator,
  onBack: () -> Unit,
  onOpenAlbum: (String) -> Unit,
  onOpenArtist: (String) -> Unit
) {
  val playlists by coordinator.playlists.collectAsState()
  val details by coordinator.playlistDetails.collectAsState()
  val meta by coordinator.meta.collectAsState()
  val genres by coordinator.genres.collectAsState()
  val likedIds by coordinator.likedIds.collectAsState()
  val playback by coordinator.playback.collectAsState()
  val genreProgress by coordinator.genreProgress.collectAsState()
  val extractProgress by coordinator.extractProgress.collectAsState()
  val stats by coordinator.stats.collectAsState()
  val knownTracks by coordinator.knownTracks.collectAsState()
  val playingId = playback.queue.getOrNull(playback.index)?.track?.videoId

  var filter by remember { mutableStateOf("") }
  var sort by remember { mutableStateOf(SongSortField.ARTIST) }
  var desc by remember { mutableStateOf(false) }
  var sortMenu by remember { mutableStateOf(false) }

  var categoryMode by remember { mutableStateOf(SongCategoryMode.NONE) }
  var selectedCategory by remember { mutableStateOf<String?>(null) }

  var includeLiked by remember { mutableStateOf(true) }
  var includeHidden by remember { mutableStateOf(false) }
  var includeKnown by remember { mutableStateOf(false) }
  var likedOnly by remember { mutableStateOf(false) }
  var audioOnly by remember { mutableStateOf(false) }
  var unheardOnly by remember { mutableStateOf(false) }
  var excludedIds by remember { mutableStateOf<Set<String>>(emptySet()) }
  var sourcesOpen by remember { mutableStateOf(false) }
  var genreEditTrack by remember { mutableStateOf<Track?>(null) }

  val hiddenSet = remember(meta) { meta?.hidden?.toSet().orEmpty() }
  val tags = remember(meta) { meta?.tags.orEmpty() }
  val tagById = remember(tags) { tags.associateBy { it.id } }
  val trackTags = remember(meta) { meta?.trackTags.orEmpty() }

  val eligiblePlaylists = remember(playlists, includeLiked, includeHidden, hiddenSet) {
    playlists.filter { p ->
      if (p.id == "LM" && !includeLiked) return@filter false
      if (hiddenSet.contains(p.id) && !includeHidden) return@filter false
      true
    }
  }
  val activePlaylists = remember(eligiblePlaylists, excludedIds) {
    eligiblePlaylists.filterNot { excludedIds.contains(it.id) }
  }
  val unloadedPlaylistIds = remember(activePlaylists, details) {
    activePlaylists.map { it.id }.filter { id ->
      val d = details[id]
      d == null || d.found == false
    }
  }

  val extracted = remember(activePlaylists, details, includeKnown, knownTracks) {
    val byId = linkedMapOf<String, Track>()
    val membership = HashMap<String, MutableSet<String>>()
    for (p in activePlaylists) {
      val d = details[p.id] ?: continue
      for (t in d.tracks) {
        if (t.unavailable == true) continue
        val prev = byId[t.videoId]
        if (prev == null || (prev.duration == null && t.duration != null) || (prev.album == null && t.album != null)) {
          byId[t.videoId] = t.copy(setVideoId = null)
        }
        membership.getOrPut(t.videoId) { HashSet() }.add(p.id)
      }
    }
    if (includeKnown) {
      for (t in knownTracks.values) {
        if (t.unavailable != true && !byId.containsKey(t.videoId)) byId[t.videoId] = t.copy(setVideoId = null)
      }
    }
    byId.values.toList() to membership
  }
  val allExtracted = extracted.first
  val membership = extracted.second

  val baseTracks = remember(allExtracted, likedOnly, audioOnly, unheardOnly, likedIds, stats) {
    allExtracted.filter { t ->
      if (likedOnly && !likedIds.contains(t.videoId)) return@filter false
      if (audioOnly && t.isVideo == true) return@filter false
      if (unheardOnly && (stats[t.videoId]?.plays ?: 0) > 0) return@filter false
      true
    }
  }

  val buckets = remember(categoryMode, baseTracks, genres, trackTags, tagById, membership, playlists) {
    if (categoryMode == SongCategoryMode.NONE) return@remember emptyList()
    val counts = LinkedHashMap<String, MutableList<Any?>>()
    fun bump(key: String, label: String, color: Color? = null) {
      val cur = counts[key]
      if (cur == null) counts[key] = mutableListOf(label, 1, color)
      else cur[1] = (cur[1] as Int) + 1
    }
    for (t in baseTracks) {
      when (categoryMode) {
        SongCategoryMode.NONE -> Unit
        SongCategoryMode.GENRE -> {
          val g = genres[t.videoId]
          bump(g ?: UNCATEGORIZED_KEY, g ?: "Uncategorized")
        }
        SongCategoryMode.ARTIST -> {
          val first = t.artists.firstOrNull()?.name?.trim().orEmpty().ifEmpty { "Unknown artist" }
          bump(first.lowercase(), first)
        }
        SongCategoryMode.TAG -> {
          val ids = trackTags[t.videoId].orEmpty()
          if (ids.isEmpty()) bump(UNCATEGORIZED_KEY, "Untagged")
          else ids.forEach { tid ->
            val tag = tagById[tid]
            if (tag != null) {
              val c = runCatching { Color(android.graphics.Color.parseColor(tag.color)) }.getOrNull()
              bump(tag.id, tag.name, c)
            }
          }
        }
        SongCategoryMode.ALBUM -> {
          val alb = t.album?.name?.trim().orEmpty()
          bump(alb.lowercase().ifEmpty { UNCATEGORIZED_KEY }, alb.ifEmpty { "Single / No album" })
        }
        SongCategoryMode.PLAYLIST -> {
          val m = membership[t.videoId]
          if (m.isNullOrEmpty()) bump(UNCATEGORIZED_KEY, "Played history")
          else m.forEach { pid ->
            val name = if (pid == "LM") "Liked Music" else playlists.find { it.id == pid }?.title ?: pid
            bump(pid, name)
          }
        }
      }
    }
    counts.entries
      .map { (k, v) -> CategoryBucket(k, v[0] as String, v[1] as Int, v[2] as Color?) }
      .sortedWith(
        compareBy<CategoryBucket> { it.key == UNCATEGORIZED_KEY }
          .thenByDescending { it.count }
          .thenBy { it.label.lowercase() }
      )
  }

  val shown = remember(baseTracks, filter, sort, desc, categoryMode, selectedCategory, genres, trackTags, tagById, stats, membership) {
    val q = filter.trim().lowercase()
    fun tagText(vid: String): String = trackTags[vid].orEmpty().mapNotNull { tagById[it]?.name }.joinToString(", ")

    val filtered = baseTracks.filter { t ->
      if (selectedCategory != null) {
        val matchesCat = when (categoryMode) {
          SongCategoryMode.NONE -> true
          SongCategoryMode.GENRE -> (genres[t.videoId] ?: UNCATEGORIZED_KEY) == selectedCategory
          SongCategoryMode.ARTIST -> t.artists.firstOrNull()?.name?.trim().orEmpty().ifEmpty { "Unknown artist" }.lowercase() == selectedCategory
          SongCategoryMode.TAG -> {
            val ids = trackTags[t.videoId].orEmpty()
            if (selectedCategory == UNCATEGORIZED_KEY) ids.isEmpty() else ids.contains(selectedCategory)
          }
          SongCategoryMode.ALBUM -> t.album?.name?.trim().orEmpty().lowercase().ifEmpty { UNCATEGORIZED_KEY } == selectedCategory
          SongCategoryMode.PLAYLIST -> {
            val m = membership[t.videoId]
            if (selectedCategory == UNCATEGORIZED_KEY) m.isNullOrEmpty() else m?.contains(selectedCategory) == true
          }
        }
        if (!matchesCat) return@filter false
      }
      if (q.isEmpty()) return@filter true
      val g = genres[t.videoId].orEmpty().lowercase()
      val tt = tagText(t.videoId).lowercase()
      t.title.lowercase().contains(q) ||
        t.artistNames().lowercase().contains(q) ||
        t.album?.name.orEmpty().lowercase().contains(q) ||
        g.contains(q) ||
        tt.contains(q)
    }

    val cmp: Comparator<Track> = when (sort) {
      SongSortField.TITLE -> compareBy { it.title.lowercase() }
      SongSortField.ARTIST -> compareBy({ it.artistNames().lowercase() }, { it.album?.name?.lowercase().orEmpty() }, { it.title.lowercase() })
      SongSortField.ALBUM -> compareBy({ it.album?.name?.lowercase() ?: "\uffff" }, { it.artistNames().lowercase() }, { it.title.lowercase() })
      SongSortField.GENRE -> compareBy({ genres[it.videoId].isNullOrBlank() }, { genres[it.videoId]?.lowercase().orEmpty() }, { it.artistNames().lowercase() }, { it.title.lowercase() })
      SongSortField.TAG -> compareBy({ trackTags[it.videoId].isNullOrEmpty() }, { tagText(it.videoId).lowercase() }, { it.artistNames().lowercase() }, { it.title.lowercase() })
      SongSortField.PLAYS -> compareByDescending<Track> { stats[it.videoId]?.plays ?: 0 }.thenBy { it.title.lowercase() }
      SongSortField.DURATION -> compareBy<Track> { it.duration ?: 0 }.thenBy { it.title.lowercase() }
      SongSortField.PLAYLISTS -> compareByDescending<Track> { membership[it.videoId]?.size ?: 0 }.thenBy { it.title.lowercase() }
    }
    val sorted = filtered.sortedWith(cmp)
    if (desc) sorted.reversed() else sorted
  }

  val missingGenreCount = remember(allExtracted, genres) { allExtracted.count { !genres.containsKey(it.videoId) } }
  val totalSec = remember(shown) { shown.sumOf { it.duration ?: 0 } }

  if (sourcesOpen) {
    AlertDialog(
      onDismissRequest = { sourcesOpen = false },
      containerColor = RaisedDark,
      title = { Text("Extract songs from playlists") },
      text = {
        Column(modifier = Modifier.fillMaxWidth().heightIn(max = 420.dp)) {
          Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            OutlinedButton(onClick = { excludedIds = emptySet() }) { Text("All") }
            OutlinedButton(onClick = { excludedIds = eligiblePlaylists.map { it.id }.toSet() }) { Text("None") }
          }
          Spacer(Modifier.height(6.dp))
          Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth().clickable { includeLiked = !includeLiked }) {
            Checkbox(checked = includeLiked, onCheckedChange = { includeLiked = it })
            Text("Include Liked Music", color = TextPrimary)
          }
          Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth().clickable { includeHidden = !includeHidden }) {
            Checkbox(checked = includeHidden, onCheckedChange = { includeHidden = it })
            Text("Include hidden playlists", color = TextPrimary)
          }
          Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth().clickable { includeKnown = !includeKnown }) {
            Checkbox(checked = includeKnown, onCheckedChange = { includeKnown = it })
            Text("Include listening history", color = TextPrimary)
          }
          HorizontalDivider(color = LineDark, modifier = Modifier.padding(vertical = 6.dp))
          LazyColumn(modifier = Modifier.weight(1f, fill = false)) {
            items(eligiblePlaylists, key = { it.id }) { p ->
              val checked = !excludedIds.contains(p.id)
              val count = details[p.id]?.tracks?.size
              Row(
                verticalAlignment = Alignment.CenterVertically,
                modifier = Modifier
                  .fillMaxWidth()
                  .clickable {
                    excludedIds = if (checked) excludedIds + p.id else excludedIds - p.id
                  }
                  .padding(vertical = 2.dp)
              ) {
                Checkbox(checked = checked, onCheckedChange = { next ->
                  excludedIds = if (next) excludedIds - p.id else excludedIds + p.id
                })
                Text(
                  text = if (p.id == "LM") "Liked Music" else p.title,
                  color = TextPrimary,
                  maxLines = 1,
                  overflow = TextOverflow.Ellipsis,
                  modifier = Modifier.weight(1f)
                )
                if (count != null) {
                  Text("$count", style = MaterialTheme.typography.labelSmall, color = TextMuted)
                }
              }
            }
          }
        }
      },
      confirmButton = {
        TextButton(onClick = { sourcesOpen = false }) { Text("Done", color = AccentPink) }
      }
    )
  }

  genreEditTrack?.let { target ->
    var value by remember(target.videoId) { mutableStateOf(genres[target.videoId].orEmpty()) }
    AlertDialog(
      onDismissRequest = { genreEditTrack = null },
      containerColor = RaisedDark,
      title = { Text("Genre for “${target.title}”", maxLines = 2, overflow = TextOverflow.Ellipsis) },
      text = {
        Column {
          OutlinedTextField(
            value = value,
            onValueChange = { value = it },
            singleLine = true,
            label = { Text("Genre (blank to clear)") },
            modifier = Modifier.fillMaxWidth()
          )
          val existing = remember(genres) { genres.values.distinct().sorted().take(8) }
          if (existing.isNotEmpty()) {
            Spacer(Modifier.height(10.dp))
            LazyRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
              items(existing) { g ->
                Surface(onClick = { value = g }, color = SurfaceDark, shape = RoundedCornerShape(999.dp)) {
                  Text(g, style = MaterialTheme.typography.labelSmall, color = TextPrimary, modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp))
                }
              }
            }
          }
        }
      },
      confirmButton = {
        TextButton(onClick = {
          coordinator.setTrackGenre(target, value.ifBlank { null })
          genreEditTrack = null
        }) { Text("Save", color = AccentPink) }
      },
      dismissButton = {
        TextButton(onClick = { genreEditTrack = null }) { Text("Cancel") }
      }
    )
  }

  Column(modifier = Modifier.fillMaxSize()) {
    Row(
      modifier = Modifier.fillMaxWidth().padding(horizontal = 8.dp, vertical = 6.dp),
      verticalAlignment = Alignment.CenterVertically
    ) {
      IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Rounded.ArrowBack, contentDescription = "Back", tint = TextPrimary) }
      Text("Song List", style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.Bold), color = TextPrimary)
      Spacer(Modifier.width(8.dp))
      Surface(color = AccentSoft, shape = RoundedCornerShape(999.dp)) {
        Text(
          "EXP",
          style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.Bold),
          color = AccentPink,
          modifier = Modifier.padding(horizontal = 8.dp, vertical = 2.dp)
        )
      }
      Spacer(Modifier.weight(1f))
      TextButton(onClick = { sourcesOpen = true }) {
        Icon(Icons.Rounded.FilterList, null, modifier = Modifier.size(16.dp))
        Spacer(Modifier.width(4.dp))
        Text("Sources (${activePlaylists.size})")
      }
    }

    LazyColumn(modifier = Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 110.dp)) {
      item {
        Column(modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp)) {
          val durStr = if (totalSec > 0) " • ${fmtTime(totalSec.toDouble())}" else ""
          Text(
            "${shown.size} songs extracted from ${activePlaylists.size} playlists$durStr",
            style = MaterialTheme.typography.bodySmall,
            color = TextMuted
          )
          Spacer(Modifier.height(10.dp))

          // Play / Shuffle / Extract / Fetch genres actions
          Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
            Button(
              onClick = { coordinator.playTracks(shown) },
              enabled = shown.isNotEmpty(),
              colors = ButtonDefaults.buttonColors(containerColor = AccentPink, contentColor = Color.White)
            ) {
              Icon(Icons.Rounded.PlayArrow, null)
              Spacer(Modifier.width(4.dp))
              Text("Play")
            }
            OutlinedButton(
              onClick = { coordinator.playTracks(shown, 0, shuffle = true) },
              enabled = shown.isNotEmpty()
            ) {
              Icon(Icons.Rounded.Shuffle, null)
              Spacer(Modifier.width(4.dp))
              Text("Shuffle")
            }
            OutlinedButton(
              onClick = { coordinator.startMix(shown) },
              enabled = shown.isNotEmpty()
            ) {
              Icon(Icons.Rounded.Radio, null, modifier = Modifier.size(16.dp))
              Spacer(Modifier.width(4.dp))
              Text("Mix")
            }
          }

          Spacer(Modifier.height(8.dp))
          Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
            if (extractProgress != null) {
              val (d, tot) = extractProgress!!
              OutlinedButton(onClick = { coordinator.stopExtractingPlaylists() }) {
                Icon(Icons.Rounded.Stop, null, modifier = Modifier.size(16.dp))
                Spacer(Modifier.width(4.dp))
                Text("Loading $d/$tot")
              }
            } else if (unloadedPlaylistIds.isNotEmpty()) {
              OutlinedButton(onClick = { coordinator.extractPlaylists(unloadedPlaylistIds) }) {
                Icon(Icons.Rounded.Download, null, modifier = Modifier.size(16.dp))
                Spacer(Modifier.width(4.dp))
                Text("Load ${unloadedPlaylistIds.size} playlists")
              }
            }

            if (genreProgress != null) {
              val (d, tot) = genreProgress!!
              OutlinedButton(onClick = { coordinator.stopGenreFetch() }) {
                Icon(Icons.Rounded.Stop, null, modifier = Modifier.size(16.dp))
                Spacer(Modifier.width(4.dp))
                Text("Genres $d/$tot")
              }
            } else {
              OutlinedButton(
                onClick = { coordinator.fetchGenresForTracks(allExtracted) },
                enabled = missingGenreCount > 0
              ) {
                Icon(Icons.Rounded.AutoAwesome, null, modifier = Modifier.size(16.dp))
                Spacer(Modifier.width(4.dp))
                Text(if (missingGenreCount > 0) "Fetch genres ($missingGenreCount)" else "Genres synced")
              }
            }
          }

          Spacer(Modifier.height(10.dp))
          OutlinedTextField(
            value = filter,
            onValueChange = { filter = it },
            singleLine = true,
            leadingIcon = { Icon(Icons.Rounded.Search, null, tint = TextMuted) },
            trailingIcon = {
              if (filter.isNotEmpty()) {
                IconButton(onClick = { filter = "" }) { Icon(Icons.Rounded.Clear, null, tint = TextMuted) }
              }
            },
            placeholder = { Text("Filter title, artist, album, genre, tag…") },
            shape = RoundedCornerShape(14.dp),
            colors = OutlinedTextFieldDefaults.colors(
              focusedContainerColor = SurfaceDark,
              unfocusedContainerColor = SurfaceDark,
              focusedBorderColor = AccentPink,
              unfocusedBorderColor = LineDark
            ),
            modifier = Modifier.fillMaxWidth()
          )

          Spacer(Modifier.height(8.dp))
          Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
            Box {
              Surface(onClick = { sortMenu = true }, color = RaisedDark, shape = RoundedCornerShape(999.dp)) {
                Row(
                  modifier = Modifier.padding(horizontal = 12.dp, vertical = 7.dp),
                  verticalAlignment = Alignment.CenterVertically,
                  horizontalArrangement = Arrangement.spacedBy(6.dp)
                ) {
                  Icon(Icons.AutoMirrored.Rounded.Sort, null, tint = TextPrimary, modifier = Modifier.size(16.dp))
                  Text("Sort: ${sort.label}", style = MaterialTheme.typography.labelMedium, color = TextPrimary)
                }
              }
              DropdownMenu(expanded = sortMenu, onDismissRequest = { sortMenu = false }, containerColor = RaisedDark) {
                SongSortField.entries.forEach { field ->
                  DropdownMenuItem(
                    text = { Text(field.label, color = if (sort == field) AccentPink else TextPrimary) },
                    onClick = { sort = field; sortMenu = false }
                  )
                }
              }
            }

            Surface(onClick = { desc = !desc }, color = if (desc) AccentSoft else RaisedDark, shape = RoundedCornerShape(999.dp)) {
              Row(
                modifier = Modifier.padding(horizontal = 10.dp, vertical = 7.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(4.dp)
              ) {
                Icon(Icons.Rounded.SwapVert, null, tint = if (desc) AccentPink else TextMuted, modifier = Modifier.size(16.dp))
                Text(if (desc) "Z–A" else "A–Z", style = MaterialTheme.typography.labelMedium, color = if (desc) AccentPink else TextMuted)
              }
            }

            FilterChip(
              selected = likedOnly,
              onClick = { likedOnly = !likedOnly },
              label = { Text("Liked") },
              colors = FilterChipDefaults.filterChipColors(selectedContainerColor = AccentSoft, selectedLabelColor = AccentPink)
            )
            FilterChip(
              selected = audioOnly,
              onClick = { audioOnly = !audioOnly },
              label = { Text("Audio") },
              colors = FilterChipDefaults.filterChipColors(selectedContainerColor = AccentSoft, selectedLabelColor = AccentPink)
            )
            FilterChip(
              selected = unheardOnly,
              onClick = { unheardOnly = !unheardOnly },
              label = { Text("Unheard") },
              colors = FilterChipDefaults.filterChipColors(selectedContainerColor = AccentSoft, selectedLabelColor = AccentPink)
            )
          }

          Spacer(Modifier.height(6.dp))
          LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            items(SongCategoryMode.entries) { mode ->
              val selected = categoryMode == mode
              Surface(
                onClick = {
                  categoryMode = mode
                  selectedCategory = null
                  when (mode) {
                    SongCategoryMode.GENRE -> sort = SongSortField.GENRE
                    SongCategoryMode.ARTIST -> sort = SongSortField.ARTIST
                    SongCategoryMode.TAG -> sort = SongSortField.TAG
                    SongCategoryMode.ALBUM -> sort = SongSortField.ALBUM
                    SongCategoryMode.PLAYLIST -> sort = SongSortField.PLAYLISTS
                    SongCategoryMode.NONE -> Unit
                  }
                },
                shape = RoundedCornerShape(999.dp),
                color = if (selected) TextPrimary else RaisedDark
              ) {
                Text(
                  text = if (mode == SongCategoryMode.NONE) "All categories" else "By ${mode.label}",
                  style = MaterialTheme.typography.labelMedium,
                  color = if (selected) Color(0xFF111111) else TextMuted,
                  modifier = Modifier.padding(horizontal = 12.dp, vertical = 7.dp)
                )
              }
            }
          }

          if (categoryMode != SongCategoryMode.NONE && buckets.isNotEmpty()) {
            Spacer(Modifier.height(8.dp))
            LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
              if (selectedCategory != null) {
                item {
                  Surface(onClick = { selectedCategory = null }, shape = RoundedCornerShape(999.dp), color = AccentPink) {
                    Text(
                      "Clear",
                      style = MaterialTheme.typography.labelMedium,
                      color = Color.White,
                      modifier = Modifier.padding(horizontal = 12.dp, vertical = 7.dp)
                    )
                  }
                }
              }
              items(buckets.take(60), key = { it.key }) { bucket ->
                val active = selectedCategory == bucket.key
                Surface(
                  onClick = { selectedCategory = if (active) null else bucket.key },
                  shape = RoundedCornerShape(999.dp),
                  color = if (active) TextPrimary else SurfaceDark
                ) {
                  Row(
                    modifier = Modifier.padding(horizontal = 11.dp, vertical = 7.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp)
                  ) {
                    if (bucket.color != null) {
                      Box(modifier = Modifier.size(8.dp).clip(CircleShape).background(bucket.color))
                    }
                    Text(
                      "${bucket.label} (${bucket.count})",
                      style = MaterialTheme.typography.labelMedium,
                      color = if (active) Color(0xFF111111) else TextPrimary,
                      maxLines = 1,
                      overflow = TextOverflow.Ellipsis
                    )
                  }
                }
              }
            }
          }
          Spacer(Modifier.height(8.dp))
        }
      }

      if (shown.isEmpty()) {
        item {
          EmptyBox(
            if (allExtracted.isEmpty() && unloadedPlaylistIds.isNotEmpty()) {
              "Tap “Load ${unloadedPlaylistIds.size} playlists” above to extract all your songs here."
            } else if (allExtracted.isEmpty()) {
              "Sign in or connect your desktop in Remote to extract songs from your playlists."
            } else {
              "No songs match the current filter."
            }
          )
        }
      } else {
        itemsIndexed(shown, key = { idx, t -> "${t.videoId}:$idx" }) { idx, t ->
          TrackRow(
            track = t,
            isPlaying = t.videoId == playingId,
            isLiked = likedIds.contains(t.videoId),
            badgeText = genres[t.videoId],
            onClick = { coordinator.playTracks(shown, idx) },
            onPlayNext = { coordinator.playNext(listOf(t)) },
            onAddToQueue = { coordinator.addToQueue(listOf(t)) },
            onStartRadio = { coordinator.startRadio(t) },
            onToggleLike = { coordinator.toggleLike(t) },
            onSetGenre = { genreEditTrack = t },
            onOpenAlbum = onOpenAlbum,
            onOpenArtist = onOpenArtist
          )
        }
      }
    }
  }
}
