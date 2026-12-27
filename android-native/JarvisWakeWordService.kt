package com.hemanth.jarvis.next

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import android.util.Log
import androidx.core.app.NotificationCompat
import com.k2fsa.sherpa.onnx.KeywordSpotter
import com.k2fsa.sherpa.onnx.KeywordSpotterConfig
import com.k2fsa.sherpa.onnx.OnlineStream
import com.k2fsa.sherpa.onnx.getFeatureConfig
import com.k2fsa.sherpa.onnx.getKwsModelConfig
import com.k2fsa.sherpa.onnx.getKeywordsFile
import kotlin.concurrent.thread

class JarvisWakeWordService : Service() {
    companion object {
        const val ACTION_START = "com.hemanth.jarvis.next.wake.START"
        const val ACTION_STOP = "com.hemanth.jarvis.next.wake.STOP"
        const val ACTION_WAKE = "com.hemanth.jarvis.next.wake.DETECTED"
        const val EXTRA_STATUS = "status"
        private const val TAG = "JarvisWakeWord"
        private const val CHANNEL_ID = "jarvis_always_on"
        private const val NOTIFICATION_ID = 7401
        private const val SAMPLE_RATE = 16000
        private const val KEYWORD = "hey jarvis"
    }

    @Volatile private var running = false
    private var audioRecord: AudioRecord? = null
    private var spotter: KeywordSpotter? = null
    private var stream: OnlineStream? = null
    private var worker: Thread? = null
    private var wakeLock: PowerManager.WakeLock? = null
    private val lifecycleLock = Any()

