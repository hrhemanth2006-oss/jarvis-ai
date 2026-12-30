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
import android.media.AudioTrack
import android.media.AudioAttributes
import android.media.MediaRecorder
import android.media.audiofx.AcousticEchoCanceler
import android.media.audiofx.NoiseSuppressor
import java.net.URL
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong
import android.os.Build
import android.os.IBinder
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import android.util.Log
import androidx.core.app.NotificationCompat
import kotlin.concurrent.thread

class JarvisProactiveFriendService : Service() {
    companion object {
        const val ACTION_START = "com.hemanth.jarvis.next.friend.START"
        const val ACTION_STOP = "com.hemanth.jarvis.next.friend.STOP"
        const val ACTION_STATUS = "com.hemanth.jarvis.next.friend.STATUS"
        const val EXTRA_STATUS = "status"
        private const val TAG = "JarvisProactiveFriend"
        private const val CHANNEL_ID = "jarvis_proactive_friend"
        private const val NOTIFICATION_ID = 7411
        private const val SAMPLE_RATE = 16000
        private const val LIVE_WORKER_URL = "https://jarvis-ai-brain.hrhemanth2507.workers.dev/"
        private const val LIVE_OUTPUT_RATE = 24000
        private const val MAX_LIVE_RECONNECT_ATTEMPTS = 8
        private const val IMPORTANT_CHECK_INTERVAL_MS = 15 * 60 * 1000L
        private const val IDLE_CONVERSATION_INTERVAL_MS = 60 * 60 * 1000L
    }

    @Volatile private var running = false
    private var wakeLock: PowerManager.WakeLock? = null
    private val lifecycleLock = Any()
    @Volatile private var liveRequested = false
    @Volatile private var explicitStopRequested = false
    @Volatile private var liveRunning = false
    @Volatile private var liveReady = false
    @Volatile private var liveMuted = false
    @Volatile private var liveClient: JarvisGeminiLiveClient? = null
    @Volatile private var liveListener: JarvisGeminiLiveClient.Listener? = null
    private var echoCanceler: AcousticEchoCanceler? = null
    private var noiseSuppressor: NoiseSuppressor? = null
    private val reconnectHandler = Handler(Looper.getMainLooper())
    private val reconnectScheduled = AtomicBoolean(false)
    private var reconnectAttempts = 0
    private var hasGreetedInLiveSession = false
    private var liveRecorder: AudioRecord? = null
    private var liveTrack: AudioTrack? = null
    private var liveWorker: Thread? = null
    private val liveClosed = AtomicBoolean(false)
    private val liveSessionEpoch = AtomicLong(0L)
    @Volatile private var liveTeardownInProgress = false
    private val serviceDestroyed = AtomicBoolean(false)
    @Volatile private var lastUserActivityAt = 0L
    @Volatile private var lastProactiveAt = 0L
    @Volatile private var proactiveCheckInFlight = false
    private val proactiveHandler = Handler(Looper.getMainLooper())
    private val proactiveCheckTask = object : Runnable {
        override fun run() {
            if (serviceDestroyed.get() || !liveRunning) return
            runProactiveChecks()
            proactiveHandler.postDelayed(this, 30_000L)
        }
    }
    @Volatile private var livePlaybackExecutor: java.util.concurrent.ExecutorService = newLivePlaybackExecutor()

    private fun newLivePlaybackExecutor(): java.util.concurrent.ExecutorService =
        java.util.concurrent.Executors.newSingleThreadExecutor { runnable ->
            Thread(runnable, "JarvisGeminiLivePlayback").apply { isDaemon = true }
        }

