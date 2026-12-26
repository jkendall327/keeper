package dev.keeper.mobile

import android.app.Application
import android.content.Context
import androidx.work.*
import coil.ImageLoader
import coil.ImageLoaderFactory
import coil.decode.GifDecoder
import coil.decode.ImageDecoderDecoder
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.update
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.MultipartBody
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.asRequestBody
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.net.SocketException
import java.net.SocketTimeoutException
import java.net.UnknownHostException
import java.util.concurrent.TimeUnit

data class Connection(val url: String, val key: String) {
    val valid: Boolean get() {
        val parsed = url.toHttpUrlOrNull() ?: return false
        return parsed.isHttps && parsed.username.isEmpty() && parsed.password.isEmpty() &&
            parsed.encodedPath == "/" && parsed.query == null && parsed.fragment == null &&
            key.matches(Regex("[A-Za-z0-9_-]{22,128}"))
    }
}

class KeeperApp : Application(), ImageLoaderFactory {
    val store by lazy { Store(this) }
    internal val updates by lazy { Updates(this) }
    val settings by lazy { getSharedPreferences("pairing", MODE_PRIVATE) }
    val drafts by lazy { getSharedPreferences("drafts", MODE_PRIVATE) }
    internal val status = MutableStateFlow<SyncStatus?>(null)
    val lock = Any()
    fun connection() = Connection(settings.getString("origin", BuildConfig.DEFAULT_ORIGIN).orEmpty(),
        settings.getString("token", "").orEmpty())

    override fun newImageLoader() = ImageLoader.Builder(this)
        .okHttpClient { OkHttpClient.Builder().followRedirects(false).followSslRedirects(false).build() }
        .components {
            if (android.os.Build.VERSION.SDK_INT >= 28) add(ImageDecoderDecoder.Factory())
            else add(GifDecoder.Factory())
        }.build()

    override fun onCreate() {
        super.onCreate()
        if (connection().valid) periodic()
    }

    fun periodic() {
        WorkManager.getInstance(this).enqueueUniquePeriodicWork("refresh", ExistingPeriodicWorkPolicy.KEEP,
            PeriodicWorkRequestBuilder<SyncWorker>(1, TimeUnit.HOURS)
                .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
                .build())
    }

    fun sync() {
        if (!connection().valid) return
        WorkManager.getInstance(this).enqueueUniqueWork("sync", ExistingWorkPolicy.REPLACE,
            OneTimeWorkRequestBuilder<SyncWorker>().setBackoffCriteria(BackoffPolicy.EXPONENTIAL,
                20, TimeUnit.SECONDS).build())
    }
}

class ApiFailure(val code: Int) : IOException()

internal enum class SyncStatus(val text: String, val needsAttention: Boolean = false) {
    Syncing("Syncing…"),
    Pairing("Check pairing key", true),
    Denied("Device not allowed", true),
    Review("Review unsynced notes"),
    Unreachable("Can’t reach Keeper. Check Tailscale.", true),
    Paused("Sync paused · will retry")
}

class SyncEngine(private val store: Store, private val connection: Connection) {
    companion object {
        private val sharedClient = OkHttpClient.Builder()
            .followRedirects(false).followSslRedirects(false)
            .connectTimeout(12, TimeUnit.SECONDS).callTimeout(120, TimeUnit.SECONDS).build()
    }

    // A pooled socket can be stale. Count only actual responses, and distinguish a
    // transfer timeout from a failed reconnect when OkHttp retries on a fresh socket.
    private var receivedResponse = false
    private var transferFailure: IOException? = null
    private val client = sharedClient.newBuilder().addNetworkInterceptor { chain ->
        try {
            chain.proceed(chain.request()).also { receivedResponse = true }
        } catch (e: IOException) {
            transferFailure = e
            throw e
        }
    }.build()

    internal fun failureStatus(error: Exception): SyncStatus = when (error) {
        is UnknownHostException, is SocketException, is SocketTimeoutException ->
            if (receivedResponse || error === transferFailure) SyncStatus.Paused else SyncStatus.Unreachable
        is ApiFailure -> when (error.code) {
            401 -> SyncStatus.Pairing
            403 -> SyncStatus.Denied
            400, 404, 409, 413, 415, 422 -> SyncStatus.Review
            else -> SyncStatus.Paused
        }
        else -> SyncStatus.Paused
    }

    private fun request(path: String) = Request.Builder()
        .url("${connection.url}/api/mobile/$path")
        .header("Authorization", "Bearer ${connection.key}")

    private fun upload(note: Note) {
        val fields = JSONObject().put("title", note.title).put("body", note.body)
            .put("todo", note.todo).put("tags", JSONArray(note.tags)).put("pinned", note.pinned).toString()
        val body = if (note.files.isEmpty()) fields.toRequestBody("application/json".toMediaType())
        else MultipartBody.Builder().setType(MultipartBody.FORM).apply {
            addFormDataPart("note", fields)
            for (name in note.files) {
                val file = File(store.mediaDir, name)
                val mime = imageTypes.entries.first { it.value == file.extension }.key
                addFormDataPart("image", name, file.asRequestBody(mime.toMediaType()))
            }
        }.build()
        client.newCall(request("notes/${note.id}").put(body).build()).execute().use { response ->
            if (!response.isSuccessful) throw ApiFailure(response.code)
            require(JSONObject(response.body!!.string()).getString("id") == note.id)
        }
    }

