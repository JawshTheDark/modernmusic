package com.modernmusic.android.ui.screens

import androidx.activity.compose.BackHandler
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.QueueMusic
import androidx.compose.material.icons.automirrored.rounded.VolumeOff
import androidx.compose.material.icons.automirrored.rounded.VolumeUp
import androidx.compose.material.icons.rounded.AllInclusive
import androidx.compose.material.icons.rounded.ArrowDownward
import androidx.compose.material.icons.rounded.ArrowUpward
import androidx.compose.material.icons.rounded.Bedtime
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.DeleteSweep
import androidx.compose.material.icons.rounded.Favorite
import androidx.compose.material.icons.rounded.FavoriteBorder
import androidx.compose.material.icons.rounded.GraphicEq
import androidx.compose.material.icons.rounded.FavoriteBorder
import androidx.compose.material.icons.rounded.KeyboardArrowDown
import androidx.compose.material.icons.rounded.Laptop
import androidx.compose.material.icons.rounded.Lyrics
import androidx.compose.material.icons.rounded.Pause
import androidx.compose.material.icons.rounded.PlayArrow
import androidx.compose.material.icons.rounded.Repeat
import androidx.compose.material.icons.rounded.RepeatOne
import androidx.compose.material.icons.rounded.Shuffle
import androidx.compose.material.icons.rounded.SkipNext
import androidx.compose.material.icons.rounded.SkipPrevious
import androidx.compose.material.icons.rounded.Smartphone
import androidx.compose.material.icons.rounded.Speed
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Slider
import androidx.compose.material3.SliderDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.sin
import com.modernmusic.android.model.Lyrics
import com.modernmusic.android.model.OutputMode
import com.modernmusic.android.model.RemoteConnectionStatus
import com.modernmusic.android.player.LyricsClient
import com.modernmusic.android.player.PlayerCoordinator
import com.modernmusic.android.ui.components.EmptyBox
import com.modernmusic.android.ui.components.LoadingBox
import com.modernmusic.android.ui.components.TrackArt
import com.modernmusic.android.ui.components.fmtTime
import com.modernmusic.android.ui.theme.AccentOrange
import com.modernmusic.android.ui.theme.AccentPink
import com.modernmusic.android.ui.theme.AccentSoft
import com.modernmusic.android.ui.theme.BgDark
import com.modernmusic.android.ui.theme.PanelDark
import com.modernmusic.android.ui.theme.RaisedDark
import com.modernmusic.android.ui.theme.SurfaceDark
import com.modernmusic.android.ui.theme.TextFaint
import com.modernmusic.android.ui.theme.TextMuted
import com.modernmusic.android.ui.theme.TextPrimary

internal object NowPlayingSwipeGesture {
  /** Returns +1 to advance next (left swipe), -1 to go previous (right swipe), or 0 if below threshold. */
  fun resolveDirection(totalDragPx: Float, thresholdPx: Float): Int = when {
    totalDragPx <= -thresholdPx -> 1
    totalDragPx >= thresholdPx -> -1
    else -> 0
  }
}

