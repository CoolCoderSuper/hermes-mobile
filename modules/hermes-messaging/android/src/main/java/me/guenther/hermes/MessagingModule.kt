package me.guenther.hermes

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.os.Build
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class MessagingModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("HermesMessaging")
    AsyncFunction("setActive") { active: Boolean ->
      if (active) {
        appContext.reactContext?.let { MessagingService.start(it) }
      } else {
        MessagingService.stop()
      }
      Unit
    }
    OnDestroy { MessagingService.stop() }
  }
}

// Keep the phone's existing gateway socket alive only while a reply is in flight.
class MessagingService : Service() {
  companion object {
    // Expo calls us on its module queue. Android delivers service callbacks on the main thread.
    private var requested = false
    private var foreground: MessagingService? = null

    @Synchronized
    fun start(context: Context) {
      if (foreground != null) return
      val intent = Intent(context, MessagingService::class.java)
      if (Build.VERSION.SDK_INT >= 26) context.startForegroundService(intent)
      else context.startService(intent)
      requested = true
    }

    @Synchronized
    fun stop() {
      requested = false
      foreground?.stopSelf()
      foreground = null
    }
  }

  override fun onBind(intent: Intent?) = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val channel = "hermes-running"
    val builder = if (Build.VERSION.SDK_INT >= 26) {
      getSystemService(NotificationManager::class.java).createNotificationChannel(
        NotificationChannel(channel, "Active conversations", NotificationManager.IMPORTANCE_LOW)
      )
      Notification.Builder(this, channel)
    } else {
      @Suppress("DEPRECATION")
      Notification.Builder(this)
    }
    val launch = packageManager.getLaunchIntentForPackage(packageName)
    val open = PendingIntent.getActivity(this, 0, launch, PendingIntent.FLAG_IMMUTABLE)
    startForeground(4251, builder
      .setSmallIcon(android.R.drawable.stat_notify_chat)
      .setContentTitle("Waiting for Hermes")
      .setContentText("Listening for replies and approval requests")
      .setContentIntent(open)
      .setOngoing(true)
      .setOnlyAlertOnce(true)
      .build())
    // Android requires promotion even if the last reply arrived during startup.
    synchronized(Companion) {
      if (requested) foreground = this else stopSelf(startId)
    }
    return START_NOT_STICKY
  }

  override fun onDestroy() {
    synchronized(Companion) {
      if (foreground === this) foreground = null
    }
    super.onDestroy()
  }
}
