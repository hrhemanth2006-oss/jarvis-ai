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
import com.k2fsa.sherpa.onnx.KeywordSpotter
import com.k2fsa.sherpa.onnx.KeywordSpotterConfig
import com.k2fsa.sherpa.onnx.OnlineStream
import com.k2fsa.sherpa.onnx.getFeatureConfig
import com.k2fsa.sherpa.onnx.getKwsModelConfig
import com.k2fsa.sherpa.onnx.getKeywordsFile
import kotlin.concurrent.thread
import kotlin.math.sqrt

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
        private const val LIVE_WORKER_URL = "https://jarvis-ai-brain.hrhemanth2507.workers.dev/"
        private const val LIVE_OUTPUT_RATE = 24000
        private const val MAX_LIVE_RECONNECT_ATTEMPTS = 5
    }

    @Volatile private var running = false
    private var audioRecord: AudioRecord? = null
    private var spotter: KeywordSpotter? = null
    private var stream: OnlineStream? = null
    private var worker: Thread? = null
    private var wakeLock: PowerManager.WakeLock? = null
    private val lifecycleLock = Any()
    @Volatile private var liveRequested = false
    @Volatile private var explicitStopRequested = false
    @Volatile private var liveRunning = false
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
                getSharedPreferences("jarvis_always_on", Context.MODE_PRIVATE)
                    .edit().putString("status", "stopped").putBoolean("enabled", false).apply()
                stopSelf()
                return START_NOT_STICKY
            }
            ACTION_START, null -> {
                synchronized(lifecycleLock) { explicitStopRequested = false }
                if (!running) {
                    try {
                        startForegroundCompat(buildNotification("Loading offline wake-word model…"))
                        startDetector()
                    } catch (error: Exception) {
                        recordServiceError("Wake-word startup failed", error)
                        // Roll back every partially initialized native resource before the
                        // service is destroyed; startDetector can fail after model creation.
                        running = false
                        worker?.interrupt()
                        if (worker !== Thread.currentThread()) {
                            try { worker?.join(2000) } catch (_: InterruptedException) {
                                Thread.currentThread().interrupt()
                            }
                        }
                        if (worker?.isAlive != true) {
                            synchronized(lifecycleLock) { releaseDetectorResources() }
                        }
                        worker = null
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
        stream = requireNotNull(spotter).createStream()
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
        // Publish ownership before checking state so startup rollback can release failures.
        audioRecord = recorder
        check(recorder.state == AudioRecord.STATE_INITIALIZED) {
            "Microphone could not be initialized"
        }
        recorder.startRecording()

        val power = getSystemService(Context.POWER_SERVICE) as PowerManager
        wakeLock = power.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "JARVIS:WakeWord").apply {
            setReferenceCounted(false)
            acquire()
        }

        running = true
        getSharedPreferences("jarvis_always_on", Context.MODE_PRIVATE)
            .edit().putBoolean("enabled", true).putString("status", "listening")
            .putString("status_message", "Listening locally for Hey JARVIS")
            .putFloat("wake_audio_rms", 0f).putInt("wake_audio_peak", 0)
            .putLong("wake_audio_at", 0L).putLong("wake_audio_samples", 0L)
            .putLong("wake_pcm_chunks", 0L).putLong("kws_decode_calls", 0L)
            .putFloat("kws_threshold", 0.25f)
            .putInt("owner_pid", android.os.Process.myPid()).apply()
        startForegroundCompat(buildNotification("Listening locally for “Hey JARVIS”"))
        worker = thread(name = "JarvisKwsAudio", isDaemon = true) {
            processAudio(recorder, requireNotNull(spotter), requireNotNull(stream))
        }
        broadcastStatus("listening")
        }
    }

    private fun processAudio(recorder: AudioRecord, kws: KeywordSpotter, kwsStream: OnlineStream) {
        val buffer = ShortArray(SAMPLE_RATE / 10)
        var zeroReadCount = 0
        var diagnosticWindowStartedAt = SystemClock.elapsedRealtime()
        var diagnosticSamples = 0L
        var diagnosticSquares = 0.0
        var diagnosticPeak = 0
        var totalSamples = 0L
        var totalPcmChunks = 0L
        var totalDecodeCalls = 0L
        try {
            while (running && !Thread.currentThread().isInterrupted) {
                val count = recorder.read(buffer, 0, buffer.size, AudioRecord.READ_BLOCKING)
                if (count < 0) {
                    throw IllegalStateException("AudioRecord.read failed with code $count")
                }
                if (count == 0) {
                    zeroReadCount++
                    if (zeroReadCount >= 100) {
                        throw IllegalStateException("Microphone returned no PCM samples for 100 consecutive reads")
                    }
                    Thread.sleep(10)
                    continue
                }
                zeroReadCount = 0

                // Keep only aggregate signal levels for diagnostics. Never persist or log
                // microphone samples or speech content.
                for (index in 0 until count) {
                    val sample = buffer[index].toInt()
                    diagnosticSquares += sample.toDouble() * sample.toDouble()
                    diagnosticPeak = maxOf(diagnosticPeak, kotlin.math.abs(sample))
                }
                diagnosticSamples += count
                totalSamples += count
                val now = SystemClock.elapsedRealtime()
                if (now - diagnosticWindowStartedAt >= 2000L && diagnosticSamples > 0L) {
                    val rms = (sqrt(diagnosticSquares / diagnosticSamples.toDouble()) / 32768.0).toFloat()
                    getSharedPreferences("jarvis_always_on", Context.MODE_PRIVATE).edit()
                        .putFloat("wake_audio_rms", rms)
                        .putInt("wake_audio_peak", diagnosticPeak)
                        .putLong("wake_audio_at", System.currentTimeMillis())
                        .putLong("wake_audio_samples", totalSamples)
                        .putLong("wake_pcm_chunks", totalPcmChunks)
                        .putLong("kws_decode_calls", totalDecodeCalls)
                        .putFloat("kws_threshold", 0.25f)
                        .apply()
                    Log.i(TAG, "Wake pipeline: rms=$rms peak=$diagnosticPeak samples=$totalSamples pcmChunks=$totalPcmChunks decodeCalls=$totalDecodeCalls threshold=0.25")
                    diagnosticWindowStartedAt = now
                    diagnosticSamples = 0L
                    diagnosticSquares = 0.0
                    diagnosticPeak = 0
                }

                val samples = FloatArray(count) { index -> buffer[index] / 32768.0f }
                kwsStream.acceptWaveform(samples, sampleRate = SAMPLE_RATE)
                totalPcmChunks++
                while (kws.isReady(kwsStream)) {
                    kws.decode(kwsStream)
                    totalDecodeCalls++
                    val result = kws.getResult(kwsStream)
                    if (result.keyword.isNotBlank()) {
                        Log.i(TAG, "Wake keyword matched: ${result.keyword}")
                        kws.reset(kwsStream)
                        onWakeDetected(result.keyword)
                        return
                    }
                }
            }
        } catch (error: Exception) {
            if (running) {
                recordServiceError("Wake-word microphone capture failed", error)
                stopSelf()
            }
        } finally {
            synchronized(lifecycleLock) { releaseDetectorResources() }
            if (liveRequested && !liveClosed.get()) startLiveSession()
        }
    }

    private fun recordServiceError(phase: String, error: Throwable) {
        val detail = error.message?.take(180)?.ifBlank { null } ?: "No system detail was supplied"
        val reason = "$phase · ${error.javaClass.simpleName}: $detail"
        Log.e(TAG, reason, error)
        getSharedPreferences("jarvis_always_on", Context.MODE_PRIVATE)
            .edit().putString("status", "error").putString("error_message", reason)
            .putBoolean("enabled", false).apply()
        broadcastStatus("error")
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
        liveClosed.set(false)
        reconnectAttempts = 0
        hasGreetedInLiveSession = false
        liveRequested = true
        Log.i(TAG, "Wake word detected")
        broadcastStatus("live_connecting")
        getSharedPreferences("jarvis_always_on", Context.MODE_PRIVATE)
            .edit().putString("status", "live_connecting")
            .putString("status_message", "Hey JARVIS detected · Starting Gemini Live")
            .remove("last_error")
            .putBoolean("enabled", true).apply()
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
            .setContentText("JARVIS is starting your voice conversation.")
            .setContentIntent(pendingIntent)
            .setAutoCancel(true)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .build()
        (getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager)
            .notify(NOTIFICATION_ID + 1, alert)
        // Keep this foreground service alive across the wake handoff. The audio loop
        // exits immediately and releases AudioRecord in processAudio's finally block.
        updateNotification("Wake detected · Connecting to Gemini Live")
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
                    // Count consecutive failures, not the lifetime reconnects of a healthy session.
                    reconnectAttempts = 0
                    getSharedPreferences("jarvis_always_on", Context.MODE_PRIVATE).edit()
                        .remove("last_error").apply()
                    setLiveStatus("live_ready", "JARVIS Live · Speak naturally")
                    if (!hasGreetedInLiveSession) {
                        hasGreetedInLiveSession = true
                        liveClient?.sendText("The user just said Hey JARVIS. Greet them briefly in their language, then listen. You may speak now.")
                    } else {
                        liveClient?.sendText("The connection was restored. Briefly tell the user you are back, then continue listening.")
                    }
                }
                override fun onInputTranscript(text: String) {
                    if (!isCurrentLiveSession(sessionEpoch)) return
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
                    if (isCurrentLiveSession(sessionEpoch)) {
                        sendLiveEvent("reconnecting", code.toString() + ":" + reason.take(100))
                        scheduleLiveReconnect("Gemini Live disconnected ($code): ${reason.take(100)}", sessionEpoch)
                    }
                }
                override fun onError(message: String) {
                    if (isCurrentLiveSession(sessionEpoch)) {
                        Log.e(TAG, "Gemini Live: $message")
                        sendLiveEvent("reconnecting", message)
                        scheduleLiveReconnect(message, sessionEpoch)
                    }
                }
            }
            liveListener = listener
            liveClient = JarvisGeminiLiveClient(LIVE_WORKER_URL, listener)
            recorder.startRecording()
            track.play()
            liveRunning = true
            getSharedPreferences("jarvis_always_on", Context.MODE_PRIVATE).edit()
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
                            resumeWakeWordAfterLiveFailure("Gemini microphone capture failed", sessionEpoch)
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
            resumeWakeWordAfterLiveFailure(error.message ?: "Gemini Live audio could not start", sessionEpoch)
        }
    }

    private fun isCurrentLiveSession(sessionEpoch: Long): Boolean =
        sessionEpoch == liveSessionEpoch.get() && !liveClosed.get()

    private fun resumeWakeWordAfterLiveFailure(reason: String, expectedEpoch: Long) {
        if (explicitStopRequested || !liveRequested || !isCurrentLiveSession(expectedEpoch)) return
        getSharedPreferences("jarvis_always_on", Context.MODE_PRIVATE).edit()
            .putString("last_error", reason.take(180))
            .putString("status_message", "Gemini Live fallback: ${reason.take(140)}")
            .apply()
        sendLiveEvent("fallback", reason.take(180))
        stopLiveSession {
            try {
                synchronized(lifecycleLock) {
                    if (explicitStopRequested || serviceDestroyed.get()) return@synchronized
                    hasGreetedInLiveSession = false
                    reconnectAttempts = 0
                    startDetector()
                }
            } catch (error: Exception) {
                recordServiceError("Could not restore local wake-word listening after Gemini Live failure", error)
                stopSelf()
            }
        }
    }

    private fun scheduleLiveReconnect(reason: String, sessionEpoch: Long) {
        if (sessionEpoch != liveSessionEpoch.get() || !liveRunning || liveClosed.get() ||
            !reconnectScheduled.compareAndSet(false, true)) return
        if (reconnectAttempts >= MAX_LIVE_RECONNECT_ATTEMPTS) {
            reconnectScheduled.set(false)
            sendLiveEvent("error", "Gemini Live reconnect limit reached; restoring local wake-word listening")
            reconnectHandler.post {
                resumeWakeWordAfterLiveFailure("Gemini Live reconnect limit reached", sessionEpoch)
            }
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
                liveClient = JarvisGeminiLiveClient(LIVE_WORKER_URL, listener)
                liveClient?.start()
            } catch (error: Exception) {
                Log.e(TAG, "Could not schedule Gemini Live reconnect", error)
                scheduleLiveReconnect("Gemini Live retry failed", sessionEpoch)
            }
        }, delayMs)
    }

    private fun setLiveStatus(status: String, message: String) {
        val preferences = getSharedPreferences("jarvis_always_on", Context.MODE_PRIVATE)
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
            liveSessionEpoch.incrementAndGet()
            liveClosed.set(true)
            reconnectHandler.removeCallbacksAndMessages(null)
            reconnectScheduled.set(false)
            liveRunning = false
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
        serviceDestroyed.set(true)
        synchronized(lifecycleLock) { explicitStopRequested = true }
        if (liveRunning || liveClient != null) sendLiveEvent("closed", "service_stopped")
        stopLiveSession()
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
        val preferences = getSharedPreferences("jarvis_always_on", Context.MODE_PRIVATE)
        val savedStatus = preferences.getString("status", "")
        // A destroyed service is no longer listening. Clear the persisted switch even
        // when shutdown follows an audio permission/device error, so the UI cannot show
        // a stale enabled state after Android tears down the service.
        preferences.edit().putBoolean("enabled", false).apply()
        if (savedStatus != "wake_detected" && savedStatus != "error") broadcastStatus("stopped")
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null
}
