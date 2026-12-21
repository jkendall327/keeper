package dev.keeper.mobile

import org.junit.Assert.*
import org.junit.Test
import java.io.File

class NoteImagesTest {
    private val dir = File("test-media")
    private val note = Note("sample", "", "", emptyList(), false, false, "2026-12-19")

    @Test fun imageOnlyCardsIncludeLocalAndPendingImagesInOrder() {
        val content = note.copy(
            body = "![Image](media://a1)\n\n![GIF](media://b2)",
            files = listOf("queued.gif")
        ).content(dir)
        assertTrue(content.imageOnly)
        assertEquals(listOf("queued.gif", "a1", "b2").map { NoteImage.Local(File(dir, it)) }, content.images)
        assertFalse(note.content(dir).imageOnly)
    }

    @Test fun handlesRedditMarkdownAndDirectPreviewLinks() {
        val gif = "https://i.redd.it/example.gif"
        val preview = "https://preview.redd.it/test.jpeg?width=300&auto=webp&s=abc"
        for ((source, url) in listOf("![GIF]($gif)" to gif, gif to gif, preview to preview)) {
            val content = note.copy(body = source).content(dir)
            assertTrue(content.imageOnly)
            assertEquals(NoteImage.Reddit(url), content.images.single())
        }
    }

    @Test fun mixedNotesKeepTheirTextAndTaskPositions() {
        val body = "![GIF](https://i.redd.it/example.gif)\n- [ ] check"
        val content = note.copy(body = body).content(dir)
        assertFalse(content.imageOnly)
        assertEquals("- [ ] check", content.body.trim())
        assertEquals(body.indexOf("[ ]"), content.body.indexOf("[ ]"))
    }

    @Test fun otherLinksStayTextAndDoNotTriggerRequests() {
        for (url in listOf("https://i.redd.it.example.com/test.gif", "http://i.redd.it/test.gif",
            "https://reddit.com/comments/abc", "https://i.redd.it/test.mp4",
            "https://user@i.redd.it/test.gif", "https://i.redd.it:8443/test.gif",
            "https://i.redd.it@other.example/test.gif", "https://example.com/avatar.jpg")) {
            val body = "![image]($url)"
            val content = note.copy(body = body).content(dir)
            assertEquals(body, content.body)
            assertTrue(content.images.isEmpty())
        }
    }

    @Test fun drawerKeepsSpecialFiltersSeparate() {
        assertEquals(listOf("Inbox", "TODO", "Archive", "In sight", "Trash", "All"),
            Filter.views.map { it.title })
        val pinned = note.copy(pinned = true)
        assertTrue(Filters.from(Filter.Pins).includes(pinned, false))
        assertFalse(Filters.from(Filter.Pins).includes(pinned.copy(trashed = true), false))
    }
}
