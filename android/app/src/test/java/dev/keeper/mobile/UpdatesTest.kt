package dev.keeper.mobile

import android.app.Application
import android.content.pm.PackageInfo
import android.content.pm.Signature
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okio.ByteString.Companion.encodeUtf8
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [33], application = Application::class)
class UpdatesTest {
    private val context = RuntimeEnvironment.getApplication()
    private val server = MockWebServer()
    private val connection get() = Connection(server.url("/").toString().trimEnd('/'), "fixture")
    private val next = BuildConfig.VERSION_CODE + 1
    private val bytes = "signed test apk"
    private val updates = Updates(context) { _, _ -> }
    private fun manifest(code: Int = next) = JSONObject().put("versionCode", code).put("versionName", "test")
        .put("bytes", bytes.length).put("sha256", bytes.encodeUtf8().sha256().hex()).toString()

    @After fun close() { server.shutdown() }

    @Test fun onlyDownloadOnceAndRecheckBeforeInstall() {
        server.enqueue(MockResponse().setBody(manifest()))
        server.enqueue(MockResponse().setBody(bytes))
        updates.checkForUpdate(connection)
        val ready = updates.state.value
        assertEquals(UpdatePhase.Ready, ready.phase)
        val release = requireNotNull(ready.release)
        val apk = updates.forInstall(release)
        assertEquals(bytes, apk.readText())
        val metadata = server.takeRequest()
        assertEquals("/api/mobile/update", metadata.path)
        assertEquals("Bearer fixture", metadata.getHeader("Authorization"))
        val download = server.takeRequest()
        assertEquals("/keeper.apk", download.path)
        assertNull(download.getHeader("Authorization"))

        var verifications = 0
        val restarted = Updates(context) { _, _ -> verifications++ }
        assertEquals(ready, restarted.state.value)
        server.enqueue(MockResponse().setBody(manifest()))
        restarted.checkForUpdate(connection)
        assertEquals(3, server.requestCount)
        assertEquals(0, verifications)
        server.enqueue(MockResponse().setResponseCode(503))
        restarted.checkForUpdate(connection)
        assertEquals(ready, restarted.state.value)
        apk.writeText("x".repeat(bytes.length))
        assertThrows(IllegalArgumentException::class.java) { restarted.forInstall(release) }
        assertEquals(UpdatePhase.Failed, restarted.state.value.phase)
        server.enqueue(MockResponse().setBody(manifest()))
        server.enqueue(MockResponse().setBody(bytes))
        restarted.checkForUpdate(connection)
        assertEquals(ready, restarted.state.value)
        assertEquals(bytes, restarted.forInstall(release).readText())
        assertEquals(2, verifications)
        server.enqueue(MockResponse().setBody(manifest(BuildConfig.VERSION_CODE)))
        restarted.checkForUpdate(connection)
        assertEquals(UpdatePhase.Current, restarted.state.value.phase)
        assertFalse(apk.exists())
    }

    @Test fun noUpdatesOrRedirectsNeverDownload() {
        server.enqueue(MockResponse().setResponseCode(204))
        updates.checkForUpdate(connection)
        assertEquals(UpdatePhase.Unavailable, updates.state.value.phase)
        server.enqueue(MockResponse().setBody(manifest(BuildConfig.VERSION_CODE - 1)))
        updates.checkForUpdate(connection)
        assertEquals(UpdatePhase.Current, updates.state.value.phase)
        server.enqueue(MockResponse().setResponseCode(302).setHeader("Location", server.url("/elsewhere")))
        updates.checkForUpdate(connection)
        assertEquals(UpdatePhase.Failed, updates.state.value.phase)
        assertEquals(3, server.requestCount)
    }

    @Test fun invalidBytesAndWrongPackageNeverBecomeInstallable() {
        for (bad in listOf("short", bytes + "extra", "x".repeat(bytes.length))) {
            server.enqueue(MockResponse().setBody(manifest()))
            server.enqueue(MockResponse().setBody(bad))
            updates.checkForUpdate(connection)
            assertEquals(UpdatePhase.Failed, updates.state.value.phase)
        }
        server.enqueue(MockResponse().setBody(manifest()))
        server.enqueue(MockResponse().setBody(bytes))
        val rejected = Updates(context) { _, _ -> throw IllegalArgumentException() }
        rejected.checkForUpdate(connection)
        assertEquals(UpdatePhase.Failed, rejected.state.value.phase)
        assertTrue(java.io.File(context.cacheDir, "updates").listFiles().orEmpty().isEmpty())
    }

    @Test
    fun invalidManifestDoesNotSupplyAFilenameOrUnboundedSize() {
        for (bad in listOf(JSONObject(manifest()).put("sha256", "../other"),
            JSONObject(manifest()).put("bytes", -1), JSONObject(manifest()).put("bytes", Long.MAX_VALUE))) {
            assertThrows(IllegalArgumentException::class.java) { Release.parse(bad.toString()) }
        }
    }

    @Suppress("DEPRECATION")
    @Test
    fun checksPackageSignerAndStrictlyIncreasingVersion() {
        fun pkg(code: Int, name: String = "dev.keeper.mobile", key: Int = 1) = PackageInfo().apply {
            packageName = name
            versionCode = code
            versionName = "test"
            signingInfo = org.robolectric.shadow.api.Shadow.newInstanceOf(android.content.pm.SigningInfo::class.java)
            org.robolectric.Shadows.shadowOf(signingInfo!!).setSignatures(arrayOf(Signature(byteArrayOf(key.toByte()))))
        }
        val release = Release.parse(manifest())
        val installed = pkg(next - 1)
        assertTrue(release.matches(installed, pkg(next)))
        assertFalse(release.matches(installed, pkg(next, key = 2)))
        assertFalse(release.matches(installed, pkg(next, name = "other")))
        assertFalse(release.matches(installed, pkg(next + 1)))
        assertFalse(release.matches(pkg(next), pkg(next)))
        assertFalse(release.matches(installed, pkg(next).apply { signingInfo = null }))
    }
}
