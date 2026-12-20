package dev.keeper.mobile

import android.app.Application
import android.content.Intent
import android.net.Uri
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.json.JSONArray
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
class SyncTest {
    private val context = RuntimeEnvironment.getApplication()
    private var store = Store(context)
    private val server = MockWebServer()
    private val engine get() = SyncEngine(store, Connection(server.url("/").toString().trimEnd('/'), "fixture"))
    private fun capture(body: String) = store.capture(body, "", true, false, emptyList())

    @After fun close() {
        server.shutdown()
        store.close()
    }

    @Test fun sharedPageSurvivesProcessRestart() {
        val page = sharedDraft(Intent(Intent.ACTION_SEND).setType("text/plain")
            .putExtra(Intent.EXTRA_TEXT, "https://example.org")
            .putExtra(Intent.EXTRA_SUBJECT, "News"))
        val note = store.capture(page.body, page.title, true, false, page.images)
        store.close()
        store = Store(context)
        val restored = store.notes(pendingOnly = true).single()
        assertEquals(note, restored)
        assertEquals("News", restored.title)
        assertEquals("https://example.org", restored.body)
        assertTrue(restored.todo)
        val uri = Uri.parse("content://browser/image")
        assertEquals(listOf(uri), sharedDraft(Intent(Intent.ACTION_SEND).setType("image/png")
            .putExtra(Intent.EXTRA_STREAM, uri)).images)
    }

    @Test fun refreshPreservesNotesCapturedDuringTheRequest() {
        val uploaded = capture("first")
        val concurrent = capture("second")
        val remote = uploaded.copy(pending = false, body = "edited on desktop")
        store.reconcile(listOf(remote), listOf(uploaded), "tag")
        assertEquals(listOf(concurrent, remote), store.notes())
        assertEquals(listOf(concurrent), store.notes(true))
        store.reconcile(emptyList(), emptyList(), "new")
        assertEquals(listOf(concurrent), store.notes())
    }

    @Test fun retriesAfterFailedDownloadKeepTheSameId() {
        val note = capture("milk")
        fun ack() = MockResponse().setBody(JSONObject().put("id", note.id).toString())
        server.enqueue(ack())
        server.enqueue(MockResponse().setResponseCode(503))
        assertEquals(503, assertThrows(ApiFailure::class.java) { engine.run() }.code)
        assertEquals(note, store.notes(true).single())
        val row = JSONObject().put("id", note.id).put("title", "").put("body", "milk")
            .put("tags", JSONArray(listOf("TODO"))).put("updated_at", note.updated)
            .put("archived", false).put("pinned", false)
        server.enqueue(ack())
        server.enqueue(MockResponse().setHeader("ETag", "v1")
            .setBody(JSONObject().put("version", 1).put("notes", JSONArray().put(row)).toString()))
        engine.run()
        assertEquals(listOf(note.copy(pending = false)), store.notes())
        repeat(2) {
            val put = server.takeRequest()
            assertEquals("PUT", put.method)
            assertEquals("/api/mobile/notes/${note.id}", put.path)
            assertEquals("Bearer fixture", put.getHeader("Authorization"))
            assertEquals("GET", server.takeRequest().method)
        }
        server.enqueue(MockResponse().setResponseCode(304))
        engine.run()
        assertEquals("v1", server.takeRequest().getHeader("If-None-Match"))
        assertEquals("milk", store.notes().single().text)
    }

    @Test fun serverRejectionKeepsTheOriginalLocalNote() {
        val pending = capture("important")
        server.enqueue(MockResponse().setResponseCode(409))
        server.enqueue(MockResponse().setBody("""{"version":1,"notes":[]}"""))
        assertEquals(409, assertThrows(ApiFailure::class.java) { engine.run() }.code)
        assertEquals(listOf(pending), store.notes(true))
    }
}
