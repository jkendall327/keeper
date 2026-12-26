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
import java.io.IOException
import java.net.SocketTimeoutException
import java.net.UnknownHostException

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

    @Test fun tailscaleReminderOnlyWhenSyncCannotConnect() {
        val sync = engine
        assertEquals(SyncStatus.Unreachable, sync.failureStatus(UnknownHostException()))
        assertEquals(SyncStatus.Unreachable, sync.failureStatus(SocketTimeoutException()))
        assertEquals(SyncStatus.Paused, sync.failureStatus(IOException()))
        server.enqueue(MockResponse().setResponseCode(503))
        val unavailable = assertThrows(ApiFailure::class.java) { sync.run() }
        assertEquals(SyncStatus.Paused, sync.failureStatus(unavailable))
        assertEquals(SyncStatus.Paused, sync.failureStatus(SocketTimeoutException()))

        server.shutdown()
        val note = capture("offline")
        val refused = assertThrows(IOException::class.java) { sync.run() }
        val status = sync.failureStatus(refused)
        assertEquals(SyncStatus.Unreachable, status)
        assertTrue(status.needsAttention)
        assertTrue(status.text.contains("Tailscale"))
        assertEquals(listOf(note), store.notes(true))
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
    @Test fun filtersAreExactAndIncludeArchivedNotesWhenRequested() {
        val recipe = capture("cats in the kitchen").copy(tags = listOf("food", "travel"), archived = true)
        val search = LibrarySearch(listOf(recipe))
        val filters = Filters(tags = setOf("food", "travel"))
        assertEquals(listOf(recipe), search.results(filters, "Kitchen").values.flatten())
        assertTrue(search.results(Filters().toggle("cats"), "").isEmpty())
        assertTrue(search.results(Filters(tags = setOf("food", "trav")), "").isEmpty())
        assertTrue(search.results(filters.toggle(Property.Inbox), "").isEmpty())
        assertFalse(search.results(filters.toggle(Property.Archived), "").isEmpty())
        assertFalse(filters.includes(recipe.copy(trashed = true), false))
    }

    @Test fun smartViewsIncludeArchivedButNeverTrashAndGroupExactBodies() {
        val a = capture("see https://a.example").copy(tags = emptyList())
        val b = a.copy(id = "b", archived = true, title = "Other", tags = listOf("food"))
        val c = a.copy(id = "c", pinned = true, body = "See https://a.example")
        val list = listOf(b, c, a, c.copy(id = "trash", trashed = true),
            a.copy(id = "d", body = "plain text", tags = listOf("TODO")))
        val search = LibrarySearch(list)
        val duplicates = Filters.from(Filter.Duplicates)
        assertEquals(listOf(c, a), search.results(Filters.from(Filter.Untagged), "").values.flatten())
        assertEquals(listOf(c, a, b), search.results(Filters.from(Filter.Links), "").values.flatten())
        assertEquals(listOf(a, b), search.results(duplicates, "").values.flatten())
        assertEquals(listOf(b), search.results(duplicates.toggle("food"), "").values.flatten())
        val pending = LibrarySearch(list.map { it.copy(files = listOf(it.id)) })
        assertTrue(pending.results(duplicates, "").values.flatten().isEmpty())
    }

    @Test fun bulkTagsPreserveMixedTagsAndUndoOnlyOurChanges() {
        val a = store.capture("first", "", false, false, emptyList(), listOf("shared", "cats"))
        val b = store.capture("second", "", false, false, emptyList(), listOf("shared", "travel"))
        val edits = TagChange(setOf("travel", "food"), setOf("shared"))
        val originals = store.change(listOf(a.id, b.id), edits::apply).associateBy { it.id }
        store.close()
        store = Store(context)
        val changed = store.notes().associateBy { it.id }
        assertEquals(setOf("cats", "food", "travel"), changed.getValue(a.id).tags.toSet())
        assertEquals(setOf("travel", "food"), changed.getValue(b.id).tags.toSet())
        store.change(listOf(a.id)) { it.copy(tags = it.tags + "later") }
        store.change(originals.keys) { edits.undo(it, originals.getValue(it.id)) }
        val undone = store.notes().associateBy { it.id }
        assertEquals(setOf("cats", "later", "shared"), undone.getValue(a.id).tags.toSet())
        assertEquals(b.tags.toSet(), undone.getValue(b.id).tags.toSet())
    }

    @Test(timeout = 45000) fun offlineEditsAgainstKeeperServer() {
        val process = ProcessBuilder("node", "--import", "tsx", "server/__tests__/mobile-fixture.ts")
            .directory(java.io.File("../..")).redirectError(ProcessBuilder.Redirect.INHERIT).start()
        try {
            val address = requireNotNull(process.inputStream.bufferedReader().readLine())
            require(address.startsWith("http://127.0.0.1:"))
            val sync = SyncEngine(store, Connection(address, "android-integration-test-key"))
            val capture = store.capture("tea", "", false, false, emptyList(), listOf("food"))
            store.edit(capture, capture.copy(body = "milk", tags = listOf("food", "TODO")))
            sync.run()
            val initial = store.notes().single()
            assertEquals("milk", initial.body)
            assertTrue(initial.todo)
            assertFalse(initial.pending)
            store.edit(initial, initial.copy(body = "coffee"))
            store.close()
            store = Store(context)
            val resumed = SyncEngine(store, Connection(address, "android-integration-test-key"))
            resumed.run()
            assertEquals("coffee", store.notes().single().body)
            store.edit(initial, initial.copy(body = "bread"))
            assertEquals(409, assertThrows(ApiFailure::class.java) { resumed.run() }.code)
            val conflict = store.notes().single()
            assertEquals("bread", conflict.body)
            val serverCopy = store.serverNote(initial.id)
            assertEquals("coffee", serverCopy?.body)
            store.resolve(conflict, serverCopy, Store.Resolution.BOTH)
            resumed.run()
            assertEquals(setOf("coffee", "bread"), store.notes().map { it.body }.toSet())
            val a = store.notes().first()
            store.edit(a, a.copy(archived = true, pinned = true))
            resumed.run()
            val done = store.notes().single { it.archived }
            assertTrue(done.pinned)
            store.edit(done, done.copy(trashed = true))
            resumed.run()
            val trashed = store.notes().single { it.trashed }
            store.edit(trashed, trashed.copy(trashed = false))
            resumed.run()
            assertTrue(store.notes().none { it.trashed || it.pending })
        } finally {
            process.outputStream.close()
            if (!process.waitFor(4, java.util.concurrent.TimeUnit.SECONDS)) process.destroyForcibly()
        }
    }
    @Test fun markdownKeepsTaskOffsetsAndIgnoresCode() {
        val raw = "# Buy\n\n- [ ] tea\n- [x] tea\n\n```\n- [ ] code\n```\n\n3. one\n4. two"
        val text = renderNote(raw, androidx.compose.ui.graphics.Color.Blue) {}
        assertTrue(text.text.contains("☐  tea"))
        assertTrue(text.text.contains("☑  tea"))
        assertTrue(text.text.contains("- [ ] code"))
        assertTrue(text.text.contains("4. two"))
        val tasks = text.getLinkAnnotations(0, text.length).map { (it.item as androidx.compose.ui.text.LinkAnnotation.Clickable).tag }
        assertEquals(listOf("task-${raw.indexOf("[ ]") + 1}", "task-${raw.indexOf("[x]") + 1}"), tasks)
    }

    @Test fun snapshotOnlyAcknowledgesTheExactEditsSent() {
        val first = capture("before")
        val original = first.copy(pending = false, revision = 1)
        store.reconcile(listOf(original), listOf(first), null)
        store.edit(original, original.copy(body = "one"))
        val sent = store.edits()
        val during = store.notes().single()
        store.edit(during, during.copy(body = "two"))
        store.reconcile(listOf(original.copy(body = "one", revision = 2)), emptyList(), "server", sent)
        assertEquals("two", store.notes().single().body)
        assertEquals("one", store.serverNote(first.id)?.body)
        assertEquals(1, store.edits().size)
    }

    @Test fun inlineTasksPreserveSourceAndIgnoreCode() {
        val raw = "![Image](media://ab12)\n\n- [ ] tea\n- [x] **tea**\n\n```\n- [ ] example\n```"
        val note = capture(raw)
        val preview = previewLines(note.content(store.mediaDir).body, androidx.compose.ui.graphics.Color.Blue)
        assertEquals(listOf("tea", "tea", "- [ ] example"), preview.map { it.text.text })
        val position = checkNotNull(preview[1].offset)
        store.change(listOf(note.id)) { it.toggleTask(position) }
        assertEquals(raw.replace("[x]", "[ ]"), store.notes().single().body)
        assertNull(preview.last().offset)
    }

    @Test fun bulkEditsRollbackAndUndoPreservesLaterChanges() {
        val one = capture("first")
        val two = capture("second")
        val ids = listOf(one.id, two.id)
        assertThrows(IllegalStateException::class.java) {
            store.change(ids + "missing", NoteAction.Trash::apply)
        }
        assertTrue(store.edits().isEmpty())
        val originals = store.change(ids, NoteAction.Archive::apply).associateBy { it.id }
        store.change(listOf(one.id)) { it.copy(body = "later", pinned = true) }
        store.close()
        store = Store(context)
        assertTrue(store.notes().all { it.archived })
        store.change(ids) { NoteAction.Archive.undo(it, originals.getValue(it.id)) }
        assertFalse(store.notes().any { it.archived })
        assertEquals("later", store.notes().single { it.pinned }.body)
        assertEquals(5, store.edits().size)
    }

    @Test fun undoTrashAfterSyncKeepsLatestTextAndMedia() {
        val capture = capture("before")
        val base = capture.copy(pending = false)
        store.reconcile(listOf(base), listOf(capture), "first")
        val original = store.change(listOf(base.id), NoteAction.Trash::apply).single()
        val synced = base.copy(body = "after ![image](media://ab12)", trashed = true, revision = 2)
        store.reconcile(listOf(synced), emptyList(), "second", store.edits())
        store.change(listOf(base.id)) { NoteAction.Trash.undo(it, original) }
        val undo = store.edits().single()
        assertEquals(synced, undo.base)
        assertEquals(synced.body, undo.next.body)
        assertFalse(undo.next.trashed)
    }

    @Test fun mobileTagCatalogSurvivesRestartAndAcceptsOlderSnapshots() {
        server.enqueue(MockResponse().setBody("""{"version":2,"notes":[],"tags":["cats","food"],"tagIcons":{"cats":"pets"}}"""))
        engine.run()
        store.close()
        store = Store(context)
        assertEquals(mapOf("cats" to "pets", "food" to "label"), store.tagCatalog())
        server.enqueue(MockResponse().setBody("""{"version":2,"notes":[],"tags":["cats"]}"""))
        engine.run()
        assertEquals(mapOf("cats" to "label"), store.tagCatalog())
    }

    @Test fun imageDimensionsSurviveRestart() {
        val file = java.io.File(store.mediaDir, "image")
        val bitmap = android.graphics.Bitmap.createBitmap(72, 96, android.graphics.Bitmap.Config.ARGB_8888)
        file.outputStream().use { bitmap.compress(android.graphics.Bitmap.CompressFormat.PNG, 100, it) }
        store.measureImage(file)
        store.close()
        store = Store(context)
        assertEquals(0.75f, store.aspect(file.name))
        assertNull(store.rememberSize("bad", -1, 0))
    }

    @Test fun togglingChecklistDoesNotReorderTheLibrary() {
        val order = LibraryOrder()
        val a = capture("first")
        val b = capture("second")
        order.arrange(listOf(a, b))
        assertEquals(listOf(a, b), order.arrange(listOf(b, a)))
        val c = capture("new")
        assertEquals(listOf(c, a, b), order.arrange(listOf(b, c, a)))
        val pinned = b.copy(pinned = true)
        assertEquals(listOf(pinned, c, a), order.arrange(listOf(a, c, pinned)))
    }

    @Test fun blankNotesCanBeOrganizedButNotCreatedByEditing() {
        val base = Note("blank", "Title only", "", emptyList(), false, false, "2026-01-01", revision = 1)
        val text = base.copy(id = "text", body = "words")
        store.reconcile(listOf(base, text), emptyList(), null)
        store.change(listOf(base.id), NoteAction.Archive::apply)
        store.edit(store.notes().single { it.id == base.id }, base.copy(pinned = true, archived = true))
        assertTrue(store.notes().single { it.id == base.id }.let { it.archived && it.pinned })
        assertThrows(IllegalArgumentException::class.java) { store.edit(text, text.copy(body = " ")) }
    }

    @Test fun abandonedCaptureImagesAreRemovedButQueuedAndRecentOnesStay() {
        val image = java.io.File(store.mediaDir, "queued-0.png").apply { writeText("x") }
        val attached = java.io.File(store.mediaDir, "edited-0.png").apply { writeText("x") }
        val orphan = java.io.File(store.mediaDir, "orphan-0.png").apply { writeText("x") }
        val synced = java.io.File(store.mediaDir, "ab12").apply { writeText("x") }
        val queued = Note("queued", "", "body", emptyList(), false, false, "2026-01-01", true, listOf(image.name))
        store.writableDatabase.execSQL("INSERT INTO notes(id,title,body,tags,pinned,archived,updated,pending,files) " +
            "VALUES('queued','','body','[]',0,0,'2026-01-01',1,?)", arrayOf(JSONArray(queued.files).toString()))
        store.edit(queued.copy(id = "edited", files = listOf(attached.name)),
            queued.copy(id = "edited", files = listOf(attached.name), pinned = true))
        store.deleteOrphanedCaptures()
        assertTrue(orphan.exists())
        store.deleteOrphanedCaptures(System.currentTimeMillis() + 2 * 86_400_000L)
        assertFalse(orphan.exists())
        assertTrue(image.exists() && attached.exists() && synced.exists())
    }

    @Test fun taskComparisonIgnoresOnlyCheckmarks() {
        val drawn = "- [ ] tea\n- [ ] milk"
        assertEquals(drawn.uncheckedTasks(), "- [x] tea\n- [X] milk".uncheckedTasks())
        assertNotEquals(drawn.uncheckedTasks(), "- [ ] tea\n- [ ] silk".uncheckedTasks())
        assertNotEquals(drawn.uncheckedTasks(), "- [ ] milk".uncheckedTasks())
    }
}
