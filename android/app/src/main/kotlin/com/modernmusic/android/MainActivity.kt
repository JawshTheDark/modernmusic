package com.modernmusic.android

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.os.Build
import android.os.Bundle
import android.view.KeyEvent
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.Surface
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.core.content.ContextCompat
import com.modernmusic.android.remote.DesktopRemoteClient
import com.modernmusic.android.remote.QrPairInfo
import com.modernmusic.android.ui.ModernMusicRoot
import com.modernmusic.android.ui.theme.BgDark
import com.modernmusic.android.ui.theme.ModernMusicTheme

class MainActivity : ComponentActivity() {
  private var pendingQr by mutableStateOf<QrPairInfo?>(null)

  private val notifLauncher = registerForActivityResult(ActivityResultContracts.RequestPermission()) { }

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    enableEdgeToEdge(
      statusBarStyle = SystemBarStyle.dark(Color.TRANSPARENT),
      navigationBarStyle = SystemBarStyle.dark(Color.TRANSPARENT)
    )
    handleIntent(intent)

    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      if (ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
        notifLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
      }
    }

    val coordinator = (application as ModernMusicApp).coordinator

    setContent {
      ModernMusicTheme {
        Surface(modifier = Modifier.fillMaxSize(), color = BgDark) {
          ModernMusicRoot(
            coordinator = coordinator,
            pendingQr = pendingQr,
            onConsumePendingQr = { pendingQr = null }
          )
        }
      }
    }
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    handleIntent(intent)
  }

  override fun dispatchKeyEvent(event: KeyEvent): Boolean {
    if (event.keyCode == KeyEvent.KEYCODE_VOLUME_UP || event.keyCode == KeyEvent.KEYCODE_VOLUME_DOWN) {
      val coord = (application as ModernMusicApp).coordinator
      if (coord.isRemoteMode()) {
        if (event.action == KeyEvent.ACTION_DOWN) {
          val delta = if (event.keyCode == KeyEvent.KEYCODE_VOLUME_UP) 5 else -5
          coord.adjustRemoteVolume(delta)
        }
        return true
      }
    }
    return super.dispatchKeyEvent(event)
  }

  private fun handleIntent(intent: Intent?) {
    val raw = intent?.dataString ?: return
    val qr = DesktopRemoteClient.parseQrPayload(raw)
    if (qr != null) pendingQr = qr
  }
}
