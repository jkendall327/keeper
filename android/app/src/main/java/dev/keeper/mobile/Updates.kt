package dev.keeper.mobile

import android.content.Context
import android.content.pm.PackageInfo
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.content.FileProvider
import androidx.core.content.pm.PackageInfoCompat
import androidx.work.ExistingWorkPolicy
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.Worker
import androidx.work.WorkerParameters
import kotlinx.coroutines.flow.MutableStateFlow
import okhttp3.OkHttpClient
import okhttp3.Request
import okio.ByteString.Companion.toByteString
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.security.MessageDigest
import java.util.concurrent.TimeUnit

class UpdateProvider : FileProvider()

internal data class Release(val code: Long, val version: String, val bytes: Long, val sha256: String,
                            val history: List<Pair<String, String>>) {
    companion object {
        fun parse(json: String): Release {
            val data = JSONObject(json)
            val history = data.optJSONArray("history") ?: JSONArray()
            return Release(data.getLong("versionCode"), data.getString("versionName"),
                data.getLong("bytes"), data.getString("sha256"),
                List(minOf(history.length(), 5)) { index ->
                    val entry = history.getJSONObject(index)
                    entry.getString("version") to entry.getString("text")
                }).also {
                require(it.code > 0 && it.version.isNotBlank() && it.version.length <= 64)
                require(it.bytes in 1..64L * 1024 * 1024 && it.sha256.matches(Regex("[a-f0-9]{64}")))
            }
        }
    }
}

internal enum class UpdatePhase { Idle, Checking, Downloading, Current, Ready, Unavailable, Failed }

internal data class UpdateState(val phase: UpdatePhase = UpdatePhase.Idle, val release: Release? = null) {
    val busy get() = phase == UpdatePhase.Checking || phase == UpdatePhase.Downloading
}

@Suppress("DEPRECATION")
private fun PackageInfo.signers() = if (Build.VERSION.SDK_INT >= 28)
    signingInfo?.apkContentsSigners?.toSet().orEmpty() else signatures?.toSet().orEmpty()

internal fun Release.matches(installed: PackageInfo, candidate: PackageInfo): Boolean =
    candidate.packageName == installed.packageName && candidate.versionName == version &&
        PackageInfoCompat.getLongVersionCode(candidate) == code &&
        code > PackageInfoCompat.getLongVersionCode(installed) &&
        installed.signers().isNotEmpty() && candidate.signers() == installed.signers()

@Suppress("DEPRECATION")
internal fun verifyPackage(context: Context, release: Release, apk: File) {
    val pm = context.packageManager
    val flags = if (Build.VERSION.SDK_INT >= 28) PackageManager.GET_SIGNING_CERTIFICATES
        else PackageManager.GET_SIGNATURES
    val installed = pm.getPackageInfo(context.packageName, flags)
    val candidate = requireNotNull(pm.getPackageArchiveInfo(apk.absolutePath, flags))
    require(release.matches(installed, candidate))
}

private fun Release.verifyBytes(file: File) {
    require(file.length() == bytes)
    val digest = MessageDigest.getInstance("SHA-256")
    file.inputStream().use { input ->
        val buffer = ByteArray(65536)
        while (true) {
            val count = input.read(buffer)
            if (count < 0) break
            digest.update(buffer, 0, count)
        }
    }
    require(digest.digest().toByteString().hex() == sha256)
}

private fun InputStream.copyBounded(output: java.io.OutputStream, limit: Long, stopped: () -> Boolean) {
    val buffer = ByteArray(65536)
    var remaining = limit
    while (!stopped()) {
        val count = read(buffer)
        if (count < 0) return
        remaining -= count
        require(remaining >= 0)
        output.write(buffer, 0, count)
    }
    throw IOException("Update stopped")
}

