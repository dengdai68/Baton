package expo.modules.batontransport

import android.content.Context
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.RectF
import android.text.Layout
import android.text.Spanned
import android.text.style.ForegroundColorSpan
import android.view.ViewGroup
import android.view.ViewTreeObserver
import android.widget.TextView
import androidx.core.view.children
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.views.ExpoView

class BatonMentionLayerModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("BatonMentionLayer")
    View(MentionLayer::class) {
      Prop("ranges") { view: MentionLayer, offsets: List<Int> ->
        view.offsets = offsets
        view.invalidate()
      }
      Prop("mentionColor") { view: MentionLayer, color: Int? ->
        view.mentionColor = color
        view.invalidate()
      }
      Prop("fillColor") { view: MentionLayer, color: Int ->
        view.fill.color = color
        view.invalidate()
      }
    }
  }
}

// A sibling under the editor. Android's BackgroundColorSpan only draws rectangles.
// Use the native line layout without the trailing whitespace of a selection path.
class MentionLayer(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  var mentionColor: Int? = null
  var offsets = emptyList<Int>()
  val fill = Paint(Paint.ANTI_ALIAS_FLAG)
  private val density = resources.displayMetrics.density
  private val rects = mutableListOf<RectF>()
  // ReactEditText can reflow again after the JS offsets have already committed.
  // Sync to the final line geometry before display, even if only the editor is dirty.
  private val beforeDraw = ViewTreeObserver.OnPreDrawListener {
    if (mentionColor == null && isShown) updateRects()
    true
  }

  init { setWillNotDraw(false) }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    if (mentionColor == null) viewTreeObserver.addOnPreDrawListener(beforeDraw)
  }

  override fun onDetachedFromWindow() {
    viewTreeObserver.removeOnPreDrawListener(beforeDraw)
    super.onDetachedFromWindow()
  }

  override fun onDraw(canvas: Canvas) {
    super.onDraw(canvas)
    if (mentionColor != null) updateRects()
    val radius = (if (mentionColor == null) 4f else 3f) * density
    for (rect in rects) canvas.drawRoundRect(rect, radius, radius, fill)
  }

  private fun updateRects() {
    val input = (parent as? ViewGroup)?.children?.filterIsInstance<TextView>()?.firstOrNull() ?: return
    val layout = input.layout ?: return
    val dx = input.left - left + input.totalPaddingLeft - input.scrollX
    val dy = input.top - top + input.totalPaddingTop - input.scrollY
    var count = 0
    var changed = false
    fun highlight(start: Int, end: Int) {
      if (start < 0 || end <= start || end > layout.text.length || layout.text[start] != '@') return
      val inset = if (mentionColor == null) 0f else 3f * density
      for (line in layout.getLineForOffset(start)..layout.getLineForOffset(end - 1)) {
        val from = maxOf(start, layout.getLineStart(line))
        val to = minOf(end, layout.getLineEnd(line))
        if (from >= to) continue
        val x1 = layout.getPrimaryHorizontal(from)
        // At a soft wrap the caret for the end offset belongs to the next line.
        val x2 = when {
          to < layout.getLineEnd(line) || to == layout.text.length -> layout.getPrimaryHorizontal(to)
          layout.getParagraphDirection(line) == Layout.DIR_RIGHT_TO_LEFT -> layout.getLineLeft(line)
          else -> layout.getLineRight(line)
        }
        val l = dx + minOf(x1, x2) - inset
        val r = dx + maxOf(x1, x2) + inset
        val t = (dy + layout.getLineTop(line)).toFloat()
        val b = (dy + layout.getLineBottom(line)).toFloat()
        if (count == rects.size) rects.add(RectF())
        val rect = rects[count++]
        if (rect.left != l || rect.right != r || rect.top != t || rect.bottom != b) {
          rect.set(l, t, r, b)
          changed = true
        }
      }
    }
    val text = layout.text
    if (mentionColor == null) {
      for (i in 0 until offsets.size - 1 step 2) highlight(offsets[i], offsets[i + 1])
    } else if (text is Spanned) {
      // Draw behind the actual styled runs so copying and selecting keeps the name.
      for (span in text.getSpans(0, text.length, ForegroundColorSpan::class.java)) {
        if (span.foregroundColor == mentionColor) highlight(text.getSpanStart(span), text.getSpanEnd(span))
      }
    }
    if (count < rects.size) {
      rects.subList(count, rects.size).clear()
      changed = true
    }
    if (changed && mentionColor == null) invalidate()
  }
}
