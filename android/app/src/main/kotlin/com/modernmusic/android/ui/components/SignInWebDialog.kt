package com.modernmusic.android.ui.components

import android.annotation.SuppressLint
import android.webkit.CookieManager
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Check
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.modernmusic.android.ui.theme.BgDark
import com.modernmusic.android.ui.theme.PanelDark
import com.modernmusic.android.ui.theme.TextPrimary

/**
 * Interactive WebView for signing into YouTube Music directly on the phone.
 * Shares Android's process-wide CookieManager with YouTubeWebEngine.
 */
@SuppressLint("SetJavaScriptEnabled")
@Composable
fun SignInWebDialog(
  onCompleted: () -> Unit,
  onDismiss: () -> Unit
) {
  Dialog(
    onDismissRequest = onDismiss,
    properties = DialogProperties(usePlatformDefaultWidth = false)
  ) {
    Surface(modifier = Modifier.fillMaxSize(), color = BgDark) {
      Column(modifier = Modifier.fillMaxSize()) {
        Surface(color = PanelDark) {
          Row(
            modifier = Modifier.fillMaxWidth().padding(horizontal = 8.dp, vertical = 6.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
          ) {
            IconButton(onClick = onDismiss) {
              Icon(Icons.Rounded.Close, contentDescription = "Cancel", tint = TextPrimary)
            }
            Text("Sign in to YouTube Music", style = MaterialTheme.typography.titleMedium, color = TextPrimary)
            TextButton(onClick = {
              CookieManager.getInstance().flush()
              onCompleted()
            }) {
              Icon(Icons.Rounded.Check, contentDescription = null)
              Text("Done")
            }
          }
        }
        AndroidView(
          modifier = Modifier.weight(1f).fillMaxWidth(),
          factory = { ctx ->
            WebView(ctx).apply {
              CookieManager.getInstance().setAcceptCookie(true)
              CookieManager.getInstance().setAcceptThirdPartyCookies(this, true)
              settings.javaScriptEnabled = true
              settings.domStorageEnabled = true
              // Strip "; wv" so Google Sign-In treats the embedded view like standard Chrome.
              val cleanUa = WebSettings.getDefaultUserAgent(ctx).replace("; wv)", ")").replace("Version/4.0 ", "")
              settings.userAgentString = cleanUa
              webViewClient = object : WebViewClient() {
                override fun onPageFinished(view: WebView?, url: String?) {
                  super.onPageFinished(view, url)
                  CookieManager.getInstance().flush()
                  val cookies = CookieManager.getInstance().getCookie("https://music.youtube.com").orEmpty()
                  if (url?.startsWith("https://music.youtube.com") == true &&
                    (cookies.contains("SAPISID=") || cookies.contains("__Secure-3PAPISID="))
                  ) {
                    onCompleted()
                  }
                }
              }
              loadUrl("https://accounts.google.com/ServiceLogin?service=youtube&continue=https%3A%2F%2Fmusic.youtube.com%2F")
            }
          },
          onRelease = { it.destroy() }
        )
      }
    }
  }
}