    override fun onCreate() {
        super.onCreate()
        createNotificationChannel()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_STOP -> {
                getSharedPreferences("jarvis_always_on", Context.MODE_PRIVATE)
                    .edit().putString("status", "stopped").putBoolean("enabled", false).apply()
                stopSelf()
                return START_NOT_STICKY
            }
            ACTION_START, null -> {
                if (!running) {
                    try {
                        startForegroundCompat(buildNotification("Loading offline wake-word model…"))
                        startDetector()
                    } catch (error: Exception) {
                        Log.e(TAG, "Could not start wake-word service", error)
                        getSharedPreferences("jarvis_always_on", Context.MODE_PRIVATE)
                            .edit().putString("status", "error").putBoolean("enabled", false).apply()
                        stopSelf()
                    }
                }
            }
        }
        return START_NOT_STICKY
    }

    private fun startForegroundCompat(notification: Notification) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(
                NOTIFICATION_ID,
                notification,
                ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
            )
        } else {
            startForeground(NOTIFICATION_ID, notification)
        }
    }

    private fun startDetector() {
        synchronized(lifecycleLock) {
        if (running) return
        val modelConfig = requireNotNull(getKwsModelConfig(type = 1)) {
            "English wake-word model configuration is unavailable"
        }
        val config = KeywordSpotterConfig(
            featConfig = getFeatureConfig(sampleRate = SAMPLE_RATE, featureDim = 80),
            modelConfig = modelConfig,
            keywordsFile = getKeywordsFile(type = 1)
        )
        spotter = KeywordSpotter(assetManager = assets, config = config)
        stream = requireNotNull(spotter).createStream(KEYWORD)
        check(requireNotNull(stream).ptr != 0L) { "Could not create wake-word stream" }

        val minBuffer = AudioRecord.getMinBufferSize(
            SAMPLE_RATE,
            AudioFormat.CHANNEL_IN_MONO,
            AudioFormat.ENCODING_PCM_16BIT
        )
        check(minBuffer > 0) { "AudioRecord returned invalid buffer size: $minBuffer" }

        val bufferBytes = maxOf(minBuffer * 2, SAMPLE_RATE * 2 / 2)
        val recorder = AudioRecord(
            MediaRecorder.AudioSource.MIC,
            SAMPLE_RATE,
            AudioFormat.CHANNEL_IN_MONO,
            AudioFormat.ENCODING_PCM_16BIT,
            bufferBytes
        )
        check(recorder.state == AudioRecord.STATE_INITIALIZED) {
            "Microphone could not be initialized"
        }
        audioRecord = recorder
        recorder.startRecording()

        val power = getSystemService(Context.POWER_SERVICE) as PowerManager
        wakeLock = power.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "JARVIS:WakeWord").apply {
            setReferenceCounted(false)
            acquire()
        }

        running = true
        getSharedPreferences("jarvis_always_on", Context.MODE_PRIVATE)
            .edit().putBoolean("enabled", true).putString("status", "listening").apply()
        startForegroundCompat(buildNotification("Listening locally for “Hey JARVIS”"))
        worker = thread(name = "JarvisKwsAudio", isDaemon = true) {
            processAudio(recorder, requireNotNull(spotter), requireNotNull(stream))
        }
        broadcastStatus("listening")
        }
    }

    private fun processAudio(recorder: AudioRecord, kws: KeywordSpotter, kwsStream: OnlineStream) {
        val buffer = ShortArray(SAMPLE_RATE / 10)
        try {
            while (running && !Thread.currentThread().isInterrupted) {
                val count = recorder.read(buffer, 0, buffer.size, AudioRecord.READ_BLOCKING)
                if (count < 0) {
                    throw IllegalStateException("AudioRecord.read failed with code $count")
                }
                if (count == 0) continue
                val samples = FloatArray(count) { index -> buffer[index] / 32768.0f }
                kwsStream.acceptWaveform(samples, sampleRate = SAMPLE_RATE)
                while (kws.isReady(kwsStream)) {
                    kws.decode(kwsStream)
                    val result = kws.getResult(kwsStream)
                    if (result.keyword.isNotBlank()) {
                        kws.reset(kwsStream)
                        onWakeDetected(result.keyword)
                    }
                }
            }
        } catch (error: Exception) {
            if (running) {
                Log.e(TAG, "Wake-word audio loop failed", error)
                getSharedPreferences("jarvis_always_on", Context.MODE_PRIVATE)
                    .edit().putString("status", "error").putBoolean("enabled", false).apply()
                broadcastStatus("error")
                stopSelf()
            }
        } finally {
            synchronized(lifecycleLock) { releaseDetectorResources() }
        }
    }

    private fun releaseDetectorResources() {
        val recorder = audioRecord
        try { recorder?.stop() } catch (_: Exception) {}
        try { recorder?.release() } catch (_: Exception) {}
        audioRecord = null
        try { stream?.release() } catch (_: Exception) {}
        stream = null
        try { spotter?.release() } catch (_: Exception) {}
        spotter = null
        wakeLock?.let { if (it.isHeld) it.release() }
        wakeLock = null
    }

    private fun onWakeDetected(keyword: String) {
        running = false
        Log.i(TAG, "Wake word detected: $keyword")
        broadcastStatus("wake_detected")
        getSharedPreferences("jarvis_always_on", Context.MODE_PRIVATE)
            .edit().putString("status", "wake_detected").putString("keyword", keyword).apply()
        val launchIntent = packageManager.getLaunchIntentForPackage(packageName)
        val pendingIntent = launchIntent?.let {
            PendingIntent.getActivity(
                this, 7410, it,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
        }
        val alert = NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(applicationInfo.icon)
            .setContentTitle("JARVIS heard you")
            .setContentText("Tap to continue your Gemini conversation.")
            .setContentIntent(pendingIntent)
            .setAutoCancel(true)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .build()
        (getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager)
            .notify(NOTIFICATION_ID + 1, alert)
        // Keep this foreground service alive across the wake handoff. The audio loop
        // exits immediately and releases AudioRecord in processAudio's finally block.
        updateNotification("Wake detected · Open JARVIS to talk")
    }

    private fun broadcastStatus(status: String) {
        getSharedPreferences("jarvis_always_on", Context.MODE_PRIVATE)
            .edit().putString("status", status).apply()
        sendBroadcast(
            Intent(ACTION_WAKE).setPackage(packageName).putExtra(EXTRA_STATUS, status)
        )
    }

    private fun buildNotification(message: String): Notification {
        val launchIntent = packageManager.getLaunchIntentForPackage(packageName)
        val contentPendingIntent = launchIntent?.let {
            PendingIntent.getActivity(
                this, 7402, it,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
        }
        val stopIntent = Intent(this, JarvisWakeWordService::class.java).apply {
            action = ACTION_STOP
        }
        val stopPendingIntent = PendingIntent.getService(
            this, 7403, stopIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(applicationInfo.icon)
            .setContentTitle("JARVIS Always Listening")
            .setContentText(message)
            .setContentIntent(contentPendingIntent)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .addAction(android.R.drawable.ic_media_pause, "Turn off", stopPendingIntent)
            .build()
    }

    private fun updateNotification(message: String) {
        val manager = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        manager.notify(NOTIFICATION_ID, buildNotification(message))
    }

    private fun createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(
                CHANNEL_ID, "JARVIS Always Listening", NotificationManager.IMPORTANCE_LOW
            ).apply {
                description = "Visible notification while the on-device wake-word detector uses the microphone."
                setShowBadge(false)
            }
            (getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager)
                .createNotificationChannel(channel)
        }
    }

    override fun onDestroy() {
        running = false
        running = false
        try { audioRecord?.stop() } catch (_: Exception) {}
        worker?.interrupt()
        if (worker !== Thread.currentThread()) {
            try { worker?.join(2000) } catch (_: InterruptedException) {
                Thread.currentThread().interrupt()
            }
        }
        if (worker?.isAlive != true) {
            synchronized(lifecycleLock) { releaseDetectorResources() }
        } else {
            Log.e(TAG, "KWS worker did not stop; retaining native objects to avoid use-after-free")
        }
        worker = null
        val savedStatus = getSharedPreferences("jarvis_always_on", Context.MODE_PRIVATE)
            .getString("status", "")
        if (savedStatus != "wake_detected" && savedStatus != "error") broadcastStatus("stopped")
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null
}