    override fun onCreate() {
        super.onCreate()
        createNotificationChannel()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_STOP -> {
                synchronized(lifecycleLock) { explicitStopRequested = true }
                getSharedPreferences("jarvis_proactive_friend", Context.MODE_PRIVATE)
                    .edit().putBoolean("enabled", false).putString("status", "stopping").apply()
                stopLiveSession {
                    getSharedPreferences("jarvis_proactive_friend", Context.MODE_PRIVATE)
                        .edit().putBoolean("enabled", false).putString("status", "stopped").apply()
                    broadcastStatus("stopped")
                    stopSelf()
                }
                return START_NOT_STICKY
            }
            ACTION_START, null -> {
                synchronized(lifecycleLock) { explicitStopRequested = false }
                if (!liveRunning && !liveTeardownInProgress) {
                    try {
                        check(android.os.Build.VERSION.SDK_INT < 23 ||
                            checkSelfPermission(android.Manifest.permission.RECORD_AUDIO) ==
                            android.content.pm.PackageManager.PERMISSION_GRANTED) {
                            "Microphone permission is not granted."
                        }
                        val preferences = getSharedPreferences("jarvis_proactive_friend", Context.MODE_PRIVATE)
                        preferences.edit().putBoolean("enabled", true).putString("status", "starting").apply()
                        val now = System.currentTimeMillis()
                        lastUserActivityAt = preferences.getLong("last_user_activity_at", now).coerceAtMost(now)
                        lastProactiveAt = preferences.getLong("last_proactive_at", 0L)
                        startForegroundCompat(buildNotification("Starting secure Gemini Live friend mode…"))
                        liveRequested = true
                        startLiveSession()
                        proactiveHandler.removeCallbacks(proactiveCheckTask)
                        proactiveHandler.postDelayed(proactiveCheckTask, 30_000L)
                    } catch (error: Exception) {
                        recordServiceError("Proactive Friend startup failed", error)
                        stopSelf()
                    }
                }
            }
        }
        return START_NOT_STICKY
    }

    private fun recordServiceError(phase: String, error: Throwable) {
        val detail = error.message?.take(180)?.ifBlank { null } ?: "No system detail was supplied"
        val reason = phase + " · " + error.javaClass.simpleName + ": " + detail
        Log.e(TAG, reason, error)
        getSharedPreferences("jarvis_proactive_friend", Context.MODE_PRIVATE)
            .edit().putString("status", "error").putString("error_message", reason)
            .putBoolean("enabled", false).apply()
        broadcastStatus("error")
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

    private fun startLiveSession() {
        if (liveRunning || liveClosed.get() || liveTeardownInProgress || serviceDestroyed.get()) return
        val sessionEpoch = liveSessionEpoch.incrementAndGet()
        try {
            if (livePlaybackExecutor.isShutdown) {
                livePlaybackExecutor = newLivePlaybackExecutor()
            }
            val power = getSystemService(Context.POWER_SERVICE) as PowerManager
            wakeLock = power.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "JARVIS:GeminiLive").apply {
                setReferenceCounted(false)
                acquire()
            }
            val inputMin = AudioRecord.getMinBufferSize(SAMPLE_RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
            check(inputMin > 0) { "Gemini microphone buffer size is invalid" }
            val recorder = AudioRecord(MediaRecorder.AudioSource.VOICE_RECOGNITION, SAMPLE_RATE,
                AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, maxOf(inputMin * 2, SAMPLE_RATE))
            // Publish each resource immediately so the catch path can release it if a later
            // initialization step fails (for example AudioTrack creation on a restricted device).
            liveRecorder = recorder
            check(recorder.state == AudioRecord.STATE_INITIALIZED) { "Gemini microphone could not be initialized" }
            if (AcousticEchoCanceler.isAvailable()) {
                try { echoCanceler = AcousticEchoCanceler.create(recorder.audioSessionId)?.apply { enabled = true } }
                catch (error: Exception) { Log.w(TAG, "Acoustic echo cancellation is unavailable for this audio session", error) }
            }
            if (NoiseSuppressor.isAvailable()) {
                try { noiseSuppressor = NoiseSuppressor.create(recorder.audioSessionId)?.apply { enabled = true } }
                catch (error: Exception) { Log.w(TAG, "Noise suppression is unavailable for this audio session", error) }
            }
            val outputMin = AudioTrack.getMinBufferSize(LIVE_OUTPUT_RATE, AudioFormat.CHANNEL_OUT_MONO, AudioFormat.ENCODING_PCM_16BIT)
            check(outputMin > 0) { "Gemini speaker buffer size is invalid" }
            val track = AudioTrack.Builder()
                .setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ASSISTANT)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build())
                .setAudioFormat(AudioFormat.Builder().setSampleRate(LIVE_OUTPUT_RATE)
                    .setChannelMask(AudioFormat.CHANNEL_OUT_MONO).setEncoding(AudioFormat.ENCODING_PCM_16BIT).build())
                .setBufferSizeInBytes(maxOf(outputMin * 2, LIVE_OUTPUT_RATE))
                .setTransferMode(AudioTrack.MODE_STREAM).build()
            liveTrack = track
            check(track.state == AudioTrack.STATE_INITIALIZED) { "Gemini speaker output could not be initialized" }
            val listener = object : JarvisGeminiLiveClient.Listener {
                override fun onConnecting() {
                    if (isCurrentLiveSession(sessionEpoch)) {
                        setLiveStatus("live_connecting", "Connecting securely to Gemini Live")
                    }
                }
                override fun onReady() {
                    if (!isCurrentLiveSession(sessionEpoch)) return
                    liveReady = true
                    reconnectAttempts = 0
                    getSharedPreferences("jarvis_proactive_friend", Context.MODE_PRIVATE).edit()
                        .remove("last_error").apply()
                    setLiveStatus("live_ready", "JARVIS Live · Speak naturally")
                    if (!hasGreetedInLiveSession) {
                        hasGreetedInLiveSession = true
                        reconnectHandler.postDelayed({
                            if (isCurrentLiveSession(sessionEpoch) && liveReady &&
                                getSharedPreferences("jarvis_proactive_friend", Context.MODE_PRIVATE)
                                    .getBoolean("enabled", false) && !liveMuted) {
                                liveClient?.sendText(
                                    "The user has just enabled JARVIS Proactive Friend Mode. " +
                                    "Give one brief, natural welcome in Kannada or English matching the user's language, " +
                                    "and invite the user to speak. Then wait for the user's reply. " +
                                    "Do not mention background monitoring or system internals."
                                )
                            }
                        }, 350L)
                    }
                }
                override fun onInputTranscript(text: String) {
                    if (!isCurrentLiveSession(sessionEpoch)) return
                    lastUserActivityAt = System.currentTimeMillis()
                    getSharedPreferences("jarvis_proactive_friend", Context.MODE_PRIVATE).edit()
                        .putLong("last_user_activity_at", lastUserActivityAt).apply()
                    val command = text.lowercase()
                    when {
                        command.contains("jarvis off") || command.contains("ಜಾರ್ವಿಸ್ ಆಫ್") -> {
                            synchronized(lifecycleLock) { explicitStopRequested = true }
                            setLiveStatus("stopped", "JARVIS is turning off")
                            stopSelf()
                        }
                        command.contains("ಸುಮ್ಮನಿರು") -> {
                            liveMuted = true
                            liveClient?.sendText("The user asked you to be quiet. Stay silent but keep listening for the request to speak again.")
                        }
                        command.contains("ಮತ್ತೆ ಮಾತನಾಡು") -> {
                            liveMuted = false
                            liveClient?.sendText("The user asked you to speak again. Resume speaking naturally.")
                        }
                    }
                    sendLiveEvent("input_transcript", text)
                }
                override fun onOutputTranscript(text: String) {
                    if (isCurrentLiveSession(sessionEpoch)) sendLiveEvent("output_transcript", text)
                }
                override fun onAudio(pcm16: ByteArray, sampleRate: Int) {
                    if (!isCurrentLiveSession(sessionEpoch) || liveMuted || sampleRate != LIVE_OUTPUT_RATE || pcm16.isEmpty()) return
                    val copy = pcm16.copyOf()
                    try {
                        livePlaybackExecutor.execute {
                            try {
                                val output = liveTrack
                                if (isCurrentLiveSession(sessionEpoch) && output != null && output.state == AudioTrack.STATE_INITIALIZED) {
                                var offset = 0
                                while (offset < copy.size && !liveClosed.get()) {
                                    val written = output.write(copy, offset, copy.size - offset, AudioTrack.WRITE_BLOCKING)
                                    if (written <= 0) break
                                    offset += written
                                }
                            }
                        } catch (error: Exception) {
                            if (isCurrentLiveSession(sessionEpoch)) Log.e(TAG, "Gemini speaker playback failed", error)
                        } finally { copy.fill(0) }
                    }
                    } catch (_: java.util.concurrent.RejectedExecutionException) {
                        copy.fill(0)
                    }
                }
                override fun onInterrupted() {
                    if (!isCurrentLiveSession(sessionEpoch)) return
                    try { liveTrack?.pause(); liveTrack?.flush(); liveTrack?.play() } catch (_: Exception) {}
                    sendLiveEvent("interrupted", "")
                }
                override fun onClosed(code: Int, reason: String) {
                    liveReady = false
                    if (isCurrentLiveSession(sessionEpoch)) {
                        sendLiveEvent("reconnecting", code.toString() + ":" + reason.take(100))
                        scheduleLiveReconnect("Gemini Live disconnected ($code): ${reason.take(100)}", sessionEpoch)
                    }
                }
                override fun onError(message: String) {
                    liveReady = false
                    if (isCurrentLiveSession(sessionEpoch)) {
                        Log.e(TAG, "Gemini Live: $message")
                        sendLiveEvent("reconnecting", message)
                        scheduleLiveReconnect(message, sessionEpoch)
                    }
                }
            }
            liveListener = listener
            liveClient = JarvisGeminiLiveClient(LIVE_WORKER_URL, { JarvisDeviceSessionAuthenticator(applicationContext).authenticate() }, listener)
            recorder.startRecording()
            track.play()
            liveReady = false
            liveRunning = true
            getSharedPreferences("jarvis_proactive_friend", Context.MODE_PRIVATE).edit()
                .putBoolean("enabled", true).putString("status", "live_connecting")
                .putString("status_message", "Preparing Gemini Live audio and secure connection").apply()
            updateNotification("Gemini Live active · Speak to JARVIS")
            liveClient?.start()
            liveWorker = thread(name = "JarvisGeminiLiveAudio", isDaemon = true) {
                val samples = ShortArray(SAMPLE_RATE / 10)
                try {
                    while (liveRunning && isCurrentLiveSession(sessionEpoch) && !Thread.currentThread().isInterrupted) {
                        val count = recorder.read(samples, 0, samples.size, AudioRecord.READ_BLOCKING)
                        if (count < 0) throw IllegalStateException("Gemini microphone read failed: $count")
                        if (count == 0) continue
                        val bytes = ByteBuffer.allocate(count * 2).order(ByteOrder.LITTLE_ENDIAN)
                        for (i in 0 until count) bytes.putShort(samples[i])
                        val pcm = bytes.array()
                        try { liveClient?.sendAudio(pcm) } finally {
                            pcm.fill(0)
                            samples.fill(0, 0, count)
                        }
                    }
                } catch (error: Exception) {
                    if (liveRunning && isCurrentLiveSession(sessionEpoch)) {
                        Log.e(TAG, "Gemini audio capture failed", error)
                        reconnectHandler.post {
                            failLiveService("Gemini microphone capture failed", sessionEpoch)
                        }
                    }
                } finally {
                    samples.fill(0)
                    if (isCurrentLiveSession(sessionEpoch)) liveClient?.endAudioStream()
                }
            }
            broadcastStatus("live_connecting")
        } catch (error: Exception) {
            Log.e(TAG, "Could not start Gemini Live audio", error)
            failLiveService(error.message ?: "Gemini Live audio could not start", sessionEpoch)
        }
    }

    private fun isCurrentLiveSession(sessionEpoch: Long): Boolean =
        sessionEpoch == liveSessionEpoch.get() && !liveClosed.get()

    private fun failLiveService(reason: String, expectedEpoch: Long) {
        if (explicitStopRequested || !isCurrentLiveSession(expectedEpoch)) return
        getSharedPreferences("jarvis_proactive_friend", Context.MODE_PRIVATE).edit()
            .putBoolean("enabled", false).putString("last_error", reason.take(180))
            .putString("status", "error").apply()
        sendLiveEvent("error", reason.take(180))
        stopLiveSession {
            broadcastStatus("error")
            stopSelf()
        }
    }

    private fun scheduleLiveReconnect(reason: String, sessionEpoch: Long) {
        if (sessionEpoch != liveSessionEpoch.get() || !liveRunning || liveClosed.get() ||
            !reconnectScheduled.compareAndSet(false, true)) return
        if (reconnectAttempts >= MAX_LIVE_RECONNECT_ATTEMPTS) {
            reconnectScheduled.set(false)
            sendLiveEvent("error", "Gemini Live reconnect limit reached.")
            reconnectHandler.post { failLiveService("Gemini Live reconnect limit reached", sessionEpoch) }
            return
        }
        val attempt = ++reconnectAttempts
        val delayMs = minOf(30_000L, 1_000L * (1 shl (attempt - 1)))
        setLiveStatus("live_reconnecting", "$reason · retry $attempt/$MAX_LIVE_RECONNECT_ATTEMPTS")
        reconnectHandler.postDelayed({
            reconnectScheduled.set(false)
            if (sessionEpoch != liveSessionEpoch.get() || !liveRunning || liveClosed.get()) return@postDelayed
            try {
                liveClient?.close()
                val listener = liveListener ?: throw IllegalStateException("Gemini Live listener is unavailable")
                liveClient = JarvisGeminiLiveClient(LIVE_WORKER_URL, { JarvisDeviceSessionAuthenticator(applicationContext).authenticate() }, listener)
                liveClient?.start()
            } catch (error: Exception) {
                Log.e(TAG, "Could not schedule Gemini Live reconnect", error)
                scheduleLiveReconnect("Gemini Live retry failed", sessionEpoch)
            }
        }, delayMs)
    }

    private fun setLiveStatus(status: String, message: String) {
        val preferences = getSharedPreferences("jarvis_proactive_friend", Context.MODE_PRIVATE)
        val editor = preferences.edit()
            .putString("status", status)
            .putString("status_message", message.take(180))
            .putBoolean("enabled", status != "stopped" && status != "error")
        if (status == "live_reconnecting") {
            editor.putString("last_error", message.take(180))
        }
        editor.apply()
        updateNotification(message.take(120))
        broadcastStatus(status)
    }

    private val transcriptFlushHandler = Handler(Looper.getMainLooper())
    private val transcriptFlushTask = Runnable { JarvisMemorySession.flush(applicationContext) }

    private fun sendLiveEvent(type: String, value: String) {
        if (type == "input_transcript") {
            JarvisMemorySession.append("user", value)
            transcriptFlushHandler.removeCallbacks(transcriptFlushTask)
            transcriptFlushHandler.postDelayed(transcriptFlushTask, 8000L)
        } else if (type == "output_transcript") {
            JarvisMemorySession.append("assistant", value)
            transcriptFlushHandler.removeCallbacks(transcriptFlushTask)
            transcriptFlushHandler.postDelayed(transcriptFlushTask, 8000L)
        }
        sendBroadcast(Intent("com.hemanth.jarvis.next.GEMINI_LIVE_EVENT").setPackage(packageName)
            .putExtra("type", type).putExtra("value", value.take(4000)))
    }

    private fun stopLiveSession(onStopped: (() -> Unit)? = null) {
        transcriptFlushHandler.removeCallbacks(transcriptFlushTask)
        JarvisMemorySession.flush(applicationContext)
        val teardownWorker: Thread?
        val recorder: AudioRecord?
        val track: AudioTrack?
        val client: JarvisGeminiLiveClient?
        val echo: AcousticEchoCanceler?
        val noise: NoiseSuppressor?
        val executor: java.util.concurrent.ExecutorService
        val lock: PowerManager.WakeLock?
        synchronized(lifecycleLock) {
            if (liveTeardownInProgress) return
            if (!liveRunning && liveClient == null && liveRecorder == null && liveTrack == null && wakeLock == null) {
                onStopped?.invoke()
                return
            }
            liveSessionEpoch.incrementAndGet()
            liveClosed.set(true)
            reconnectHandler.removeCallbacksAndMessages(null)
            reconnectScheduled.set(false)
            liveRunning = false
            liveReady = false
            liveMuted = false
            liveRequested = false
            liveTeardownInProgress = true
            teardownWorker = liveWorker
            recorder = liveRecorder
            track = liveTrack
            client = liveClient
            echo = echoCanceler
            noise = noiseSuppressor
            executor = livePlaybackExecutor
            lock = wakeLock
            liveClient = null
            liveListener = null
            try { recorder?.stop() } catch (_: Exception) {}
            teardownWorker?.interrupt()
            try { track?.pause(); track?.flush(); track?.stop() } catch (_: Exception) {}
            client?.close()
            executor.shutdownNow()
        }
        thread(name = "JarvisLiveTeardown", isDaemon = true) {
            var interrupted = false
            try {
                if (teardownWorker != null && teardownWorker !== Thread.currentThread()) {
                    while (teardownWorker.isAlive) {
                        try { teardownWorker.join() } catch (_: InterruptedException) { interrupted = true }
                    }
                }
                try { executor.awaitTermination(2, java.util.concurrent.TimeUnit.SECONDS) }
                catch (_: InterruptedException) { interrupted = true }
                try { track?.release() } catch (_: Exception) {}
                try { recorder?.release() } catch (_: Exception) {}
                try { echo?.release() } catch (_: Exception) {}
                try { noise?.release() } catch (_: Exception) {}
                lock?.let { if (it.isHeld) it.release() }
            } finally {
                synchronized(lifecycleLock) {
                    if (liveWorker === teardownWorker) liveWorker = null
                    if (liveRecorder === recorder) liveRecorder = null
                    if (liveTrack === track) liveTrack = null
                    if (echoCanceler === echo) echoCanceler = null
                    if (noiseSuppressor === noise) noiseSuppressor = null
                    if (wakeLock === lock) wakeLock = null
                    liveTeardownInProgress = false
                }
                if (interrupted) Thread.currentThread().interrupt()
                reconnectHandler.post { onStopped?.invoke() }
            }
        }
    }

    private fun runProactiveChecks() {
        if (serviceDestroyed.get() || !liveRunning || !liveReady || proactiveCheckInFlight) return
        val preferences = getSharedPreferences("jarvis_proactive_friend", Context.MODE_PRIVATE)
        if (!preferences.getBoolean("enabled", false)) {
            stopSelf()
            return
        }
        val now = System.currentTimeMillis()
        val lastCheck = preferences.getLong("last_important_check_at", 0L)
        val importantDue = now - lastCheck >= IMPORTANT_CHECK_INTERVAL_MS
        val hourlyDue = now - lastUserActivityAt >= IDLE_CONVERSATION_INTERVAL_MS &&
            now - lastProactiveAt >= IDLE_CONVERSATION_INTERVAL_MS
        if (!importantDue && !hourlyDue) return
        proactiveCheckInFlight = true
        if (importantDue) {
            preferences.edit().putLong("last_important_check_at", now).apply()
            thread(name = "JarvisImportantUpdateCheck", isDaemon = true) {
                try {
                    val activityAtStart = lastUserActivityAt
                    val previous = preferences.getString("last_update_summary", "").orEmpty()
                    val prompt = "Check for genuinely important current time-sensitive updates using only live news/status search sources available to the JARVIS service. Prioritize safety, major service outages, severe weather and major events relevant to the user in India. " +
                        (if (previous.isBlank()) "No prior update reported." else "Previously reported update; do not repeat unless materially changed: " + previous) +
                        " If live search is unavailable, or no verified materially new important update exists, reply exactly NO_IMPORTANT_UPDATE. Do not speculate, repeat old items or invent sources. For a verified update, state its source and publication time."
                    val reply = fetchFriendReply(prompt)
                    if (!serviceDestroyed.get() && preferences.getBoolean("enabled", false) &&
                        lastUserActivityAt == activityAtStart && reply.isNotBlank() && !reply.matches(Regex("(?i)NO[_ ]IMPORTANT[_ ]UPDATE[.!\\s]*"))) {
                        val summary = reply.take(700)
                        val completedAt = System.currentTimeMillis()
                        preferences.edit().putString("last_update_summary", summary)
                            .putLong("last_proactive_at", completedAt).apply()
                        lastProactiveAt = completedAt
                        liveClient?.sendText("A verified important update was found. Tell the user this clearly and briefly, including its source and publication time. Update: " + reply.take(2200))
                    }
                } catch (error: Exception) {
                    Log.w(TAG, "Important update check failed: \${error.message?.take(120)}")
                } finally {
                    proactiveCheckInFlight = false
                }
            }
        } else if (hourlyDue) {
            lastProactiveAt = now
            preferences.edit().putLong("last_proactive_at", now).apply()
            liveClient?.sendText("The user has been quiet for about one hour and enabled Proactive Friend Mode. Start a short, natural, non-repetitive Kannada/English-friendly conversation using current session context. Do not claim feelings or pretend to be human. Ask at most one light relevant question. Do not mention monitoring or silence.")
            proactiveCheckInFlight = false
        }
    }

    private fun fetchFriendReply(message: String): String {
        val url = URL(LIVE_WORKER_URL.trimEnd('/') + "/friend-chat")
        require(url.protocol == "https" && url.userInfo == null && url.query == null && url.ref == null) {
            "The JARVIS Brain URL must be a clean HTTPS URL."
        }
        val connection = url.openConnection() as java.net.HttpURLConnection
        connection.requestMethod = "POST"
        connection.connectTimeout = 12_000
        connection.readTimeout = 30_000
        connection.doOutput = true
        connection.useCaches = false
        connection.setRequestProperty("Content-Type", "application/json")
        connection.setRequestProperty("Accept", "application/json")
        try {
            val body = org.json.JSONObject().put("message", message)
                .put("history", org.json.JSONArray()).toString()
            connection.outputStream.use { it.write(body.toByteArray(Charsets.UTF_8)) }
            val status = connection.responseCode
            val stream = if (status in 200..299) connection.inputStream else connection.errorStream
            val raw = stream?.use { it.readBytes().toString(Charsets.UTF_8) }.orEmpty()
            val response = try { org.json.JSONObject(raw) } catch (_: Exception) {
                throw IllegalStateException("JARVIS Brain returned invalid JSON (HTTP $status).")
            }
            if (status !in 200..299) throw IllegalStateException("JARVIS Brain update check failed (HTTP $status).")
            return response.optString("reply").trim().take(2500)
        } finally {
            connection.disconnect()
        }
    }

    private fun broadcastStatus(status: String) {
        getSharedPreferences("jarvis_proactive_friend", Context.MODE_PRIVATE)
            .edit().putString("status", status).apply()
        sendBroadcast(
            Intent(ACTION_STATUS).setPackage(packageName).putExtra(EXTRA_STATUS, status)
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
        val stopIntent = Intent(this, JarvisProactiveFriendService::class.java).apply {
            action = ACTION_STOP
        }
        val stopPendingIntent = PendingIntent.getService(
            this, 7403, stopIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(applicationInfo.icon)
            .setContentTitle("JARVIS Proactive Friend Mode")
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
                CHANNEL_ID, "JARVIS Proactive Friend", NotificationManager.IMPORTANCE_LOW
            ).apply {
                description = "Visible notification while JARVIS Proactive Friend Mode uses the microphone."
                setShowBadge(false)
            }
            (getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager)
                .createNotificationChannel(channel)
        }
    }

    override fun onDestroy() {
        serviceDestroyed.set(true)
        synchronized(lifecycleLock) { explicitStopRequested = true }
        proactiveHandler.removeCallbacksAndMessages(null)
        if (liveRunning || liveClient != null) sendLiveEvent("closed", "service_stopped")
        stopLiveSession()
        val preferences = getSharedPreferences("jarvis_proactive_friend", Context.MODE_PRIVATE)
        val savedStatus = preferences.getString("status", "")
        preferences.edit().putBoolean("enabled", false).apply()
        if (savedStatus != "error") {
            preferences.edit().putString("status", "stopped").apply()
            broadcastStatus("stopped")
        }
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null
}
