package com.modernmusic.android.ui.screens

import androidx.compose.foundation.BorderStroke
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
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.Login
import androidx.compose.material.icons.automirrored.rounded.Logout
import androidx.compose.material.icons.rounded.CheckCircle
import androidx.compose.material.icons.rounded.CloudDownload
import androidx.compose.material.icons.rounded.DeleteOutline
import androidx.compose.material.icons.rounded.Laptop
import androidx.compose.material.icons.rounded.LinkOff
import androidx.compose.material.icons.rounded.PowerSettingsNew
import androidx.compose.material.icons.rounded.QrCodeScanner
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material.icons.rounded.Smartphone
import androidx.compose.material.icons.rounded.Wifi
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.modernmusic.android.model.DiscoveredDesktop
import com.modernmusic.android.model.OutputMode
import com.modernmusic.android.model.PairedDesktop
import com.modernmusic.android.model.RemoteConnectionStatus
import com.modernmusic.android.player.PlayerCoordinator
import com.modernmusic.android.remote.QrPairInfo
import com.modernmusic.android.ui.components.QrScannerDialog
import com.modernmusic.android.ui.components.SignInWebDialog
import com.modernmusic.android.ui.theme.AccentOrange
import com.modernmusic.android.ui.theme.AccentPink
import com.modernmusic.android.ui.theme.AccentSoft
import com.modernmusic.android.ui.theme.LineDark
import com.modernmusic.android.ui.theme.RaisedDark
import com.modernmusic.android.ui.theme.TextMuted
import com.modernmusic.android.ui.theme.TextPrimary
import kotlinx.coroutines.launch

