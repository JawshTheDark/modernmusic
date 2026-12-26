package com.modernmusic.android.ui.components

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
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.PlaylistAdd
import androidx.compose.material.icons.automirrored.rounded.QueueMusic
import androidx.compose.material.icons.rounded.Album
import androidx.compose.material.icons.rounded.Category
import androidx.compose.material.icons.rounded.Favorite
import androidx.compose.material.icons.rounded.FavoriteBorder
import androidx.compose.material.icons.rounded.MoreVert
import androidx.compose.material.icons.rounded.MusicNote
import androidx.compose.material.icons.rounded.Person
import androidx.compose.material.icons.rounded.PlayArrow
import androidx.compose.material.icons.rounded.Radio
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import coil.compose.AsyncImage
import com.modernmusic.android.model.Card
import com.modernmusic.android.model.Shelf
import com.modernmusic.android.model.Track
import com.modernmusic.android.ui.theme.AccentOrange
import com.modernmusic.android.ui.theme.AccentPink
import com.modernmusic.android.ui.theme.AccentSoft
import com.modernmusic.android.ui.theme.RaisedDark
import com.modernmusic.android.ui.theme.SurfaceDark
import com.modernmusic.android.ui.theme.TextFaint
import com.modernmusic.android.ui.theme.TextMuted
import com.modernmusic.android.ui.theme.TextPrimary

fun fmtTime(seconds: Double?): String {
  if (seconds == null || !seconds.isFinite() || seconds < 0) return ""
  val total = seconds.toInt()
  val h = total / 3600
  val m = (total % 3600) / 60
  val s = total % 60
  return if (h > 0) "%d:%02d:%02d".format(h, m, s) else "%d:%02d".format(m, s)
}

fun thumbUrl(raw: String?, size: Int = 360): String? {
  if (raw.isNullOrBlank()) return null
  if (raw.contains("googleusercontent.com") || raw.contains("ggpht.com")) {
    return raw.replace(Regex("=w\\d+-h\\d+[^?]*$"), "=w$size-h$size-l90-rj")
  }
  return raw
}

@Composable
fun TrackArt(
  url: String?,
  size: Dp,
  modifier: Modifier = Modifier,
  round: Boolean = false,
  cornerRadius: Dp = 10.dp
) {
  val shape = if (round) CircleShape else RoundedCornerShape(cornerRadius)
  val resolved = remember(url, size) { thumbUrl(url, (size.value * 2).toInt().coerceIn(120, 720)) }
  Box(
    modifier = modifier
      .size(size)
      .clip(shape)
      .background(SurfaceDark),
    contentAlignment = Alignment.Center
  ) {
    Icon(Icons.Rounded.MusicNote, contentDescription = null, tint = TextFaint, modifier = Modifier.size(size * 0.42f))
    if (!resolved.isNullOrBlank()) {
      AsyncImage(
        model = resolved,
        contentDescription = null,
        contentScale = ContentScale.Crop,
        modifier = Modifier.fillMaxSize()
      )
    }
  }
}

