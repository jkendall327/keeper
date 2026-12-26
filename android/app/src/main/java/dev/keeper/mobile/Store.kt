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
    val pending: Boolean = false, val files: List<String> = emptyList(),
    val revision: Long = 0, val trashed: Boolean = false, val issue: Int? = null,
    val sightUntil: Long? = null
) {
    val todo get() = tags.any { it.equals("TODO", true) }
    val text get() = media.replace(body, "").trim()
    val mediaIds get() = media.findAll(body).map { it.groupValues[1] }.toList()
    val inSight get() = !archived && !trashed && (sightUntil ?: 0) > System.currentTimeMillis()
    fun json(): JSONObject = JSONObject().put("id", id).put("title", title).put("body", body)
        .put("tags", JSONArray(tags)).put("pinned", pinned).put("archived", archived)
        .put("trashed", trashed).put("revision", revision).put("updated_at", updated)
        .put("files", JSONArray(files))
    companion object {
        internal val media = Regex("""!\[[^\]]*\]\(media://([0-9a-fA-F-]+)\)""")
        fun fromServer(row: JSONObject) = Note(
            row.getString("id"), row.getString("title"), row.getString("body"),
            strings(row.getJSONArray("tags")), row.getBoolean("pinned"),
            row.getBoolean("archived"), row.getString("updated_at"),
            files = strings(row.optJSONArray("files") ?: JSONArray()),
            revision = row.optLong("revision"), trashed = row.optBoolean("trashed")
        )
    }
}

internal fun strings(items: JSONArray) = List(items.length()) { items.getString(it) }

val imageTypes = mapOf("image/jpeg" to "jpg", "image/png" to "png", "image/webp" to "webp",
    "image/gif" to "gif", "image/bmp" to "bmp", "image/avif" to "avif")
const val MAX_BYTES = 50L * 1024 * 1024

// A pending row is both the local note and the durable upload queue entry.
class Store(private val context: Context) : SQLiteOpenHelper(context, "keeper.db", null, 3) {
    val changes = MutableStateFlow(0)
    val mediaChanges = MutableStateFlow(0)
    private val sizes = context.getSharedPreferences("image-sizes", Context.MODE_PRIVATE)

    fun aspect(key: String) = sizes.getFloat(key, 0f).takeIf { it > 0f }

    fun rememberSize(key: String, width: Int, height: Int): Float? {
        if (width <= 0 || height <= 0) return null
        val ratio = (width.toFloat() / height).coerceIn(0.05f, 20f)
        if (aspect(key) != ratio) sizes.edit().putFloat(key, ratio).apply()
        return ratio
    }

    // Read just the header on the capture/download thread, before notifying Compose.
    fun measureImage(file: File) {
        if (sizes.contains(file.name)) return
        val bounds = android.graphics.BitmapFactory.Options().apply { inJustDecodeBounds = true }
        android.graphics.BitmapFactory.decodeFile(file.path, bounds)
        val rotation = if (bounds.outMimeType == "image/jpeg") runCatching {
            android.media.ExifInterface(file.path).getAttributeInt(android.media.ExifInterface.TAG_ORIENTATION, 1)
        }.getOrDefault(1) else 1
        if (rotation in 5..8) rememberSize(file.name, bounds.outHeight, bounds.outWidth)
        else rememberSize(file.name, bounds.outWidth, bounds.outHeight)
    }

    val mediaDir = File(context.noBackupFilesDir, "media").apply { mkdirs() }

    init { setWriteAheadLoggingEnabled(true) }

