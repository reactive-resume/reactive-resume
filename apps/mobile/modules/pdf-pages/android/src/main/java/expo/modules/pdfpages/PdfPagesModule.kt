package expo.modules.pdfpages

import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.Matrix
import android.graphics.pdf.PdfRenderer
import android.net.Uri
import android.os.ParcelFileDescriptor
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import java.util.concurrent.Executors
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.asCoroutineDispatcher

class PdfPagesModule : Module() {
  private val dispatcher = Executors.newSingleThreadExecutor { task -> Thread(task, "pdf-pages") }.asCoroutineDispatcher()
  private val scope = CoroutineScope(dispatcher + SupervisorJob())

  override fun definition() = ModuleDefinition {
    Name("PdfPages")
    AsyncFunction("render") { uri: String, output: String, index: Int ->
      val cache = File(requireNotNull(appContext.reactContext).cacheDir, "page-render-v2").canonicalFile
      val url = Uri.parse(uri)
      val file = File(requireNotNull(url.path)).canonicalFile
      require(url.scheme == "file" && file.startsWith(cache) && file.name == "document.pdf") { "Invalid PDF" }
      val descriptor = ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY)
      // PdfRenderer owns its descriptor after construction. It only needs one open page at a time.
      val renderer = try { PdfRenderer(descriptor) } catch (error: Throwable) { descriptor.close(); throw error }
      renderer.use { document ->
        val count = document.pageCount
        require(count > 0) { "Empty PDF" }
        val indices = when (output) {
          "pdf" -> IntRange.EMPTY
          "thumbnail" -> 0..0
          "page" -> index.coerceIn(0, count - 1).let { it..it }
          "all" -> 0 until count
          else -> error("Invalid output")
        }
        val directory = requireNotNull(file.parentFile)
        val pages = indices.map { i ->
          document.openPage(i).use { page -> image(page, directory, output == "thumbnail") }
        }
        mapOf("pageCount" to count, "pages" to pages)
      }
    }.runOnQueue(scope)
    OnDestroy { dispatcher.close() }
  }

  private fun image(page: PdfRenderer.Page, directory: File, thumbnail: Boolean): Map<String, Any> {
    require(page.width > 0 && page.height > 0) { "Invalid page dimensions" }
    val file = File(directory, if (thumbnail) "thumbnail.png" else "${page.index}.png")
    if (!file.exists()) {
      // A4 at 1x covers a 170 dp thumbnail on a 3x screen. Cap unusually large pages before allocating.
      val limit = if (thumbnail) 1_500_000.0 else 8_000_000.0
      // The area cap alone still allows extremely long, narrow bitmaps that exceed GPU texture limits.
      val maxSide = if (thumbnail) 2048.0 else 8192.0
      val scale = minOf(if (thumbnail) 1.0 else 2.0, kotlin.math.sqrt(limit / page.width / page.height), maxSide / maxOf(page.width, page.height))
      val width = maxOf(1, kotlin.math.floor(page.width * scale).toInt())
      val height = maxOf(1, kotlin.math.floor(page.height * scale).toInt())
      val bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
      val temp = File(directory, "${file.name}.tmp")
      try {
        bitmap.eraseColor(Color.WHITE)
        val matrix = Matrix().apply { setScale(scale.toFloat(), scale.toFloat()) }
        page.render(bitmap, null, matrix, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)
        temp.outputStream().use { check(bitmap.compress(Bitmap.CompressFormat.PNG, 100, it)) { "PNG encoding failed" } }
        check(temp.renameTo(file)) { "Cannot store PDF image" }
      } finally {
        bitmap.recycle()
        temp.delete()
      }
    }
    return mapOf("index" to page.index, "uri" to Uri.fromFile(file).toString(), "width" to page.width, "height" to page.height)
  }
}