@Composable
fun TrackRow(
  track: Track,
  isPlaying: Boolean = false,
  isLiked: Boolean = false,
  indexNumber: Int? = null,
  badgeText: String? = null,
  onClick: () -> Unit,
  onPlayNext: (() -> Unit)? = null,
  onAddToQueue: (() -> Unit)? = null,
  onStartRadio: (() -> Unit)? = null,
  onToggleLike: (() -> Unit)? = null,
  onSetGenre: (() -> Unit)? = null,
  onOpenAlbum: ((String) -> Unit)? = null,
  onOpenArtist: ((String) -> Unit)? = null
) {
  var menuOpen by remember { mutableStateOf(false) }
  val unavailable = track.unavailable == true

  Row(
    modifier = Modifier
      .fillMaxWidth()
      .clip(RoundedCornerShape(12.dp))
      .background(if (isPlaying) AccentSoft else Color.Transparent)
      .clickable(enabled = !unavailable, onClick = onClick)
      .padding(horizontal = 12.dp, vertical = 8.dp),
    verticalAlignment = Alignment.CenterVertically
  ) {
    if (indexNumber != null) {
      Text(
        text = indexNumber.toString(),
        style = MaterialTheme.typography.bodyMedium,
        color = if (isPlaying) AccentPink else TextFaint,
        modifier = Modifier.width(28.dp)
      )
    } else {
      TrackArt(url = track.thumb, size = 48.dp, cornerRadius = 8.dp)
      Spacer(Modifier.width(12.dp))
    }

    Column(modifier = Modifier.weight(1f)) {
      Text(
        text = track.title,
        style = MaterialTheme.typography.bodyLarge.copy(fontWeight = if (isPlaying) FontWeight.Bold else FontWeight.Medium),
        color = when {
          unavailable -> TextFaint
          isPlaying -> AccentPink
          else -> TextPrimary
        },
        maxLines = 1,
        overflow = TextOverflow.Ellipsis
      )
      Row(verticalAlignment = Alignment.CenterVertically) {
        if (track.explicit == true) {
          Surface(
            color = SurfaceDark,
            shape = RoundedCornerShape(4.dp),
            modifier = Modifier.padding(end = 6.dp)
          ) {
            Text(
              text = "E",
              style = MaterialTheme.typography.labelSmall,
              color = TextMuted,
              modifier = Modifier.padding(horizontal = 4.dp, vertical = 1.dp)
            )
          }
        }
        val sub = buildString {
          append(track.artistNames())
          track.album?.name?.takeIf { it.isNotBlank() }?.let {
            append(" • ")
            append(it)
          }
        }
        Text(
          text = sub,
          style = MaterialTheme.typography.bodySmall,
          color = TextMuted,
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
          modifier = Modifier.weight(1f, fill = false)
        )
        if (!badgeText.isNullOrBlank()) {
          Spacer(Modifier.width(6.dp))
          Surface(
            color = SurfaceDark,
            shape = RoundedCornerShape(999.dp)
          ) {
            Text(
              text = badgeText,
              style = MaterialTheme.typography.labelSmall,
              color = TextMuted,
              maxLines = 1,
              overflow = TextOverflow.Ellipsis,
              modifier = Modifier.padding(horizontal = 7.dp, vertical = 2.dp)
            )
          }
        }
      }
    }

    track.duration?.let { d ->
      Text(
        text = fmtTime(d.toDouble()),
        style = MaterialTheme.typography.labelMedium,
        color = TextFaint,
        modifier = Modifier.padding(horizontal = 6.dp)
      )
    }

    Box {
      IconButton(onClick = { menuOpen = true }, modifier = Modifier.size(36.dp)) {
        Icon(Icons.Rounded.MoreVert, contentDescription = "More actions", tint = TextMuted)
      }
      DropdownMenu(
        expanded = menuOpen,
        onDismissRequest = { menuOpen = false },
        containerColor = RaisedDark
      ) {
        DropdownMenuItem(
          text = { Text("Play now") },
          leadingIcon = { Icon(Icons.Rounded.PlayArrow, null) },
          onClick = { menuOpen = false; onClick() }
        )
        onPlayNext?.let { fn ->
          DropdownMenuItem(
            text = { Text("Play next") },
            leadingIcon = { Icon(Icons.AutoMirrored.Rounded.PlaylistAdd, null) },
            onClick = { menuOpen = false; fn() }
          )
        }
        onAddToQueue?.let { fn ->
          DropdownMenuItem(
            text = { Text("Add to queue") },
            leadingIcon = { Icon(Icons.AutoMirrored.Rounded.QueueMusic, null) },
            onClick = { menuOpen = false; fn() }
          )
        }
        onStartRadio?.let { fn ->
          DropdownMenuItem(
            text = { Text("Start radio") },
            leadingIcon = { Icon(Icons.Rounded.Radio, null) },
            onClick = { menuOpen = false; fn() }
          )
        }
        onToggleLike?.let { fn ->
          DropdownMenuItem(
            text = { Text(if (isLiked) "Remove like" else "Like song") },
            leadingIcon = {
              Icon(
                if (isLiked) Icons.Rounded.Favorite else Icons.Rounded.FavoriteBorder,
                null,
                tint = if (isLiked) AccentPink else TextPrimary
              )
            },
            onClick = { menuOpen = false; fn() }
          )
        }
        onSetGenre?.let { fn ->
          DropdownMenuItem(
            text = { Text("Set genre…") },
            leadingIcon = { Icon(Icons.Rounded.Category, null) },
            onClick = { menuOpen = false; fn() }
          )
        }
        track.album?.id?.let { albumId ->
          onOpenAlbum?.let { fn ->
            DropdownMenuItem(
              text = { Text("Go to album") },
              leadingIcon = { Icon(Icons.Rounded.Album, null) },
              onClick = { menuOpen = false; fn(albumId) }
            )
          }
        }
        track.artists.firstOrNull { !it.id.isNullOrBlank() }?.id?.let { artistId ->
          onOpenArtist?.let { fn ->
            DropdownMenuItem(
              text = { Text("Go to artist") },
              leadingIcon = { Icon(Icons.Rounded.Person, null) },
              onClick = { menuOpen = false; fn(artistId) }
            )
          }
        }
      }
    }
  }
}

