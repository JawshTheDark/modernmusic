package com.modernmusic.android.ui.components

import android.Manifest
import android.content.pm.PackageManager
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.camera.core.CameraSelector
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.ImageProxy
import androidx.camera.core.Preview
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.view.PreviewView
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material3.Button
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.core.content.ContextCompat
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.google.zxing.BinaryBitmap
import com.google.zxing.MultiFormatReader
import com.google.zxing.PlanarYUVLuminanceSource
import com.google.zxing.common.HybridBinarizer
import com.modernmusic.android.remote.DesktopRemoteClient
import com.modernmusic.android.remote.QrPairInfo
import com.modernmusic.android.ui.theme.AccentPink
import com.modernmusic.android.ui.theme.BgDark
import com.modernmusic.android.ui.theme.TextMuted
import com.modernmusic.android.ui.theme.TextPrimary
import java.util.concurrent.Executors

@Composable
fun QrScannerDialog(
  onScanned: (QrPairInfo) -> Unit,
  onDismiss: () -> Unit
) {
  val context = LocalContext.current
  val lifecycleOwner = LocalLifecycleOwner.current
  var hasCamera by remember {
    mutableStateOf(
      ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED
    )
  }
  val launcher = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
    hasCamera = granted
  }
  var statusText by remember { mutableStateOf("Point your camera at the QR code on Modern Music Desktop") }
  var delivered by remember { mutableStateOf(false) }

  LaunchedEffect(Unit) {
    if (!hasCamera) launcher.launch(Manifest.permission.CAMERA)
  }

  Dialog(
    onDismissRequest = onDismiss,
    properties = DialogProperties(usePlatformDefaultWidth = false)
  ) {
    Surface(
      modifier = Modifier.fillMaxSize(),
      color = BgDark
    ) {
      Column(modifier = Modifier.fillMaxSize().padding(16.dp)) {
        Row(
          modifier = Modifier.fillMaxWidth(),
          horizontalArrangement = Arrangement.SpaceBetween,
          verticalAlignment = Alignment.CenterVertically
        ) {
          Text("Scan Desktop QR Code", style = MaterialTheme.typography.titleLarge, color = TextPrimary)
          IconButton(onClick = onDismiss) {
            Icon(Icons.Rounded.Close, contentDescription = "Close", tint = TextPrimary)
          }
        }
        Spacer(Modifier.height(12.dp))

        if (!hasCamera) {
          Column(
            modifier = Modifier.fillMaxSize(),
            verticalArrangement = Arrangement.Center,
            horizontalAlignment = Alignment.CenterHorizontally
          ) {
            Text("Camera permission is needed to scan QR codes.", color = TextMuted)
            Spacer(Modifier.height(12.dp))
            Button(onClick = { launcher.launch(Manifest.permission.CAMERA) }) {
              Text("Grant camera access")
            }
          }
        } else {
          val executor = remember { Executors.newSingleThreadExecutor() }
          DisposableEffect(Unit) {
            onDispose { executor.shutdown() }
          }

          Box(
            modifier = Modifier
              .weight(1f)
              .fillMaxWidth()
              .clip(RoundedCornerShape(20.dp))
          ) {
            AndroidView(
              modifier = Modifier.fillMaxSize(),
              factory = { ctx ->
                val previewView = PreviewView(ctx)
                val future = ProcessCameraProvider.getInstance(ctx)
                future.addListener({
                  val provider = future.get()
                  val preview = Preview.Builder().build().apply {
                    surfaceProvider = previewView.surfaceProvider
                  }
                  val analyzer = ImageAnalysis.Builder()
                    .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
                    .build()
                  val reader = MultiFormatReader()
                  analyzer.setAnalyzer(executor) { proxy ->
                    val decoded = decodeQr(proxy, reader)
                    proxy.close()
                    if (decoded != null && !delivered) {
                      val info = DesktopRemoteClient.parseQrPayload(decoded)
                      if (info != null) {
                        delivered = true
                        previewView.post { onScanned(info) }
                      } else {
                        previewView.post { statusText = "Not a Modern Music pairing code" }
                      }
                    }
                  }
                  runCatching {
                    provider.unbindAll()
                    provider.bindToLifecycle(lifecycleOwner, CameraSelector.DEFAULT_BACK_CAMERA, preview, analyzer)
                  }
                }, ContextCompat.getMainExecutor(ctx))
                previewView
              }
            )
            Box(
              modifier = Modifier
                .size(230.dp)
                .align(Alignment.Center)
                .border(3.dp, AccentPink, RoundedCornerShape(24.dp))
            )
          }
          Spacer(Modifier.height(14.dp))
          Text(
            text = statusText,
            style = MaterialTheme.typography.bodyMedium,
            color = TextMuted,
            modifier = Modifier.align(Alignment.CenterHorizontally)
          )
          Spacer(Modifier.height(16.dp))
        }
      }
    }
  }
}

private fun decodeQr(image: ImageProxy, reader: MultiFormatReader): String? {
  val plane = image.planes.firstOrNull() ?: return null
  val buffer = plane.buffer
  val data = ByteArray(buffer.remaining())
  buffer.get(data)
  val width = image.width
  val height = image.height
  val source = PlanarYUVLuminanceSource(data, width, height, 0, 0, width, height, false)
  val bitmap = BinaryBitmap(HybridBinarizer(source))
  return try {
    reader.decode(bitmap).text
  } catch (_: Exception) {
    null
  } finally {
    reader.reset()
  }
}