@Composable
fun ConnectScreen(
  coordinator: PlayerCoordinator,
  pendingQr: QrPairInfo?,
  onConsumePendingQr: () -> Unit
) {
  val outputMode by coordinator.outputMode.collectAsState()
  val connStatus by coordinator.remote.connectionStatus.collectAsState()
  val connectedDesktop by coordinator.remote.connectedDesktop.collectAsState()
  val lastError by coordinator.remote.lastError.collectAsState()
  val discovered by coordinator.mdns.discovered.collectAsState()
  val scanning by coordinator.mdns.scanning.collectAsState()
  val pageState by coordinator.engine.pageState.collectAsState()
  val account by coordinator.account.collectAsState()
  val hostRole by coordinator.hostRole.collectAsState()

  val scope = rememberCoroutineScope()
  var pairedList by remember(connectedDesktop, connStatus) { mutableStateOf(coordinator.prefs.pairedDesktops) }
  var transferOnSwitch by remember { mutableStateOf(true) }
  var autoBtHandoff by remember { mutableStateOf(coordinator.prefs.autoBluetoothHandoff) }
  var showQrScanner by remember { mutableStateOf(false) }
  var showManual by remember { mutableStateOf(false) }
  var showSignInWeb by remember { mutableStateOf(false) }
  var pinTarget by remember { mutableStateOf<DiscoveredDesktop?>(null) }
  var pinInput by remember { mutableStateOf("") }
  var manualHost by remember { mutableStateOf("") }
  var manualPort by remember { mutableStateOf("8810") }
  var manualPin by remember { mutableStateOf("") }
  var pairingBusy by remember { mutableStateOf(false) }
  var syncBusy by remember { mutableStateOf(false) }
  var deviceName by remember { mutableStateOf(coordinator.prefs.deviceName) }

  fun pairHosts(hosts: List<String>, port: Int, pin: String, extraMacs: List<String> = emptyList()) {
    scope.launch {
      pairingBusy = true
      runCatching { coordinator.remote.pairAndConnect(hosts, port, pin, extraMacs = extraMacs) }
        .onSuccess { d ->
          pairedList = coordinator.prefs.pairedDesktops
          pinTarget = null
          pinInput = ""
          manualPin = ""
          showManual = false
          coordinator.toast(if (d.role == "guest") "Joined ${d.serverName} as Guest" else "Paired with ${d.serverName}")
        }
        .onFailure { err ->
          coordinator.toast(err.message ?: "Pairing failed")
        }
      pairingBusy = false
    }
  }

  pendingQr?.let { qr ->
    onConsumePendingQr()
    pairHosts(qr.hosts, qr.port, qr.code, qr.macs)
  }

  if (showQrScanner) {
    QrScannerDialog(
      onScanned = { qr ->
        showQrScanner = false
        pairHosts(qr.hosts, qr.port, qr.code, qr.macs)
      },
      onDismiss = { showQrScanner = false }
    )
  }

  if (showSignInWeb) {
    SignInWebDialog(
      onCompleted = {
        showSignInWeb = false
        coordinator.engine.reload()
        coordinator.toast("Signed in to YouTube Music")
      },
      onDismiss = { showSignInWeb = false }
    )
  }

  pinTarget?.let { target ->
    AlertDialog(
      onDismissRequest = { if (!pairingBusy) pinTarget = null },
      containerColor = RaisedDark,
      title = { Text("Pair with ${target.displayName}", color = TextPrimary) },
      text = {
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
          Text("Enter the 6-digit PIN shown in Modern Music on ${target.displayName} (${target.host}:${target.port}).", color = TextMuted)
          OutlinedTextField(
            value = pinInput,
            onValueChange = { if (it.length <= 6 && it.all(Char::isDigit)) pinInput = it },
            label = { Text("6-digit PIN") },
            singleLine = true,
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number)
          )
        }
      },
      confirmButton = {
        Button(
          enabled = pinInput.length == 6 && !pairingBusy,
          onClick = { pairHosts(listOf(target.host), target.port, pinInput) },
          colors = ButtonDefaults.buttonColors(containerColor = AccentPink)
        ) {
          Text(if (pairingBusy) "Pairing…" else "Connect")
        }
      },
      dismissButton = {
        TextButton(enabled = !pairingBusy, onClick = { pinTarget = null }) { Text("Cancel") }
      }
    )
  }

  LazyColumn(
    modifier = Modifier.fillMaxSize(),
    contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 10.dp, bottom = 110.dp),
    verticalArrangement = Arrangement.spacedBy(14.dp)
  ) {
    item {
      Text("Devices & Remote", style = MaterialTheme.typography.headlineSmall.copy(fontWeight = FontWeight.Bold), color = TextPrimary)
      Text(
        "Play on this phone, control your desktop remotely, or control this phone from desktop.",
        style = MaterialTheme.typography.bodySmall,
        color = TextMuted
      )
    }

    // Output Target Switcher
    item {
      Surface(color = RaisedDark, shape = RoundedCornerShape(16.dp), border = BorderStroke(1.dp, LineDark)) {
        Column(modifier = Modifier.fillMaxWidth().padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
          Text("Where music plays", style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.Bold), color = TextPrimary)

          val deskConnected = connStatus == RemoteConnectionStatus.CONNECTED && connectedDesktop != null
          val isGuest = deskConnected && hostRole == "guest"

          TargetCard(
            icon = { Icon(Icons.Rounded.Smartphone, null, tint = if (outputMode == OutputMode.PHONE) AccentPink else TextMuted) },
            title = "This Phone (${deviceName.ifBlank { "Android" }})",
            subtitle = when {
              isGuest -> "Guest mode: add songs to desktop queue"
              outputMode == OutputMode.PHONE -> if (connStatus == RemoteConnectionStatus.CONNECTED) "Playing here • Desktop can control this phone" else "Playing locally on this phone"
              else -> "Tap to switch playback to this phone"
            },
            active = outputMode == OutputMode.PHONE,
            enabled = !isGuest,
            onClick = { coordinator.switchToPhone(transferOnSwitch) }
          )

          TargetCard(
            icon = { Icon(Icons.Rounded.Laptop, null, tint = if (outputMode == OutputMode.DESKTOP && deskConnected) AccentPink else TextMuted) },
            title = (connectedDesktop?.serverName ?: "Desktop Player") + if (isGuest) " (Guest)" else "",
            subtitle = when {
              isGuest -> "Guest queue-only mode • Play Next / Add to Queue active"
              outputMode == OutputMode.DESKTOP && deskConnected -> "Remote control mode active"
              deskConnected -> "Connected • Tap to control desktop"
              connStatus == RemoteConnectionStatus.CONNECTING -> "Checking Wi-Fi for desktop…"
              connStatus == RemoteConnectionStatus.RECONNECTING -> "Reconnecting to desktop…"
              pairedList.isNotEmpty() -> "Standalone mode • Home desktop offline or not on this Wi-Fi"
              else -> "Pair or connect a desktop below"
            },
            active = outputMode == OutputMode.DESKTOP && deskConnected,
            enabled = deskConnected,
            onClick = { coordinator.switchToDesktop(transferOnSwitch) }
          )

          Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween
          ) {
            Text("Transfer queue when switching", style = MaterialTheme.typography.bodySmall, color = TextMuted)
            Switch(
              checked = transferOnSwitch,
              onCheckedChange = { transferOnSwitch = it },
              colors = SwitchDefaults.colors(checkedThumbColor = Color.White, checkedTrackColor = AccentPink)
            )
          }

          if (!lastError.isNullOrBlank() && connStatus != RemoteConnectionStatus.CONNECTED) {
            Text(lastError!!, style = MaterialTheme.typography.bodySmall, color = AccentOrange)
          }
        }
      }
    }

    // Pairing & Wi-Fi Discovery
    item {
      Surface(color = RaisedDark, shape = RoundedCornerShape(16.dp), border = BorderStroke(1.dp, LineDark)) {
        Column(modifier = Modifier.fillMaxWidth().padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
          Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
              Icon(Icons.Rounded.Wifi, null, tint = AccentOrange)
              Text("Find Desktop on Wi-Fi", style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.Bold), color = TextPrimary)
            }
            IconButton(onClick = { coordinator.mdns.refresh() }) {
              if (scanning) CircularProgressIndicator(modifier = Modifier.size(18.dp), strokeWidth = 2.dp, color = AccentPink)
              else Icon(Icons.Rounded.Refresh, contentDescription = "Rescan", tint = TextMuted)
            }
          }

          if (discovered.isEmpty()) {
            Text(
              "Searching Wi-Fi for Modern Music Desktop… Make sure both devices are on the same Wi-Fi network.",
              style = MaterialTheme.typography.bodySmall,
              color = TextMuted
            )
          } else {
            discovered.forEach { d ->
              val knownPaired = d.serverId?.let { id -> pairedList.find { it.serverId == id } }
              val isCurrentlyConnected = knownPaired != null && connectedDesktop?.serverId == knownPaired.serverId && connStatus == RemoteConnectionStatus.CONNECTED
              Surface(
                color = if (isCurrentlyConnected) AccentSoft else Color(0xFF1E1E28),
                shape = RoundedCornerShape(12.dp),
                modifier = Modifier.fillMaxWidth().clickable {
                  if (isCurrentlyConnected) return@clickable
                  if (knownPaired != null) {
                    val updated = coordinator.remote.updateDesktopHosts(knownPaired, d.host, d.port)
                    pairedList = coordinator.prefs.pairedDesktops
                    coordinator.remote.connect(updated)
                    coordinator.toast("Connecting to ${d.displayName}…")
                  } else {
                    pinTarget = d
                  }
                }
              ) {
                Row(modifier = Modifier.padding(12.dp), verticalAlignment = Alignment.CenterVertically) {
                  Icon(Icons.Rounded.Laptop, null, tint = if (isCurrentlyConnected) AccentPink else TextPrimary)
                  Spacer(Modifier.width(10.dp))
                  Column(modifier = Modifier.weight(1f)) {
                    Text(d.displayName, style = MaterialTheme.typography.bodyLarge.copy(fontWeight = FontWeight.SemiBold), color = TextPrimary)
                    Text("${d.host}:${d.port}" + if (isCurrentlyConnected) " • Connected" else if (knownPaired != null) " • Paired (tap to connect)" else " • Tap to pair", style = MaterialTheme.typography.bodySmall, color = TextMuted)
                  }
                  if (isCurrentlyConnected) {
                    Icon(Icons.Rounded.CheckCircle, null, tint = AccentPink)
                  }
                }
              }
            }
          }

          Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            Button(
              onClick = { showQrScanner = true },
              colors = ButtonDefaults.buttonColors(containerColor = AccentPink, contentColor = Color.White),
              modifier = Modifier.weight(1f)
            ) {
              Icon(Icons.Rounded.QrCodeScanner, null, modifier = Modifier.size(18.dp))
              Spacer(Modifier.width(6.dp))
              Text("Scan QR")
            }
            OutlinedButton(
              onClick = { showManual = !showManual },
              modifier = Modifier.weight(1f)
            ) {
              Text(if (showManual) "Hide manual" else "Enter IP & PIN")
            }
          }

          if (showManual) {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
              OutlinedTextField(
                value = manualHost,
                onValueChange = { manualHost = it },
                label = { Text("Desktop IP (e.g. 192.168.1.42)") },
                singleLine = true,
                modifier = Modifier.fillMaxWidth()
              )
              Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedTextField(
                  value = manualPort,
                  onValueChange = { if (it.all(Char::isDigit)) manualPort = it },
                  label = { Text("Port") },
                  singleLine = true,
                  keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                  modifier = Modifier.weight(1f)
                )
                OutlinedTextField(
                  value = manualPin,
                  onValueChange = { if (it.length <= 6 && it.all(Char::isDigit)) manualPin = it },
                  label = { Text("6-digit PIN") },
                  singleLine = true,
                  keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                  modifier = Modifier.weight(1.4f)
                )
              }
              Button(
                enabled = manualHost.isNotBlank() && manualPin.length == 6 && !pairingBusy,
                onClick = { pairHosts(listOf(manualHost), manualPort.toIntOrNull() ?: 8810, manualPin) },
                modifier = Modifier.fillMaxWidth(),
                colors = ButtonDefaults.buttonColors(containerColor = AccentPink)
              ) {
                Text(if (pairingBusy) "Pairing…" else "Pair & Connect")
              }
            }
          }
        }
      }
    }

    // Paired Desktops
    if (pairedList.isNotEmpty()) {
      item {
        Surface(color = RaisedDark, shape = RoundedCornerShape(16.dp), border = BorderStroke(1.dp, LineDark)) {
          Column(modifier = Modifier.fillMaxWidth().padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text("Saved computers", style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.Bold), color = TextPrimary)
            pairedList.forEach { d: PairedDesktop ->
              val isConn = connectedDesktop?.serverId == d.serverId && connStatus == RemoteConnectionStatus.CONNECTED
              Row(modifier = Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Icon(Icons.Rounded.Laptop, null, tint = if (isConn) AccentPink else TextMuted)
                Spacer(Modifier.width(10.dp))
                Column(modifier = Modifier.weight(1f)) {
                  Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text(d.serverName, style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.SemiBold), color = TextPrimary, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    if (d.role == "guest") {
                      Surface(color = AccentSoft, shape = RoundedCornerShape(999.dp)) {
                        Text("Guest", style = MaterialTheme.typography.labelSmall, color = AccentPink, modifier = Modifier.padding(horizontal = 6.dp, vertical = 1.dp))
                      }
                    }
                  }
                  Text(
                    text = "${d.hosts.firstOrNull().orEmpty()}:${d.port} • ${if (isConn) "Connected" else "Standalone / offline"}",
                    style = MaterialTheme.typography.bodySmall,
                    color = TextMuted
                  )
                }
                if (isConn) {
                  IconButton(onClick = { coordinator.remote.disconnect() }) {
                    Icon(Icons.Rounded.LinkOff, contentDescription = "Disconnect", tint = TextMuted)
                  }
                } else {
                  if (d.macs.isNotEmpty()) {
                    IconButton(onClick = {
                      scope.launch {
                        runCatching { coordinator.wakeDesktop(d) }
                          .onFailure { coordinator.toast(it.message ?: "Wake failed") }
                      }
                    }) {
                      Icon(Icons.Rounded.PowerSettingsNew, contentDescription = "Wake PC", tint = AccentPink)
                    }
                  }
                  TextButton(onClick = { coordinator.remote.connect(d) }) {
                    Text("Connect", color = AccentPink)
                  }
                }
                IconButton(onClick = {
                  if (connectedDesktop?.serverId == d.serverId) coordinator.remote.disconnect()
                  coordinator.prefs.removePairedDesktop(d.serverId)
                  pairedList = coordinator.prefs.pairedDesktops
                }) {
                  Icon(Icons.Rounded.DeleteOutline, contentDescription = "Forget", tint = TextMuted)
                }
              }
            }
          }
        }
      }
    }

    // Phone Account & Device Settings
    item {
      Surface(color = RaisedDark, shape = RoundedCornerShape(16.dp), border = BorderStroke(1.dp, LineDark)) {
        Column(modifier = Modifier.fillMaxWidth().padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
          Text("Phone Player & Account", style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.Bold), color = TextPrimary)

          OutlinedTextField(
            value = deviceName,
            onValueChange = {
              deviceName = it
              coordinator.prefs.deviceName = it
            },
            label = { Text("Device name shown on desktop") },
            singleLine = true,
            modifier = Modifier.fillMaxWidth()
          )

          val localSignedIn = pageState.loggedIn
          Text(
            text = when {
              localSignedIn -> "Phone signed in${account?.name?.let { " as $it" }.orEmpty()}${if (account?.premium == true) " (Premium)" else ""}"
              connStatus == RemoteConnectionStatus.CONNECTED -> "Not signed in locally — using desktop session in remote mode, or import sign-in for offline mobile playback."
              else -> "Not signed in on this phone (guest playback active)."
            },
            style = MaterialTheme.typography.bodySmall,
            color = TextMuted
          )

          Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween
          ) {
            Column(modifier = Modifier.weight(1f).padding(end = 8.dp)) {
              Text("Auto-switch on Bluetooth", style = MaterialTheme.typography.bodyMedium, color = TextPrimary)
              Text("Move playback from Desktop to phone when earbuds connect", style = MaterialTheme.typography.bodySmall, color = TextMuted)
            }
            Switch(
              checked = autoBtHandoff,
              onCheckedChange = {
                autoBtHandoff = it
                coordinator.prefs.autoBluetoothHandoff = it
              }
            )
          }

          if (connStatus == RemoteConnectionStatus.CONNECTED && hostRole != "guest") {
            Button(
              enabled = !syncBusy,
              onClick = {
                scope.launch {
                  syncBusy = true
                  runCatching { coordinator.importSessionFromDesktop() }
                    .onFailure { coordinator.toast(it.message ?: "Session import declined") }
                  syncBusy = false
                }
              },
              colors = ButtonDefaults.buttonColors(containerColor = AccentSoft, contentColor = AccentPink),
              modifier = Modifier.fillMaxWidth()
            ) {
              Icon(Icons.Rounded.CloudDownload, null, modifier = Modifier.size(18.dp))
              Spacer(Modifier.width(8.dp))
              Text(if (syncBusy) "Importing from desktop…" else "Import YouTube sign-in from Desktop")
            }
          }

          Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            OutlinedButton(
              onClick = { showSignInWeb = true },
              modifier = Modifier.weight(1f)
            ) {
              Icon(Icons.AutoMirrored.Rounded.Login, null, modifier = Modifier.size(18.dp))
              Spacer(Modifier.width(6.dp))
              Text(if (localSignedIn) "Switch account" else "Sign in on phone")
            }
            if (localSignedIn) {
              OutlinedButton(
                onClick = {
                  coordinator.engine.signOut()
                  coordinator.toast("Signed out on phone")
                }
              ) {
                Icon(Icons.AutoMirrored.Rounded.Logout, null, modifier = Modifier.size(18.dp))
                Spacer(Modifier.width(4.dp))
                Text("Sign out")
              }
            }
          }
        }
      }
    }
  }
}

