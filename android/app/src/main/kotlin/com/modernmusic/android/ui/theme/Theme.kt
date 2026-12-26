package com.modernmusic.android.ui.theme

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable

private val ModernColorScheme = darkColorScheme(
  primary = AccentPink,
  onPrimary = TextPrimary,
  secondary = AccentOrange,
  onSecondary = BgDark,
  background = BgDark,
  onBackground = TextPrimary,
  surface = PanelDark,
  onSurface = TextPrimary,
  surfaceVariant = RaisedDark,
  onSurfaceVariant = TextMuted,
  outline = LineDark,
  error = DangerRed
)

@Composable
fun ModernMusicTheme(content: @Composable () -> Unit) {
  MaterialTheme(
    colorScheme = ModernColorScheme,
    typography = Typography,
    content = content
  )
}