    override fun onCreate(db: SQLiteDatabase) {
        db.execSQL("""CREATE TABLE notes(
            id TEXT PRIMARY KEY, title TEXT, body TEXT, tags TEXT,
            pinned INTEGER, archived INTEGER, updated TEXT, pending INTEGER, files TEXT)""")
        db.execSQL("CREATE TABLE sync(etag TEXT)")
        onUpgrade(db, 1, 3)
    }
    override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) {
        if (oldVersion < 2) {
            db.execSQL("ALTER TABLE notes ADD COLUMN revision INTEGER DEFAULT 0")
            db.execSQL("ALTER TABLE notes ADD COLUMN trashed INTEGER DEFAULT 0")
            db.execSQL("ALTER TABLE notes ADD COLUMN sight INTEGER")
            db.execSQL("CREATE TABLE edits(op TEXT PRIMARY KEY, id TEXT, base TEXT, desired TEXT)")
            db.execSQL("CREATE INDEX edits_by_note ON edits(id)")
            db.execSQL("CREATE TABLE failures(id TEXT PRIMARY KEY, code INTEGER)")
            db.execSQL("CREATE TABLE tags(name TEXT PRIMARY KEY)")
            db.execSQL("DELETE FROM sync")
        }
        if (oldVersion < 3) {
            db.execSQL("ALTER TABLE tags ADD COLUMN icon TEXT")
            db.execSQL("DELETE FROM sync")
        }
    }

    private fun Note.values() = ContentValues().apply {
        put("id", id); put("title", title); put("body", body); put("tags", JSONArray(tags).toString())
        put("pinned", pinned); put("archived", archived); put("updated", updated)
        put("revision", revision); put("trashed", trashed); put("sight", sightUntil)
        put("pending", pending); put("files", JSONArray(files).toString())
    }

    private fun rows(pendingOnly: Boolean): List<Note> {
        val where = if (pendingOnly) "WHERE pending = 1" else ""
        return readableDatabase.rawQuery("""SELECT id,title,body,tags,pinned,archived,updated,pending,files,revision,trashed,sight
            FROM notes $where ORDER BY pending DESC, pinned DESC, updated DESC, rowid DESC""", null).use { c ->
            buildList {
                while (c.moveToNext()) add(Note(c.getString(0), c.getString(1), c.getString(2),
                    strings(JSONArray(c.getString(3))), c.getInt(4) == 1, c.getInt(5) == 1,
                    c.getString(6), c.getInt(7) == 1, strings(JSONArray(c.getString(8))),
                    c.getLong(9), c.getInt(10) == 1, sightUntil = if (c.isNull(11)) null else c.getLong(11)))
            }
        }
    }

    fun capture(body: String, title: String, todo: Boolean, pinned: Boolean, images: List<Uri>,
                tags: List<String> = emptyList()): Note {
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
                measureImage(target)
            }
            val note = Note(id, title.trim(), body.trim(), (tags + if (todo) listOf("TODO") else emptyList()).distinct(),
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
    fun reconcile(snapshot: List<Note>, uploaded: List<Note>, tag: String?,
                  applied: List<Change> = emptyList(), tags: List<String> = emptyList(),
                  icons: Map<String, String> = emptyMap()) {
        val db = writableDatabase
        val byId = snapshot.associateBy { it.id }
        require(byId.size == snapshot.size)
        for (note in uploaded) {
            val remote = byId[note.id] ?: continue
            note.files.zip(remote.mediaIds.takeLast(note.files.size)).forEach { (file, mediaId) ->
                val dest = File(mediaDir, mediaId)
                if (!dest.exists()) File(mediaDir, file).copyTo(dest)
                measureImage(dest)
            }
        }
        db.beginTransaction()
        try {
            for (change in applied) db.delete("edits", "op = ?", arrayOf(change.op))
            for (id in uploaded.map { it.id } + applied.map { it.next.id }) {
                db.delete("failures", "id = ? AND NOT EXISTS(SELECT 1 FROM edits WHERE id = ?)", arrayOf(id, id))
            }
            // Newly created images acquire server IDs only after their first round trip.
            val editsById = if (uploaded.any { it.files.isNotEmpty() }) edits().groupBy { it.next.id } else emptyMap()
            for (capture in uploaded.filter { it.files.isNotEmpty() }) {
                val remote = byId[capture.id] ?: continue
                val refs = remote.mediaIds.takeLast(capture.files.size).map { "![Image](media://$it)" }
                fun attach(note: Note) = note.copy(files = emptyList(),
                    body = (listOf(note.body) + refs).filter { it.isNotEmpty() }.joinToString("\n\n"))
                for (edit in editsById[capture.id].orEmpty()) {
                    db.execSQL("UPDATE edits SET base=?,desired=? WHERE op=?", arrayOf(
                        attach(edit.base).json().toString(), attach(edit.next).json().toString(), edit.op))
                }
            }
            db.delete("tags", null, null)
            for (name in tags) db.execSQL("INSERT OR IGNORE INTO tags(name,icon) VALUES(?,?)", arrayOf(name, icons[name]))
            db.delete("notes", "pending = 0", null)
            uploaded.forEach { db.delete("notes", "id = ? AND pending = 1", arrayOf(it.id)) }
            val pending = rows(pendingOnly = true).mapTo(hashSetOf()) { it.id }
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
        uploaded.filter { it.id in byId }.flatMap { it.files }.forEach { File(mediaDir, it).delete() }
        changes.update { it + 1 }
    }
    data class Change(val op: String, val base: Note, val next: Note)

    fun edits(): List<Change> = readableDatabase.rawQuery(
        "SELECT op,base,desired FROM edits ORDER BY rowid", null).use { c ->
        buildList {
            while (c.moveToNext()) add(Change(c.getString(0), Note.fromServer(JSONObject(c.getString(1))),
                Note.fromServer(JSONObject(c.getString(2)))))
        }
    }

    fun failures(): Map<String, Int> = readableDatabase.rawQuery("SELECT id,code FROM failures", null).use { c ->
        buildMap { while (c.moveToNext()) put(c.getString(0), c.getInt(1)) }
    }

    fun reject(id: String, code: Int) {
        writableDatabase.execSQL("INSERT OR REPLACE INTO failures VALUES (?,?)", arrayOf<Any>(id, code))
        changes.update { it + 1 }
    }

    fun retry(id: String) {
        writableDatabase.delete("failures", "id = ?", arrayOf(id))
        changes.update { it + 1 }
    }

    fun tagCatalog() = readableDatabase.rawQuery("SELECT name,icon FROM tags ORDER BY name COLLATE NOCASE", null).use { c ->
        buildMap { while (c.moveToNext()) put(c.getString(0), c.getString(1) ?: "label") }
    }

    fun tagNames() = tagCatalog().keys.toList()

    fun serverNote(id: String) = rows(false).find { it.id == id && !it.pending }

    // Keep the latest server copy separate from local changes, even if the server deleted it.
    // The upload worker reads original captures, never a local edit with a reused capture UUID.
    fun notes(pendingOnly: Boolean = false): List<Note> {
        if (pendingOnly) return rows(true)
        val notes = rows(false).associateByTo(linkedMapOf()) { it.id }
        for (edit in edits()) {
            val note = edit.next
            notes[note.id] = note.copy(pending = true, sightUntil = notes[note.id]?.sightUntil)
        }
        val errors = failures()
        return notes.values.map { it.copy(issue = errors[it.id]) }.sortedWith(
            compareByDescending<Note> { it.issue != null }.thenByDescending { it.pending }
                .thenByDescending { it.pinned }.thenByDescending { it.updated })
    }

    private fun queue(db: SQLiteDatabase, base: Note, next: Note) {
        require(base.id == next.id)
        // As on the server, a blank note can still be pinned, tagged, archived or trashed.
        require(next.body.isNotBlank() || next.files.isNotEmpty() || next.body == base.body)
        val changed = next.copy(updated = Instant.now().toString())
        db.execSQL("INSERT INTO edits VALUES(?,?,?,?)", arrayOf(UUID.randomUUID().toString(), base.id,
            base.json().toString(), changed.json().toString()))
    }

    fun edit(base: Note, next: Note) {
        if (base == next) return
        queue(writableDatabase, base, next)
        changes.update { it + 1 }
    }

    // A bulk action is one local transaction. Read the latest overlay under the
    // same lock so undo changes only the affected field, even across a sync.
    fun change(ids: Collection<String>, transform: (Note) -> Note): List<Note> {
        val db = writableDatabase
        val changed = mutableListOf<Note>()
        db.beginTransaction()
        try {
            for (id in ids.distinct()) {
                val args = arrayOf(id)
                val note = db.rawQuery("""SELECT (SELECT desired FROM edits WHERE id=n.id ORDER BY rowid DESC LIMIT 1),
                    title,body,tags,pinned,archived,updated,pending,files,revision,trashed
                    FROM notes n WHERE n.id=? AND NOT EXISTS(SELECT 1 FROM failures WHERE id=n.id)""", args).use { c ->
                    check(c.moveToFirst())
                    if (!c.isNull(0)) Note.fromServer(JSONObject(c.getString(0)))
                    else Note(id, c.getString(1), c.getString(2), strings(JSONArray(c.getString(3))),
                        c.getInt(4) == 1, c.getInt(5) == 1, c.getString(6), c.getInt(7) == 1,
                        strings(JSONArray(c.getString(8))), c.getLong(9), c.getInt(10) == 1)
                }
                val next = transform(note)
                if (next != note) {
                    queue(db, note, next)
                    changed.add(note)
                }
            }
            db.setTransactionSuccessful()
        } finally { db.endTransaction() }
        if (changed.isNotEmpty()) changes.update { it + 1 }
        return changed
    }

    // Captures that were discarded, or deleted elsewhere after upload, leave their images
    // behind. Allow a day so a capture still being written isn't mistaken for one.
    fun deleteOrphanedCaptures(now: Long = System.currentTimeMillis()) {
        val used = rows(true).flatMapTo(hashSetOf()) { it.files }
        edits().forEach { used.addAll(it.base.files); used.addAll(it.next.files) }
        mediaDir.listFiles()?.filter {
            it.extension.isNotEmpty() && it.name !in used && now - it.lastModified() > 86_400_000
        }?.forEach { it.delete() }
    }

    enum class Resolution { SERVER, MINE, BOTH }

    // Resolve only the changes the user actually reviewed. A fresh server edit still
    // has to pass the same conditional write on the next sync.
    fun resolve(local: Note, remote: Note?, action: Resolution) {
        val db = writableDatabase
        db.beginTransaction()
        try {
            check(local.issue != null && failures()[local.id] == local.issue)
            val original = rows(true).find { it.id == local.id }
            db.delete("edits", "id = ?", arrayOf(local.id))
            db.delete("failures", "id = ?", arrayOf(local.id))
            if (original != null) db.delete("notes", "id = ? AND pending = 1", arrayOf(local.id))
            when (action) {
                Resolution.SERVER -> Unit
                Resolution.MINE -> queue(db, requireNotNull(remote), local)
                Resolution.BOTH -> {
                    val copy = local.copy(id = UUID.randomUUID().toString(), pending = true, trashed = false,
                        archived = false, revision = 0, updated = Instant.now().toString(), issue = null)
                    db.insertOrThrow("notes", null, copy.values())
                }
            }
            db.delete("sync", null, null)
            db.setTransactionSuccessful()
        } finally { db.endTransaction() }
        changes.update { it + 1 }
    }
}