@Composable
private fun TargetCard(
  icon: @Composable () -> Unit,
  title: String,
  subtitle: String,
  active: Boolean,
  enabled: Boolean = true,
  onClick: () -> Unit
) {
  Surface(
    onClick = onClick,
    enabled = enabled,
    color = if (active) AccentSoft else Color(0xFF1C1C26),
    shape = RoundedCornerShape(12.dp),
    border = BorderStroke(1.dp, if (active) AccentPink else LineDark),
    modifier = Modifier.fillMaxWidth()
  ) {
    Row(
      modifier = Modifier.padding(12.dp),
      verticalAlignment = Alignment.CenterVertically
    ) {
      icon()
      Spacer(Modifier.width(12.dp))
      Column(modifier = Modifier.weight(1f)) {
        Text(title, style = MaterialTheme.typography.bodyLarge.copy(fontWeight = FontWeight.SemiBold), color = if (enabled) TextPrimary else TextMuted, maxLines = 1, overflow = TextOverflow.Ellipsis)
        Text(subtitle, style = MaterialTheme.typography.bodySmall, color = TextMuted, maxLines = 1, overflow = TextOverflow.Ellipsis)
      }
      if (active) {
        Icon(Icons.Rounded.CheckCircle, contentDescription = "Active", tint = AccentPink)
      }
    }
  }
}
