package dev.keeper.mobile

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.rememberTransformableState
import androidx.compose.foundation.gestures.transformable
import androidx.compose.foundation.layout.*
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.*
import androidx.compose.ui.text.font.*
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import coil.compose.AsyncImage
import org.commonmark.node.*
import org.commonmark.node.Text as Literal
import org.commonmark.parser.IncludeSourceSpans
import org.commonmark.parser.Parser
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import androidx.lifecycle.compose.collectAsStateWithLifecycle

private val markdown = Parser.builder().includeSourceSpans(IncludeSourceSpans.BLOCKS).build()
private val webUrl = Regex("""https?://[^\s<>]+""")
private val task = Regex("""^(?:[-+*]|\d+[.)])\s+\[([ xX])]\s+""")

// Use source positions rather than substituting the first matching text. Repeated
// labels and checkboxes inside fenced examples must not change the wrong line.
internal fun renderNote(source: String, primary: Color, toggle: ((Int) -> Unit)?): AnnotatedString {
    val root = markdown.parse(source)
    val linkStyle = TextLinkStyles(SpanStyle(color = primary))
    return buildAnnotatedString {
        fun visit(node: Node, depth: Int, skip: Int = 0, number: Int = 1) {
            if (depth > 100) return
            var prefix = 0
            val before = length
            when (node) {
                is Literal -> {
                    val text = node.literal.drop(skip)
                    append(text)
                    if (node.parent !is Link) webUrl.findAll(text).forEach {
                        val url = it.value.trimEnd(')', '.', ',', ']', ';')
                        addLink(LinkAnnotation.Url(url, linkStyle), before + it.range.first, before + it.range.first + url.length)
                    }
                }
                is Code -> append(node.literal)
                is FencedCodeBlock -> append(node.literal.trimEnd())
                is IndentedCodeBlock -> append(node.literal.trimEnd())
                is SoftLineBreak, is HardLineBreak -> append("\n")
                is HtmlInline -> append(node.literal)
                is HtmlBlock -> append(node.literal)
                is ThematicBreak -> append("──────────")
                is BlockQuote -> append("│ ")
                is ListItem -> {
                    val span = node.sourceSpans.firstOrNull()
                    val offset = span?.inputIndex ?: -1
                    val marker = if (span != null && offset >= 0)
                        task.find(source.substring(offset, offset + span.length)) else null
                    val index = marker?.groups?.get(1)
                    when {
                        index != null -> {
                            val position = offset + index.range.first
                            append(if (index.value == " ") "☐  " else "☑  ")
                            if (toggle != null) addLink(LinkAnnotation.Clickable("task-$position", linkStyle) {
                                toggle(position)
                            }, before, length)
                            prefix = 4
                        }
                        node.parent is OrderedList -> append("$number. ")
                        else -> append("•  ")
                    }
                }
            }
            var ordinal = (node as? OrderedList)?.markerStartNumber ?: 1
            var child = node.firstChild
            while (child != null) {
                if (child is Block && (child.previous != null || child is ListBlock && node is ListItem))
                    append(if (child is ListItem || node is ListItem) "\n" else "\n\n")
                visit(child, depth + 1, if (child.previous == null) maxOf(prefix, skip) else 0, ordinal++)
                child = child.next
            }
            if (length > before) when (node) {
                is StrongEmphasis -> addStyle(SpanStyle(fontWeight = FontWeight.Bold), before, length)
                is Emphasis -> addStyle(SpanStyle(fontStyle = FontStyle.Italic), before, length)
                is Heading -> addStyle(SpanStyle(fontWeight = FontWeight.Bold, fontSize = (26 - node.level).sp), before, length)
                is Code, is FencedCodeBlock, is IndentedCodeBlock ->
                    addStyle(SpanStyle(fontFamily = FontFamily.Monospace), before, length)
                is Link -> if (node.destination.startsWith("https://") || node.destination.startsWith("http://"))
                    addLink(LinkAnnotation.Url(node.destination, linkStyle), before, length)
            }
        }
        visit(root, 0)
    }
}

@Composable
fun MarkdownBody(note: Note, body: String, editable: Boolean, save: (Note) -> Unit) {
    val primary = MaterialTheme.colorScheme.primary
    val onToggle by rememberUpdatedState<(Int) -> Unit> { index ->
        val replacement = if (note.body[index] == ' ') "x" else " "
        save(note.copy(body = note.body.replaceRange(index, index + 1, replacement)))
    }
    val rendered = remember(body, primary, editable) {
        renderNote(body, primary, if (editable) ({ index -> onToggle(index) }) else null)
    }
    Text(rendered, fontSize = 18.sp, lineHeight = 27.sp)
}

@Composable
fun NotePicture(app: KeeperApp, image: NoteImage, modifier: Modifier = Modifier,
                thumbnail: Boolean = false, zoomable: Boolean = false) {
    val model = when (image) {
        is NoteImage.Local -> {
            val present = remember(image) {
                app.store.mediaChanges.map { image.file.exists() }.distinctUntilChanged()
            }
            val available by present.collectAsStateWithLifecycle(initialValue = image.file.exists())
            if (!available) {
                if (!thumbnail) Text("Image waiting to download", modifier.padding(12.dp))
                return
            }
            image.file
        }
        is NoteImage.Reddit -> image.url
    }
    var open by remember(model) { mutableStateOf(false) }
    var failed by remember(model) { mutableStateOf(false) }
    if (failed) {
        if (!thumbnail) Text("Image unavailable", modifier.padding(12.dp))
        return
    }
    val size = if (thumbnail) modifier else modifier.fillMaxWidth().heightIn(min = 48.dp)
    AsyncImage(model, if (zoomable) "Open attachment" else "Attachment",
        if (zoomable) size.clickable { open = true } else size,
        contentScale = if (thumbnail) ContentScale.Crop else ContentScale.FillWidth,
        onError = { failed = true })
    if (open) Dialog(onDismissRequest = { open = false }, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        var zoom by remember { mutableFloatStateOf(1f) }
        var offset by remember { mutableStateOf(Offset.Zero) }
        val transform = rememberTransformableState { factor, pan, _ ->
            zoom = (zoom * factor).coerceIn(1f, 6f)
            offset = if (zoom <= 1f) Offset.Zero else offset + pan
        }
        Box(Modifier.fillMaxSize().background(Color.Black)) {
            AsyncImage(model, "Attachment", Modifier.fillMaxSize().graphicsLayer {
                scaleX = zoom; scaleY = zoom
                translationX = offset.x; translationY = offset.y
            }.transformable(transform))
            IconButton(onClick = { open = false }, modifier = Modifier.align(Alignment.TopEnd).statusBarsPadding()) {
                Icon(Icons.Default.Close, "Close image", tint = Color.White)
            }
        }
    }
}
