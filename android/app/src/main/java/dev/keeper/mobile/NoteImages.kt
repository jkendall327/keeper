package dev.keeper.mobile

import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import java.io.File

// Device files and remote URLs stay separate. Only public Reddit image hosts can
// autoload. Link requests never pass through Keeper's authenticated sync client.
sealed interface NoteImage {
    data class Local(val file: File) : NoteImage
    data class Reddit(val url: String) : NoteImage
}

data class NoteContent(val body: String, val images: List<NoteImage>) {
    val imageOnly get() = body.isBlank() && images.isNotEmpty()
}

private val imageMarkup = Regex("""!\[[^\]\n]*]\((media://[a-fA-F0-9-]+|https://[^\s)]+)\)""")
private val imageExtension = Regex("""\.(?:gif|png|webp|jpe?g|avif)$""", RegexOption.IGNORE_CASE)

private fun redditImage(value: String): NoteImage.Reddit? {
    if (!value.startsWith("https://") || value.any { it.isWhitespace() }) return null
    val url = value.toHttpUrlOrNull() ?: return null
    if (url.host != "i.redd.it" && url.host != "preview.redd.it") return null
    if (url.port != 443 || url.username.isNotEmpty() || url.password.isNotEmpty()) return null
    if (!imageExtension.containsMatchIn(url.encodedPath)) return null
    return NoteImage.Reddit(url.toString())
}

fun Note.content(mediaDir: File): NoteContent {
    val images = files.mapTo(mutableListOf<NoteImage>()) { NoteImage.Local(File(mediaDir, it)) }
    redditImage(body.trim())?.let { return NoteContent("", images + it) }
    // Preserve offsets so a checklist after an image still edits the right character.
    val text = imageMarkup.replace(body) { match ->
        val value = match.groupValues[1]
        val image = if (value.startsWith("media://")) NoteImage.Local(File(mediaDir, value.removePrefix("media://")))
            else redditImage(value)
        if (image == null) match.value else {
            images.add(image)
            " ".repeat(match.value.length)
        }
    }
    return NoteContent(text, images)
}