    private fun upload(change: Store.Change) {
        val payload = JSONObject().put("base", change.base.json()).put("next", change.next.json())
        val request = request("edits/${change.op}")
            .put(payload.toString().toRequestBody("application/json".toMediaType())).build()
        client.newCall(request).execute().use { response ->
            if (!response.isSuccessful) throw ApiFailure(response.code)
            require(JSONObject(response.body!!.string()).getString("id") == change.next.id)
        }
    }

    fun run(stopped: () -> Boolean = { false }) {
        receivedResponse = false
        transferFailure = null
        // A second pass can send edits to newly created notes after their image IDs are known.
        val created = syncNotes(stopped)
        if (!stopped() && created.isNotEmpty() && store.edits().any { it.next.id in created }) syncNotes(stopped)
        if (stopped()) return
        downloadImages(stopped)
        store.failures().values.firstOrNull()?.let { throw ApiFailure(it) }
    }

    private fun syncNotes(stopped: () -> Boolean): Set<String> {
        val uploaded = mutableListOf<Note>()
        val applied = mutableListOf<Store.Change>()
        val blocked = store.failures().keys.toMutableSet()
        fun send(id: String, write: () -> Unit) {
            if (id in blocked) return
            try {
                write()
            } catch (e: ApiFailure) {
                if (e.code !in listOf(400, 404, 409, 413, 415, 422)) throw e
                store.reject(id, e.code)
                blocked.add(id)
            }
        }
        // Snapshot the queue in this order so an edit concurrent with capture can't go first.
        val edits = store.edits()
        val captures = store.notes(pendingOnly = true).asReversed()
        for (note in captures) {
            if (stopped()) return emptySet()
            send(note.id) { upload(note); uploaded.add(note) }
            blocked.add(note.id)
        }
        for (change in edits) {
            if (stopped()) return emptySet()
            send(change.next.id) { upload(change); applied.add(change) }
        }
        val get = request("notes?version=2")
        if (uploaded.isEmpty() && applied.isEmpty()) store.etag()?.let { get.header("If-None-Match", it) }
        client.newCall(get.build()).execute().use { response ->
            if (response.code != 304) {
                if (!response.isSuccessful) throw ApiFailure(response.code)
                val data = JSONObject(response.body!!.string())
                require(data.getInt("version") in 1..2)
                val sight = data.optJSONArray("sight") ?: JSONArray()
                val slots = (0 until sight.length()).associate {
                    val row = sight.getJSONObject(it)
                    row.getString("id") to row.optLong("expires", Long.MAX_VALUE)
                }
                val notes = data.getJSONArray("notes")
                val snapshot = List(notes.length()) {
                    val note = Note.fromServer(notes.getJSONObject(it))
                    note.copy(sightUntil = slots[note.id])
                }
                if (stopped()) return emptySet()
                val icons = data.optJSONObject("tagIcons") ?: JSONObject()
                store.reconcile(snapshot, uploaded, response.header("ETag"), applied,
                    strings(data.optJSONArray("tags") ?: JSONArray()),
                    icons.keys().asSequence().associateWith { icons.getString(it) })
            }
        }
        return uploaded.mapTo(hashSetOf()) { it.id }
    }

    private fun downloadImages(stopped: () -> Boolean) {
        val ids = store.notes().flatMap { it.mediaIds }.toSet()
        store.mediaDir.listFiles()?.filter { it.extension.isEmpty() && it.name !in ids }?.forEach { it.delete() }
        store.deleteOrphanedCaptures()
        for (id in ids) {
            if (stopped()) return
            val file = File(store.mediaDir, id)
            if (file.exists()) {
                store.measureImage(file)
                continue
            }
            client.newCall(request("media/$id").build()).execute().use { response ->
                if (response.isSuccessful) {
                    val part = File(store.mediaDir, "$id.part")
                    try {
                        response.body!!.byteStream().use { input -> part.outputStream().use { input.copyTo(it) } }
                        check(part.renameTo(file))
                        store.measureImage(file)
                        store.mediaChanges.update { it + 1 }
                    } finally { part.delete() }
                } else if (response.code != 404) throw ApiFailure(response.code)
            }
        }
    }
}

class SyncWorker(context: Context, params: WorkerParameters) : Worker(context, params) {
    override fun doWork(): Result {
        val app = applicationContext as KeeperApp
        return synchronized(app.lock) {
            val connection = app.connection()
            if (isStopped || !connection.valid) return@synchronized Result.success()
            app.status.value = SyncStatus.Syncing
            val engine = SyncEngine(app.store, connection)
            try {
                engine.run { isStopped }
                // Android can stop the hourly refresh without starting another.
                app.status.value = null
                if (!isStopped) {
                    app.settings.edit().putLong("last", System.currentTimeMillis()).apply()
                    // An unavailable updater must never cause a successful sync to retry.
                    runCatching { app.updates.schedule() }
                }
                Result.success()
            } catch (e: Exception) {
                val code = (e as? ApiFailure)?.code
                app.status.value = engine.failureStatus(e)
                if (code != null && code in 400..499 && code !in listOf(408, 429)) Result.failure()
                else Result.retry()
            }
        }
    }
}