internal class Updates(private val context: Context,
                       private val verify: (Release, File) -> Unit = { release, file -> verifyPackage(context, release, file) }) {
    private val prefs = context.getSharedPreferences("updates", Context.MODE_PRIVATE)
    private val directory = File(context.cacheDir, "updates")
    private fun file(release: Release) = File(directory, release.sha256 + ".apk")
    private val client = OkHttpClient.Builder().followRedirects(false).followSslRedirects(false)
        .connectTimeout(10, TimeUnit.SECONDS).callTimeout(120, TimeUnit.SECONDS).build()
    private val cached = runCatching { prefs.getString("release", null)?.let(Release::parse) }.getOrNull()
    val state = MutableStateFlow(if (cached != null && cached.code > BuildConfig.VERSION_CODE && file(cached).length() == cached.bytes)
        UpdateState(UpdatePhase.Ready, cached) else UpdateState(UpdatePhase.Idle, cached))

    fun schedule() {
        WorkManager.getInstance(context).enqueueUniqueWork("check-updates", ExistingWorkPolicy.KEEP,
            OneTimeWorkRequestBuilder<UpdateWorker>().build())
    }

    // Use fixed same-origin paths only. The metadata cannot redirect a download
    // or send the pairing credential to another host.
    private fun fetch(connection: Connection, stopped: () -> Boolean): String? {
        val request = Request.Builder().url(connection.url + "/api/mobile/update")
            .header("Authorization", "Bearer " + connection.key).build()
        return client.newCall(request).execute().use { response ->
            if (response.code == 204) return null
            if (response.code != 200) throw IOException("Update check failed")
            val bytes = java.io.ByteArrayOutputStream()
            response.body!!.byteStream().copyBounded(bytes, 64 * 1024L, stopped)
            bytes.toString("UTF-8")
        }
    }

    private fun download(connection: Connection, release: Release, stopped: () -> Boolean) {
        val target = file(release)
        if (target.isFile && runCatching { release.verifyBytes(target) }.isSuccess) {
            verify(release, target)
            return
        }
        state.value = UpdateState(UpdatePhase.Downloading, release)
        directory.mkdirs()
        val part = File(directory, "incoming.apk")
        try {
            val request = Request.Builder().url(connection.url + "/keeper.apk").build()
            client.newCall(request).execute().use { response ->
                if (response.code != 200) throw IOException("Update download failed")
                part.outputStream().use { out ->
                    response.body!!.byteStream().copyBounded(out, release.bytes, stopped)
                }
            }
            release.verifyBytes(part)
            verify(release, part)
            check(part.renameTo(target))
        } finally { part.delete() }
    }

    @Synchronized
    fun checkForUpdate(connection: Connection, stopped: () -> Boolean = { false }) {
        val previous = state.value
        val ready = previous.phase == UpdatePhase.Ready && previous.release != null &&
            file(previous.release).length() == previous.release.bytes
        if (!ready) state.value = previous.copy(phase = UpdatePhase.Checking)
        try {
            val json = fetch(connection, stopped)
            val release = json?.let(Release::parse)
            // A routine sync needn't hash the whole installer again. Always verify at handoff.
            if (ready && release == previous.release) return
            val phase = when {
                release == null -> UpdatePhase.Unavailable
                release.code <= BuildConfig.VERSION_CODE -> UpdatePhase.Current
                else -> {
                    download(connection, release, stopped)
                    UpdatePhase.Ready
                }
            }
            prefs.edit().putString("release", json).apply()
            state.value = UpdateState(phase, release)
            val keep = if (phase == UpdatePhase.Ready) file(requireNotNull(release)) else null
            directory.listFiles()?.filter { it != keep }?.forEach { it.delete() }
        } catch (_: Exception) {
            // Keep a previously verified download usable offline.
            if (!ready || state.value.phase == UpdatePhase.Downloading) {
                state.value = if (ready) previous else previous.copy(phase = UpdatePhase.Failed)
            }
        }
    }

    fun forInstall(release: Release): File {
        val apk = file(release)
        try {
            release.verifyBytes(apk)
            verify(release, apk)
        } catch (error: Exception) {
            state.compareAndSet(UpdateState(UpdatePhase.Ready, release), UpdateState(UpdatePhase.Failed, release))
            throw error
        }
        return apk
    }
}

class UpdateWorker(context: Context, params: WorkerParameters) : Worker(context, params) {
    override fun doWork(): Result {
        val app = applicationContext as KeeperApp
        val connection = app.connection()
        if (connection.valid && !isStopped) app.updates.checkForUpdate(connection) { isStopped }
        return Result.success()
    }
}