@Composable
fun MiniPlayerBar(
  coordinator: PlayerCoordinator,
  onExpand: () -> Unit
) {
  val snap by coordinator.playback.collectAsState()
  val outputMode by coordinator.outputMode.collectAsState()
  val conn by coordinator.remote.connectionStatus.collectAsState()
  val desktop by coordinator.remote.connectedDesktop.collectAsState()
  val item = snap.queue.getOrNull(snap.index) ?: return
  val playing = snap.status == "playing" || snap.status == "loading" || snap.status == "buffering"
  val progress = if (snap.duration > 0) (snap.time / snap.duration).toFloat().coerceIn(0f, 1f) else 0f

  Surface(
    color = PanelDark,
    tonalElevation = 4.dp,
    modifier = Modifier
      .fillMaxWidth()
      .padding(horizontal = 8.dp, vertical = 4.dp)
      .clip(RoundedCornerShape(16.dp))
      .clickable(onClick = onExpand)
  ) {
    Column {
      Row(
        modifier = Modifier.fillMaxWidth().padding(horizontal = 10.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically
      ) {
        TrackArt(url = item.track.thumb, size = 46.dp, cornerRadius = 8.dp)
        Spacer(Modifier.width(10.dp))
        Column(modifier = Modifier.weight(1f)) {
          Text(
            text = item.track.title,
            style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.SemiBold),
            color = TextPrimary,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis
          )
          val sub = buildString {
            append(item.track.artistNames())
            if (outputMode == OutputMode.DESKTOP && conn == RemoteConnectionStatus.CONNECTED) {
              append(" • On ${desktop?.serverName ?: "Desktop"}")
            }
          }
          Text(
            text = sub,
            style = MaterialTheme.typography.bodySmall,
            color = if (outputMode == OutputMode.DESKTOP && conn == RemoteConnectionStatus.CONNECTED) AccentOrange else TextMuted,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis
          )
        }
        IconButton(onClick = { coordinator.toggle() }) {
          if (snap.status == "loading" || snap.status == "buffering") {
            CircularProgressIndicator(color = AccentPink, modifier = Modifier.size(20.dp), strokeWidth = 2.dp)
          } else {
            Icon(
              imageVector = if (playing) Icons.Rounded.Pause else Icons.Rounded.PlayArrow,
              contentDescription = if (playing) "Pause" else "Play",
              tint = TextPrimary
            )
          }
        }
        IconButton(onClick = { coordinator.next() }) {
          Icon(Icons.Rounded.SkipNext, contentDescription = "Next", tint = TextPrimary)
        }
      }
      LinearProgressIndicator(
        progress = { progress },
        color = AccentPink,
        trackColor = SurfaceDark,
        modifier = Modifier.fillMaxWidth().height(2.5.dp)
      )
    }
  }
}

