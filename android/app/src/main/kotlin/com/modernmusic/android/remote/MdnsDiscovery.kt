package com.modernmusic.android.remote

import android.content.Context
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import android.net.wifi.WifiManager
import android.os.Build
import com.modernmusic.android.model.DiscoveredDesktop
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import java.net.Inet4Address
import java.nio.charset.StandardCharsets
import java.util.concurrent.Executors

class MdnsDiscovery(context: Context) {
  companion object {
    private const val SERVICE_TYPE = "_modernmusic._tcp."
  }

  private val appContext = context.applicationContext
  private val nsdManager = appContext.getSystemService(NsdManager::class.java)
  private val wifiManager = appContext.applicationContext.getSystemService(WifiManager::class.java)
  private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
  private val resolveMutex = Mutex()
  private val executor = Executors.newSingleThreadExecutor()

  private val _discovered = MutableStateFlow<List<DiscoveredDesktop>>(emptyList())
  val discovered: StateFlow<List<DiscoveredDesktop>> = _discovered.asStateFlow()

  private val _scanning = MutableStateFlow(false)
  val scanning: StateFlow<Boolean> = _scanning.asStateFlow()

  private var multicastLock: WifiManager.MulticastLock? = null
  private var discoveryListener: NsdManager.DiscoveryListener? = null
  private val servicesByKey = linkedMapOf<String, DiscoveredDesktop>()

  fun start() {
    if (discoveryListener != null) return
    runCatching {
      if (multicastLock == null) {
        multicastLock = wifiManager.createMulticastLock("modern-music-mdns").apply {
          setReferenceCounted(false)
        }
      }
      if (multicastLock?.isHeld != true) multicastLock?.acquire()
    }

    val listener = object : NsdManager.DiscoveryListener {
      override fun onDiscoveryStarted(regType: String) {
        _scanning.value = true
      }

      override fun onServiceFound(serviceInfo: NsdServiceInfo) {
        if (!serviceInfo.serviceType.contains("_modernmusic")) return
        resolveService(serviceInfo)
      }

      override fun onServiceLost(serviceInfo: NsdServiceInfo) {
        synchronized(servicesByKey) {
          servicesByKey.remove(serviceInfo.serviceName)
          _discovered.value = servicesByKey.values.toList()
        }
      }

      override fun onDiscoveryStopped(serviceType: String) {
        _scanning.value = false
      }

      override fun onStartDiscoveryFailed(serviceType: String, errorCode: Int) {
        discoveryListener = null
        _scanning.value = false
        scope.launch {
          delay(2500L)
          if (discoveryListener == null) start()
        }
      }

      override fun onStopDiscoveryFailed(serviceType: String, errorCode: Int) {
        _scanning.value = false
      }
    }

    discoveryListener = listener
    runCatching {
      nsdManager.discoverServices(SERVICE_TYPE, NsdManager.PROTOCOL_DNS_SD, listener)
    }.onFailure {
      discoveryListener = null
      _scanning.value = false
    }
  }

  fun stop() {
    val listener = discoveryListener
    discoveryListener = null
    if (listener != null) {
      runCatching { nsdManager.stopServiceDiscovery(listener) }
    }
    _scanning.value = false
    runCatching {
      if (multicastLock?.isHeld == true) multicastLock?.release()
    }
    multicastLock = null
  }

  fun refresh() {
    stop()
    synchronized(servicesByKey) {
      servicesByKey.clear()
      _discovered.value = emptyList()
    }
    start()
  }

  @Suppress("DEPRECATION")
  private fun resolveService(serviceInfo: NsdServiceInfo) {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
      runCatching {
        nsdManager.registerServiceInfoCallback(
          serviceInfo,
          executor,
          object : NsdManager.ServiceInfoCallback {
            override fun onServiceInfoCallbackRegistrationFailed(errorCode: Int) {}
            override fun onServiceUpdated(updated: NsdServiceInfo) {
              recordResolved(updated)
              runCatching { nsdManager.unregisterServiceInfoCallback(this) }
            }
            override fun onServiceLost() {}
            override fun onServiceInfoCallbackUnregistered() {}
          }
        )
      }
      return
    }

    scope.launch {
      resolveMutex.withLock {
        val lock = Object()
        var done = false
        nsdManager.resolveService(
          serviceInfo,
          object : NsdManager.ResolveListener {
            override fun onResolveFailed(info: NsdServiceInfo?, errorCode: Int) {
              synchronized(lock) { done = true; lock.notifyAll() }
            }

            override fun onServiceResolved(resolved: NsdServiceInfo) {
              recordResolved(resolved)
              synchronized(lock) { done = true; lock.notifyAll() }
            }
          }
        )
        synchronized(lock) {
          if (!done) lock.wait(3000L)
        }
      }
    }
  }

  @Suppress("DEPRECATION")
  private fun recordResolved(info: NsdServiceInfo) {
    val addresses = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
      info.hostAddresses
    } else {
      listOfNotNull(info.host)
    }
    val ipv4 = addresses.firstOrNull { it is Inet4Address && !it.isLoopbackAddress }?.hostAddress
      ?: addresses.firstOrNull()?.hostAddress
      ?: return
    val port = info.port
    if (port <= 0) return

    val attrs = info.attributes
    val txtId = attrs["id"]?.toString(StandardCharsets.UTF_8)?.ifBlank { null }
    val txtName = attrs["name"]?.toString(StandardCharsets.UTF_8)?.ifBlank { null }
    val display = txtName ?: info.serviceName.replace(Regex("\\s*\\([0-9a-fA-F]{4}\\)$"), "").ifBlank { "Modern Music Desktop" }

    val entry = DiscoveredDesktop(
      serviceName = info.serviceName,
      serverId = txtId,
      displayName = display,
      host = ipv4,
      port = port
    )
    synchronized(servicesByKey) {
      servicesByKey[info.serviceName] = entry
      _discovered.value = servicesByKey.values.toList()
    }
  }
}
