package dev.keeper.mobile

import android.content.ContentValues
import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import android.net.Uri
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.update
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.time.Instant
import java.util.UUID

data class Note(
    val id: String, val title: String, val body: String, val tags: List<String>,
    val pinned: Boolean, val archived: Boolean, val updated: String,
    val pending: Boolean = false, val files: List<String> = emptyList()
) {
    val todo get() = tags.any { it.equals("TODO", true) }
    val text get() = media.replace(body, "").trim()
    val mediaIds get() = media.findAll(body).map { it.groupValues[1] }.toList()
    companion object {
        private val media = Regex("""!\[[^\]]*\]\(media://([0-9a-fA-F-]+)\)""")
        fun fromServer(row: JSONObject) = Note(
            row.getString("id"), row.getString("title"), row.getString("body"),
            strings(row.getJSONArray("tags")), row.getBoolean("pinned"),
            row.getBoolean("archived"), row.getString("updated_at")
        )
    }
}

private fun strings(items: JSONArray) = List(items.length()) { items.getString(it) }

val imageTypes = mapOf("image/jpeg" to "jpg", "image/png" to "png", "image/webp" to "webp",
    "image/gif" to "gif", "image/bmp" to "bmp", "image/avif" to "avif")
const val MAX_BYTES = 50L * 1024 * 1024

// A pending row is both the local note and the durable upload queue entry.
class Store(private val context: Context) : SQLiteOpenHelper(context, "keeper.db", null, 1) {
    val changes = MutableStateFlow(0)
    val mediaChanges = MutableStateFlow(0)
    val mediaDir = File(context.noBackupFilesDir, "media").apply { mkdirs() }

    init { setWriteAheadLoggingEnabled(true) }

    override fun onCreate(db: SQLiteDatabase) {
        db.execSQL("""CREATE TABLE notes(
            id TEXT PRIMARY KEY, title TEXT, body TEXT, tags TEXT,
            pinned INTEGER, archived INTEGER, updated TEXT, pending INTEGER, files TEXT)""")
        db.execSQL("CREATE TABLE sync(etag TEXT)")
    }
    override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) {
        error("Unknown schema version")
    }

    private fun Note.values() = ContentValues().apply {
        put("id", id); put("title", title); put("body", body); put("tags", JSONArray(tags).toString())
        put("pinned", pinned); put("archived", archived); put("updated", updated)
        put("pending", pending); put("files", JSONArray(files).toString())
    }

    fun notes(pendingOnly: Boolean = false): List<Note> {
        val where = if (pendingOnly) "WHERE pending = 1" else ""
        return readableDatabase.rawQuery("""SELECT id,title,body,tags,pinned,archived,updated,pending,files
            FROM notes $where ORDER BY pending DESC, pinned DESC, updated DESC, rowid DESC""", null).use { c ->
            buildList {
                while (c.moveToNext()) add(Note(c.getString(0), c.getString(1), c.getString(2),
                    strings(JSONArray(c.getString(3))), c.getInt(4) == 1, c.getInt(5) == 1,
                    c.getString(6), c.getInt(7) == 1, strings(JSONArray(c.getString(8)))))
            }
        }
    }

    fun capture(body: String, title: String, todo: Boolean, pinned: Boolean, images: List<Uri>): Note {
        require(images.size <= 12)
        require(body.isNotBlank() || images.isNotEmpty())
        require(body.toByteArray().size + title.toByteArray().size < 750_000)
        val id = UUID.randomUUID().toString()
        val files = mutableListOf<String>()
        var size = 0L
        try {
            images.forEachIndexed { index, uri ->
                require(uri.scheme == "content")
                val resolver = context.contentResolver
                val ext = requireNotNull(imageTypes[resolver.getType(uri)])
                val target = File(mediaDir, "$id-$index.$ext")
                files.add(target.name)
                // Shared URI permissions may be gone when the worker runs.
                requireNotNull(resolver.openInputStream(uri)).use { input ->
                    target.outputStream().use { output ->
                        val bytes = ByteArray(65536)
                        while (true) {
                            val count = input.read(bytes)
                            if (count < 0) break
                            size += count
                            require(size <= MAX_BYTES)
                            output.write(bytes, 0, count)
                        }
                        output.fd.sync()
                    }
                }
                require(target.length() > 0)
            }
            val note = Note(id, title.trim(), body.trim(), if (todo) listOf("TODO") else emptyList(),
                pinned, false, Instant.now().toString(), true, files)
            writableDatabase.insertOrThrow("notes", null, note.values())
            changes.update { it + 1 }
            return note
        } catch (e: Exception) {
            files.forEach { File(mediaDir, it).delete() }
            throw e
        }
    }

    fun etag() = readableDatabase.rawQuery("SELECT etag FROM sync", null).use {
        if (it.moveToNext()) it.getString(0) else null
    }

    // A phone capture made while the download was in flight must survive replacement.
    fun reconcile(snapshot: List<Note>, uploaded: List<Note>, tag: String?) {
        val db = writableDatabase
        val byId = snapshot.associateBy { it.id }
        require(byId.size == snapshot.size)
        for (note in uploaded) {
            val remote = byId[note.id] ?: continue
            note.files.zip(remote.mediaIds.takeLast(note.files.size)).forEach { (file, mediaId) ->
                val dest = File(mediaDir, mediaId)
                if (!dest.exists()) File(mediaDir, file).copyTo(dest)
            }
        }
        db.beginTransaction()
        try {
            db.delete("notes", "pending = 0", null)
            uploaded.forEach { db.delete("notes", "id = ? AND pending = 1", arrayOf(it.id)) }
            val pending = notes(pendingOnly = true).mapTo(hashSetOf()) { it.id }
            // Server sends newest first. Preserve tie order for notes with the same timestamp.
            for (note in snapshot.asReversed()) {
                if (note.id !in pending) db.insertOrThrow("notes", null, note.values())
            }
            db.delete("sync", null, null)
            if (tag != null && pending.isEmpty()) db.execSQL("INSERT INTO sync VALUES (?)", arrayOf(tag))
            db.setTransactionSuccessful()
        } finally {
            db.endTransaction()
        }
        uploaded.flatMap { it.files }.forEach { File(mediaDir, it).delete() }
        changes.update { it + 1 }
    }
}