@Composable
fun NowPlayingSheet(
  coordinator: PlayerCoordinator,
  onOpenConnect: () -> Unit,
  onOpenAlbum: (String) -> Unit,
  onOpenArtist: (String) -> Unit,
  onDismiss: () -> Unit
) {
  val snap by coordinator.playback.collectAsState()
  val outputMode by coordinator.outputMode.collectAsState()
  val conn by coordinator.remote.connectionStatus.collectAsState()
  val desktop by coordinator.remote.connectedDesktop.collectAsState()
  val likedIds by coordinator.likedIds.collectAsState()
  val hostRole by coordinator.hostRole.collectAsState()
  val vizFrame by coordinator.vizFrames.collectAsState()
  val isGuest = conn == RemoteConnectionStatus.CONNECTED && hostRole == "guest"

  val item = snap.queue.getOrNull(snap.index)
  val track = item?.track
  val isPlaying = snap.status == "playing" || snap.status == "loading" || snap.status == "buffering"
  val isLiked = track != null && likedIds.contains(track.videoId)

  var selectedTab by remember { mutableIntStateOf(0) } // 0 = Player, 1 = Queue, 2 = Lyrics, 3 = Visualizer
  var vizMode by remember { mutableIntStateOf(0) } // 0 = Bars, 1 = Wave, 2 = Ring

  DisposableEffect(selectedTab, outputMode, conn) {
    val active = selectedTab == 3 && outputMode == OutputMode.DESKTOP && conn == RemoteConnectionStatus.CONNECTED
    coordinator.setVisualizerActive(active)
    onDispose { coordinator.setVisualizerActive(false) }
  }
  var speedMenu by remember { mutableStateOf(false) }
  var sleepMenu by remember { mutableStateOf(false) }
  val swallowClick = remember { MutableInteractionSource() }

  BackHandler(onBack = onDismiss)

  Box(
    modifier = Modifier
      .fillMaxSize()
      .clickable(interactionSource = swallowClick, indication = null) {}
      .background(
        Brush.verticalGradient(
          listOf(
            Color(0xFF281320),
            BgDark,
            BgDark
          )
        )
      )
      .statusBarsPadding()
      .navigationBarsPadding()
  ) {
      Column(modifier = Modifier.fillMaxSize().padding(horizontal = 18.dp)) {
        // Header: collapse, device pill, speed/sleep
        Row(
          modifier = Modifier.fillMaxWidth().padding(vertical = 8.dp),
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.SpaceBetween
        ) {
          IconButton(onClick = onDismiss) {
            Icon(Icons.Rounded.KeyboardArrowDown, contentDescription = "Minimize", tint = TextPrimary)
          }

          Surface(
            onClick = onOpenConnect,
            modifier = Modifier.weight(1f, fill = false).padding(horizontal = 4.dp),
            shape = RoundedCornerShape(999.dp),
            color = if (outputMode == OutputMode.DESKTOP && conn == RemoteConnectionStatus.CONNECTED) AccentSoft else SurfaceDark
          ) {
            Row(
              modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp),
              verticalAlignment = Alignment.CenterVertically,
              horizontalArrangement = Arrangement.spacedBy(6.dp)
            ) {
              Icon(
                imageVector = if (outputMode == OutputMode.DESKTOP) Icons.Rounded.Laptop else Icons.Rounded.Smartphone,
                contentDescription = null,
                tint = if (outputMode == OutputMode.DESKTOP) AccentPink else TextPrimary,
                modifier = Modifier.size(16.dp)
              )
              Text(
                text = if (outputMode == OutputMode.DESKTOP && conn == RemoteConnectionStatus.CONNECTED) {
                  "Remote: ${desktop?.serverName ?: "Desktop"}"
                } else {
                  "Playing on ${coordinator.prefs.deviceName}"
                },
                style = MaterialTheme.typography.labelMedium,
                color = if (outputMode == OutputMode.DESKTOP) AccentPink else TextPrimary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
              )
            }
          }

          Row {
            Box {
              IconButton(onClick = { speedMenu = true }) {
                Icon(Icons.Rounded.Speed, contentDescription = "Speed", tint = if (snap.rate != 1.0) AccentPink else TextMuted)
              }
              DropdownMenu(expanded = speedMenu, onDismissRequest = { speedMenu = false }, containerColor = RaisedDark) {
                listOf(0.5, 0.75, 1.0, 1.25, 1.5, 2.0).forEach { r ->
                  DropdownMenuItem(
                    text = { Text(if (r == 1.0) "Normal (1×)" else "${r}×", color = if (snap.rate == r) AccentPink else TextPrimary) },
                    onClick = { speedMenu = false; coordinator.setRate(r) }
                  )
                }
              }
            }
            Box {
              val sleepActive = snap.sleepUntil != null || snap.sleepTrackEnd
              IconButton(onClick = { sleepMenu = true }) {
                Icon(Icons.Rounded.Bedtime, contentDescription = "Sleep timer", tint = if (sleepActive) AccentPink else TextMuted)
              }
              DropdownMenu(expanded = sleepMenu, onDismissRequest = { sleepMenu = false }, containerColor = RaisedDark) {
                listOf("15" to "15 minutes", "30" to "30 minutes", "45" to "45 minutes", "60" to "1 hour", "track" to "End of track").forEach { (spec, label) ->
                  DropdownMenuItem(
                    text = { Text(label) },
                    onClick = { sleepMenu = false; coordinator.setSleep(spec) }
                  )
                }
                if (sleepActive) {
                  DropdownMenuItem(
                    text = { Text("Turn off sleep timer", color = AccentPink) },
                    onClick = { sleepMenu = false; coordinator.setSleep(null) }
                  )
                }
              }
            }
          }
        }

        // Mode tabs: Player / Queue / Lyrics / Visualizer
        Row(
          modifier = Modifier.fillMaxWidth().padding(bottom = 10.dp).horizontalScroll(rememberScrollState()),
          horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.CenterHorizontally)
        ) {
          FilterChip(
            selected = selectedTab == 0,
            onClick = { selectedTab = 0 },
            label = { Text("Now Playing") }
          )
          FilterChip(
            selected = selectedTab == 1,
            onClick = { selectedTab = 1 },
            leadingIcon = { Icon(Icons.AutoMirrored.Rounded.QueueMusic, null, modifier = Modifier.size(16.dp)) },
            label = { Text("Queue (${snap.queue.size})") }
          )
          FilterChip(
            selected = selectedTab == 2,
            onClick = { selectedTab = 2 },
            leadingIcon = { Icon(Icons.Rounded.Lyrics, null, modifier = Modifier.size(16.dp)) },
            label = { Text("Lyrics") }
          )
          FilterChip(
            selected = selectedTab == 3,
            onClick = { selectedTab = 3 },
            leadingIcon = { Icon(Icons.Rounded.GraphicEq, null, modifier = Modifier.size(16.dp)) },
            label = { Text("Visualizer") }
          )
        }

        when (selectedTab) {
          0 -> {
            Column(
              modifier = Modifier.weight(1f).fillMaxWidth(),
              verticalArrangement = Arrangement.SpaceEvenly,
              horizontalAlignment = Alignment.CenterHorizontally
            ) {
              val density = LocalDensity.current
              val swipeThresholdPx = remember(density) { with(density) { 80.dp.toPx() } }
              val maxDragPx = swipeThresholdPx * 1.8f
              var dragOffsetX by remember(track?.videoId) { mutableFloatStateOf(0f) }
              val animatedOffsetX by animateFloatAsState(
                targetValue = dragOffsetX,
                animationSpec = spring(stiffness = Spring.StiffnessMediumLow),
                label = "nowPlayingSwipeOffset"
              )
              val canSwipeTracks = track != null && !isGuest

              Column(
                modifier = Modifier
                  .fillMaxWidth()
                  .pointerInput(track?.videoId, canSwipeTracks, swipeThresholdPx) {
                    if (!canSwipeTracks) return@pointerInput
                    var accumulated = 0f
                    detectHorizontalDragGestures(
                      onDragStart = { accumulated = 0f },
                      onHorizontalDrag = { change, dragAmount ->
                        change.consume()
                        accumulated = (accumulated + dragAmount).coerceIn(-maxDragPx, maxDragPx)
                        dragOffsetX = accumulated
                      },
                      onDragCancel = {
                        accumulated = 0f
                        dragOffsetX = 0f
                      },
                      onDragEnd = {
                        val dir = NowPlayingSwipeGesture.resolveDirection(accumulated, swipeThresholdPx)
                        accumulated = 0f
                        dragOffsetX = 0f
                        when {
                          dir > 0 -> coordinator.next()
                          dir < 0 -> coordinator.prev()
                        }
                      }
                    )
                  }
                  .graphicsLayer {
                    translationX = animatedOffsetX
                    alpha = (1f - (abs(animatedOffsetX) / (swipeThresholdPx * 2.6f))).coerceIn(0.45f, 1f)
                  },
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(16.dp)
              ) {
                TrackArt(
                  url = track?.thumb,
                  size = 276.dp,
                  cornerRadius = 22.dp
                )

                // Title, artist, like
                Row(
                  modifier = Modifier.fillMaxWidth(),
                  verticalAlignment = Alignment.CenterVertically
                ) {
                  Column(modifier = Modifier.weight(1f)) {
                    Text(
                      text = track?.title ?: "Nothing playing",
                      style = MaterialTheme.typography.headlineSmall.copy(fontWeight = FontWeight.Bold),
                      color = TextPrimary,
                      maxLines = 1,
                      overflow = TextOverflow.Ellipsis,
                      modifier = Modifier.clickable(enabled = track?.album?.id != null) {
                        track?.album?.id?.let { id ->
                          onDismiss()
                          onOpenAlbum(id)
                        }
                      }
                    )
                    Spacer(Modifier.height(2.dp))
                    Text(
                      text = if (snap.ad) "Advertisement" else track?.artistNames() ?: "Pick a song or connect to desktop",
                      style = MaterialTheme.typography.bodyLarge,
                      color = TextMuted,
                      maxLines = 1,
                      overflow = TextOverflow.Ellipsis,
                      modifier = Modifier.clickable(enabled = track?.artists?.firstOrNull()?.id != null) {
                        track?.artists?.firstOrNull()?.id?.let { id ->
                          onDismiss()
                          onOpenArtist(id)
                        }
                      }
                    )
                  }
                  if (track != null) {
                    IconButton(onClick = { coordinator.toggleLike(track) }) {
                      Icon(
                        imageVector = if (isLiked) Icons.Rounded.Favorite else Icons.Rounded.FavoriteBorder,
                        contentDescription = "Like",
                        tint = if (isLiked) AccentPink else TextMuted
                      )
                    }
                  }
                }
              }

              // Seekbar
              var draggingValue by remember { mutableStateOf<Float?>(null) }
              val effectiveDur = when {
                snap.duration > 0 -> snap.duration
                (track?.duration ?: 0) > 0 -> track!!.duration!!.toDouble()
                else -> 0.0
              }
              val maxDur = effectiveDur.toFloat().coerceAtLeast(1f)
              val sliderPos = when {
                effectiveDur <= 0.0 -> 0f
                else -> draggingValue ?: snap.time.toFloat().coerceIn(0f, maxDur)
              }

              Column(modifier = Modifier.fillMaxWidth()) {
                Slider(
                  value = sliderPos,
                  onValueChange = { draggingValue = it },
                  onValueChangeFinished = {
                    val v = draggingValue ?: return@Slider
                    draggingValue = null
                    coordinator.seek(v.toDouble())
                  },
                  valueRange = 0f..maxDur,
                  enabled = track != null && effectiveDur > 0 && !snap.ad,
                  colors = SliderDefaults.colors(
                    thumbColor = AccentPink,
                    activeTrackColor = AccentPink,
                    inactiveTrackColor = SurfaceDark
                  )
                )
                Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                  Text(fmtTime(if (effectiveDur > 0) sliderPos.toDouble() else snap.time).ifBlank { "0:00" }, style = MaterialTheme.typography.labelSmall, color = TextMuted)
                  Text(if (snap.ad) "Ad" else fmtTime(effectiveDur).ifBlank { "0:00" }, style = MaterialTheme.typography.labelSmall, color = TextMuted)
                }
              }

              // Transport controls
              Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
              ) {
                IconButton(onClick = { coordinator.toggleShuffle() }, enabled = !isGuest) {
                  Icon(Icons.Rounded.Shuffle, contentDescription = "Shuffle", tint = if (snap.shuffle) AccentPink else TextMuted)
                }
                IconButton(onClick = { coordinator.prev() }, enabled = track != null && !isGuest, modifier = Modifier.size(48.dp)) {
                  Icon(Icons.Rounded.SkipPrevious, contentDescription = "Previous", tint = TextPrimary, modifier = Modifier.size(34.dp))
                }
                Surface(
                  onClick = { coordinator.toggle() },
                  enabled = track != null && !isGuest,
                  shape = CircleShape,
                  color = if (isGuest) RaisedDark else AccentPink,
                  modifier = Modifier.size(66.dp)
                ) {
                  Box(contentAlignment = Alignment.Center) {
                    if (snap.status == "loading" || snap.status == "buffering") {
                      CircularProgressIndicator(color = Color.White, modifier = Modifier.size(28.dp), strokeWidth = 3.dp)
                    } else {
                      Icon(
                        imageVector = if (isPlaying) Icons.Rounded.Pause else Icons.Rounded.PlayArrow,
                        contentDescription = if (isPlaying) "Pause" else "Play",
                        tint = Color.White,
                        modifier = Modifier.size(34.dp)
                      )
                    }
                  }
                }
                IconButton(onClick = { coordinator.next() }, enabled = track != null && !isGuest, modifier = Modifier.size(48.dp)) {
                  Icon(Icons.Rounded.SkipNext, contentDescription = "Next", tint = TextPrimary, modifier = Modifier.size(34.dp))
                }
                IconButton(onClick = { coordinator.cycleRepeat() }, enabled = !isGuest) {
                  Icon(
                    imageVector = if (snap.repeat == "one") Icons.Rounded.RepeatOne else Icons.Rounded.Repeat,
                    contentDescription = "Repeat",
                    tint = if (snap.repeat != "off") AccentPink else TextMuted
                  )
                }
              }

              if (isGuest) {
                Text(
                  "Guest mode: use Search or Library to add songs to the queue",
                  style = MaterialTheme.typography.bodySmall,
                  color = AccentOrange
                )
              }

              // Volume & Autoplay row (great for controlling Desktop speaker volume from bed/couch!)
              var volDrag by remember(snap.volume) { mutableFloatStateOf(snap.volume.toFloat()) }
              Row(
                modifier = Modifier.fillMaxWidth().padding(bottom = 8.dp),
                verticalAlignment = Alignment.CenterVertically
              ) {
                IconButton(onClick = { coordinator.toggleMute() }) {
                  Icon(
                    imageVector = if (snap.muted || snap.volume == 0) Icons.AutoMirrored.Rounded.VolumeOff else Icons.AutoMirrored.Rounded.VolumeUp,
                    contentDescription = "Mute",
                    tint = TextMuted
                  )
                }
                Slider(
                  value = if (snap.muted) 0f else volDrag,
                  onValueChange = { volDrag = it },
                  onValueChangeFinished = { coordinator.setVolume(volDrag.toInt()) },
                  valueRange = 0f..100f,
                  modifier = Modifier.weight(1f),
                  colors = SliderDefaults.colors(
                    thumbColor = TextPrimary,
                    activeTrackColor = AccentOrange,
                    inactiveTrackColor = SurfaceDark
                  )
                )
                IconButton(onClick = { coordinator.toggleAutoplay() }) {
                  Icon(
                    Icons.Rounded.AllInclusive,
                    contentDescription = "Autoplay radio",
                    tint = if (snap.autoplay) AccentPink else TextFaint
                  )
                }
              }
            }
          }

          1 -> {
            // Queue tab
            Column(modifier = Modifier.weight(1f).fillMaxWidth()) {
              Row(
                modifier = Modifier.fillMaxWidth().padding(bottom = 8.dp),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
              ) {
                val upNext = (snap.queue.size - snap.index - 1).coerceAtLeast(0)
                Text("$upNext up next", style = MaterialTheme.typography.titleSmall, color = TextMuted)
                Row {
                  if (!isGuest && upNext > 0) {
                    TextButton(onClick = { coordinator.clearUpcoming() }) {
                      Text("Clear upcoming", color = TextMuted)
                    }
                  }
                  if (!isGuest && snap.queue.isNotEmpty()) {
                    IconButton(onClick = { coordinator.clearQueue() }) {
                      Icon(Icons.Rounded.DeleteSweep, contentDescription = "Clear queue", tint = TextMuted)
                    }
                  }
                }
              }

              if (snap.queue.isEmpty()) {
                EmptyBox("Queue is empty")
              } else {
                val listState = rememberLazyListState()
                LaunchedEffect(snap.index) {
                  if (snap.index in snap.queue.indices) {
                    listState.animateScrollToItem(snap.index)
                  }
                }
                LazyColumn(
                  state = listState,
                  modifier = Modifier.fillMaxSize(),
                  contentPadding = PaddingValues(bottom = 16.dp)
                ) {
                  itemsIndexed(snap.queue, key = { idx, q -> "${q.uid}:$idx" }) { i, qItem ->
                    val current = i == snap.index
                    Row(
                      modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(10.dp))
                        .background(if (current) AccentSoft else Color.Transparent)
                        .clickable(enabled = !isGuest) { coordinator.jumpTo(qItem.uid) }
                        .padding(horizontal = 8.dp, vertical = 6.dp),
                      verticalAlignment = Alignment.CenterVertically
                    ) {
                      TrackArt(url = qItem.track.thumb, size = 42.dp, cornerRadius = 6.dp)
                      Spacer(Modifier.width(10.dp))
                      Column(modifier = Modifier.weight(1f)) {
                        Text(
                          text = qItem.track.title,
                          style = MaterialTheme.typography.bodyMedium.copy(fontWeight = if (current) FontWeight.Bold else FontWeight.Medium),
                          color = if (current) AccentPink else TextPrimary,
                          maxLines = 1,
                          overflow = TextOverflow.Ellipsis
                        )
                        Text(
                          text = (if (qItem.auto == true) "Autoplay • " else "") + qItem.track.artistNames(),
                          style = MaterialTheme.typography.bodySmall,
                          color = TextMuted,
                          maxLines = 1,
                          overflow = TextOverflow.Ellipsis
                        )
                      }
                      if (!isGuest && i > 0) {
                        IconButton(
                          onClick = {
                            val beforeUid = snap.queue.getOrNull(i - 1)?.uid
                            coordinator.moveInQueue(listOf(qItem.uid), beforeUid)
                          },
                          modifier = Modifier.size(32.dp)
                        ) {
                          Icon(Icons.Rounded.ArrowUpward, contentDescription = "Move up", tint = TextFaint, modifier = Modifier.size(16.dp))
                        }
                      }
                      if (!isGuest && i < snap.queue.lastIndex) {
                        IconButton(
                          onClick = {
                            val beforeUid = snap.queue.getOrNull(i + 2)?.uid
                            coordinator.moveInQueue(listOf(qItem.uid), beforeUid)
                          },
                          modifier = Modifier.size(32.dp)
                        ) {
                          Icon(Icons.Rounded.ArrowDownward, contentDescription = "Move down", tint = TextFaint, modifier = Modifier.size(16.dp))
                        }
                      }
                      if (!isGuest) {
                        IconButton(
                          onClick = { coordinator.removeFromQueue(listOf(qItem.uid)) },
                          modifier = Modifier.size(32.dp)
                        ) {
                          Icon(Icons.Rounded.Close, contentDescription = "Remove", tint = TextMuted, modifier = Modifier.size(16.dp))
                        }
                      }
                    }
                  }
                }
              }
            }
          }

          2 -> {
            // Synced Lyrics tab
            var lyrics by remember(track?.videoId) { mutableStateOf<Lyrics?>(null) }
            var loading by remember(track?.videoId) { mutableStateOf(false) }

            LaunchedEffect(track?.videoId) {
              if (track == null) {
                lyrics = null
                return@LaunchedEffect
              }
              loading = true
              lyrics = runCatching {
                coordinator.yt.lyrics(track.title, track.artistNames(), track.album?.name, track.duration)
              }.getOrNull()
              loading = false
            }

            Box(modifier = Modifier.weight(1f).fillMaxWidth()) {
              when {
                track == null -> EmptyBox("Play a song to view lyrics")
                loading -> LoadingBox("Looking up lyrics…")
                lyrics?.synced != null -> {
                  val lines = remember(lyrics?.synced) { LyricsClient.parseLrc(lyrics?.synced.orEmpty()) }
                  val currentIdx = lines.indexOfLast { it.atSeconds <= snap.time + 0.25 }
                  val lrcListState = rememberLazyListState()
                  LaunchedEffect(currentIdx) {
                    if (currentIdx >= 0) lrcListState.animateScrollToItem((currentIdx - 2).coerceAtLeast(0))
                  }
                  LazyColumn(
                    state = lrcListState,
                    modifier = Modifier.fillMaxSize(),
                    contentPadding = PaddingValues(vertical = 24.dp),
                    verticalArrangement = Arrangement.spacedBy(14.dp)
                  ) {
                    itemsIndexed(lines) { i, line ->
                      Text(
                        text = line.text.ifBlank { "♪" },
                        style = MaterialTheme.typography.titleMedium.copy(
                          fontWeight = if (i == currentIdx) FontWeight.Bold else FontWeight.Normal
                        ),
                        color = when {
                          i == currentIdx -> AccentPink
                          i < currentIdx -> TextFaint
                          else -> TextMuted
                        },
                        modifier = Modifier
                          .fillMaxWidth()
                          .clip(RoundedCornerShape(8.dp))
                          .clickable { coordinator.seek(line.atSeconds) }
                          .padding(horizontal = 8.dp, vertical = 4.dp)
                      )
                    }
                  }
                }
                !lyrics?.plain.isNullOrBlank() -> {
                  Column(modifier = Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(12.dp)) {
                    Text(lyrics?.plain.orEmpty(), style = MaterialTheme.typography.bodyLarge, color = TextPrimary)
                  }
                }
                lyrics?.instrumental == true -> EmptyBox("This track is instrumental")
                else -> EmptyBox("No lyrics found for this song")
              }
            }
          }

          3 -> {
            // Audio Visualizer tab
            Column(modifier = Modifier.weight(1f).fillMaxWidth()) {
              Row(
                modifier = Modifier.fillMaxWidth().padding(bottom = 12.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.CenterHorizontally)
              ) {
                listOf("Bars", "Wave", "Ring").forEachIndexed { idx, label ->
                  FilterChip(
                    selected = vizMode == idx,
                    onClick = { vizMode = idx },
                    label = { Text(label) }
                  )
                }
              }

              var phase by remember { mutableFloatStateOf(0f) }
              LaunchedEffect(isPlaying, selectedTab) {
                if (selectedTab != 3) return@LaunchedEffect
                while (true) {
                  withFrameNanos {
                    phase += if (isPlaying) 0.045f else 0.01f
                  }
                }
              }

              Surface(
                color = SurfaceDark.copy(alpha = 0.72f),
                shape = RoundedCornerShape(22.dp),
                modifier = Modifier.weight(1f).fillMaxWidth()
              ) {
                Box(modifier = Modifier.fillMaxSize().padding(14.dp)) {
                  val liveBins = if (outputMode == OutputMode.DESKTOP) vizFrame?.bins.orEmpty() else emptyList()
                  val liveWave = if (outputMode == OutputMode.DESKTOP) vizFrame?.wave.orEmpty() else emptyList()
                  val usingLive = liveBins.isNotEmpty() || liveWave.isNotEmpty()

                  Canvas(modifier = Modifier.fillMaxSize()) {
                    val w = size.width
                    val h = size.height
                    if (w <= 0f || h <= 0f) return@Canvas

                    val count = 48
                    val values = FloatArray(count) { i ->
                      if (liveBins.isNotEmpty()) {
                        val src = (i * liveBins.size) / count
                        liveBins[src.coerceIn(0, liveBins.lastIndex)].toFloat().coerceIn(0.03f, 1f)
                      } else if (isPlaying) {
                        val f = i.toFloat() / count
                        val b = 0.35f +
                          0.28f * sin(phase * 1.8f + f * 9f) +
                          0.18f * cos(phase * 3.1f - f * 15f) +
                          0.12f * sin(phase * 4.7f + f * 23f)
                        b.coerceIn(0.06f, 0.95f)
                      } else {
                        (0.06f + 0.03f * sin(phase + i * 0.4f)).coerceIn(0.04f, 0.14f)
                      }
                    }

                    when (vizMode) {
                      0 -> {
                        val gap = w / count
                        val barW = (gap * 0.62f).coerceAtLeast(3f)
                        for (i in 0 until count) {
                          val mag = values[i]
                          val barH = (h * 0.85f * mag).coerceAtLeast(8f)
                          val x = i * gap + (gap - barW) / 2f
                          val y = h - barH - h * 0.06f
                          val c = if (i % 3 == 0) AccentPink else if (i % 3 == 1) Color(0xFFFF7A59) else AccentOrange
                          drawRoundRect(
                            color = c.copy(alpha = 0.88f),
                            topLeft = Offset(x, y),
                            size = Size(barW, barH),
                            cornerRadius = CornerRadius(barW / 2f, barW / 2f)
                          )
                        }
                      }
                      1 -> {
                        val path = Path()
                        val pts = if (liveWave.isNotEmpty()) liveWave.size.coerceAtMost(128) else 96
                        for (i in 0 until pts) {
                          val x = (i.toFloat() / (pts - 1)) * w
                          val amp = if (liveWave.isNotEmpty()) {
                            val src = (i * liveWave.size) / pts
                            liveWave[src.coerceIn(0, liveWave.lastIndex)].toFloat() * (h * 0.36f)
                          } else {
                            val t = i.toFloat() / pts
                            val scale = if (isPlaying) h * 0.28f else h * 0.04f
                            sin(phase * 2.4f + t * 14f) * cos(phase * 1.1f - t * 6f) * scale
                          }
                          val y = (h / 2f + amp).coerceIn(12f, h - 12f)
                          if (i == 0) path.moveTo(x, y) else path.lineTo(x, y)
                        }
                        drawPath(
                          path = path,
                          brush = Brush.horizontalGradient(listOf(AccentPink, AccentOrange, Color(0xFF7C9CFF))),
                          style = Stroke(width = 6f, cap = StrokeCap.Round)
                        )
                      }
                      else -> {
                        val cx = w / 2f
                        val cy = h / 2f
                        val baseR = minOf(w, h) * 0.26f
                        for (i in 0 until count) {
                          val angle = (i.toFloat() / count) * (2f * PI.toFloat()) - (PI.toFloat() / 2f)
                          val len = baseR * (0.25f + values[i] * 0.85f)
                          val sx = cx + cos(angle) * baseR
                          val sy = cy + sin(angle) * baseR
                          val ex = cx + cos(angle) * (baseR + len)
                          val ey = cy + sin(angle) * (baseR + len)
                          val c = if (i % 2 == 0) AccentPink else AccentOrange
                          drawLine(color = c.copy(alpha = 0.9f), start = Offset(sx, sy), end = Offset(ex, ey), strokeWidth = 5f, cap = StrokeCap.Round)
                        }
                        drawCircle(color = AccentSoft, radius = baseR * 0.9f, center = Offset(cx, cy))
                      }
                    }
                  }

                  Row(
                    modifier = Modifier.align(Alignment.BottomCenter).fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                  ) {
                    Text(
                      text = track?.title ?: "No track",
                      style = MaterialTheme.typography.labelMedium,
                      color = TextPrimary,
                      maxLines = 1,
                      overflow = TextOverflow.Ellipsis,
                      modifier = Modifier.weight(1f).padding(end = 8.dp)
                    )
                    Surface(color = RaisedDark, shape = RoundedCornerShape(999.dp)) {
                      Text(
                        text = if (usingLive) "Live desktop audio" else if (outputMode == OutputMode.DESKTOP) "Waiting for desktop FFT…" else "Ambient local visualizer",
                        style = MaterialTheme.typography.labelSmall,
                        color = if (usingLive) AccentPink else TextMuted,
                        modifier = Modifier.padding(horizontal = 10.dp, vertical = 4.dp)
                      )
                    }
                  }
                }
              }
            }
          }
        }
      }
    }
}
