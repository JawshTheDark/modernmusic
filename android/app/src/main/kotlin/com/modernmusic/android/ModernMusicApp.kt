package com.modernmusic.android

import android.app.Application
import com.modernmusic.android.data.AppPreferences
import com.modernmusic.android.player.PlayerCoordinator

class ModernMusicApp : Application() {
  lateinit var prefs: AppPreferences
    private set
  lateinit var coordinator: PlayerCoordinator
    private set

  override fun onCreate() {
    super.onCreate()
    prefs = AppPreferences(this)
    coordinator = PlayerCoordinator(this, prefs)
  }

  override fun onTerminate() {
    coordinator.shutdown()
    super.onTerminate()
  }
}