@Composable
fun CardTile(
  card: Card,
  onClick: () -> Unit,
  onPlay: () -> Unit,
  modifier: Modifier = Modifier
) {
  Column(
    modifier = modifier
      .width(148.dp)
      .clip(RoundedCornerShape(14.dp))
      .clickable(onClick = onClick)
      .padding(6.dp)
  ) {
    Box(modifier = Modifier.size(136.dp)) {
      TrackArt(
        url = card.thumb,
        size = 136.dp,
        round = card.kind == "artist",
        cornerRadius = 12.dp
      )
      Surface(
        onClick = onPlay,
        shape = CircleShape,
        color = AccentPink,
        shadowElevation = 4.dp,
        modifier = Modifier
          .align(Alignment.BottomEnd)
          .padding(8.dp)
          .size(36.dp)
      ) {
        Box(contentAlignment = Alignment.Center) {
          Icon(Icons.Rounded.PlayArrow, contentDescription = "Play ${card.title}", tint = Color.White, modifier = Modifier.size(20.dp))
        }
      }
    }
    Spacer(Modifier.height(8.dp))
    Text(
      text = card.title,
      style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.SemiBold),
      color = TextPrimary,
      maxLines = 1,
      overflow = TextOverflow.Ellipsis
    )
    if (!card.subtitle.isNullOrBlank()) {
      Text(
        text = card.subtitle,
        style = MaterialTheme.typography.bodySmall,
        color = TextMuted,
        maxLines = 1,
        overflow = TextOverflow.Ellipsis
      )
    }
  }
}

@Composable
fun ShelfRow(
  shelf: Shelf,
  onOpenCard: (Card) -> Unit,
  onPlayCard: (Card) -> Unit
) {
  Column(modifier = Modifier.fillMaxWidth().padding(vertical = 8.dp)) {
    Row(
      modifier = Modifier.padding(horizontal = 16.dp, vertical = 4.dp),
      verticalAlignment = Alignment.CenterVertically
    ) {
      if (!shelf.thumb.isNullOrBlank()) {
        TrackArt(url = shelf.thumb, size = 34.dp, round = true)
        Spacer(Modifier.width(10.dp))
      }
      Column {
        if (!shelf.strapline.isNullOrBlank()) {
          Text(
            text = shelf.strapline.uppercase(),
            style = MaterialTheme.typography.labelSmall,
            color = AccentOrange
          )
        }
        Text(
          text = shelf.title,
          style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.Bold),
          color = TextPrimary
        )
      }
    }
    LazyRow(
      contentPadding = PaddingValues(horizontal = 10.dp),
      horizontalArrangement = Arrangement.spacedBy(4.dp)
    ) {
      items(shelf.items, key = { "${it.kind}:${it.id}" }) { card ->
        CardTile(
          card = card,
          onClick = { onOpenCard(card) },
          onPlay = { onPlayCard(card) }
        )
      }
    }
  }
}

@Composable
fun AccentGradientPill(
  modifier: Modifier = Modifier,
  content: @Composable () -> Unit
) {
  Box(
    modifier = modifier
      .clip(RoundedCornerShape(999.dp))
      .background(Brush.horizontalGradient(listOf(AccentPink, AccentOrange)))
      .padding(horizontal = 14.dp, vertical = 7.dp),
    contentAlignment = Alignment.Center
  ) {
    content()
  }
}

@Composable
fun LoadingBox(label: String = "Loading…") {
  Box(modifier = Modifier.fillMaxWidth().padding(36.dp), contentAlignment = Alignment.Center) {
    Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(12.dp)) {
      CircularProgressIndicator(color = AccentPink, modifier = Modifier.size(32.dp), strokeWidth = 3.dp)
      Text(label, style = MaterialTheme.typography.bodyMedium, color = TextMuted)
    }
  }
}

@Composable
fun EmptyBox(message: String) {
  Box(modifier = Modifier.fillMaxWidth().padding(28.dp), contentAlignment = Alignment.Center) {
    Text(message, style = MaterialTheme.typography.bodyMedium, color = TextMuted)
  }
}
