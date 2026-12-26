package dev.keeper.mobile

import android.app.Application
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import okio.Buffer
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import java.io.File
import java.io.IOException
import java.util.concurrent.TimeUnit
import kotlin.random.Random

// Keeper's real mobile routes behind a proxy that loses requests and acknowledgements.
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [33], application = Application::class)
class UnreliableSyncTest {
    private val context = RuntimeEnvironment.getApplication()
    private var store = Store(context)
    private val key = "android-integration-test-key"

    @Test(timeout = 90000) fun everyOfflineChangeReachesTheServerExactlyOnce() {
        val process = ProcessBuilder("node", "--import", "tsx", "server/__tests__/mobile-fixture.ts")
            .directory(File("../..")).redirectError(ProcessBuilder.Redirect.INHERIT).start()
        val proxy = MockWebServer()
        try {
            val upstream = requireNotNull(process.inputStream.bufferedReader().readLine())
            val client = OkHttpClient()
            var failing: Random? = null
            var replayed = 0
            val applied = java.util.concurrent.ConcurrentHashMap.newKeySet<String>()
            proxy.dispatcher = object : Dispatcher() {
                override fun dispatch(request: RecordedRequest): MockResponse {
                    val chance = failing?.nextInt(10) ?: 9
                    if (chance < 1) return MockResponse().setResponseCode(503)
                    val body = if (request.method == "GET") null else request.body.readByteString().toRequestBody()
                    val forward = Request.Builder().url(upstream + request.path).method(request.method!!, body)
                    for (name in listOf("Authorization", "Content-Type", "If-None-Match"))
                        request.getHeader(name)?.let { forward.header(name, it) }
                    return client.newCall(forward.build()).execute().use { response ->
                        if (response.isSuccessful) applied.add(request.path!!.substringAfterLast('/'))
                        // Applied by the server, but the phone never hears about it.
                        if (chance < 3) return MockResponse().setResponseCode(503)
                        MockResponse().setResponseCode(response.code).apply {
                            response.header("ETag")?.let { setHeader("ETag", it) }
                            setBody(Buffer().write(response.body!!.bytes()))
                        }
                    }
                }
            }
            proxy.start()
            fun engine() = SyncEngine(store, Connection(proxy.url("/").toString().trimEnd('/'), key))

            val expected = mutableMapOf<String, Note>()
            for (seed in 0 until 5) {
                val random = Random(seed)
                failing = Random(seed + 100)
                // Few notes per round, so queues often hold several edits to the same field.
                val current = mutableListOf<String>()
                repeat(40) { step ->
                    val id = if (random.nextInt(4) > 0) current.firstOrNull() else current.randomOrNull(random)
                    when (random.nextInt(10)) {
                        0 -> if (current.size < 3) store.capture("note $seed.$step", "", random.nextBoolean(), false, emptyList())
                            .let { expected[it.id] = it; current.add(it.id) }
                        1, 2 -> {
                            val queued = store.edits()
                            try { engine().run() } catch (_: IOException) {
                                if (queued.filter { it.op in applied }.groupBy { it.next.id }
                                        .values.any { edits -> edits.map { it.next.body }.distinct().size > 1 }) replayed++
                            }
                        }
                        3 -> { store.close(); store = Store(context) }
                        else -> if (id != null) {
                            val change: (Note) -> Note = when (random.nextInt(8)) {
                                0, 5, 6, 7 -> { note -> note.copy(body = "edit $seed.$step") }
                                1 -> { note -> note.copy(title = "title $seed.$step") }
                                2 -> { note -> note.copy(tags = note.tags.toSet().minus("a").plus("b$step").toList()) }
                                3 -> { note -> note.copy(pinned = !note.pinned) }
                                else -> { note -> note.copy(archived = !note.archived) }
                            }
                            store.change(listOf(id), change)
                            expected[id] = change(expected.getValue(id))
                        }
                    }
                    // Whatever the network did, the phone shows the latest local state.
                    assertMatches("seed $seed step $step", expected)
                }
                failing = null
                engine().run()
                assertMatches("seed $seed after recovery", expected)
                assertTrue("seed $seed", store.edits().isEmpty() && store.notes().none { it.pending || it.issue != null })
            }

            assertTrue("never retried edits that a later one had overtaken", replayed > 0)

            // A phone with no history downloads the same library, without duplicates.
            store.close()
            context.deleteDatabase("keeper.db")
            store = Store(context)
            engine().run()
            assertMatches("fresh phone", expected)
        } finally {
            proxy.shutdown()
            store.close()
            process.outputStream.close()
            if (!process.waitFor(4, TimeUnit.SECONDS)) process.destroyForcibly()
        }
    }

    private fun assertMatches(message: String, expected: Map<String, Note>) {
        fun state(note: Note) = listOf(note.title, note.body, note.tags.toSet(), note.pinned, note.archived, note.trashed)
        assertEquals(message, expected.mapValues { state(it.value) }, store.notes().associate { it.id to state(it) })
    }
}
